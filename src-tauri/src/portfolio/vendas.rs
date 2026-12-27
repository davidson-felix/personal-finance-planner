//! Vender uma posição (toda ou parte) informando o preço. Diferente de
//! "Remover", que apaga um lançamento errado: a venda grava por quanto saiu
//! em `portfolio_vendas` (0013) e baixa a quantidade na mesma transação, e o
//! gatilho da 0012 registra a versão nova em `portfolio_ativos_log`. O preço
//! médio do que sobra não muda, como na apuração de IR.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

use super::ativos::{reinserir_ativo_do_log, responder, PortfolioAtivoResultado};
use super::{aplicar_micros, listar_logic, listar_logic_em, PosicaoComCotacao};
use crate::db::Db;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendaAtivo {
    pub quantidade_micros: i64,
    /// Preço unitário na moeda do ativo.
    pub preco_venda_centavos: i64,
    /// Instante da venda (`AAAA-MM-DDTHH:MM:SS.sssZ`). `None` = agora. A B3
    /// informa a data do resgate; a venda pela tela usa agora.
    #[serde(default)]
    pub vendido_em: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VendaRegistrada {
    pub id: i64,
    /// Valor recebido − custo baixado, na moeda do ativo.
    pub resultado_realizado_centavos: i64,
    /// Convertido pela PTAX do instante da venda; `None` em USD sem PTAX.
    pub resultado_realizado_centavos_brl: Option<i64>,
    pub zerou_posicao: bool,
}

/// Mesmo contrato de `ativos::PortfolioAtivoResultado`, mais a venda
/// registrada — erro de negócio é `ok: false`, nunca `Err`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioVendaResultado {
    pub ok: bool,
    pub erro: Option<String>,
    pub posicoes: Vec<PosicaoComCotacao>,
    pub venda: Option<VendaRegistrada>,
}

#[derive(sqlx::FromRow)]
struct PosicaoAtual {
    tipo: String,
    ticker: String,
    moeda: String,
    quantidade_micros: i64,
    preco_medio_centavos: i64,
}

/// Câmbio gravado junto da venda USD. Compartilhada com o guardião de
/// `EXPLAIN` em `db::tests`.
pub(crate) const SQL_TAXA_DA_VENDA: &str = "SELECT taxa_micros, data_hora FROM taxas_cambio \
     WHERE moeda_origem = 'USD' AND moeda_destino = 'BRL' AND data_hora <= ? ORDER BY data_hora DESC, id DESC LIMIT 1";

async fn responder_venda(
    pool: &SqlitePool,
    erro: Option<&str>,
    venda: Option<VendaRegistrada>,
) -> Result<PortfolioVendaResultado, String> {
    Ok(PortfolioVendaResultado {
        ok: erro.is_none(),
        erro: erro.map(str::to_string),
        posicoes: listar_logic(pool).await?,
        venda,
    })
}

fn validar_vendido_em(s: &str) -> bool {
    if s.len() != 24 || !s.ends_with('Z') || s.as_bytes()[19] != b'.' {
        return false;
    }
    if !s[20..23].chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.3fZ") else {
        return false;
    };
    dt <= chrono::Utc::now().naive_utc()
}

fn validar(venda: &VendaAtivo) -> Option<&'static str> {
    if venda.quantidade_micros <= 0 {
        Some("quantidade precisa ser maior que zero")
    } else if venda.preco_venda_centavos < 0 {
        Some("preço de venda não pode ser negativo")
    } else if venda.preco_venda_centavos > crate::contas::VALOR_MAX_CENTAVOS {
        Some("preço de venda acima do limite")
    } else if let Some(ref data) = venda.vendido_em {
        if !validar_vendido_em(data) {
            Some("data da venda inválida")
        } else {
            None
        }
    } else {
        None
    }
}

pub(crate) async fn vender_logic(
    pool: &SqlitePool,
    id: &str,
    venda: VendaAtivo,
) -> Result<PortfolioVendaResultado, String> {
    if let Some(erro) = validar(&venda) {
        return responder_venda(pool, Some(erro), None).await;
    }

    // IMMEDIATE: a transação lê a posição e DEPOIS decide escrever. Deferida,
    // ela só pediria a escrita no INSERT, e em WAL uma gravação que entrasse no
    // meio faria o SQLite devolver SQLITE_BUSY na hora (sem esperar o timeout).
    // Reservando a escrita já no BEGIN, vendas e cotações simplesmente esperam a vez.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;
    let posicao: Option<PosicaoAtual> = sqlx::query_as(
        "SELECT tipo, ticker, moeda, quantidade_micros, preco_medio_centavos FROM portfolio_ativos WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let Some(posicao) = posicao else {
        drop(tx);
        return responder_venda(pool, Some("ativo não encontrado"), None).await;
    };
    if venda.quantidade_micros > posicao.quantidade_micros {
        drop(tx);
        return responder_venda(pool, Some("quantidade vendida maior que a posição"), None).await;
    }

    let restante = posicao.quantidade_micros - venda.quantidade_micros;
    let valor_venda = aplicar_micros(venda.preco_venda_centavos, venda.quantidade_micros);
    let custo_baixado = aplicar_micros(posicao.preco_medio_centavos, posicao.quantidade_micros)
        - aplicar_micros(posicao.preco_medio_centavos, restante);
    let agora_utc_str;
    let data_taxa = match venda.vendido_em.as_deref() {
        Some(d) => d,
        None => {
            agora_utc_str = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
            &agora_utc_str
        }
    };
    let cambio: Option<(i64, String)> = if posicao.moeda == "USD" {
        sqlx::query_as(SQL_TAXA_DA_VENDA).bind(data_taxa).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?
    } else {
        None
    };
    let zerou = restante == 0;

    let res = sqlx::query(
        "INSERT INTO portfolio_vendas (ativo_id, tipo, ticker, moeda, quantidade_micros, preco_venda_centavos, \
         preco_medio_centavos, valor_venda_centavos, custo_baixado_centavos, cambio_micros, cambio_em, zerou_posicao, \
         vendido_em) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')))",
    )
    .bind(id)
    .bind(&posicao.tipo)
    .bind(&posicao.ticker)
    .bind(&posicao.moeda)
    .bind(venda.quantidade_micros)
    .bind(venda.preco_venda_centavos)
    .bind(posicao.preco_medio_centavos)
    .bind(valor_venda)
    .bind(custo_baixado)
    .bind(cambio.as_ref().map(|(taxa, _)| *taxa))
    .bind(cambio.as_ref().map(|(_, quando)| quando.as_str()))
    .bind(zerou)
    .bind(venda.vendido_em.as_deref())
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let venda_id = res.last_insert_rowid();

    if zerou {
        sqlx::query("DELETE FROM portfolio_ativos WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    } else {
        sqlx::query(
            "UPDATE portfolio_ativos SET quantidade_micros = ?, \
             atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
        )
        .bind(restante)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }
    let posicoes = listar_logic_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;

    let resultado = valor_venda - custo_baixado;
    let resultado_brl = match (posicao.moeda.as_str(), &cambio) {
        ("USD", Some((taxa, _))) => Some(aplicar_micros(valor_venda, *taxa) - aplicar_micros(custo_baixado, *taxa)),
        ("USD", None) => None,
        _ => Some(resultado),
    };
    let registrada = VendaRegistrada {
        id: venda_id,
        resultado_realizado_centavos: resultado,
        resultado_realizado_centavos_brl: resultado_brl,
        zerou_posicao: zerou,
    };
    Ok(PortfolioVendaResultado { ok: true, erro: None, posicoes, venda: Some(registrada) })
}

#[tauri::command]
pub async fn portfolio_ativo_vender(
    db: State<'_, Db>,
    id: String,
    venda: VendaAtivo,
) -> Result<PortfolioVendaResultado, String> {
    vender_logic(&db.0, &id, venda).await
}

#[derive(sqlx::FromRow)]
struct VendaParaDesfazer {
    ativo_id: String,
    quantidade_micros: i64,
    preco_medio_centavos: i64,
    zerou_posicao: i64,
}

pub(crate) async fn desfazer_venda_logic(pool: &SqlitePool, venda_id: i64) -> Result<PortfolioAtivoResultado, String> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;

    let venda: Option<VendaParaDesfazer> = sqlx::query_as(
        "SELECT ativo_id, quantidade_micros, preco_medio_centavos, zerou_posicao \
         FROM portfolio_vendas WHERE id = ?",
    )
    .bind(venda_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let Some(venda) = venda else {
        drop(tx);
        return responder(pool, Some("venda não encontrada")).await;
    };

    let vinculado_b3: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_vinculos WHERE ativo_id = ? LIMIT 1")
        .bind(&venda.ativo_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    if vinculado_b3.is_some() {
        drop(tx);
        return responder(pool, Some("o ativo está vinculado à B3")).await;
    }

    // Regra 1: recusa se a venda já foi desfeita
    let ja_desfeita: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
        .bind(venda_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    if ja_desfeita.is_some() {
        drop(tx);
        return responder(pool, Some("venda já foi desfeita")).await;
    }

    // Regra 2: recusa se não for a última venda não desfeita daquele ativo
    let existe_venda_mais_nova_nao_desfeita: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM portfolio_vendas v \
         WHERE v.ativo_id = ? AND v.id > ? \
           AND NOT EXISTS (SELECT 1 FROM portfolio_vendas_desfeitas d WHERE d.venda_id = v.id) \
         LIMIT 1",
    )
    .bind(&venda.ativo_id)
    .bind(venda_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if existe_venda_mais_nova_nao_desfeita.is_some() {
        drop(tx);
        return responder(pool, Some("não é a última venda não desfeita")).await;
    }

    // Regra 3: recusa se a posição de hoje não for exatamente a que a venda deixou
    if venda.zerou_posicao == 1 {
        let ativo_existe: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_ativos WHERE id = ?")
            .bind(&venda.ativo_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

        if ativo_existe.is_some() {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        }

        match reinserir_ativo_do_log(&mut tx, &venda.ativo_id).await? {
            Ok(()) => {}
            Err("não removido") => {
                drop(tx);
                return responder(pool, Some("posição mudou depois da venda")).await;
            }
            Err(motivo) => {
                drop(tx);
                return responder(pool, Some(motivo)).await;
            }
        }
    } else {
        let posicao_atual: Option<PosicaoAtual> = sqlx::query_as(
            "SELECT tipo, ticker, moeda, quantidade_micros, preco_medio_centavos FROM portfolio_ativos WHERE id = ?",
        )
        .bind(&venda.ativo_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let Some(posicao) = posicao_atual else {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        };

        if posicao.preco_medio_centavos != venda.preco_medio_centavos {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        }

        let log_recente: Option<(String, i64, i64)> = sqlx::query_as(
            "SELECT operacao, quantidade_micros, preco_medio_centavos \
             FROM portfolio_ativos_log WHERE ativo_id = ? ORDER BY id DESC LIMIT 1",
        )
        .bind(&venda.ativo_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let Some((ult_op, ult_qtd, ult_pm)) = log_recente else {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        };

        if ult_op != "update" || ult_qtd != posicao.quantidade_micros || ult_pm != posicao.preco_medio_centavos {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        }

        let vendas_desfeitas_depois: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM portfolio_vendas_desfeitas d \
             JOIN portfolio_vendas v ON v.id = d.venda_id \
             WHERE v.ativo_id = ? AND v.id > ?",
        )
        .bind(&venda.ativo_id)
        .bind(venda_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let offset = 1 + 2 * vendas_desfeitas_depois;
        let penultimo_log: Option<i64> = sqlx::query_scalar(
            "SELECT quantidade_micros FROM portfolio_ativos_log \
             WHERE ativo_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?",
        )
        .bind(&venda.ativo_id)
        .bind(offset)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let Some(qtd_anterior) = penultimo_log else {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        };

        if qtd_anterior != posicao.quantidade_micros + venda.quantidade_micros {
            drop(tx);
            return responder(pool, Some("posição mudou depois da venda")).await;
        }

        sqlx::query(
            "UPDATE portfolio_ativos SET quantidade_micros = quantidade_micros + ?, \
             atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
        )
        .bind(venda.quantidade_micros)
        .bind(&venda.ativo_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    sqlx::query("INSERT INTO portfolio_vendas_desfeitas (venda_id) VALUES (?)")
        .bind(venda_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    let posicoes = listar_logic_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(PortfolioAtivoResultado { ok: true, erro: None, posicoes })
}

#[tauri::command]
pub async fn portfolio_venda_desfazer(db: State<'_, Db>, venda_id: i64) -> Result<PortfolioAtivoResultado, String> {
    desfazer_venda_logic(&db.0, venda_id).await
}

#[cfg(test)]
mod tests {
    use super::super::ativos::{criar_logic, NovoPortfolioAtivo};
    use super::super::teste::{pool_migrado, taxa};
    use super::super::{aplicar_micros, MICRO};
    use super::*;
    use std::collections::BTreeSet;

    fn ativo(ticker: &str, quantidade_micros: i64, preco_medio_centavos: i64, moeda: &str) -> NovoPortfolioAtivo {
        NovoPortfolioAtivo {
            tipo: if moeda == "USD" { "acao_us" } else { "acao" }.into(),
            ticker: ticker.into(),
            ticker_global: None,
            quantidade_micros,
            preco_medio_centavos,
            moeda: moeda.into(),
        }
    }

    async fn criar(pool: &SqlitePool, novo: NovoPortfolioAtivo) -> String {
        criar_logic(pool, novo).await.expect("criar ativo de teste").posicoes[0].id.clone()
    }

    fn venda(quantidade_micros: i64, preco_venda_centavos: i64) -> VendaAtivo {
        VendaAtivo { quantidade_micros, preco_venda_centavos, vendido_em: None }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn vendas_simultaneas_da_mesma_posicao_nao_falham_por_disputa_de_escrita() {
        // Banco em arquivo (WAL), como em produção: a transação deferida lia a
        // posição e só depois pedia a escrita — com outra venda no meio, o
        // SQLite devolvia SQLITE_BUSY na hora (sem esperar o timeout).
        let dir = tempfile::tempdir().unwrap();
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(crate::db::opcoes_conexao(&dir.path().join("carteira.db")))
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        let id = criar(&pool, ativo("PETR4", 8 * MICRO, 3000, "BRL")).await;

        let mut vendas = tokio::task::JoinSet::new();
        for _ in 0..8 {
            let (pool, id) = (pool.clone(), id.clone());
            vendas.spawn(async move { vender_logic(&pool, &id, venda(MICRO, 3500)).await });
        }
        while let Some(r) = vendas.join_next().await {
            let r = r.unwrap().expect("venda não pode falhar por disputa de escrita");
            assert!(r.ok, "{:?}", r.erro);
        }

        let registradas: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(registradas, 8);
        let restantes: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_ativos").fetch_one(&pool).await.unwrap();
        assert_eq!(restantes, 0, "8 vendas de 1 zeram a posição de 8");
    }

    #[tokio::test]
    async fn preco_de_venda_acima_do_teto_e_recusado_sem_gravar() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;

        let r = vender_logic(&pool, &id, venda(MICRO, crate::contas::VALOR_MAX_CENTAVOS + 1)).await.unwrap();

        assert!(!r.ok);
        let registradas: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(registradas, 0);
    }

    async fn contar(pool: &SqlitePool, operacao: &str) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_ativos_log WHERE operacao = ?")
            .bind(operacao)
            .fetch_one(pool)
            .await
            .expect("contar versões no log")
    }

    #[tokio::test]
    async fn contrato_json_tem_ok_erro_posicoes_e_venda() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let json = serde_json::to_value(vender_logic(&pool, &id, venda(MICRO, 3500)).await.unwrap()).unwrap();
        let chaves: BTreeSet<String> = json.as_object().unwrap().keys().cloned().collect();
        assert_eq!(chaves, ["erro", "ok", "posicoes", "venda"].map(String::from).into());
        let chaves_venda: BTreeSet<String> = json["venda"].as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            chaves_venda,
            ["id", "resultadoRealizadoCentavos", "resultadoRealizadoCentavosBrl", "zerouPosicao"]
                .map(String::from)
                .into()
        );
    }

    #[tokio::test]
    async fn venda_parcial_baixa_a_quantidade_e_mantem_o_preco_medio() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;

        let r = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();

        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].quantidade_micros, 6 * MICRO);
        assert_eq!(r.posicoes[0].preco_medio_centavos, 3000);
        // 4 × (35,00 − 30,00) = R$ 20,00
        assert_eq!(
            r.venda,
            Some(VendaRegistrada {
                id: 1,
                resultado_realizado_centavos: 2000,
                resultado_realizado_centavos_brl: Some(2000),
                zerou_posicao: false,
            })
        );
        assert_eq!(contar(&pool, "update").await, 1);
    }

    #[tokio::test]
    async fn venda_total_tira_a_posicao_da_tela_mas_nao_da_historia() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;

        let r = vender_logic(&pool, &id, venda(10 * MICRO, 2500)).await.unwrap();

        assert!(r.ok);
        assert!(r.posicoes.is_empty());
        let registrada = r.venda.expect("venda registrada");
        assert!(registrada.zerou_posicao);
        assert_eq!(registrada.resultado_realizado_centavos, -5000, "10 × (25 − 30)");
        assert_eq!(contar(&pool, "delete").await, 1);
        let (valor, custo): (i64, i64) =
            sqlx::query_as("SELECT valor_venda_centavos, custo_baixado_centavos FROM portfolio_vendas")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!((valor, custo), (25_000, 30_000));
    }

    #[tokio::test]
    async fn custo_baixado_fecha_com_o_custo_que_sobra_mesmo_com_fracao() {
        let pool = pool_migrado().await;
        // 0,333333 cota a R$ 10,01: custo total trunca para 333 centavos.
        let id = criar(&pool, ativo("PETR4", 333_333, 1001, "BRL")).await;

        vender_logic(&pool, &id, venda(111_111, 1001)).await.unwrap();

        let (custo_baixado, restante): (i64, i64) = sqlx::query_as(
            "SELECT v.custo_baixado_centavos, a.preco_medio_centavos * a.quantidade_micros / 1000000 \
             FROM portfolio_vendas v JOIN portfolio_ativos a ON a.id = v.ativo_id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(custo_baixado + restante, 333, "baixado + o que sobra = custo antes da venda");
    }

    #[tokio::test]
    async fn venda_em_dolar_usa_a_ptax_do_instante_da_venda() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("AAPL", 2 * MICRO, 10_000, "USD")).await;
        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await;

        let r = vender_logic(&pool, &id, venda(2 * MICRO, 15_000)).await.unwrap();

        // 2 × (US$ 150 − US$ 100) = US$ 100 → × 5,00 = R$ 500
        let registrada = r.venda.expect("venda registrada");
        assert_eq!(registrada.resultado_realizado_centavos, 10_000);
        assert_eq!(registrada.resultado_realizado_centavos_brl, Some(50_000));
    }

    #[tokio::test]
    async fn venda_em_dolar_sem_ptax_nao_inventa_valor_em_real() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("AAPL", 2 * MICRO, 10_000, "USD")).await;

        let r = vender_logic(&pool, &id, venda(MICRO, 15_000)).await.unwrap();

        assert!(r.ok);
        assert_eq!(r.venda.expect("venda registrada").resultado_realizado_centavos_brl, None);
    }

    #[tokio::test]
    async fn venda_com_data_informada_grava_essa_data() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let venda = VendaAtivo {
            quantidade_micros: 4 * MICRO,
            preco_venda_centavos: 3500,
            vendido_em: Some("2026-10-07T12:00:00.000Z".into()),
        };
        assert!(vender_logic(&pool, &id, venda).await.unwrap().ok);
        let quando: String =
            sqlx::query_scalar("SELECT vendido_em FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(quando, "2026-10-07T12:00:00.000Z");
    }

    #[tokio::test]
    async fn venda_invalida_nao_grava_nada() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let casos = [
            (id.as_str(), venda(0, 3000), "quantidade precisa ser maior que zero"),
            (id.as_str(), venda(MICRO, -1), "preço de venda não pode ser negativo"),
            (id.as_str(), venda(11 * MICRO, 3000), "quantidade vendida maior que a posição"),
            ("id-que-nao-existe", venda(MICRO, 3000), "ativo não encontrado"),
        ];
        for (id, venda, esperado) in casos {
            let r = vender_logic(&pool, id, venda).await.unwrap();
            assert!(!r.ok);
            assert_eq!(r.erro.as_deref(), Some(esperado));
            assert!(r.venda.is_none());
            assert_eq!(r.posicoes[0].quantidade_micros, 10 * MICRO, "posição intacta");
        }
        let vendas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_vendas").fetch_one(&pool).await.unwrap();
        assert_eq!(vendas, 0);
    }

    struct Lcg(u64);
    impl Lcg {
        fn new(seed: u64) -> Self {
            Self(seed)
        }
        fn next_u32(&mut self) -> u32 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            (self.0 >> 32) as u32
        }
        fn gen_range(&mut self, min: i64, max: i64) -> i64 {
            let diff = (max - min + 1) as u64;
            min + (self.next_u32() as u64 % diff) as i64
        }
    }

    #[tokio::test]
    async fn venda_em_dolar_usa_taxa_vigente_na_data_da_venda() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("AAPL", 2 * MICRO, 10_000, "USD")).await;
        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await;
        taxa(&pool, 6_000_000, "2026-10-10T12:00:00.000Z").await;

        let venda = VendaAtivo {
            quantidade_micros: 2 * MICRO,
            preco_venda_centavos: 15_000,
            vendido_em: Some("2026-01-15T12:00:00.000Z".into()),
        };
        let r = vender_logic(&pool, &id, venda).await.unwrap();
        assert!(r.ok);
        let reg = r.venda.expect("venda registrada");

        let cambio_gravado: Option<i64> =
            sqlx::query_scalar("SELECT cambio_micros FROM portfolio_vendas WHERE ativo_id = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();

        assert!(
            cambio_gravado == Some(5_000_000) && reg.resultado_realizado_centavos_brl == Some(50_000),
            "PTAX da data da venda: esperado cambio 5_000_000 e resultado 50_000, obtido cambio {:?} e resultado {:?}",
            cambio_gravado,
            reg.resultado_realizado_centavos_brl
        );
    }

    #[tokio::test]
    async fn venda_em_dolar_anterior_a_toda_taxa_devolve_resultado_brl_nulo() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("AAPL", 2 * MICRO, 10_000, "USD")).await;
        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await;

        let venda = VendaAtivo {
            quantidade_micros: MICRO,
            preco_venda_centavos: 15_000,
            vendido_em: Some("2025-12-01T12:00:00.000Z".into()),
        };
        let r = vender_logic(&pool, &id, venda).await.unwrap();
        assert!(r.ok);
        let reg = r.venda.expect("venda registrada");
        assert!(
            reg.resultado_realizado_centavos_brl.is_none(),
            "venda anterior a toda taxa: esperado None, obtido {:?}",
            reg.resultado_realizado_centavos_brl
        );
    }

    #[tokio::test]
    async fn venda_recusa_data_invalida_ou_futura() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let invalidas = ["lixo", "2099-01-01T00:00:00.000Z", "2026-10-07"];
        for data in invalidas {
            let venda =
                VendaAtivo { quantidade_micros: MICRO, preco_venda_centavos: 3500, vendido_em: Some(data.into()) };
            let r = vender_logic(&pool, &id, venda).await.unwrap();
            assert!(
                !r.ok && r.erro.as_deref() == Some("data da venda inválida"),
                "data da venda inválida: esperado erro para {:?}",
                data
            );
        }
    }

    #[tokio::test]
    async fn vender_em_partes_soma_custo_e_resultado_igual_a_venda_unica() {
        let pool = pool_migrado().await;
        let mut rng = Lcg::new(0xCAFE_BABE_1234_5678);

        for caso in 0..200 {
            let unidades_iniciais = rng.gen_range(2, 20);
            let qtd_inicial = unidades_iniciais * MICRO;
            let preco_medio = rng.gen_range(500, 20_000);
            let preco_venda = rng.gen_range(500, 20_000);
            let ticker = format!("TCK{}", caso);
            let id = criar(&pool, ativo(&ticker, qtd_inicial, preco_medio, "BRL")).await;

            let custo_inicial = aplicar_micros(preco_medio, qtd_inicial);
            let num_partes = rng.gen_range(2, 5);

            let mut unidades_restantes = unidades_iniciais;
            let mut soma_custo_baixado = 0i64;
            let mut soma_resultado = 0i64;

            for parte_idx in 0..num_partes {
                if unidades_restantes == 0 {
                    break;
                }
                let unidades_venda = if parte_idx == num_partes - 1 {
                    unidades_restantes
                } else {
                    let max_venda = (unidades_restantes / (num_partes - parte_idx)).max(1);
                    rng.gen_range(1, max_venda)
                };
                let qtd_venda = unidades_venda * MICRO;

                let r = vender_logic(&pool, &id, venda(qtd_venda, preco_venda)).await.unwrap();
                assert!(r.ok, "caso {}: venda parcial falhou: {:?}", caso, r.erro);
                let reg = r.venda.expect("venda registrada");
                soma_resultado += reg.resultado_realizado_centavos;

                let custo_baixado: i64 = sqlx::query_scalar(
                    "SELECT custo_baixado_centavos FROM portfolio_vendas WHERE ativo_id = ? ORDER BY id DESC LIMIT 1",
                )
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();

                soma_custo_baixado += custo_baixado;
                unidades_restantes -= unidades_venda;
            }

            let qtd_restante = unidades_restantes * MICRO;
            let custo_restante = aplicar_micros(preco_medio, qtd_restante);
            assert_eq!(
                soma_custo_baixado + custo_restante,
                custo_inicial,
                "caso {}: soma do custo baixado ({}) + restante ({}) != inicial ({})",
                caso,
                soma_custo_baixado,
                custo_restante,
                custo_inicial
            );

            let qtd_total_vendida = qtd_inicial - qtd_restante;
            let custo_baixado_esperado = custo_inicial - custo_restante;
            let resultado_esperado = aplicar_micros(preco_venda, qtd_total_vendida) - custo_baixado_esperado;
            assert_eq!(
                soma_resultado, resultado_esperado,
                "caso {}: soma dos resultados ({}) != resultado de uma venda só ({})",
                caso, soma_resultado, resultado_esperado
            );
        }
    }

    #[tokio::test]
    async fn venda_de_um_micro_e_aceita() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;

        let r = vender_logic(&pool, &id, venda(1, 3500)).await.unwrap();

        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].quantidade_micros, 10 * MICRO - 1);
        let reg = r.venda.expect("venda registrada");
        assert!(!reg.zerou_posicao);
    }

    #[tokio::test]
    async fn venda_com_preco_zero_tem_resultado_igual_a_menos_custo_baixado() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 2 * MICRO, 3000, "BRL")).await;

        let r = vender_logic(&pool, &id, venda(MICRO, 0)).await.unwrap();

        assert!(r.ok, "{:?}", r.erro);
        let reg = r.venda.expect("venda registrada");
        let custo_baixado: i64 =
            sqlx::query_scalar("SELECT custo_baixado_centavos FROM portfolio_vendas WHERE ativo_id = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(reg.resultado_realizado_centavos, -custo_baixado);
    }

    #[tokio::test]
    async fn portfolio_vendas_rejeita_update_e_delete() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        vender_logic(&pool, &id, venda(MICRO, 3500)).await.unwrap();

        let venda_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas LIMIT 1").fetch_one(&pool).await.unwrap();

        let update_err = sqlx::query("UPDATE portfolio_vendas SET preco_venda_centavos = 4000 WHERE id = ?")
            .bind(venda_id)
            .execute(&pool)
            .await
            .unwrap_err();
        assert!(
            update_err.to_string().contains("portfolio_vendas é append-only"),
            "esperado erro de trigger no UPDATE, obtido: {:?}",
            update_err
        );

        let delete_err =
            sqlx::query("DELETE FROM portfolio_vendas WHERE id = ?").bind(venda_id).execute(&pool).await.unwrap_err();
        assert!(
            delete_err.to_string().contains("portfolio_vendas é append-only"),
            "esperado erro de trigger no DELETE, obtido: {:?}",
            delete_err
        );
    }

    #[tokio::test]
    async fn vw_carteira_vendas_mostra_competencia_de_vendido_em() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let venda = VendaAtivo {
            quantidade_micros: 2 * MICRO,
            preco_venda_centavos: 3500,
            vendido_em: Some("2026-05-15T10:30:00.000Z".into()),
        };
        assert!(vender_logic(&pool, &id, venda).await.unwrap().ok);

        let (competencia, ano, mes): (String, i64, i64) =
            sqlx::query_as("SELECT competencia, ano, mes FROM vw_carteira_vendas WHERE ativo_id = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(competencia, "2026-05-01");
        assert_eq!(ano, 2026);
        assert_eq!(mes, 5);
    }

    #[test]
    fn payload_corrompido_do_ipc_devolve_erro_em_venda_ativo() {
        assert!(serde_json::from_str::<VendaAtivo>(r#"{"quantidadeMicros":1000000}"#).is_err());
        assert!(serde_json::from_str::<VendaAtivo>(r#"{"precoVendaCentavos":3500}"#).is_err());
        assert!(serde_json::from_str::<VendaAtivo>(r#"{"quantidadeMicros":"10","precoVendaCentavos":3500}"#).is_err());
        assert!(serde_json::from_str::<VendaAtivo>(r#"{"quantidadeMicros":1.5,"precoVendaCentavos":3500}"#).is_err());
        assert!(serde_json::from_str::<VendaAtivo>(
            r#"{"quantidadeMicros":9223372036854775808,"precoVendaCentavos":3500}"#
        )
        .is_err());
        assert!(
            serde_json::from_str::<VendaAtivo>(r#"{"quantidade_micros":1000000,"preco_venda_centavos":3500}"#).is_err()
        );

        let v: VendaAtivo = serde_json::from_str(r#"{"quantidadeMicros":1000000,"precoVendaCentavos":3500}"#).unwrap();
        assert_eq!(v.vendido_em, None);
        assert_eq!(v.quantidade_micros, 1000000);
        assert_eq!(v.preco_venda_centavos, 3500);
    }

    #[tokio::test]
    async fn portfolio_vendas_desfeitas_e_so_de_inclusao() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        vender_logic(&pool, &id, venda(MICRO, 3500)).await.unwrap();

        let venda_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas LIMIT 1").fetch_one(&pool).await.unwrap();

        sqlx::query("INSERT INTO portfolio_vendas_desfeitas (venda_id) VALUES (?)")
            .bind(venda_id)
            .execute(&pool)
            .await
            .unwrap();

        let update_err =
            sqlx::query("UPDATE portfolio_vendas_desfeitas SET desfeita_em = '2026-01-01' WHERE venda_id = ?")
                .bind(venda_id)
                .execute(&pool)
                .await
                .unwrap_err();
        assert!(
            update_err.to_string().contains("portfolio_vendas_desfeitas é append-only"),
            "esperado erro de trigger no UPDATE, obtido: {:?}",
            update_err
        );

        let delete_err = sqlx::query("DELETE FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
            .bind(venda_id)
            .execute(&pool)
            .await
            .unwrap_err();
        assert!(
            delete_err.to_string().contains("portfolio_vendas_desfeitas é append-only"),
            "esperado erro de trigger no DELETE, obtido: {:?}",
            delete_err
        );
    }

    #[tokio::test]
    async fn venda_desfeita_some_do_resultado_realizado() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r.ok);

        let venda_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas LIMIT 1").fetch_one(&pool).await.unwrap();

        let res_antes: i64 =
            sqlx::query_scalar("SELECT resultado_realizado_centavos FROM vw_carteira_vendas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(res_antes, 2000);

        sqlx::query("INSERT INTO portfolio_vendas_desfeitas (venda_id) VALUES (?)")
            .bind(venda_id)
            .execute(&pool)
            .await
            .unwrap();

        let contagem: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vw_carteira_vendas WHERE venda_id = ?")
            .bind(venda_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(contagem, 0, "venda desfeita deve sumir de vw_carteira_vendas");

        let resultado_patrimonio: Option<i64> = sqlx::query_scalar(
            "SELECT resultado_realizado_centavos FROM vw_carteira_patrimonio_mensal WHERE vendas > 0",
        )
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(resultado_patrimonio, None, "venda desfeita não deve constar em vw_carteira_patrimonio_mensal");
    }

    #[tokio::test]
    async fn desfazer_venda_parcial_devolve_a_quantidade() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        assert_eq!(r_venda.posicoes[0].quantidade_micros, 6 * MICRO);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
        assert_eq!(r_desfazer.posicoes.len(), 1);
        assert_eq!(r_desfazer.posicoes[0].quantidade_micros, 10 * MICRO);
        assert_eq!(r_desfazer.posicoes[0].preco_medio_centavos, 3000);

        let (qtd, preco): (i64, i64) =
            sqlx::query_as("SELECT quantidade_micros, preco_medio_centavos FROM portfolio_ativos WHERE id = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(qtd, 10 * MICRO);
        assert_eq!(preco, 3000);

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, Some(venda_id));

        let na_view: Option<i64> = sqlx::query_scalar("SELECT venda_id FROM vw_carteira_vendas WHERE venda_id = ?")
            .bind(venda_id)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert_eq!(na_view, None);
    }

    #[tokio::test]
    async fn desfazer_venda_parcial_depois_de_editar_a_quantidade_devolve_a_quantidade() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        super::super::ativos::atualizar_logic(
            &pool,
            &id,
            super::super::ativos::PortfolioAtivoPatch {
                quantidade_micros: Some(20 * MICRO),
                preco_medio_centavos: None,
            },
        )
        .await
        .unwrap();

        let r_venda = vender_logic(&pool, &id, venda(5 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        assert_eq!(r_venda.posicoes[0].quantidade_micros, 15 * MICRO);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
        assert_eq!(r_desfazer.posicoes.len(), 1);
        assert_eq!(r_desfazer.posicoes[0].quantidade_micros, 20 * MICRO);

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, Some(venda_id));
    }

    #[tokio::test]
    async fn desfazer_venda_parcial_depois_de_remover_e_restaurar_devolve_a_quantidade() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        super::super::ativos::atualizar_logic(
            &pool,
            &id,
            super::super::ativos::PortfolioAtivoPatch {
                quantidade_micros: Some(20 * MICRO),
                preco_medio_centavos: None,
            },
        )
        .await
        .unwrap();
        super::super::ativos::remover_logic(&pool, &id).await.unwrap();
        let r_restaurar = super::super::ativos::restaurar_logic(&pool, &id).await.unwrap();
        assert!(r_restaurar.ok);

        let r_venda = vender_logic(&pool, &id, venda(5 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        assert_eq!(r_venda.posicoes[0].quantidade_micros, 15 * MICRO);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
        assert_eq!(r_desfazer.posicoes.len(), 1);
        assert_eq!(r_desfazer.posicoes[0].quantidade_micros, 20 * MICRO);

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, Some(venda_id));
    }

    #[tokio::test]
    async fn desfazer_venda_que_zerou_devolve_o_ativo() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let criado_em_original: String = sqlx::query_scalar("SELECT criado_em FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let r_venda = vender_logic(&pool, &id, venda(10 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        assert!(r_venda.posicoes.is_empty());

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
        assert_eq!(r_desfazer.posicoes.len(), 1);
        let pos = &r_desfazer.posicoes[0];
        assert_eq!(pos.id, id);
        assert_eq!(pos.ticker, "PETR4");
        assert_eq!(pos.tipo, "acao");
        assert_eq!(pos.moeda, "BRL");
        assert_eq!(pos.quantidade_micros, 10 * MICRO);
        assert_eq!(pos.preco_medio_centavos, 3000);

        let criado_em_restaurado: String = sqlx::query_scalar("SELECT criado_em FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(criado_em_restaurado, criado_em_original);

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, Some(venda_id));
    }

    #[tokio::test]
    async fn desfazer_venda_recusa_se_a_posicao_mudou_depois() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        super::super::ativos::atualizar_logic(
            &pool,
            &id,
            super::super::ativos::PortfolioAtivoPatch {
                quantidade_micros: Some(8 * MICRO),
                preco_medio_centavos: None,
            },
        )
        .await
        .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(!r_desfazer.ok);
        assert_eq!(r_desfazer.erro.as_deref(), Some("posição mudou depois da venda"));

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, None);
    }

    #[tokio::test]
    async fn desfazer_venda_recusa_venda_antiga_com_outra_mais_nova() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;

        let r1 = vender_logic(&pool, &id, venda(2 * MICRO, 3500)).await.unwrap();
        assert!(r1.ok);
        let venda1_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ? ORDER BY id ASC LIMIT 1")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();

        let r2 = vender_logic(&pool, &id, venda(3 * MICRO, 3600)).await.unwrap();
        assert!(r2.ok);
        let venda2_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ? ORDER BY id DESC LIMIT 1")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();

        let r_desfazer1 = desfazer_venda_logic(&pool, venda1_id).await.unwrap();
        assert!(!r_desfazer1.ok);
        assert_eq!(r_desfazer1.erro.as_deref(), Some("não é a última venda não desfeita"));

        let r_desfazer2 = desfazer_venda_logic(&pool, venda2_id).await.unwrap();
        assert!(r_desfazer2.ok, "{:?}", r_desfazer2.erro);

        let r_desfazer1_novo = desfazer_venda_logic(&pool, venda1_id).await.unwrap();
        assert!(r_desfazer1_novo.ok, "{:?}", r_desfazer1_novo.erro);
        assert_eq!(r_desfazer1_novo.posicoes[0].quantidade_micros, 10 * MICRO);
    }

    #[tokio::test]
    async fn desfazer_venda_duas_vezes_recusa() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let r1 = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r1.ok);

        let r2 = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(!r2.ok);
        assert_eq!(r2.erro.as_deref(), Some("venda já foi desfeita"));
    }

    #[tokio::test]
    async fn desfazer_venda_em_dolar_mantem_o_cambio_da_venda_fora_do_resultado() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("AAPL", 2 * MICRO, 10_000, "USD")).await;
        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await;

        let r_venda = vender_logic(&pool, &id, venda(2 * MICRO, 15_000)).await.unwrap();
        assert!(r_venda.ok);

        let (venda_id, cambio_gravado): (i64, Option<i64>) =
            sqlx::query_as("SELECT id, cambio_micros FROM portfolio_vendas WHERE ativo_id = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(cambio_gravado, Some(5_000_000));

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
        assert_eq!(r_desfazer.posicoes.len(), 1);
        assert_eq!(r_desfazer.posicoes[0].quantidade_micros, 2 * MICRO);
        assert_eq!(r_desfazer.posicoes[0].moeda, "USD");

        let cambio_apos: Option<i64> = sqlx::query_scalar("SELECT cambio_micros FROM portfolio_vendas WHERE id = ?")
            .bind(venda_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(cambio_apos, Some(5_000_000));

        let count_view: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vw_carteira_vendas WHERE venda_id = ?")
            .bind(venda_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count_view, 0, "venda desfeita não aparece na view");

        let res_patrimonio: Option<i64> = sqlx::query_scalar(
            "SELECT resultado_realizado_centavos FROM vw_carteira_patrimonio_mensal WHERE vendas > 0",
        )
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(res_patrimonio, None);
    }

    #[tokio::test]
    async fn desfazer_venda_que_zerou_recusa_se_o_ativo_ja_voltou() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(10 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO portfolio_ativos (id, tipo, ticker, ticker_global, quantidade_micros, preco_medio_centavos, moeda, criado_em, atualizado_em) \
             VALUES (?, 'acao', 'PETR4', NULL, 10000000, 3000, 'BRL', '2026-01-01', '2026-01-01')",
        )
        .bind(&id)
        .execute(&pool)
        .await
        .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.expect("retorna Ok com erro tipado");
        assert!(!r_desfazer.ok);
        assert_eq!(r_desfazer.erro.as_deref(), Some("posição mudou depois da venda"));

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, None);
    }

    #[tokio::test]
    async fn desfazer_venda_recusa_se_so_o_preco_medio_mudou_depois() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        super::super::ativos::atualizar_logic(
            &pool,
            &id,
            super::super::ativos::PortfolioAtivoPatch { quantidade_micros: None, preco_medio_centavos: Some(3200) },
        )
        .await
        .unwrap();

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(!r_desfazer.ok);
        assert_eq!(r_desfazer.erro.as_deref(), Some("posição mudou depois da venda"));

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, None);
    }

    #[tokio::test]
    async fn desfazer_venda_recusa_se_o_ultimo_log_nao_e_a_edicao_da_venda() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);

        let venda_id: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        super::super::ativos::remover_logic(&pool, &id).await.unwrap();
        let r_restaurar = super::super::ativos::restaurar_logic(&pool, &id).await.unwrap();
        assert!(r_restaurar.ok, "{:?}", r_restaurar.erro);

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(!r_desfazer.ok);
        assert_eq!(r_desfazer.erro.as_deref(), Some("posição mudou depois da venda"));

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, None);
    }

    #[tokio::test]
    async fn venda_registrada_devolve_o_id_da_venda_gravada() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;
        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        let registrada = r_venda.venda.expect("venda registrada");
        let id_no_banco: i64 = sqlx::query_scalar("SELECT id FROM portfolio_vendas WHERE ativo_id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(registrada.id, id_no_banco);
        let r_desfazer = desfazer_venda_logic(&pool, registrada.id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
    }

    #[tokio::test]
    async fn desfazer_venda_recusa_ativo_vinculado_a_b3() {
        let pool = pool_migrado().await;
        let id = criar(&pool, ativo("PETR4", 10 * MICRO, 3000, "BRL")).await;

        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('PETR4', ?)")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();

        let r_venda = vender_logic(&pool, &id, venda(4 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        let venda_id = r_venda.venda.unwrap().id;

        let r = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(!r.ok);
        assert_eq!(r.erro.as_deref(), Some("o ativo está vinculado à B3"));

        let desfeita: Option<i64> =
            sqlx::query_scalar("SELECT venda_id FROM portfolio_vendas_desfeitas WHERE venda_id = ?")
                .bind(venda_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(desfeita, None, "venda não deve ser marcada como desfeita");
    }

    #[tokio::test]
    async fn desfazer_venda_que_zerou_devolve_o_ticker_global() {
        let pool = pool_migrado().await;
        let criado = super::super::ativos::criar_logic(
            &pool,
            super::super::ativos::NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "PETR4".into(),
                ticker_global: Some("PETR4.SA".into()),
                quantidade_micros: 10 * MICRO,
                preco_medio_centavos: 3000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();
        let id = criado.posicoes[0].id.clone();
        assert_eq!(criado.posicoes[0].ticker_global.as_deref(), Some("PETR4.SA"));

        let r_venda = vender_logic(&pool, &id, venda(10 * MICRO, 3500)).await.unwrap();
        assert!(r_venda.ok);
        let venda_id = r_venda.venda.unwrap().id;

        let r_desfazer = desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);
        let pos = r_desfazer.posicoes.iter().find(|p| p.id == id).expect("ativo desfeito");
        assert_eq!(pos.ticker_global.as_deref(), Some("PETR4.SA"));
    }
}
