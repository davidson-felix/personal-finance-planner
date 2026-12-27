//! Liga o livro da B3 à carteira: o ativo vinculado acompanha o livro.
//! Saída nova vira venda (com a data da B3) pelo `vender_logic`; depois a
//! quantidade e o preço médio são acertados pelo `atualizar_logic`, e os
//! gatilhos da 0012 registram a versão. Ativo incompleto não é tocado.

use sqlx::SqlitePool;

use super::ativos::{atualizar_logic, remover_logic, PortfolioAtivoPatch};
use super::lotes::{self, EstadoPosicao, Evento};
use super::vendas::{vender_logic, VendaAtivo};
use crate::importacao_b3::livro::movimentos_por_chave;
use crate::importacao_b3::normalizar::dobrar;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ResumoProjecao {
    pub ativos_atualizados: i64,
    pub pendencias: i64,
}

/// "Tesouro IPCA+ 2050-08-15" → "TESOURO IPCA+ 2050", o nome que a B3 usa.
pub(crate) fn chave_do_ticker_tesouro(ticker: &str) -> Option<String> {
    let (tipo, data) = ticker.trim().rsplit_once(' ')?;
    let parece_data = data.is_ascii() && data.len() == 10 && data.chars().filter(|c| *c == '-').count() == 2;
    parece_data.then(|| format!("{} {}", dobrar(tipo), &data[..4]))
}

const SQL_MARCAR_SAIDAS_ANTERIORES: &str = "INSERT INTO portfolio_movimentacoes_vendas (movimentacao_id, venda_id) \
     SELECT m.id, NULL FROM portfolio_movimentacoes m WHERE m.ativo_chave = ? AND m.evento IN ('resgate', 'vencimento') \
     AND NOT EXISTS (SELECT 1 FROM portfolio_movimentacoes_vendas v WHERE v.movimentacao_id = m.id)";

/// Grava a escolha. As saídas que o livro já tem dessa chave contam como
/// "já refletidas no cadastro": só as importadas depois viram venda.
pub(crate) async fn vincular(pool: &SqlitePool, chave: &str, ativo_id: Option<&str>) -> Result<(), String> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES (?, ?) ON CONFLICT(ativo_chave) DO UPDATE SET \
         ativo_id = excluded.ativo_id, decidido_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    )
    .bind(chave)
    .bind(ativo_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query(SQL_MARCAR_SAIDAS_ANTERIORES).bind(chave).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())
}

/// Desfazer da escolha de vínculo (botão "Desfazer" e Ctrl+Z).
pub(crate) async fn desvincular(pool: &SqlitePool, chave: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM portfolio_vinculos WHERE ativo_chave = ?")
        .bind(chave)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Liga sozinho o título do Tesouro cujo nome bate com exatamente um ativo.
pub(crate) async fn vincular_automatico(pool: &SqlitePool) -> Result<i64, String> {
    let chaves: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT m.ativo_chave FROM portfolio_movimentacoes m WHERE m.classe_b3 = 'tesouro' \
         AND NOT EXISTS (SELECT 1 FROM portfolio_vinculos v WHERE v.ativo_chave = m.ativo_chave)",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    if chaves.is_empty() {
        return Ok(0);
    }
    let ativos: Vec<(String, String)> =
        sqlx::query_as("SELECT id, ticker FROM portfolio_ativos WHERE tipo = 'tesouro_direto'")
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
    let mut ligados = 0;
    for chave in chaves {
        let candidatos: Vec<&String> = ativos
            .iter()
            .filter(|(_, ticker)| chave_do_ticker_tesouro(ticker).as_deref() == Some(chave.as_str()))
            .map(|(id, _)| id)
            .collect();
        if let [id] = candidatos.as_slice() {
            vincular(pool, &chave, Some(id)).await?;
            ligados += 1;
        }
    }
    Ok(ligados)
}

#[derive(sqlx::FromRow)]
struct SaidaPendente {
    id: i64,
    data: String,
    evento: String,
    quantidade_micros: i64,
    valor_centavos: i64,
}

async fn marcar(pool: &SqlitePool, movimentacao_id: i64, venda_id: Option<i64>) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO portfolio_movimentacoes_vendas (movimentacao_id, venda_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
    )
    .bind(movimentacao_id)
    .bind(venda_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn quantidade_atual(pool: &SqlitePool, ativo_id: &str) -> Result<Option<(i64, i64)>, String> {
    sqlx::query_as("SELECT quantidade_micros, preco_medio_centavos FROM portfolio_ativos WHERE id = ?")
        .bind(ativo_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())
}

/// Usa a hora UTC atual quando a saída é de hoje antes das 12:00 UTC, evitando
/// que `vendas::validar_vendido_em` recuse o meio-dia UTC ainda no futuro.
fn vendido_em_para_data(data: &str, agora: chrono::DateTime<chrono::Utc>) -> String {
    use chrono::Timelike;
    let mesmo_dia_utc = chrono::NaiveDate::parse_from_str(data, "%Y-%m-%d").ok() == Some(agora.date_naive());
    if mesmo_dia_utc && agora.hour() < 12 {
        agora.format("%Y-%m-%dT%H:%M:%S.000Z").to_string()
    } else {
        format!("{data}T12:00:00.000Z")
    }
}

/// Cada passo usa as transações de `vender_logic`/`atualizar_logic`. Se algo
/// falhar no meio, o livro fica e a próxima projeção retoma de onde parou.
pub(crate) async fn projetar(pool: &SqlitePool) -> Result<ResumoProjecao, String> {
    let vinculos: Vec<(String, String)> =
        sqlx::query_as("SELECT ativo_chave, ativo_id FROM portfolio_vinculos WHERE ativo_id IS NOT NULL")
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
    let mut resumo = ResumoProjecao::default();
    if vinculos.is_empty() {
        return Ok(resumo);
    }
    let chaves: Vec<String> = vinculos.iter().map(|(c, _)| c.clone()).collect();
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    let livro = movimentos_por_chave(&mut conn, Some(chaves.as_slice())).await?;
    drop(conn);

    for (chave, ativo_id) in vinculos {
        let posicao = lotes::calcular(livro.get(&chave).map(Vec::as_slice).unwrap_or_default());
        if matches!(posicao.estado, EstadoPosicao::Incompleto { .. }) {
            resumo.pendencias += 1;
            continue;
        }

        let saidas: Vec<SaidaPendente> = sqlx::query_as(
            "SELECT m.id, m.data, m.evento, m.quantidade_micros, m.valor_centavos FROM portfolio_movimentacoes m \
             WHERE m.ativo_chave = ? AND m.evento IN ('resgate', 'vencimento') \
             AND NOT EXISTS (SELECT 1 FROM portfolio_movimentacoes_vendas v WHERE v.movimentacao_id = m.id) \
             ORDER BY m.data, m.id",
        )
        .bind(&chave)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let mut venda_recusada = false;
        for s in saidas {
            let Some((na_carteira, _)) = quantidade_atual(pool, &ativo_id).await? else {
                marcar(pool, s.id, None).await?;
                continue;
            };
            let vencimento = Evento::de_texto(&s.evento) == Some(Evento::Vencimento);
            let quantidade = if vencimento { na_carteira } else { s.quantidade_micros.min(na_carteira) };
            if quantidade == 0 || s.quantidade_micros == 0 {
                marcar(pool, s.id, None).await?;
                continue;
            }
            let preco = (s.valor_centavos as i128 * 1_000_000 / s.quantidade_micros as i128) as i64;
            let venda = VendaAtivo {
                quantidade_micros: quantidade,
                preco_venda_centavos: preco,
                vendido_em: Some(vendido_em_para_data(&s.data, chrono::Utc::now())),
            };
            let r = vender_logic(pool, &ativo_id, venda).await?;
            if r.ok {
                let venda_id: Option<i64> =
                    sqlx::query_scalar("SELECT MAX(id) FROM portfolio_vendas WHERE ativo_id = ?")
                        .bind(&ativo_id)
                        .fetch_one(pool)
                        .await
                        .map_err(|e| e.to_string())?;
                marcar(pool, s.id, venda_id).await?;
                resumo.ativos_atualizados += 1;
            } else {
                tracing::warn!("projeção B3: venda de {chave} recusada: {}", r.erro.unwrap_or_default());
                resumo.pendencias += 1;
                venda_recusada = true;
            }
        }

        if venda_recusada {
            continue;
        }

        match quantidade_atual(pool, &ativo_id).await? {
            None => {}
            Some(_) if posicao.quantidade_micros == 0 => {
                remover_logic(pool, &ativo_id).await?;
                resumo.ativos_atualizados += 1;
            }
            Some((q, pm)) if q != posicao.quantidade_micros || pm != posicao.preco_medio_centavos => {
                let patch = PortfolioAtivoPatch {
                    quantidade_micros: Some(posicao.quantidade_micros),
                    preco_medio_centavos: Some(posicao.preco_medio_centavos),
                };
                let r = atualizar_logic(pool, &ativo_id, patch).await?;
                if r.ok {
                    resumo.ativos_atualizados += 1
                } else {
                    resumo.pendencias += 1
                }
            }
            Some(_) => {}
        }
    }
    Ok(resumo)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::importacao_b3::livro::{gravar, Origem};
    use crate::importacao_b3::normalizar::{normalizar, LinhaBruta};
    use crate::portfolio::ativos::{criar_logic, NovoPortfolioAtivo};
    use crate::portfolio::teste::pool_migrado;

    fn l(es: &str, data: &str, mov: &str, q: f64, v: f64) -> LinhaBruta {
        LinhaBruta {
            entrada_saida: es.into(),
            data: data.into(),
            movimentacao: mov.into(),
            produto: "Tesouro IPCA+ 2050".into(),
            instituicao: "X".into(),
            quantidade: q,
            preco_unitario: "1".into(),
            valor: v,
        }
    }

    fn compras_ipca() -> Vec<LinhaBruta> {
        vec![
            l("Credito", "13/07/2026", "Compra", 0.22, 196.85),
            l("Credito", "04/08/2026", "Compra", 0.22, 190.46),
            l("Credito", "04/09/2026", "Compra", 0.22, 195.72),
            l("Credito", "06/10/2026", "Compra", 0.25, 277.85),
        ]
    }

    async fn importar(pool: &SqlitePool, linhas: &[LinhaBruta], sha: &str) {
        gravar(pool, &normalizar(linhas).unwrap(), Origem::Arquivo { nome: "m.xlsx", sha256: sha }).await.unwrap();
    }

    /// O cadastro manual de 10/10/2026: 0,91 a R$946,02.
    async fn ipca_manual(pool: &SqlitePool) -> String {
        let novo = NovoPortfolioAtivo {
            tipo: "tesouro_direto".into(),
            ticker: "Tesouro IPCA+ 2050-08-15".into(),
            ticker_global: None,
            quantidade_micros: 910_000,
            preco_medio_centavos: 94_602,
            moeda: "BRL".into(),
        };
        criar_logic(pool, novo).await.unwrap().posicoes[0].id.clone()
    }

    async fn linhas_log(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_ativos_log").fetch_one(pool).await.unwrap()
    }

    #[test]
    fn chave_do_ticker_do_tesouro() {
        assert_eq!(chave_do_ticker_tesouro("Tesouro IPCA+ 2050-08-15").as_deref(), Some("TESOURO IPCA+ 2050"));
        assert_eq!(
            chave_do_ticker_tesouro("Tesouro IPCA+ com Juros Semestrais 2035-05-15").as_deref(),
            Some("TESOURO IPCA+ COM JUROS SEMESTRAIS 2035")
        );
        assert_eq!(chave_do_ticker_tesouro("PETR4"), None);
    }

    #[test]
    fn vendido_em_para_data_respeita_horario_utc_do_proprio_dia() {
        let parse_utc = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&chrono::Utc);

        let antes_meio_dia = parse_utc("2026-11-22T09:15:30.987Z");
        let ts_antes = vendido_em_para_data("2026-11-22", antes_meio_dia);
        assert_eq!(ts_antes, "2026-11-22T09:15:30.000Z");
        assert_eq!(ts_antes.len(), 24);
        let dt_antes = chrono::NaiveDateTime::parse_from_str(&ts_antes, "%Y-%m-%dT%H:%M:%S%.3fZ").unwrap();
        assert!(dt_antes <= antes_meio_dia.naive_utc());

        let limite_antes = parse_utc("2026-11-22T11:59:59.999Z");
        assert_eq!(vendido_em_para_data("2026-11-22", limite_antes), "2026-11-22T11:59:59.000Z");

        let meia_noite = parse_utc("2026-11-22T00:00:00.000Z");
        assert_eq!(vendido_em_para_data("2026-11-22", meia_noite), "2026-11-22T00:00:00.000Z");

        let meio_dia = parse_utc("2026-11-22T12:00:00.000Z");
        assert_eq!(vendido_em_para_data("2026-11-22", meio_dia), "2026-11-22T12:00:00.000Z");

        let apos_meio_dia = parse_utc("2026-11-22T15:40:00.000Z");
        assert_eq!(vendido_em_para_data("2026-11-22", apos_meio_dia), "2026-11-22T12:00:00.000Z");

        assert_eq!(vendido_em_para_data("2026-11-21", antes_meio_dia), "2026-11-21T12:00:00.000Z");
        assert_eq!(vendido_em_para_data("2026-11-23", antes_meio_dia), "2026-11-23T12:00:00.000Z");
        assert_eq!(vendido_em_para_data("2026-11-23", apos_meio_dia), "2026-11-23T12:00:00.000Z");
    }

    #[tokio::test]
    async fn cadastro_manual_igual_ao_livro_nao_gera_log() {
        let pool = pool_migrado().await;
        let id = ipca_manual(&pool).await;
        let antes = linhas_log(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        assert_eq!(vincular_automatico(&pool).await.unwrap(), 1);
        let r = projetar(&pool).await.unwrap();
        assert_eq!((r.ativos_atualizados, r.pendencias), (0, 0));
        assert_eq!(linhas_log(&pool).await, antes, "nada mudou, nada no log");
        let vinculado: Option<String> =
            sqlx::query_scalar("SELECT ativo_id FROM portfolio_vinculos").fetch_one(&pool).await.unwrap();
        assert_eq!(vinculado.as_deref(), Some(id.as_str()));
    }

    #[tokio::test]
    async fn compra_nova_na_b3_atualiza_quantidade_e_preco_medio() {
        let pool = pool_migrado().await;
        ipca_manual(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular_automatico(&pool).await.unwrap();
        importar(&pool, &[l("Credito", "05/11/2026", "Compra", 0.5, 520.0)], "s2").await;
        assert_eq!(projetar(&pool).await.unwrap().ativos_atualizados, 1);
        let (q, pm): (i64, i64) =
            sqlx::query_as("SELECT quantidade_micros, preco_medio_centavos FROM portfolio_ativos")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(q, 1_410_000);
        assert_eq!(pm, (138_088i128 * 1_000_000 / 1_410_000) as i64);
    }

    #[tokio::test]
    async fn resgate_na_b3_vira_uma_venda_so_com_a_data_da_b3() {
        let pool = pool_migrado().await;
        ipca_manual(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular_automatico(&pool).await.unwrap();
        importar(&pool, &[l("Debito", "20/09/2026", "Venda", 0.22, 230.0)], "s2").await;
        projetar(&pool).await.unwrap();
        projetar(&pool).await.unwrap(); // de novo: nada duplica
        let vendas: Vec<(i64, String)> = sqlx::query_as("SELECT quantidade_micros, vendido_em FROM portfolio_vendas")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(vendas, vec![(220_000, "2026-09-20T12:00:00.000Z".to_string())]);
        let q: i64 =
            sqlx::query_scalar("SELECT quantidade_micros FROM portfolio_ativos").fetch_one(&pool).await.unwrap();
        assert_eq!(q, 690_000);
    }

    #[tokio::test]
    async fn vencimento_zera_e_o_ativo_sai_sem_virar_pendencia() {
        let pool = pool_migrado().await;
        ipca_manual(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular_automatico(&pool).await.unwrap();
        importar(&pool, &[l("Debito", "15/08/2026", "VENCIMENTO", 0.91, 4000.0)], "s2").await;
        let r = projetar(&pool).await.unwrap();
        assert_eq!(r.pendencias, 0);
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_ativos").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0);
    }

    #[tokio::test]
    async fn saidas_anteriores_ao_vinculo_nao_viram_venda() {
        let pool = pool_migrado().await;
        let mut linhas = compras_ipca();
        linhas.push(l("Debito", "08/10/2026", "Venda", 0.22, 230.0));
        importar(&pool, &linhas, "s1").await;
        let novo = NovoPortfolioAtivo {
            tipo: "tesouro_direto".into(),
            ticker: "Tesouro IPCA+ 2050-08-15".into(),
            ticker_global: None,
            quantidade_micros: 690_000,
            preco_medio_centavos: 100_000,
            moeda: "BRL".into(),
        };
        let id = criar_logic(&pool, novo).await.unwrap().posicoes[0].id.clone();
        vincular(&pool, "TESOURO IPCA+ 2050", Some(&id)).await.unwrap();
        projetar(&pool).await.unwrap();
        let vendas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(vendas, 0, "a venda de 08/10 já estava refletida no cadastro");
    }

    #[tokio::test]
    async fn incompleto_vira_pendencia_e_nao_mexe_no_ativo() {
        let pool = pool_migrado().await;
        let id = ipca_manual(&pool).await;
        importar(&pool, &[l("Debito", "08/10/2026", "Venda", 2.0, 2000.0)], "s1").await;
        vincular(&pool, "TESOURO IPCA+ 2050", Some(&id)).await.unwrap();
        // a saída virou "anterior ao vínculo"; uma nova saída sem entrada:
        importar(&pool, &[l("Debito", "09/10/2026", "Venda", 1.0, 1000.0)], "s2").await;
        let r = projetar(&pool).await.unwrap();
        assert_eq!(r.pendencias, 1);
        let q: i64 =
            sqlx::query_scalar("SELECT quantidade_micros FROM portfolio_ativos").fetch_one(&pool).await.unwrap();
        assert_eq!(q, 910_000);
    }

    #[tokio::test]
    async fn nao_mostrar_na_carteira_nunca_projeta() {
        let pool = pool_migrado().await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular(&pool, "TESOURO IPCA+ 2050", None).await.unwrap();
        assert_eq!(projetar(&pool).await.unwrap().ativos_atualizados, 0);
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_ativos").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0);
    }

    #[tokio::test]
    async fn caracterizacao_projecao_liga_a_saida_da_b3_a_venda_que_acabou_de_criar() {
        // `projetar` lê o MAX(id) logo depois de vender no mesmo fluxo: essa venda nunca está
        // desfeita, então a leitura não consulta `portfolio_vendas_desfeitas` (1.3 do plano do M6).
        let pool = pool_migrado().await;
        ipca_manual(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular_automatico(&pool).await.unwrap();
        importar(&pool, &[l("Debito", "20/09/2026", "Venda", 0.22, 230.0)], "s2").await;
        projetar(&pool).await.unwrap();

        let venda_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas LIMIT 1").fetch_one(&pool).await.unwrap();
        let ligada: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_movimentacoes_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(ligada, Some(venda_id));
    }

    #[tokio::test]
    async fn venda_recusada_nao_remove_nem_altera_ativo_em_portfolio_ativos() {
        let pool = pool_migrado().await;
        let id = ipca_manual(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular_automatico(&pool).await.unwrap();
        importar(&pool, &[l("Debito", "01/01/2099", "Venda", 0.91, 1000.0)], "s2").await;

        let r = projetar(&pool).await.unwrap();
        assert!(r.pendencias >= 1, "venda recusada deve gerar pendência: {:?}", r);

        let ativo: Option<(i64, i64)> =
            sqlx::query_as("SELECT quantidade_micros, preco_medio_centavos FROM portfolio_ativos WHERE id = ?")
                .bind(&id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(ativo, Some((910_000, 94_602)), "ativo não pode ser removido nem alterado após venda recusada");

        let vendas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(vendas, 0, "nenhuma venda pode ter sido gravada");
    }

    #[tokio::test]
    async fn venda_parcial_recusada_nao_altera_ativo_em_portfolio_ativos() {
        let pool = pool_migrado().await;
        let id = ipca_manual(&pool).await;
        importar(&pool, &compras_ipca(), "s1").await;
        vincular_automatico(&pool).await.unwrap();
        importar(&pool, &[l("Debito", "01/01/2099", "Venda", 0.22, 230.0)], "s2").await;

        let r = projetar(&pool).await.unwrap();
        assert!(r.pendencias >= 1, "venda recusada deve gerar pendência: {:?}", r);

        let ativo: Option<(i64, i64)> =
            sqlx::query_as("SELECT quantidade_micros, preco_medio_centavos FROM portfolio_ativos WHERE id = ?")
                .bind(&id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(ativo, Some((910_000, 94_602)), "ativo não pode ser alterado após venda parcial recusada");

        let vendas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(vendas, 0, "nenhuma venda pode ter sido gravada");
    }

    #[test]
    fn b_rust_7_chave_do_ticker_tesouro_nao_entra_em_panico_com_utf8_multibyte() {
        assert_eq!(chave_do_ticker_tesouro("Tesouro açã-b-cd"), None);
        assert_eq!(chave_do_ticker_tesouro("Tesouro açã-b-cde"), None);
        assert_eq!(chave_do_ticker_tesouro("Tesouro IPCA+ 2050-08-15").as_deref(), Some("TESOURO IPCA+ 2050"));
    }
}
