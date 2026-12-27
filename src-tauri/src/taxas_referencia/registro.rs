//! Proveniência das taxas no banco (`taxas_referencia`, migration 0017):
//! cada rodada de rede deixa todos os valores lidos, append-only, com a URL
//! exata consultada e o instante UTC. O cache JSON segue sendo o que a tela
//! lê; falha aqui vira aviso no log, nunca erro na tela (mesmo padrão de
//! `conversor/registro.rs`).
//!
//! A chave única é (código SGS, data de referência): uma revisão posterior
//! do mesmo dia no SGS não sobrescreve a primeira leitura — o log guarda o
//! que o app viu e mostrou.

use sqlx::SqlitePool;

use super::sgs::LeituraSgs;
use crate::conversor::registro::RodadaRegistrada;

/// Grava todas as leituras numa transação. Ponto repetido é ignorado por
/// `ON CONFLICT DO NOTHING` — só ele: um `CHECK` violado conta como recusado
/// e vai para o log, sem derrubar os demais.
pub(super) async fn registrar(
    pool: &SqlitePool,
    leituras: &[&LeituraSgs],
    obtido_em: &str,
) -> Result<RodadaRegistrada, String> {
    let mut total = RodadaRegistrada::default();
    let mut tx = pool.begin().await.map_err(|e| format!("abrir transação: {e}"))?;
    for leitura in leituras {
        for ponto in &leitura.pontos {
            let data = ponto.data.format("%Y-%m-%d").to_string();
            let resultado = sqlx::query(
                "INSERT INTO taxas_referencia (serie, codigo_sgs, data_referencia, valor_micro_pct, fonte_url, obtido_em) \
                 VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (codigo_sgs, data_referencia) DO NOTHING",
            )
            .bind(leitura.serie.chave())
            .bind(leitura.serie.codigo_sgs())
            .bind(&data)
            .bind(ponto.valor_micro_pct)
            .bind(&leitura.url)
            .bind(obtido_em)
            .execute(&mut *tx)
            .await;
            match resultado {
                Ok(r) if r.rows_affected() > 0 => total.novas += 1,
                Ok(_) => total.repetidas += 1,
                Err(e) => {
                    total.recusadas += 1;
                    tracing::warn!("taxa SGS {} de {data} recusada pelo histórico: {e}", leitura.serie.codigo_sgs());
                }
            }
        }
    }
    tx.commit().await.map_err(|e| format!("confirmar transação: {e}"))?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portfolio::teste::pool_migrado;
    use crate::taxas_referencia::sgs::PontoSgs;
    use crate::taxas_referencia::Serie;
    use chrono::NaiveDate;

    const URL: &str = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados?formato=json&dataInicial=12/09/2026&dataFinal=27/09/2026";
    const AGORA: &str = "2026-09-27T12:00:00.000Z";

    fn leitura(valores: &[(&str, i64)]) -> LeituraSgs {
        let pontos = valores
            .iter()
            .map(|(d, v)| PontoSgs { data: NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap(), valor_micro_pct: *v })
            .collect();
        LeituraSgs { serie: Serie::Cdi, url: URL.into(), pontos }
    }

    #[tokio::test]
    async fn grava_com_proveniencia_e_duplicata_e_ignorada() {
        let pool = pool_migrado().await;
        let primeira = leitura(&[("2026-09-23", 13_650_000), ("2026-09-24", 13_650_000)]);
        let r = registrar(&pool, &[&primeira], AGORA).await.unwrap();
        assert_eq!((r.novas, r.repetidas, r.recusadas), (2, 0, 0));

        // Mesma data lida de novo, até com valor revisto: a primeira leitura fica.
        let revista = leitura(&[("2026-09-24", 13_600_000), ("2026-09-25", 13_650_000)]);
        let r = registrar(&pool, &[&revista], "2026-09-28T09:00:00.000Z").await.unwrap();
        assert_eq!((r.novas, r.repetidas), (1, 1));

        let linha: (String, i64, i64, String, String) = sqlx::query_as(
            "SELECT serie, codigo_sgs, valor_micro_pct, fonte_url, valor_pct_texto FROM vw_taxas_referencia \
             WHERE data_referencia = '2026-09-24'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(linha, ("cdi".into(), 4389, 13_650_000, URL.into(), "13.650000".into()));
    }

    #[tokio::test]
    async fn valor_negativo_e_recusado_pelo_banco_sem_derrubar_a_rodada() {
        let pool = pool_migrado().await;
        let r = registrar(&pool, &[&leitura(&[("2026-09-23", -1), ("2026-09-24", 13_650_000)])], AGORA).await.unwrap();
        assert_eq!((r.novas, r.recusadas), (1, 1));
    }

    fn dias_uteis(inicio: NaiveDate, quantidade: usize) -> Vec<NaiveDate> {
        use chrono::{Datelike, Weekday};
        let mut dias = Vec::with_capacity(quantidade);
        let mut cur = inicio;
        while dias.len() < quantidade {
            let w = cur.weekday();
            if w != Weekday::Sat && w != Weekday::Sun {
                dias.push(cur);
            }
            cur += chrono::Duration::days(1);
        }
        dias
    }

    #[tokio::test]
    async fn serie_longa_mil_pontos_repeticao_retroativo_intermediario_e_ordem() {
        let pool = pool_migrado().await;
        let base = NaiveDate::from_ymd_opt(2022, 1, 3).unwrap();
        let todos_uteis = dias_uteis(base, 1001);
        let dia_intermediario = todos_uteis[500];
        let vizinho_anterior = todos_uteis[499];
        let vizinho_posterior = todos_uteis[501];

        let mut pontos_iniciais = Vec::with_capacity(1000);
        for &d in &todos_uteis[..500] {
            pontos_iniciais.push(PontoSgs { data: d, valor_micro_pct: 13_650_000 });
        }
        for &d in &todos_uteis[501..] {
            pontos_iniciais.push(PontoSgs { data: d, valor_micro_pct: 13_650_000 });
        }
        assert_eq!(pontos_iniciais.len(), 1000);

        let leitura_mil = LeituraSgs { serie: Serie::Cdi, url: URL.into(), pontos: pontos_iniciais };

        // 1ª rodada: 1 000 novas
        let r1 = registrar(&pool, &[&leitura_mil], AGORA).await.unwrap();
        assert_eq!((r1.novas, r1.repetidas, r1.recusadas), (1000, 0, 0));

        // 2ª rodada: 1 000 repetidas
        let r2 = registrar(&pool, &[&leitura_mil], AGORA).await.unwrap();
        assert_eq!((r2.novas, r2.repetidas, r2.recusadas), (0, 1000, 0));

        // Ponto de data nova ANTERIOR à mais antiga já gravada entra (preenchimento retroativo)
        let dia_retroativo = NaiveDate::from_ymd_opt(2021, 12, 30).unwrap();
        assert!(dia_retroativo < todos_uteis[0]);
        let leitura_retroativa = LeituraSgs {
            serie: Serie::Cdi,
            url: URL.into(),
            pontos: vec![PontoSgs { data: dia_retroativo, valor_micro_pct: 13_000_000 }],
        };
        let r_retro = registrar(&pool, &[&leitura_retroativa], AGORA).await.unwrap();
        assert_eq!((r_retro.novas, r_retro.repetidas, r_retro.recusadas), (1, 0, 0));

        // Estado dos vizinhos antes do dia intermediário chegar
        let ant_antes: (i64, String, String) = sqlx::query_as(
            "SELECT valor_micro_pct, fonte_url, obtido_em FROM vw_taxas_referencia WHERE data_referencia = ?",
        )
        .bind(vizinho_anterior.format("%Y-%m-%d").to_string())
        .fetch_one(&pool)
        .await
        .unwrap();

        let pos_antes: (i64, String, String) = sqlx::query_as(
            "SELECT valor_micro_pct, fonte_url, obtido_em FROM vw_taxas_referencia WHERE data_referencia = ?",
        )
        .bind(vizinho_posterior.format("%Y-%m-%d").to_string())
        .fetch_one(&pool)
        .await
        .unwrap();

        // Dia que chegou atrasado (data intermediária) entra sem alterar os vizinhos
        let leitura_intermediaria = LeituraSgs {
            serie: Serie::Cdi,
            url: URL.into(),
            pontos: vec![PontoSgs { data: dia_intermediario, valor_micro_pct: 13_500_000 }],
        };
        let r_inter = registrar(&pool, &[&leitura_intermediaria], "2026-10-01T12:00:00.000Z").await.unwrap();
        assert_eq!((r_inter.novas, r_inter.repetidas, r_inter.recusadas), (1, 0, 0));

        let ant_depois: (i64, String, String) = sqlx::query_as(
            "SELECT valor_micro_pct, fonte_url, obtido_em FROM vw_taxas_referencia WHERE data_referencia = ?",
        )
        .bind(vizinho_anterior.format("%Y-%m-%d").to_string())
        .fetch_one(&pool)
        .await
        .unwrap();

        let pos_depois: (i64, String, String) = sqlx::query_as(
            "SELECT valor_micro_pct, fonte_url, obtido_em FROM vw_taxas_referencia WHERE data_referencia = ?",
        )
        .bind(vizinho_posterior.format("%Y-%m-%d").to_string())
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(ant_antes, ant_depois);
        assert_eq!(pos_antes, pos_depois);

        // vw_taxas_referencia devolve em ordem de data
        let datas_ordenadas: Vec<String> = sqlx::query_scalar(
            "SELECT data_referencia FROM vw_taxas_referencia WHERE serie = 'cdi' ORDER BY data_referencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(datas_ordenadas.len(), 1002);
        assert!(datas_ordenadas.windows(2).all(|w| w[0] < w[1]));
        assert_eq!(datas_ordenadas.first().unwrap(), "2021-12-30");
    }
}
