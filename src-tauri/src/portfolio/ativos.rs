//! Criar, editar e remover ativos. Toda resposta traz a lista de posições
//! já atualizada: uma gravação é uma chamada IPC, sem releitura.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

use super::{listar_logic, listar_logic_em, PosicaoComCotacao};
use crate::db::Db;

const TIPOS_VALIDOS: [&str; 8] = ["acao", "fii", "bdr", "etf_global", "acao_us", "etf_us", "tesouro_direto", "cripto"];
const MOEDAS_VALIDAS: [&str; 2] = ["BRL", "USD"];

/// 10^15 micro-unidades = 1 bilhão de unidades: folga para qualquer carteira
/// real (inclusive cripto de unidade barata) e ainda abaixo de 2^53, onde o
/// JSON perderia precisão no JS.
pub(crate) const QUANTIDADE_MAX_MICROS: i64 = 1_000_000_000_000_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovoPortfolioAtivo {
    pub tipo: String,
    pub ticker: String,
    pub ticker_global: Option<String>,
    pub quantidade_micros: i64,
    pub preco_medio_centavos: i64,
    pub moeda: String,
}

/// Campo ausente (`None`) = não mexe — mesmo contrato de
/// `contas::OverridePatch`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioAtivoPatch {
    pub quantidade_micros: Option<i64>,
    pub preco_medio_centavos: Option<i64>,
}

/// Validação de negócio nunca é `Err`: vira `ok: false` com `erro` e as
/// posições intactas, mesma convenção de `orcamento::salvar_meta`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioAtivoResultado {
    pub ok: bool,
    pub erro: Option<String>,
    pub posicoes: Vec<PosicaoComCotacao>,
}

pub(super) async fn responder(pool: &SqlitePool, erro: Option<&str>) -> Result<PortfolioAtivoResultado, String> {
    Ok(PortfolioAtivoResultado {
        ok: erro.is_none(),
        erro: erro.map(str::to_string),
        posicoes: listar_logic(pool).await?,
    })
}

/// Grava e relê as posições na MESMA transação: a resposta é exatamente o
/// que esta gravação deixou, sem outra escrita entrando entre as duas.
/// `exige_linha`: zero linhas afetadas vira "ativo não encontrado".
async fn gravar_e_reler<'q>(
    pool: &SqlitePool,
    consulta: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
    exige_linha: bool,
) -> Result<PortfolioAtivoResultado, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let resultado = consulta.execute(&mut *tx).await.map_err(|e| e.to_string())?;
    let posicoes = listar_logic_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;

    let nao_achou = exige_linha && resultado.rows_affected() == 0;
    Ok(PortfolioAtivoResultado {
        ok: !nao_achou,
        erro: nao_achou.then(|| "ativo não encontrado".to_string()),
        posicoes,
    })
}

fn validar_quantidade_e_preco(
    quantidade_micros: Option<i64>,
    preco_medio_centavos: Option<i64>,
) -> Option<&'static str> {
    if quantidade_micros.is_some_and(|q| q <= 0) {
        return Some("quantidade precisa ser maior que zero");
    }
    if quantidade_micros.is_some_and(|q| q > QUANTIDADE_MAX_MICROS) {
        return Some("quantidade acima do limite");
    }
    if preco_medio_centavos.is_some_and(|p| p < 0) {
        return Some("preço médio não pode ser negativo");
    }
    if preco_medio_centavos.is_some_and(|p| p > crate::contas::VALOR_MAX_CENTAVOS) {
        return Some("preço médio acima do limite");
    }
    None
}

/// O ticker é a chave da cotação e entra no log append-only da carteira:
/// nada gigante nem com caractere de controle (quebra de linha, NUL).
fn ticker_fora_da_regra(ticker: &str) -> Option<&'static str> {
    if ticker.chars().nth(100).is_some() {
        Some("ticker longo demais")
    } else if ticker.chars().any(char::is_control) {
        Some("ticker com caractere inválido")
    } else {
        None
    }
}

/// Código de bolsa em maiúsculas (`petr4` → `PETR4`), que é como a cotação
/// é gravada e procurada. Tesouro guarda o nome do título como veio.
fn normalizar_ticker(tipo: &str, ticker: &str) -> String {
    if tipo == "tesouro_direto" {
        ticker.trim().to_string()
    } else {
        ticker.trim().to_uppercase()
    }
}

fn moeda_combina_com_tipo(tipo: &str, moeda: &str) -> bool {
    let moeda_esperada = match tipo {
        "acao_us" | "etf_us" | "cripto" => "USD",
        _ => "BRL",
    };
    moeda == moeda_esperada
}

pub(crate) async fn criar_logic(
    pool: &SqlitePool,
    novo: NovoPortfolioAtivo,
) -> Result<PortfolioAtivoResultado, String> {
    let ticker = normalizar_ticker(&novo.tipo, &novo.ticker);
    let erro = if ticker.is_empty() {
        Some("ticker ausente")
    } else if !TIPOS_VALIDOS.contains(&novo.tipo.as_str()) {
        Some("tipo de ativo inválido")
    } else if !MOEDAS_VALIDAS.contains(&novo.moeda.as_str()) {
        Some("moeda inválida")
    } else if !moeda_combina_com_tipo(&novo.tipo, &novo.moeda) {
        Some("moeda não combina com o tipo")
    } else if let Some(erro) = ticker_fora_da_regra(&ticker) {
        Some(erro)
    } else {
        validar_quantidade_e_preco(Some(novo.quantidade_micros), Some(novo.preco_medio_centavos))
    };
    if erro.is_some() {
        return responder(pool, erro).await;
    }

    let ticker_global = novo.ticker_global.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let consulta = sqlx::query(
        "INSERT INTO portfolio_ativos (id, tipo, ticker, ticker_global, quantidade_micros, preco_medio_centavos, moeda) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&novo.tipo)
    .bind(&ticker)
    .bind(ticker_global)
    .bind(novo.quantidade_micros)
    .bind(novo.preco_medio_centavos)
    .bind(&novo.moeda);
    gravar_e_reler(pool, consulta, false).await
}

#[tauri::command]
pub async fn portfolio_ativo_criar(
    db: State<'_, Db>,
    novo: NovoPortfolioAtivo,
) -> Result<PortfolioAtivoResultado, String> {
    criar_logic(&db.0, novo).await
}

pub(crate) async fn atualizar_logic(
    pool: &SqlitePool,
    id: &str,
    patch: PortfolioAtivoPatch,
) -> Result<PortfolioAtivoResultado, String> {
    if let Some(erro) = validar_quantidade_e_preco(patch.quantidade_micros, patch.preco_medio_centavos) {
        return responder(pool, Some(erro)).await;
    }

    let consulta = sqlx::query(
        "UPDATE portfolio_ativos SET quantidade_micros = COALESCE(?, quantidade_micros), \
         preco_medio_centavos = COALESCE(?, preco_medio_centavos), \
         atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(patch.quantidade_micros)
    .bind(patch.preco_medio_centavos)
    .bind(id);
    gravar_e_reler(pool, consulta, true).await
}

#[tauri::command]
pub async fn portfolio_ativo_atualizar(
    db: State<'_, Db>,
    id: String,
    patch: PortfolioAtivoPatch,
) -> Result<PortfolioAtivoResultado, String> {
    atualizar_logic(&db.0, &id, patch).await
}

pub(crate) async fn remover_logic(pool: &SqlitePool, id: &str) -> Result<PortfolioAtivoResultado, String> {
    gravar_e_reler(pool, sqlx::query("DELETE FROM portfolio_ativos WHERE id = ?").bind(id), true).await
}

#[tauri::command]
pub async fn portfolio_ativo_remover(db: State<'_, Db>, id: String) -> Result<PortfolioAtivoResultado, String> {
    remover_logic(&db.0, &id).await
}

#[derive(sqlx::FromRow)]
struct AtivoLogRecente {
    operacao: String,
    tipo: String,
    ticker: String,
    ticker_global: Option<String>,
    moeda: String,
    quantidade_micros: i64,
    preco_medio_centavos: i64,
    ativo_criado_em: String,
}

pub(super) async fn reinserir_ativo_do_log(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: &str,
) -> Result<Result<(), &'static str>, String> {
    let log_recente: Option<AtivoLogRecente> = sqlx::query_as(
        "SELECT operacao, tipo, ticker, ticker_global, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em \
         FROM portfolio_ativos_log WHERE ativo_id = ? ORDER BY id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;

    let Some(log) = log_recente else {
        return Ok(Err("não removido"));
    };

    if log.operacao != "delete" {
        return Ok(Err("não removido"));
    }

    // A carteira aceita vários lotes do mesmo ticker: só este id não pode voltar duas vezes.
    let id_ja_existe: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_ativos WHERE id = ? LIMIT 1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| e.to_string())?;

    if id_ja_existe.is_some() {
        return Ok(Err("não removido"));
    }

    // Se a B3 já trouxe esse ticker, devolver o lote lançado à mão contaria a posição em dobro.
    let ticker_na_b3: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM portfolio_ativos a JOIN portfolio_vinculos v ON v.ativo_id = a.id WHERE a.ticker = ? LIMIT 1",
    )
    .bind(&log.ticker)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;

    if ticker_na_b3.is_some() {
        return Ok(Err("já existe um ativo com esse ticker"));
    }

    sqlx::query(
        "INSERT INTO portfolio_ativos (id, tipo, ticker, ticker_global, quantidade_micros, preco_medio_centavos, moeda, criado_em, atualizado_em) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )
    .bind(id)
    .bind(&log.tipo)
    .bind(&log.ticker)
    .bind(&log.ticker_global)
    .bind(log.quantidade_micros)
    .bind(log.preco_medio_centavos)
    .bind(&log.moeda)
    .bind(&log.ativo_criado_em)
    .execute(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;

    let log_painel: Option<(Option<String>, Option<i64>)> = sqlx::query_as(
        "SELECT destino, percentual_cdi_bp FROM painel_posicoes_log \
         WHERE operacao = 'delete' AND origem = 'ativo' AND chave = ? \
         ORDER BY id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;

    if let Some((destino, percentual_cdi_bp)) = log_painel {
        if destino.is_some() || percentual_cdi_bp.is_some() {
            sqlx::query(
                "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
                 VALUES ('ativo', ?, ?, ?)",
            )
            .bind(id)
            .bind(destino)
            .bind(percentual_cdi_bp)
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    Ok(Ok(()))
}

pub(crate) async fn restaurar_logic(pool: &SqlitePool, id: &str) -> Result<PortfolioAtivoResultado, String> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;

    let vinculado_b3: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_vinculos WHERE ativo_id = ? LIMIT 1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    if vinculado_b3.is_some() {
        drop(tx);
        return responder(pool, Some("o ativo está vinculado à B3")).await;
    }

    let zerado_por_venda: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM portfolio_vendas v \
         WHERE v.ativo_id = ? AND v.zerou_posicao = 1 \
           AND NOT EXISTS (SELECT 1 FROM portfolio_vendas_desfeitas d WHERE d.venda_id = v.id) \
         LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if zerado_por_venda.is_some() {
        drop(tx);
        return responder(pool, Some("a posição foi zerada por uma venda; desfaça a venda")).await;
    }

    match reinserir_ativo_do_log(&mut tx, id).await? {
        Ok(()) => {}
        Err("não removido") => {
            drop(tx);
            return responder(pool, Some("o ativo não está removido")).await;
        }
        Err(motivo) => {
            drop(tx);
            return responder(pool, Some(motivo)).await;
        }
    }

    let posicoes = listar_logic_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(PortfolioAtivoResultado { ok: true, erro: None, posicoes })
}

#[tauri::command]
pub async fn portfolio_ativo_restaurar(db: State<'_, Db>, id: String) -> Result<PortfolioAtivoResultado, String> {
    restaurar_logic(&db.0, &id).await
}

#[cfg(test)]
mod tests {
    use super::super::teste::pool_migrado;
    use super::super::MICRO;
    use super::*;
    use std::collections::BTreeSet;

    fn ativo_valido() -> NovoPortfolioAtivo {
        NovoPortfolioAtivo {
            tipo: "acao".into(),
            ticker: "PETR4".into(),
            ticker_global: None,
            quantidade_micros: 100 * MICRO,
            preco_medio_centavos: 3000,
            moeda: "BRL".into(),
        }
    }

    #[tokio::test]
    async fn teto_de_quantidade_preco_e_ticker_na_borda() {
        let pool = pool_migrado().await;
        let teto_preco = crate::contas::VALOR_MAX_CENTAVOS;
        let invalidos = [
            NovoPortfolioAtivo { quantidade_micros: QUANTIDADE_MAX_MICROS + 1, ..ativo_valido() },
            NovoPortfolioAtivo { preco_medio_centavos: teto_preco + 1, ..ativo_valido() },
            NovoPortfolioAtivo { ticker: "X".repeat(101), ..ativo_valido() },
            NovoPortfolioAtivo { ticker: "PETR4\n_____".into(), ..ativo_valido() },
        ];
        for novo in invalidos {
            let r = criar_logic(&pool, novo).await.unwrap();
            assert!(!r.ok, "deveria recusar");
            assert!(r.posicoes.is_empty(), "nada gravado");
        }

        let no_limite = NovoPortfolioAtivo {
            quantidade_micros: QUANTIDADE_MAX_MICROS,
            preco_medio_centavos: teto_preco,
            ..ativo_valido()
        };
        let r = criar_logic(&pool, no_limite).await.unwrap();
        assert!(r.ok, "{:?}", r.erro);
        let id = r.posicoes[0].id.clone();
        let patch =
            PortfolioAtivoPatch { quantidade_micros: Some(QUANTIDADE_MAX_MICROS + 1), preco_medio_centavos: None };
        assert!(!atualizar_logic(&pool, &id, patch).await.unwrap().ok, "editar também respeita o teto");
    }

    #[tokio::test]
    async fn contrato_json_tem_ok_erro_e_posicoes() {
        let pool = pool_migrado().await;
        let json = serde_json::to_value(criar_logic(&pool, ativo_valido()).await.unwrap()).unwrap();
        let chaves: BTreeSet<String> = json.as_object().unwrap().keys().cloned().collect();
        assert_eq!(chaves, ["erro", "ok", "posicoes"].map(String::from).into());
    }

    #[tokio::test]
    async fn criar_valido_grava_e_devolve_as_posicoes() {
        let pool = pool_migrado().await;
        let r = criar_logic(&pool, ativo_valido()).await.unwrap();
        assert!(r.ok);
        assert_eq!(r.posicoes.len(), 1);
        assert_eq!(r.posicoes[0].ticker, "PETR4");
    }

    #[tokio::test]
    async fn criar_normaliza_o_codigo_em_maiusculas_mas_nao_o_titulo_do_tesouro() {
        let pool = pool_migrado().await;
        criar_logic(&pool, NovoPortfolioAtivo { ticker: "  petr4 ".into(), ..ativo_valido() }).await.unwrap();
        let r = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "tesouro_direto".into(),
                ticker: " Tesouro Selic 2031-03-01 ".into(),
                ..ativo_valido()
            },
        )
        .await
        .unwrap();
        let tickers: Vec<&str> = r.posicoes.iter().map(|p| p.ticker.as_str()).collect();
        assert_eq!(tickers, vec!["PETR4", "Tesouro Selic 2031-03-01"]);
    }

    #[tokio::test]
    async fn criar_aceita_cripto() {
        let pool = pool_migrado().await;
        let r = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "cripto".into(),
                ticker: "btc-usd".into(),
                moeda: "USD".into(),
                ..ativo_valido()
            },
        )
        .await
        .unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].ticker, "BTC-USD");
    }

    #[tokio::test]
    async fn criar_rejeita_entrada_invalida_sem_gravar() {
        let pool = pool_migrado().await;
        let casos = [
            (NovoPortfolioAtivo { ticker: "   ".into(), ..ativo_valido() }, "ticker ausente"),
            (NovoPortfolioAtivo { tipo: "poupanca".into(), ..ativo_valido() }, "tipo de ativo inválido"),
            (NovoPortfolioAtivo { moeda: "EUR".into(), ..ativo_valido() }, "moeda inválida"),
            (NovoPortfolioAtivo { quantidade_micros: 0, ..ativo_valido() }, "quantidade precisa ser maior que zero"),
            (NovoPortfolioAtivo { preco_medio_centavos: -1, ..ativo_valido() }, "preço médio não pode ser negativo"),
        ];
        for (novo, esperado) in casos {
            let r = criar_logic(&pool, novo).await.unwrap();
            assert!(!r.ok);
            assert_eq!(r.erro.as_deref(), Some(esperado));
            assert!(r.posicoes.is_empty(), "nada deve ter sido gravado");
        }
    }

    #[tokio::test]
    async fn atualizar_patch_parcial_so_muda_campo_enviado() {
        let pool = pool_migrado().await;
        let id = criar_logic(&pool, ativo_valido()).await.unwrap().posicoes[0].id.clone();

        let r = atualizar_logic(
            &pool,
            &id,
            PortfolioAtivoPatch { quantidade_micros: Some(200 * MICRO), preco_medio_centavos: None },
        )
        .await
        .unwrap();

        assert!(r.ok);
        assert_eq!(r.posicoes[0].quantidade_micros, 200 * MICRO);
        assert_eq!(r.posicoes[0].preco_medio_centavos, 3000, "inalterado");
    }

    #[tokio::test]
    async fn atualizar_invalido_mantem_o_ativo() {
        let pool = pool_migrado().await;
        let id = criar_logic(&pool, ativo_valido()).await.unwrap().posicoes[0].id.clone();

        let r =
            atualizar_logic(&pool, &id, PortfolioAtivoPatch { quantidade_micros: Some(0), preco_medio_centavos: None })
                .await
                .unwrap();

        assert!(!r.ok);
        assert_eq!(r.posicoes[0].quantidade_micros, 100 * MICRO);
    }

    #[tokio::test]
    async fn atualizar_ativo_inexistente_devolve_erro_amigavel() {
        let pool = pool_migrado().await;
        let r = atualizar_logic(
            &pool,
            "id-que-nao-existe",
            PortfolioAtivoPatch { quantidade_micros: Some(MICRO), preco_medio_centavos: None },
        )
        .await
        .unwrap();
        assert!(!r.ok);
        assert_eq!(r.erro.as_deref(), Some("ativo não encontrado"));
    }

    #[tokio::test]
    async fn remover_ativo_existente_e_inexistente() {
        let pool = pool_migrado().await;
        let id = criar_logic(&pool, ativo_valido()).await.unwrap().posicoes[0].id.clone();

        let removido = remover_logic(&pool, &id).await.unwrap();
        assert!(removido.ok);
        assert!(removido.posicoes.is_empty());

        let de_novo = remover_logic(&pool, &id).await.unwrap();
        assert!(!de_novo.ok);
        assert_eq!(de_novo.erro.as_deref(), Some("ativo não encontrado"));
    }

    #[tokio::test]
    async fn criar_recusa_moeda_que_nao_combina_com_o_tipo() {
        let pool = pool_migrado().await;
        let combinacoes_invalidas = [
            ("acao", "USD"),
            ("fii", "USD"),
            ("tesouro_direto", "USD"),
            ("acao_us", "BRL"),
            ("etf_us", "BRL"),
            ("cripto", "BRL"),
        ];
        for (tipo, moeda) in combinacoes_invalidas {
            let r = criar_logic(&pool, NovoPortfolioAtivo { tipo: tipo.into(), moeda: moeda.into(), ..ativo_valido() })
                .await
                .unwrap();
            assert!(
                !r.ok && r.erro.as_deref() == Some("moeda não combina com o tipo"),
                "moeda não combina com o tipo: esperado erro para {} + {}",
                tipo,
                moeda
            );
        }
    }

    #[tokio::test]
    async fn criar_aceita_ticker_de_exatos_100_caracteres() {
        let pool = pool_migrado().await;
        let ticker_100 = "A".repeat(100);
        let r = criar_logic(&pool, NovoPortfolioAtivo { ticker: ticker_100.clone(), ..ativo_valido() }).await.unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].ticker, ticker_100);
    }

    #[tokio::test]
    async fn criar_normaliza_ticker_com_acento() {
        let pool = pool_migrado().await;
        let r = criar_logic(&pool, NovoPortfolioAtivo { ticker: "ação3".into(), ..ativo_valido() }).await.unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].ticker, "AÇÃO3");
    }

    #[tokio::test]
    async fn criar_ticker_global_so_com_espacos_vira_null() {
        let pool = pool_migrado().await;
        let r = criar_logic(&pool, NovoPortfolioAtivo { ticker_global: Some("   ".into()), ..ativo_valido() })
            .await
            .unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].ticker_global, None);
        let id = &r.posicoes[0].id;
        let tg: Option<String> = sqlx::query_scalar("SELECT ticker_global FROM portfolio_ativos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tg, None);
    }

    #[tokio::test]
    async fn criar_aceita_preco_medio_zero() {
        let pool = pool_migrado().await;
        let r = criar_logic(&pool, NovoPortfolioAtivo { preco_medio_centavos: 0, ..ativo_valido() }).await.unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].preco_medio_centavos, 0);
    }

    #[tokio::test]
    async fn criar_aceita_um_micro() {
        let pool = pool_migrado().await;
        let r = criar_logic(&pool, NovoPortfolioAtivo { quantidade_micros: 1, ..ativo_valido() }).await.unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].quantidade_micros, 1);
    }

    #[tokio::test]
    async fn criar_dois_lotes_do_mesmo_ticker_ficam_como_duas_posicoes_na_ordem() {
        let pool = pool_migrado().await;
        let r1 = criar_logic(
            &pool,
            NovoPortfolioAtivo { quantidade_micros: 10 * MICRO, preco_medio_centavos: 2500, ..ativo_valido() },
        )
        .await
        .unwrap();
        assert!(r1.ok);
        let r2 = criar_logic(
            &pool,
            NovoPortfolioAtivo { quantidade_micros: 20 * MICRO, preco_medio_centavos: 3000, ..ativo_valido() },
        )
        .await
        .unwrap();
        assert!(r2.ok);
        assert_eq!(r2.posicoes.len(), 2);
        assert_eq!(r2.posicoes[0].quantidade_micros, 10 * MICRO);
        assert_eq!(r2.posicoes[1].quantidade_micros, 20 * MICRO);
        assert_eq!(r2.posicoes[0].ticker, "PETR4");
        assert_eq!(r2.posicoes[1].ticker, "PETR4");
    }

    #[tokio::test]
    async fn atualizar_com_patch_vazio_nao_muda_quantidade_nem_preco() {
        let pool = pool_migrado().await;
        let id = criar_logic(&pool, ativo_valido()).await.unwrap().posicoes[0].id.clone();
        let r =
            atualizar_logic(&pool, &id, PortfolioAtivoPatch { quantidade_micros: None, preco_medio_centavos: None })
                .await
                .unwrap();
        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.posicoes[0].quantidade_micros, 100 * MICRO);
        assert_eq!(r.posicoes[0].preco_medio_centavos, 3000);
    }

    #[tokio::test]
    async fn remover_deixa_linha_delete_no_log() {
        let pool = pool_migrado().await;
        let id = criar_logic(&pool, ativo_valido()).await.unwrap().posicoes[0].id.clone();
        let r = remover_logic(&pool, &id).await.unwrap();
        assert!(r.ok);

        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_ativos_log WHERE ativo_id = ? AND operacao = 'delete'")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn payload_corrompido_do_ipc_devolve_erro_em_novo_ativo() {
        assert!(serde_json::from_str::<NovoPortfolioAtivo>(r#"{"ticker":"PETR4"}"#).is_err());
        assert!(serde_json::from_str::<NovoPortfolioAtivo>(
            r#"{"tipo":"acao","quantidadeMicros":1000000,"precoMedioCentavos":1000,"moeda":"BRL"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<NovoPortfolioAtivo>(
            r#"{"tipo":"acao","ticker":"PETR4","quantidadeMicros":"10","precoMedioCentavos":1000,"moeda":"BRL"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<NovoPortfolioAtivo>(
            r#"{"tipo":"acao","ticker":"PETR4","quantidadeMicros":1.5,"precoMedioCentavos":1000,"moeda":"BRL"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<NovoPortfolioAtivo>(
            r#"{"tipo":"acao","ticker":"PETR4","quantidadeMicros":9223372036854775808,"precoMedioCentavos":1000,"moeda":"BRL"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<NovoPortfolioAtivo>(
            r#"{"tipo":"acao","ticker":"PETR4","quantidade_micros":1000000,"precoMedioCentavos":1000,"moeda":"BRL"}"#
        )
        .is_err());
    }

    #[test]
    fn payload_corrompido_do_ipc_devolve_erro_em_patch_ativo() {
        assert!(serde_json::from_str::<PortfolioAtivoPatch>(r#"{"quantidadeMicros":"10"}"#).is_err());
        assert!(serde_json::from_str::<PortfolioAtivoPatch>(r#"{"quantidadeMicros":1.5}"#).is_err());
        assert!(serde_json::from_str::<PortfolioAtivoPatch>(r#"{"quantidadeMicros":9223372036854775808}"#).is_err());
    }

    #[tokio::test]
    async fn restaurar_devolve_o_ativo_com_os_mesmos_valores() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        assert!(criado.ok);
        let id = criado.posicoes[0].id.clone();
        let criado_em_original: String = sqlx::query_scalar("SELECT criado_em FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();

        let removido = remover_logic(&pool, &id).await.unwrap();
        assert!(removido.ok);
        assert!(removido.posicoes.is_empty());

        let restaurado = restaurar_logic(&pool, &id).await.unwrap();
        assert!(restaurado.ok, "{:?}", restaurado.erro);
        assert_eq!(restaurado.posicoes.len(), 1);
        let pos = &restaurado.posicoes[0];
        assert_eq!(pos.id, id);
        assert_eq!(pos.ticker, "PETR4");
        assert_eq!(pos.tipo, "acao");
        assert_eq!(pos.moeda, "BRL");
        assert_eq!(pos.quantidade_micros, 100 * MICRO);
        assert_eq!(pos.preco_medio_centavos, 3000);

        let criado_em_restaurado: String = sqlx::query_scalar("SELECT criado_em FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(criado_em_restaurado, criado_em_original);
    }

    #[tokio::test]
    async fn restaurar_recusa_ativo_que_nao_foi_removido() {
        let pool = pool_migrado().await;
        let r1 = restaurar_logic(&pool, "id-que-nunca-existiu").await.unwrap();
        assert!(!r1.ok);
        assert_eq!(r1.erro.as_deref(), Some("o ativo não está removido"));

        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = &criado.posicoes[0].id;
        let r2 = restaurar_logic(&pool, id).await.unwrap();
        assert!(!r2.ok);
        assert_eq!(r2.erro.as_deref(), Some("o ativo não está removido"));
    }

    #[tokio::test]
    async fn restaurar_devolve_lote_quando_outro_lote_do_mesmo_ticker_ja_existia() {
        let pool = pool_migrado().await;
        let criado_a = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id_a = criado_a.posicoes[0].id.clone();

        let removido = remover_logic(&pool, &id_a).await.unwrap();
        assert!(removido.ok);

        let criado_b = criar_logic(&pool, ativo_valido()).await.unwrap();
        assert!(criado_b.ok);
        assert_eq!(criado_b.posicoes.len(), 1);

        // B-CAR-4 (14/11/2026): a carteira aceita dois lotes do mesmo ticker, e o Desfazer da
        // remoção de um deles era recusado só porque o outro existia.
        let r = restaurar_logic(&pool, &id_a).await.unwrap();
        assert!(r.ok, "restaurar deve devolver o lote removido: {:?}", r.erro);
        let mut ids: Vec<&str> = r.posicoes.iter().map(|p| p.id.as_str()).collect();
        ids.sort_unstable();
        let mut esperados = vec![id_a.as_str(), criado_b.posicoes[0].id.as_str()];
        esperados.sort_unstable();
        assert_eq!(ids, esperados);

        let de_novo = restaurar_logic(&pool, &id_a).await.unwrap();
        assert_eq!(de_novo.erro.as_deref(), Some("o ativo não está removido"), "o mesmo lote não volta duas vezes");
    }

    #[tokio::test]
    async fn restaurar_recusa_quando_o_ticker_voltou_ligado_a_b3() {
        let pool = pool_migrado().await;
        let criado_a = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id_a = criado_a.posicoes[0].id.clone();
        assert!(remover_logic(&pool, &id_a).await.unwrap().ok);

        let criado_b = criar_logic(&pool, ativo_valido()).await.unwrap();
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('chave-b3', ?)")
            .bind(&criado_b.posicoes[0].id)
            .execute(&pool)
            .await
            .unwrap();

        let r = restaurar_logic(&pool, &id_a).await.unwrap();
        assert!(!r.ok);
        assert_eq!(r.erro.as_deref(), Some("já existe um ativo com esse ticker"));
        assert_eq!(r.posicoes.len(), 1);
    }

    #[tokio::test]
    async fn remover_restaurar_remover_de_novo_usa_a_ultima_remocao() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        remover_logic(&pool, &id).await.unwrap();
        let r1 = restaurar_logic(&pool, &id).await.unwrap();
        assert!(r1.ok);

        let r2 = atualizar_logic(
            &pool,
            &id,
            PortfolioAtivoPatch { quantidade_micros: Some(250 * MICRO), preco_medio_centavos: Some(3500) },
        )
        .await
        .unwrap();
        assert!(r2.ok);

        remover_logic(&pool, &id).await.unwrap();
        let r3 = restaurar_logic(&pool, &id).await.unwrap();
        assert!(r3.ok);
        assert_eq!(r3.posicoes.len(), 1);
        assert_eq!(r3.posicoes[0].quantidade_micros, 250 * MICRO);
        assert_eq!(r3.posicoes[0].preco_medio_centavos, 3500);
    }

    #[tokio::test]
    async fn restaurar_deixa_insert_no_log_e_nao_apaga_o_delete() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        remover_logic(&pool, &id).await.unwrap();
        let r = restaurar_logic(&pool, &id).await.unwrap();
        assert!(r.ok);

        let operacoes: Vec<String> =
            sqlx::query_scalar("SELECT operacao FROM portfolio_ativos_log WHERE ativo_id = ? ORDER BY id ASC")
                .bind(&id)
                .fetch_all(&pool)
                .await
                .unwrap();

        assert_eq!(operacoes, vec!["insert", "delete", "insert"]);
    }

    #[tokio::test]
    async fn caracterizacao_o_que_o_delete_leva_junto() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        // 1. Linha em painel_posicoes
        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'reserva')")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();

        // 2. Vínculo da B3
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('PETR4', ?)")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();

        // Remove o ativo
        let r = remover_logic(&pool, &id).await.unwrap();
        assert!(r.ok);

        // O que sobra em painel_posicoes?
        let painel_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM painel_posicoes WHERE origem = 'ativo' AND chave = ?")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(painel_count, 0, "painel_posicoes foi limpo pelo gatilho");

        let painel_log: (String, Option<String>) = sqlx::query_as(
            "SELECT operacao, destino FROM painel_posicoes_log WHERE origem = 'ativo' AND chave = ? ORDER BY id DESC LIMIT 1",
        )
        .bind(&id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(painel_log.0, "delete");
        assert_eq!(painel_log.1.as_deref(), Some("reserva"));

        // O que sobra em portfolio_vinculos?
        let vinculo_ativo_id: Option<Option<String>> =
            sqlx::query_scalar("SELECT ativo_id FROM portfolio_vinculos WHERE ativo_chave = 'PETR4'")
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(vinculo_ativo_id, Some(Some(id.clone())), "portfolio_vinculos permanece com a linha");
    }

    #[tokio::test]
    async fn restaurar_devolve_destino_e_percentual_cdi_do_painel() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'reserva')")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();

        remover_logic(&pool, &id).await.unwrap();

        let r = restaurar_logic(&pool, &id).await.unwrap();
        assert!(r.ok);

        let pos: (Option<String>, Option<i64>) = sqlx::query_as(
            "SELECT destino, percentual_cdi_bp FROM painel_posicoes WHERE origem = 'ativo' AND chave = ?",
        )
        .bind(&id)
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(pos.0.as_deref(), Some("reserva"));
        assert_eq!(pos.1, None);
    }

    #[tokio::test]
    async fn restaurar_recusa_ativo_vinculado_a_b3() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('PETR4', ?)")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();

        remover_logic(&pool, &id).await.unwrap();

        let r = restaurar_logic(&pool, &id).await.unwrap();
        assert!(!r.ok);
        assert_eq!(r.erro.as_deref(), Some("o ativo está vinculado à B3"));

        let ativo_no_banco: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert_eq!(ativo_no_banco, None, "nada deve ser reinserido");
    }

    #[tokio::test]
    async fn restaurar_recusa_ativo_zerado_por_venda() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        let r_venda = super::super::vendas::vender_logic(
            &pool,
            &id,
            super::super::vendas::VendaAtivo {
                quantidade_micros: 100 * MICRO,
                preco_venda_centavos: 3500,
                vendido_em: None,
            },
        )
        .await
        .unwrap();
        assert!(r_venda.ok);
        assert!(r_venda.venda.as_ref().is_some_and(|v| v.zerou_posicao));

        let r = restaurar_logic(&pool, &id).await.unwrap();
        assert!(!r.ok);
        assert_eq!(r.erro.as_deref(), Some("a posição foi zerada por uma venda; desfaça a venda"));

        let ativo_no_banco: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert_eq!(ativo_no_banco, None, "nenhum ativo deve ser reinserido");
    }

    #[tokio::test]
    async fn restaurar_aceita_ativo_cuja_venda_zerada_foi_desfeita() {
        let pool = pool_migrado().await;
        let criado = criar_logic(&pool, ativo_valido()).await.unwrap();
        let id = criado.posicoes[0].id.clone();

        let r_venda = super::super::vendas::vender_logic(
            &pool,
            &id,
            super::super::vendas::VendaAtivo {
                quantidade_micros: 100 * MICRO,
                preco_venda_centavos: 3500,
                vendido_em: None,
            },
        )
        .await
        .unwrap();
        assert!(r_venda.ok);
        let venda_id = r_venda.venda.unwrap().id;

        let r_desfazer = super::super::vendas::desfazer_venda_logic(&pool, venda_id).await.unwrap();
        assert!(r_desfazer.ok, "{:?}", r_desfazer.erro);

        remover_logic(&pool, &id).await.unwrap();

        let r = restaurar_logic(&pool, &id).await.unwrap();
        assert!(r.ok, "{:?}", r.erro);

        let ativo_no_banco: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_ativos WHERE id = ?")
            .bind(&id)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert_eq!(ativo_no_banco, Some(1), "ativo deve ser reinserido");
    }

    #[tokio::test]
    async fn restaurar_devolve_o_ticker_global() {
        let pool = pool_migrado().await;
        let mut ativo = ativo_valido();
        ativo.ticker_global = Some("PETR4.SA".to_string());
        let criado = criar_logic(&pool, ativo).await.unwrap();
        let id = criado.posicoes[0].id.clone();
        assert_eq!(criado.posicoes[0].ticker_global.as_deref(), Some("PETR4.SA"));

        remover_logic(&pool, &id).await.unwrap();

        let r = restaurar_logic(&pool, &id).await.unwrap();
        assert!(r.ok);
        let pos = r.posicoes.iter().find(|p| p.id == id).expect("ativo restaurado");
        assert_eq!(pos.ticker_global.as_deref(), Some("PETR4.SA"));
    }

    #[tokio::test]
    async fn listar_desempata_mesmo_criado_em_por_ordem_de_insercao() {
        let pool = pool_migrado().await;
        let criado_em = "2026-11-25T12:00:00.000Z";
        for (id, ticker) in
            [("zzzzzzzz-0000-0000-0000-000000000001", "PETR4"), ("aaaaaaaa-0000-0000-0000-000000000002", "VALE3")]
        {
            sqlx::query(
                "INSERT INTO portfolio_ativos \
                 (id, tipo, ticker, ticker_global, quantidade_micros, preco_medio_centavos, moeda, criado_em, atualizado_em) \
                 VALUES (?, 'acao', ?, NULL, ?, 3000, 'BRL', ?, ?)",
            )
            .bind(id)
            .bind(ticker)
            .bind(100 * MICRO)
            .bind(criado_em)
            .bind(criado_em)
            .execute(&pool)
            .await
            .unwrap();
        }

        let posicoes = listar_logic(&pool).await.unwrap();
        let tickers: Vec<&str> = posicoes.iter().map(|p| p.ticker.as_str()).collect();
        assert_eq!(tickers, vec!["PETR4", "VALE3"]);
    }
}
