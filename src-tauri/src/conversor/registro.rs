//! Histórico analítico do câmbio (`conversor_cotacoes`, migration 0014).
//! Os caches JSON continuam sendo a fonte da tela e são sobrescritos a cada
//! dia; aqui cada rodada de rede bem-sucedida deixa todos os seus pontos no
//! banco, append-only, para a série passar dos 30 dias e guardar a fonte.
//!
//! Só entram dias **já fechados** (`data < hoje`): o ponto de hoje pode ser
//! um boletim intermediário da PTAX ou o intradiário da AwesomeAPI, e a
//! chave única (moeda, data, fonte) congelaria esse valor provisório para
//! sempre. Ele entra na rodada seguinte, já com o fechamento.

use chrono::NaiveDate;
use sqlx::SqlitePool;

use super::{Fonte, SeriesPorMoeda};

/// Resultado de uma gravação, para o log do app.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RodadaRegistrada {
    /// Pontos que não existiam no banco.
    pub novas: u64,
    /// Pontos que já estavam gravados (mesma moeda, dia e fonte).
    pub repetidas: u64,
    /// Pontos recusados pelas regras da tabela — cada um vai para o log.
    pub recusadas: u64,
}

/// Instante da rodada em ISO-8601 UTC com milissegundos, o mesmo formato
/// de `strftime('%Y-%m-%dT%H:%M:%fZ','now')` usado pelos outros logs.
pub(crate) fn agora_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Grava a série de cada moeda numa transação só. Ponto repetido é ignorado
/// por `ON CONFLICT DO NOTHING` — e só ele: `INSERT OR IGNORE` também
/// descartaria em silêncio um ponto que violasse um `CHECK`. Um ponto
/// recusado não derruba a rodada; vira aviso no log e os demais seguem.
pub(crate) async fn registrar_rodada(
    pool: &SqlitePool,
    series: &SeriesPorMoeda,
    hoje: NaiveDate,
    obtido_em: &str,
) -> Result<RodadaRegistrada, String> {
    let hoje = hoje.format("%Y-%m-%d").to_string();
    let mut total = RodadaRegistrada::default();
    let mut tx = pool.begin().await.map_err(|e| format!("abrir transação: {e}"))?;
    for (moeda, pontos) in series {
        let Some(fonte) = Fonte::de(moeda) else {
            tracing::warn!("câmbio de {moeda} sem fonte conhecida; fora do histórico");
            continue;
        };
        for ponto in pontos.iter().filter(|p| p.data < hoje) {
            let resultado = sqlx::query(
                "INSERT INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em) \
                 VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (moeda, data, fonte_nome) DO NOTHING",
            )
            .bind(moeda)
            .bind(&ponto.data)
            .bind(ponto.taxa_brl_nanos)
            .bind(fonte.nome())
            .bind(fonte.url())
            .bind(obtido_em)
            .execute(&mut *tx)
            .await;
            match resultado {
                Ok(r) if r.rows_affected() > 0 => total.novas += 1,
                Ok(_) => total.repetidas += 1,
                Err(e) => {
                    total.recusadas += 1;
                    tracing::warn!("câmbio {moeda} {} recusado pelo histórico: {e}", ponto.data);
                }
            }
        }
    }
    tx.commit().await.map_err(|e| format!("confirmar transação: {e}"))?;
    Ok(total)
}
