//! Carteira de investimentos. Estado operacional (`portfolio_ativos`,
//! `portfolio_cotacao_atual`, `portfolio_metas`) separado do histórico
//! append-only (`portfolio_cotacoes`, `taxas_cambio`), que só a evolução
//! patrimonial lê. Todo número é inteiro: centavos, micro-unidades de
//! quantidade/câmbio e pontos-base de percentual.

pub mod agenda_cotacoes;
pub mod aportes;
pub mod ativos;
pub mod busca;
pub mod cotacoes;
pub(crate) mod decimal;
pub mod evolucao;
pub mod liquido;
pub mod lotes;
pub mod metas;
pub mod projecao;
pub mod vendas;

use serde::Serialize;
use sqlx::{SqliteConnection, SqlitePool};
use std::sync::Arc;
use tauri::State;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::db::Db;

const MICRO: i64 = 1_000_000;

/// `base_centavos * fator_micros / 1_000_000`, em `i128` pra não estourar
/// o `i64` antes de dividir — mesmo tipo de operação de ponto fixo usado
/// tanto pra aplicar quantidade (micro-unidades) quanto câmbio (também em
/// micros), nunca float.
fn aplicar_micros(base_centavos: i64, fator_micros: i64) -> i64 {
    ((base_centavos as i128 * fator_micros as i128) / MICRO as i128).clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

#[derive(sqlx::FromRow)]
struct PosicaoRow {
    id: String,
    tipo: String,
    ticker: String,
    ticker_global: Option<String>,
    quantidade_micros: i64,
    preco_medio_centavos: i64,
    moeda: String,
    preco_centavos: Option<i64>,
    data_hora_consulta: Option<String>,
    fonte_nome: Option<String>,
    fonte_url: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PosicaoComCotacao {
    pub id: String,
    pub tipo: String,
    pub ticker: String,
    pub ticker_global: Option<String>,
    pub quantidade_micros: i64,
    pub preco_medio_centavos: i64,
    pub moeda: String,
    /// Preço na moeda original do ativo (USD pra Ação US/ETF US/cripto).
    pub preco_atual_centavos: Option<i64>,
    /// `preço × quantidade`, na moeda original.
    pub valor_atual_centavos: Option<i64>,
    /// Convertido a BRL. `None` sem cotação, ou em ativo USD enquanto não
    /// há PTAX registrada — dólar nunca é somado como real.
    pub valor_atual_centavos_brl: Option<i64>,
    pub lucro_prejuizo_centavos_brl: Option<i64>,
    pub cotacao_obtida_em: Option<String>,
    pub cotacao_fonte_nome: Option<String>,
    pub cotacao_fonte_url: Option<String>,
    pub controlado_b3: bool,
    pub valor_liquido_centavos: Option<i64>,
    /// IR + IOF estimados.
    pub ir_estimado_centavos: Option<i64>,
    pub custodia_estimada_centavos: Option<i64>,
    pub lotes_liquido: Option<Vec<liquido::LoteLiquido>>,
}

/// Compartilhada com o guardião de `EXPLAIN` em `db::tests`.
pub(crate) const SQL_TAXA_MAIS_RECENTE: &str = "SELECT taxa_micros FROM taxas_cambio \
     WHERE moeda_origem = ? AND moeda_destino = ? ORDER BY data_hora DESC LIMIT 1";

async fn taxa_mais_recente(conn: &mut SqliteConnection, origem: &str, destino: &str) -> Result<Option<i64>, String> {
    sqlx::query_scalar(SQL_TAXA_MAIS_RECENTE)
        .bind(origem)
        .bind(destino)
        .fetch_optional(&mut *conn)
        .await
        .map_err(|e| e.to_string())
}

fn calcular_posicao(linha: PosicaoRow, taxa_usd_brl: Option<i64>) -> PosicaoComCotacao {
    let em_dolar = linha.moeda == "USD";
    let para_brl =
        |valor: i64| if em_dolar { taxa_usd_brl.map(|taxa| aplicar_micros(valor, taxa)) } else { Some(valor) };

    let valor_atual = linha.preco_centavos.map(|preco| aplicar_micros(preco, linha.quantidade_micros));
    let valor_atual_brl = valor_atual.and_then(para_brl);
    let custo_brl = para_brl(aplicar_micros(linha.preco_medio_centavos, linha.quantidade_micros));

    PosicaoComCotacao {
        id: linha.id,
        tipo: linha.tipo,
        ticker: linha.ticker,
        ticker_global: linha.ticker_global,
        quantidade_micros: linha.quantidade_micros,
        preco_medio_centavos: linha.preco_medio_centavos,
        moeda: linha.moeda,
        preco_atual_centavos: linha.preco_centavos,
        valor_atual_centavos: valor_atual,
        valor_atual_centavos_brl: valor_atual_brl,
        lucro_prejuizo_centavos_brl: valor_atual_brl.zip(custo_brl).map(|(valor, custo)| valor - custo),
        cotacao_obtida_em: linha.data_hora_consulta,
        cotacao_fonte_nome: linha.fonte_nome,
        cotacao_fonte_url: linha.fonte_url,
        controlado_b3: false,
        valor_liquido_centavos: None,
        ir_estimado_centavos: None,
        custodia_estimada_centavos: None,
        lotes_liquido: None,
    }
}

/// Posições com o preço atual numa consulta só (`JOIN` na tabela
/// operacional, sem varrer o log). O `JOIN` exige a mesma moeda: dois ativos
/// com o mesmo código em moedas diferentes nunca trocam de preço.
/// `pub(crate)`: reaproveitada pelo ticker e pela sugestão de aportes, sem
/// duplicar a conversão USD->BRL.
pub(crate) async fn listar_logic(pool: &SqlitePool) -> Result<Vec<PosicaoComCotacao>, String> {
    // Posições e PTAX lidas no mesmo instante do banco.
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let posicoes = listar_logic_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(posicoes)
}

/// Versão leve de [`listar_logic_em`] sem `complementar_b3`: usada por
/// [`metas::calcular_sugestao_em`], que só lê `tipo` e `valor_atual_centavos_brl`.
pub(crate) async fn listar_logic_sem_b3_em(conn: &mut SqliteConnection) -> Result<Vec<PosicaoComCotacao>, String> {
    let linhas: Vec<PosicaoRow> = sqlx::query_as(
        "SELECT a.id, a.tipo, a.ticker, a.ticker_global, a.quantidade_micros, a.preco_medio_centavos, a.moeda, \
                c.preco_centavos, c.data_hora_consulta, c.fonte_nome, c.fonte_url \
         FROM portfolio_ativos a \
         LEFT JOIN portfolio_cotacao_atual c ON c.ticker = a.ticker AND c.moeda = a.moeda \
         ORDER BY a.criado_em, a.rowid, a.id",
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;

    let taxa_usd_brl = taxa_mais_recente(conn, "USD", "BRL").await?;
    Ok(linhas.into_iter().map(|linha| calcular_posicao(linha, taxa_usd_brl)).collect())
}

/// [`listar_logic`] numa conexão/transação já aberta: quem grava relê aqui,
/// antes do `commit`, e devolve exatamente o estado gravado.
pub(crate) async fn listar_logic_em(conn: &mut SqliteConnection) -> Result<Vec<PosicaoComCotacao>, String> {
    let mut posicoes = listar_logic_sem_b3_em(conn).await?;
    complementar_b3(conn, &mut posicoes, chrono::Local::now().date_naive()).await?;
    Ok(posicoes)
}

/// Ativo ligado à B3 ganha o selo e o líquido. Tesouro: lote a lote pelo
/// preço atual; renda variável: líquido = bruto (IR só na venda).
pub(crate) async fn complementar_b3(
    conn: &mut SqliteConnection,
    posicoes: &mut [PosicaoComCotacao],
    hoje: chrono::NaiveDate,
) -> Result<(), String> {
    let vinculos: Vec<(String, String)> =
        sqlx::query_as("SELECT ativo_id, ativo_chave FROM portfolio_vinculos WHERE ativo_id IS NOT NULL")
            .fetch_all(&mut *conn)
            .await
            .map_err(|e| e.to_string())?;
    if vinculos.is_empty() {
        return Ok(());
    }
    let por_ativo: std::collections::HashMap<&str, &str> =
        vinculos.iter().map(|(a, c)| (a.as_str(), c.as_str())).collect();
    // Só Tesouro Direto com preço atual usa os movimentos do livro para o líquido lote a lote.
    let mut chaves_tesouro: Vec<String> = posicoes
        .iter()
        .filter(|p| p.tipo == "tesouro_direto" && p.preco_atual_centavos.is_some())
        .filter_map(|p| por_ativo.get(p.id.as_str()).map(|c| (*c).to_string()))
        .collect();
    chaves_tesouro.sort();
    chaves_tesouro.dedup();
    let livro = if chaves_tesouro.is_empty() {
        std::collections::BTreeMap::new()
    } else {
        crate::importacao_b3::livro::movimentos_por_chave(conn, Some(chaves_tesouro.as_slice())).await?
    };

    for p in posicoes.iter_mut() {
        let Some(chave) = por_ativo.get(p.id.as_str()) else { continue };
        p.controlado_b3 = true;
        if p.tipo == "tesouro_direto" {
            let (Some(preco), Some(movs)) = (p.preco_atual_centavos, livro.get(*chave)) else { continue };
            let posicao = lotes::calcular(movs);
            if posicao.estado != lotes::EstadoPosicao::Completo {
                continue;
            }
            let l = liquido::calcular(&posicao.lotes, preco, hoje);
            p.valor_liquido_centavos = Some(l.liquido_centavos);
            p.ir_estimado_centavos = Some(l.ir_centavos + l.iof_centavos);
            p.custodia_estimada_centavos = Some(l.custodia_centavos);
            p.lotes_liquido = Some(l.lotes);
        } else if let Some(valor) = p.valor_atual_centavos_brl {
            p.valor_liquido_centavos = Some(valor);
            p.ir_estimado_centavos = Some(0);
            p.custodia_estimada_centavos = Some(0);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn portfolio_listar(db: State<'_, Db>) -> Result<Vec<PosicaoComCotacao>, String> {
    listar_logic(&db.0).await
}

/// Instante no mesmo formato do `strftime('%Y-%m-%dT%H:%M:%fZ')` das
/// migrations, pra log e tabela atual guardarem o mesmo texto.
fn agora_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

struct NovaCotacao<'a> {
    ticker: &'a str,
    preco_centavos: i64,
    moeda: &'a str,
    fonte_nome: &'a str,
    fonte_url: &'a str,
}

/// Grava no log (histórico) e atualiza o preço atual (operacional), na
/// transação de quem chama. O `WHERE` do upsert impede que uma leitura mais
/// velha sobrescreva uma mais nova.
async fn registrar_cotacao_em(
    conn: &mut SqliteConnection,
    cotacao: &NovaCotacao<'_>,
    quando: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO portfolio_cotacoes (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(cotacao.ticker)
    .bind(cotacao.preco_centavos)
    .bind(cotacao.moeda)
    .bind(quando)
    .bind(cotacao.fonte_nome)
    .bind(cotacao.fonte_url)
    .execute(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
         VALUES (?, ?, ?, ?, ?, ?) \
         ON CONFLICT(ticker, moeda) DO UPDATE SET preco_centavos = excluded.preco_centavos, moeda = excluded.moeda, \
           data_hora_consulta = excluded.data_hora_consulta, fonte_nome = excluded.fonte_nome, \
           fonte_url = excluded.fonte_url \
         WHERE excluded.data_hora_consulta >= portfolio_cotacao_atual.data_hora_consulta",
    )
    .bind(cotacao.ticker)
    .bind(cotacao.preco_centavos)
    .bind(cotacao.moeda)
    .bind(quando)
    .bind(cotacao.fonte_nome)
    .bind(cotacao.fonte_url)
    .execute(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn registrar_taxa(
    conn: &mut SqliteConnection,
    origem: &str,
    destino: &str,
    taxa: &cotacoes::TaxaBruta,
    quando: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO taxas_cambio (moeda_origem, moeda_destino, taxa_micros, data_hora, fonte_nome, fonte_url) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(origem)
    .bind(destino)
    .bind(taxa.taxa_micros)
    .bind(quando)
    .bind(&taxa.fonte_nome)
    .bind(&taxa.fonte_url)
    .execute(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FalhaCotacao {
    pub ticker: String,
    pub erro: String,
}

/// `posicoes` já com os preços novos: a tela grava no cache sem reler.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AtualizarCotacoesResultado {
    pub atualizados: i64,
    pub falhas: Vec<FalhaCotacao>,
    pub posicoes: Vec<PosicaoComCotacao>,
}

#[derive(Clone, sqlx::FromRow)]
struct AtivoParaCotar {
    tipo: String,
    ticker: String,
    moeda: String,
}

/// Símbolo do Yahoo para o ativo; `None` para Tesouro (vem do CSV).
fn simbolo_yahoo(ativo: &AtivoParaCotar) -> Result<Option<String>, String> {
    match ativo.tipo.as_str() {
        "acao" | "fii" | "bdr" | "etf_global" => Ok(Some(format!("{}.SA", ativo.ticker))),
        "acao_us" | "etf_us" | "cripto" => Ok(Some(ativo.ticker.clone())),
        "tesouro_direto" => Ok(None),
        outro => Err(format!("tipo de ativo desconhecido: {outro}")),
    }
}

/// Máximo de consultas simultâneas ao Yahoo Finance: paralelo o bastante pra
/// carteira com dezenas de ativos não esperar N × RTT em fila, contido o
/// bastante pra não levar HTTP 429 (limite de taxa) do Yahoo.
const CONSULTAS_SIMULTANEAS: usize = 4;

/// Cotações de todos os títulos do Tesouro da carteira: o CSV (14 MB) é obtido
/// UMA vez e varrido UMA vez, na vaga — nunca na runtime, nunca por título.
async fn cotar_tesouro(
    http: &cotacoes::HttpState,
    tickers: Vec<String>,
) -> Vec<Result<cotacoes::CotacaoBruta, String>> {
    let bytes = match cotacoes::buscar_csv_tesouro(http.client(), &http.cache_dir).await {
        Ok(bytes) => bytes,
        Err(e) => return tickers.iter().map(|_| Err(e.clone())).collect(),
    };
    let quantos = tickers.len();
    crate::concorrencia::bloqueante_com_vaga(move || {
        let refs: Vec<&str> = tickers.iter().map(String::as_str).collect();
        cotacoes::cotar_titulos_tesouro(&bytes, &refs)
    })
    .await
    .unwrap_or_else(|e| (0..quantos).map(|_| Err(e.clone())).collect())
}

/// Cotação de cada ativo, devolvida na MESMA ordem de `ativos`. Yahoo em
/// paralelo (limitado por `CONSULTAS_SIMULTANEAS`); o Tesouro numa varredura
/// só do CSV para todos os títulos ([`cotar_tesouro`]).
async fn buscar_cotacoes(
    http: &cotacoes::HttpState,
    ativos: &[AtivoParaCotar],
) -> Vec<Result<cotacoes::CotacaoBruta, String>> {
    let mut resultados: Vec<Option<Result<cotacoes::CotacaoBruta, String>>> = (0..ativos.len()).map(|_| None).collect();
    let limite = Arc::new(Semaphore::new(CONSULTAS_SIMULTANEAS));
    let mut consultas = JoinSet::new();
    let mut tesouro: Vec<(usize, String)> = Vec::new();

    for (indice, ativo) in ativos.iter().enumerate() {
        let simbolo = match simbolo_yahoo(ativo) {
            Ok(Some(simbolo)) => simbolo,
            Ok(None) => {
                tesouro.push((indice, ativo.ticker.clone()));
                continue;
            }
            Err(e) => {
                resultados[indice] = Some(Err(e));
                continue;
            }
        };

        let client = http.client().clone();
        let limite = Arc::clone(&limite);
        consultas.spawn(async move {
            // Permissão presa até o fim da consulta. O semáforo nunca é
            // fechado, então `acquire_owned` não falha na prática.
            let _vaga = limite.acquire_owned().await;
            (indice, cotacoes::buscar_yahoo(&client, &simbolo).await)
        });
    }

    // O Tesouro corre enquanto o Yahoo responde (o CSV não depende dele).
    let (indices_tesouro, tickers_tesouro): (Vec<usize>, Vec<String>) = tesouro.into_iter().unzip();
    if !tickers_tesouro.is_empty() {
        for (indice, resultado) in indices_tesouro.into_iter().zip(cotar_tesouro(http, tickers_tesouro).await) {
            resultados[indice] = Some(resultado);
        }
    }

    while let Some(concluida) = consultas.join_next().await {
        match concluida {
            Ok((indice, resultado)) => resultados[indice] = Some(resultado),
            Err(e) => tracing::warn!("consulta de cotação interrompida: {e}"),
        }
    }

    resultados.into_iter().map(|r| r.unwrap_or_else(|| Err("consulta de cotação interrompida".to_string()))).collect()
}

/// Grava o lote inteiro (cotações e PTAX) numa transação só e relê a carteira
/// antes do `commit`: ou a atualização entra toda, ou nada muda.
async fn gravar_lote_de_cotacoes(
    pool: &SqlitePool,
    cotacoes: &[NovaCotacao<'_>],
    taxa_usd_brl: Option<&cotacoes::TaxaBruta>,
    quando: &str,
) -> Result<Vec<PosicaoComCotacao>, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for cotacao in cotacoes {
        registrar_cotacao_em(&mut tx, cotacao, quando).await?;
    }
    if let Some(taxa) = taxa_usd_brl {
        registrar_taxa(&mut tx, "USD", "BRL", taxa, quando).await?;
    }
    let posicoes = listar_logic_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(posicoes)
}

/// Uma falha de ticker nunca aborta as outras — mesma resiliência de
/// `extracao::pdf_extract_values`. PTAX é buscada no máximo uma vez por
/// chamada, não por ativo. Cotação numa moeda diferente da do ativo vira
/// falha: gravá-la faria a conversão para real sair errada. Toda a rede
/// termina ANTES da gravação: a transação nunca fica aberta esperando HTTP.
pub(crate) const TIPOS_RENDA_VARIAVEL: [&str; 7] = ["acao", "fii", "bdr", "etf_global", "acao_us", "etf_us", "cripto"];

pub(crate) async fn atualizar_cotacoes_logic(
    pool: &SqlitePool,
    http: &cotacoes::HttpState,
    tipos: Option<&[&str]>,
) -> Result<AtualizarCotacoesResultado, String> {
    atualizar_cotacoes_com(
        pool,
        tipos,
        |ativos| async move { buscar_cotacoes(http, &ativos).await },
        || cotacoes::buscar_ptax(http.client()),
    )
    .await
}

async fn atualizar_cotacoes_com<FutCotacoes, FutPtax>(
    pool: &SqlitePool,
    tipos: Option<&[&str]>,
    buscar_lote: impl FnOnce(Vec<AtivoParaCotar>) -> FutCotacoes,
    buscar_ptax: impl FnOnce() -> FutPtax,
) -> Result<AtualizarCotacoesResultado, String>
where
    FutCotacoes: std::future::Future<Output = Vec<Result<cotacoes::CotacaoBruta, String>>>,
    FutPtax: std::future::Future<Output = Result<cotacoes::TaxaBruta, String>>,
{
    let ativos: Vec<AtivoParaCotar> = sqlx::query_as("SELECT DISTINCT tipo, ticker, moeda FROM portfolio_ativos")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut ativos = ativos;
    if let Some(tipos) = tipos {
        ativos.retain(|a| tipos.contains(&a.tipo.as_str()));
    }

    let resultados = buscar_lote(ativos.clone()).await;
    let quando = agora_utc();

    let mut aceitas: Vec<(&AtivoParaCotar, cotacoes::CotacaoBruta)> = Vec::new();
    let mut falhas = Vec::new();
    for (ativo, resultado) in ativos.iter().zip(resultados) {
        let cotacao = resultado.and_then(|c| {
            if c.moeda == ativo.moeda {
                Ok(c)
            } else {
                Err(format!("cotação veio em {}, mas o ativo está em {}", c.moeda, ativo.moeda))
            }
        });
        match cotacao {
            Ok(c) => aceitas.push((ativo, c)),
            Err(erro) => falhas.push(FalhaCotacao { ticker: ativo.ticker.clone(), erro }),
        }
    }

    let taxa = if ativos.iter().any(|ativo| ativo.moeda == "USD") {
        match buscar_ptax().await {
            Ok(taxa) => Some(taxa),
            Err(erro) => {
                falhas.push(FalhaCotacao { ticker: "USD/BRL (PTAX)".into(), erro });
                None
            }
        }
    } else {
        None
    };

    let novas: Vec<NovaCotacao<'_>> = aceitas
        .iter()
        .map(|(ativo, c)| NovaCotacao {
            ticker: &ativo.ticker,
            preco_centavos: c.preco_centavos,
            moeda: &c.moeda,
            fonte_nome: &c.fonte_nome,
            fonte_url: &c.fonte_url,
        })
        .collect();
    let posicoes = gravar_lote_de_cotacoes(pool, &novas, taxa.as_ref(), &quando).await?;
    Ok(AtualizarCotacoesResultado { atualizados: novas.len() as i64, falhas, posicoes })
}

#[tauri::command]
pub async fn portfolio_atualizar_cotacoes(
    db: State<'_, Db>,
    http: State<'_, cotacoes::HttpState>,
) -> Result<AtualizarCotacoesResultado, String> {
    atualizar_cotacoes_logic(&db.0, &http, None).await
}

/// Utilitários compartilhados pelos testes dos submódulos.
#[cfg(test)]
pub(crate) mod teste {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    pub(crate) async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    pub(crate) async fn cotar(pool: &SqlitePool, ticker: &str, preco_centavos: i64, moeda: &str, quando: &str) {
        let nova = NovaCotacao { ticker, preco_centavos, moeda, fonte_nome: "teste", fonte_url: "https://x" };
        gravar_lote_de_cotacoes(pool, &[nova], None, quando).await.expect("cotação de teste deve gravar");
    }

    pub(crate) async fn taxa(pool: &SqlitePool, taxa_micros: i64, quando: &str) {
        let taxa = cotacoes::TaxaBruta { taxa_micros, fonte_nome: "teste".into(), fonte_url: "https://x".into() };
        gravar_lote_de_cotacoes(pool, &[], Some(&taxa), quando).await.expect("taxa de teste deve gravar");
    }
}

#[cfg(test)]
mod tests {
    use super::ativos::{criar_logic, NovoPortfolioAtivo};
    use super::teste::{cotar, pool_migrado, taxa};
    use super::*;
    use std::collections::BTreeSet;

    fn ativo(tipo: &str, ticker: &str, quantidade: i64, preco_medio_centavos: i64, moeda: &str) -> NovoPortfolioAtivo {
        NovoPortfolioAtivo {
            tipo: tipo.into(),
            ticker: ticker.into(),
            ticker_global: None,
            quantidade_micros: quantidade * MICRO,
            preco_medio_centavos,
            moeda: moeda.into(),
        }
    }

    fn chaves(valor: &serde_json::Value) -> BTreeSet<String> {
        valor.as_object().expect("deve ser objeto json").keys().cloned().collect()
    }

    async fn contar(pool: &SqlitePool, atual: bool) -> i64 {
        if atual {
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_cotacao_atual").fetch_one(pool).await.unwrap()
        } else {
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_cotacoes").fetch_one(pool).await.unwrap()
        }
    }

    #[tokio::test]
    async fn lote_de_cotacoes_com_um_registro_invalido_nao_grava_nenhum() {
        let pool = pool_migrado().await;
        let lote = [
            NovaCotacao {
                ticker: "PETR4",
                preco_centavos: 3000,
                moeda: "BRL",
                fonte_nome: "t",
                fonte_url: "https://x",
            },
            NovaCotacao {
                ticker: "VALE3",
                preco_centavos: 6000,
                moeda: "EUR",
                fonte_nome: "t",
                fonte_url: "https://x",
            },
        ];

        let r = gravar_lote_de_cotacoes(&pool, &lote, None, "2026-10-01T12:00:00.000Z").await;

        assert!(r.is_err(), "moeda fora do CHECK derruba o lote");
        assert_eq!(contar(&pool, false).await, 0, "nada do lote fica no histórico");
        assert_eq!(contar(&pool, true).await, 0, "nem no preço atual");
    }

    #[tokio::test]
    async fn resposta_das_gravacoes_e_o_que_a_leitura_seguinte_ve() {
        let pool = pool_migrado().await;
        let json = |p: &[PosicaoComCotacao]| serde_json::to_value(p).unwrap();

        let criado = criar_logic(&pool, ativo("acao", "PETR4", 10, 3000, "BRL")).await.unwrap();
        assert_eq!(json(&criado.posicoes), json(&listar_logic(&pool).await.unwrap()));
        let id = criado.posicoes[0].id.clone();

        let venda = vendas::VendaAtivo { quantidade_micros: 4 * MICRO, preco_venda_centavos: 3500, vendido_em: None };
        let vendido = vendas::vender_logic(&pool, &id, venda).await.unwrap();
        assert_eq!(json(&vendido.posicoes), json(&listar_logic(&pool).await.unwrap()));

        let removido = ativos::remover_logic(&pool, &id).await.unwrap();
        assert!(removido.posicoes.is_empty());
        assert_eq!(json(&removido.posicoes), json(&listar_logic(&pool).await.unwrap()));
    }

    #[tokio::test]
    async fn contrato_json_da_posicao_tem_so_os_campos_que_a_tela_le() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 100, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3500, "BRL", "2026-09-01T10:00:00.000Z").await;

        let json = serde_json::to_value(&listar_logic(&pool).await.unwrap()[0]).unwrap();

        assert_eq!(
            chaves(&json),
            [
                "controladoB3",
                "cotacaoFonteNome",
                "cotacaoFonteUrl",
                "cotacaoObtidaEm",
                "custodiaEstimadaCentavos",
                "id",
                "irEstimadoCentavos",
                "lotesLiquido",
                "lucroPrejuizoCentavosBrl",
                "moeda",
                "precoAtualCentavos",
                "precoMedioCentavos",
                "quantidadeMicros",
                "ticker",
                "tickerGlobal",
                "tipo",
                "valorAtualCentavos",
                "valorAtualCentavosBrl",
                "valorLiquidoCentavos",
            ]
            .map(String::from)
            .into()
        );
        for campo in [
            "quantidadeMicros",
            "precoMedioCentavos",
            "precoAtualCentavos",
            "valorAtualCentavos",
            "valorAtualCentavosBrl",
            "lucroPrejuizoCentavosBrl",
        ] {
            assert!(json[campo].is_i64(), "{campo} é inteiro, nunca float");
        }
    }

    async fn ipca_vinculado_com_preco(pool: &SqlitePool) -> String {
        use crate::importacao_b3::livro::{gravar, Origem};
        use crate::importacao_b3::normalizar::{normalizar, LinhaBruta};
        let l = |data: &str, q: f64, v: f64| LinhaBruta {
            entrada_saida: "Credito".into(),
            data: data.into(),
            movimentacao: "Compra".into(),
            produto: "Tesouro IPCA+ 2050".into(),
            instituicao: "X".into(),
            quantidade: q,
            preco_unitario: "1".into(),
            valor: v,
        };
        let linhas = [
            l("13/07/2026", 0.22, 196.85),
            l("04/08/2026", 0.22, 190.46),
            l("04/09/2026", 0.22, 195.72),
            l("06/10/2026", 0.25, 277.85),
        ];
        // O helper `ativo()` deste módulo multiplica a quantidade por MICRO; aqui são 0,91.
        let novo = NovoPortfolioAtivo {
            tipo: "tesouro_direto".into(),
            ticker: "Tesouro IPCA+ 2050-08-15".into(),
            ticker_global: None,
            quantidade_micros: 910_000,
            preco_medio_centavos: 94_602,
            moeda: "BRL".into(),
        };
        let id = criar_logic(pool, novo).await.unwrap().posicoes[0].id.clone();
        gravar(pool, &normalizar(&linhas).unwrap(), Origem::Arquivo { nome: "m", sha256: "s" }).await.unwrap();
        projecao::vincular_automatico(pool).await.unwrap();
        cotar(pool, "Tesouro IPCA+ 2050-08-15", 103_181, "BRL", "2026-10-10T10:00:00.000Z").await;
        id
    }

    #[tokio::test]
    async fn posicao_vinculada_traz_liquido_e_lotes() {
        let pool = pool_migrado().await;
        ipca_vinculado_com_preco(&pool).await;
        let mut conn = pool.acquire().await.unwrap();
        let mut posicoes = listar_logic_em(&mut conn).await.unwrap();
        complementar_b3(&mut conn, &mut posicoes, chrono::NaiveDate::from_ymd_opt(2026, 10, 10).unwrap())
            .await
            .unwrap();
        let p = &posicoes[0];
        assert!(p.controlado_b3);
        assert!((p.valor_liquido_centavos.unwrap() - 91_673).abs() <= 50);
        assert_eq!(p.lotes_liquido.as_ref().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn posicao_manual_fica_sem_liquido() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 10, 3000, "BRL")).await.unwrap();
        let p = &listar_logic(&pool).await.unwrap()[0];
        assert!(!p.controlado_b3);
        assert_eq!(p.valor_liquido_centavos, None);
    }

    #[tokio::test]
    async fn listar_com_1000_movimentacoes_fica_abaixo_de_20_ms() {
        use crate::importacao_b3::normalizar::{abertura_manual, ClasseB3};
        let pool = pool_migrado().await;
        ipca_vinculado_com_preco(&pool).await;
        // 996 compras pequenas a mais no mesmo título
        let mut movs = Vec::new();
        for i in 0..996 {
            let data = chrono::NaiveDate::from_ymd_opt(2024, 1, 1).unwrap() + chrono::Duration::days(i);
            movs.push(abertura_manual("X", "X", ClasseB3::Tesouro, data, 1, 1));
        }
        // aberturas de outra chave: pesam na leitura do livro sem mudar o IPCA
        crate::importacao_b3::livro::gravar(&pool, &movs, crate::importacao_b3::livro::Origem::Manual).await.unwrap();
        let mut melhor = std::time::Duration::MAX;
        for _ in 0..5 {
            let inicio = std::time::Instant::now();
            listar_logic(&pool).await.unwrap();
            melhor = melhor.min(inicio.elapsed());
        }
        assert!(melhor < std::time::Duration::from_millis(20), "listar levou {melhor:?}");
    }

    #[tokio::test]
    async fn listar_ativo_sem_cotacao_ainda_devolve_campos_none() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 100, 3000, "BRL")).await.unwrap();
        let posicoes = listar_logic(&pool).await.unwrap();
        assert_eq!(posicoes.len(), 1);
        assert!(posicoes[0].preco_atual_centavos.is_none());
        assert!(posicoes[0].valor_atual_centavos_brl.is_none());
        assert!(posicoes[0].lucro_prejuizo_centavos_brl.is_none());
    }

    #[tokio::test]
    async fn listar_usa_o_preco_atual_de_cada_ticker() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 100, 3000, "BRL")).await.unwrap();
        criar_logic(&pool, ativo("acao", "VALE3", 100, 3000, "BRL")).await.unwrap();
        criar_logic(&pool, ativo("acao", "PETR4", 5, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-01T10:00:00.000Z").await;
        cotar(&pool, "PETR4", 3500, "BRL", "2026-02-01T10:00:00.000Z").await;
        cotar(&pool, "VALE3", 6000, "BRL", "2026-01-15T10:00:00.000Z").await;
        cotar(&pool, "ITUB4", 9900, "BRL", "2026-03-01T10:00:00.000Z").await;

        let posicoes = listar_logic(&pool).await.unwrap();

        let precos =
            |t: &str| posicoes.iter().filter(|p| p.ticker == t).map(|p| p.preco_atual_centavos).collect::<Vec<_>>();
        assert_eq!(posicoes.len(), 3, "cotação de ticker fora da carteira não vira posição");
        assert_eq!(precos("PETR4"), vec![Some(3500), Some(3500)], "dois lotes do mesmo papel, mesma cotação");
        assert_eq!(precos("VALE3"), vec![Some(6000)]);
    }

    #[tokio::test]
    async fn preco_em_outra_moeda_nao_e_usado_por_ativo_de_mesmo_codigo() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "XPTO", 1, 1000, "BRL")).await.unwrap();
        cotar(&pool, "XPTO", 2_000, "USD", "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];

        assert_eq!(p.preco_atual_centavos, None, "preço em dólar nunca aparece num ativo em real");
    }

    #[tokio::test]
    async fn cotacao_mais_velha_nao_sobrescreve_o_preco_atual() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 1, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3500, "BRL", "2026-02-01T10:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-01T10:00:00.000Z").await;

        assert_eq!(listar_logic(&pool).await.unwrap()[0].preco_atual_centavos, Some(3500));
        let no_log: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_cotacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(no_log, 2, "o histórico guarda as duas leituras");
    }

    #[tokio::test]
    async fn listar_calcula_lucro_prejuizo_para_ativo_brl() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 100, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3500, "BRL", "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        // 100 ações, custo 30,00 -> 3000,00; preço atual 35,00 -> 3500,00.
        assert_eq!(p.valor_atual_centavos_brl, Some(350_000));
        assert_eq!(p.lucro_prejuizo_centavos_brl, Some(50_000));
    }

    #[tokio::test]
    async fn ativo_usd_sem_ptax_nao_e_somado_como_real() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao_us", "AAPL", 10, 20_000, "USD")).await.unwrap();
        cotar(&pool, "AAPL", 22_753, "USD", "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        assert_eq!(p.valor_atual_centavos, Some(227_530), "valor em dólar continua visível");
        assert_eq!(p.valor_atual_centavos_brl, None, "sem PTAX não há valor em real");
        assert_eq!(p.lucro_prejuizo_centavos_brl, None);
    }

    #[tokio::test]
    async fn ativo_usd_converte_para_brl_quando_ha_taxa() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao_us", "AAPL", 10, 20_000, "USD")).await.unwrap();
        cotar(&pool, "AAPL", 20_000, "USD", "2026-09-01T10:00:00.000Z").await;
        taxa(&pool, 5_000_000, "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        // 10 ações * $200,00 = $2000,00 * taxa 5,0 = R$10.000,00.
        assert_eq!(p.valor_atual_centavos, Some(200_000));
        assert_eq!(p.valor_atual_centavos_brl, Some(1_000_000));
        assert_eq!(p.lucro_prejuizo_centavos_brl, Some(0));
    }

    #[tokio::test]
    async fn ptax_mais_recente_por_data_hora_ignora_ordem_de_gravacao() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao_us", "AAPL", 1, 10_000, "USD")).await.unwrap();
        cotar(&pool, "AAPL", 10_000, "USD", "2026-09-01T10:00:00.000Z").await;

        taxa(&pool, 6_000_000, "2026-10-10T10:00:00.000Z").await;
        taxa(&pool, 5_000_000, "2026-01-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        assert_eq!(
            p.valor_atual_centavos_brl,
            Some(60_000),
            "deve usar a taxa de 10/10 (6,00), mesmo gravada antes da de 01/01"
        );
    }

    #[tokio::test]
    async fn listar_calcula_lucro_negativo_em_brl() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 10, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 2500, "BRL", "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        assert_eq!(p.valor_atual_centavos_brl, Some(25_000));
        assert_eq!(p.lucro_prejuizo_centavos_brl, Some(-5_000));
    }

    #[tokio::test]
    async fn valor_com_fracao_trunca_igual_a_aplicar_micros() {
        let pool = pool_migrado().await;
        let novo = NovoPortfolioAtivo {
            tipo: "acao".into(),
            ticker: "FRAC3".into(),
            ticker_global: None,
            quantidade_micros: 333_333,
            preco_medio_centavos: 1001,
            moeda: "BRL".into(),
        };
        criar_logic(&pool, novo).await.unwrap();
        cotar(&pool, "FRAC3", 1001, "BRL", "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        let esperado = aplicar_micros(1001, 333_333);
        assert_eq!(esperado, 333);
        assert_eq!(p.valor_atual_centavos, Some(esperado));
        assert_eq!(p.valor_atual_centavos_brl, Some(esperado));
    }

    #[tokio::test]
    async fn ordem_de_listar_logic_por_criado_em_e_id() {
        let pool = pool_migrado().await;
        // `criado_em` tem resolução de milissegundo: sem a pausa, cadastros no mesmo instante empatam e o id aleatório decide a ordem.
        criar_logic(&pool, ativo("acao", "BBDC4", 10, 1500, "BRL")).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        criar_logic(&pool, ativo("acao", "ALPA4", 10, 1000, "BRL")).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        criar_logic(&pool, ativo("acao", "WEGE3", 10, 4000, "BRL")).await.unwrap();

        let posicoes = listar_logic(&pool).await.unwrap();
        let tickers: Vec<&str> = posicoes.iter().map(|p| p.ticker.as_str()).collect();
        assert_eq!(tickers, vec!["BBDC4", "ALPA4", "WEGE3"]);
    }

    #[tokio::test]
    async fn ativo_usd_com_taxa_e_sem_cotacao_tem_valor_brl_none() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao_us", "MSFT", 5, 40_000, "USD")).await.unwrap();
        taxa(&pool, 5_500_000, "2026-09-01T10:00:00.000Z").await;

        let p = &listar_logic(&pool).await.unwrap()[0];
        assert_eq!(p.preco_atual_centavos, None);
        assert_eq!(p.valor_atual_centavos, None);
        assert_eq!(p.valor_atual_centavos_brl, None);
        assert_eq!(p.lucro_prejuizo_centavos_brl, None);
    }

    #[test]
    fn simbolo_yahoo_por_tipo() {
        let cotar = |tipo: &str, ticker: &str| {
            simbolo_yahoo(&AtivoParaCotar { tipo: tipo.into(), ticker: ticker.into(), moeda: "BRL".into() })
        };
        assert_eq!(cotar("fii", "HGLG11").unwrap(), Some("HGLG11.SA".to_string()));
        assert_eq!(cotar("cripto", "BTC-USD").unwrap(), Some("BTC-USD".to_string()));
        assert_eq!(cotar("tesouro_direto", "Tesouro Selic 2031-03-01").unwrap(), None);
        assert!(cotar("outro", "X").is_err());
    }

    #[tokio::test]
    async fn banco_recusa_float_e_valor_invalido_mesmo_fora_do_comando() {
        let pool = pool_migrado().await;
        let recusados = [
            sqlx::query(
                "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, preco_medio_centavos, moeda) \
                 VALUES ('a', 'acao', 'X', 1.5, 100, 'BRL')",
            )
            .execute(&pool)
            .await
            .is_err(),
            sqlx::query(
                "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, preco_medio_centavos, moeda) \
                 VALUES ('b', 'acao', 'X', 1000000, 10.5, 'BRL')",
            )
            .execute(&pool)
            .await
            .is_err(),
            sqlx::query(
                "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, preco_medio_centavos, moeda) \
                 VALUES ('c', 'acao', 'X', 1000000, -1, 'BRL')",
            )
            .execute(&pool)
            .await
            .is_err(),
            sqlx::query(
                "INSERT INTO portfolio_cotacoes (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
                 VALUES ('X', 32.47, 'BRL', 'agora', 'f', 'u')",
            )
            .execute(&pool)
            .await
            .is_err(),
            sqlx::query(
                "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
                 VALUES ('X', 0, 'BRL', 'agora', 'f', 'u')",
            )
            .execute(&pool)
            .await
            .is_err(),
            sqlx::query(
                "INSERT INTO taxas_cambio (moeda_origem, moeda_destino, taxa_micros, data_hora, fonte_nome, fonte_url) \
                 VALUES ('USD', 'BRL', 5.43, 'agora', 'f', 'u')",
            )
            .execute(&pool)
            .await
            .is_err(),
            sqlx::query("UPDATE portfolio_metas SET alvo_bp = 40.5 WHERE classe = 'Renda Fixa'")
                .execute(&pool)
                .await
                .is_err(),
            sqlx::query("UPDATE portfolio_metas SET alvo_bp = 10001 WHERE classe = 'Renda Fixa'")
                .execute(&pool)
                .await
                .is_err(),
        ];
        let aceitos: Vec<usize> =
            recusados.iter().enumerate().filter(|(_, recusado)| !**recusado).map(|(i, _)| i).collect();
        assert!(aceitos.is_empty(), "o banco deveria ter recusado as tentativas {aceitos:?}");
    }

    /// Banco na versão 7 (metas em REAL, cotações só no log): a 0008 passa
    /// as metas a pontos-base, renomeia a classe internacional, cria Cripto
    /// e semeia o preço atual com a última leitura de cada ticker.
    #[tokio::test]
    async fn migration_8_converte_metas_e_semeia_o_preco_atual() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("pool sqlite em memória deve abrir");
        let mut ate_7 = sqlx::migrate!("./migrations");
        ate_7.migrations.to_mut().retain(|m| m.version <= 7);
        ate_7.run(&pool).await.expect("migrations até a 7");
        sqlx::query("UPDATE portfolio_metas SET percentual_alvo = 37.5 WHERE classe = 'Renda Fixa'")
            .execute(&pool)
            .await
            .unwrap();
        for (preco, quando) in [(3000, "2026-09-16T01:22:15.222Z"), (3500, "2026-09-16T14:20:56.915Z")] {
            sqlx::query(
                "INSERT INTO portfolio_cotacoes (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
                 VALUES ('PETR4', ?, 'BRL', ?, 'Yahoo Finance', 'https://x')",
            )
            .bind(preco)
            .bind(quando)
            .execute(&pool)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, preco_medio_centavos, moeda) \
             VALUES ('a1', 'acao', 'PETR4', 1000000, 3000, 'BRL'), ('a2', 'acao', 'VALE3', 1000000, -500, 'BRL')",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::migrate!("./migrations").run(&pool).await.expect("migration 8 deve rodar");

        let metas: Vec<(String, i64)> = sqlx::query_as("SELECT classe, alvo_bp FROM portfolio_metas ORDER BY classe")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(
            metas,
            vec![
                ("Ações BR".to_string(), 3000),
                ("Cripto".to_string(), 0),
                ("FIIs".to_string(), 2000),
                ("Internacional".to_string(), 1000),
                ("Renda Fixa".to_string(), 3750),
            ]
        );
        let tipo_alvo: String =
            sqlx::query_scalar("SELECT typeof(alvo_bp) FROM portfolio_metas LIMIT 1").fetch_one(&pool).await.unwrap();
        assert_eq!(tipo_alvo, "integer");
        let posicoes = listar_logic(&pool).await.unwrap();
        assert_eq!(posicoes.len(), 2, "nenhum ativo some na reconstrução da tabela");
        assert_eq!(posicoes[0].preco_atual_centavos, Some(3500), "preço atual = última leitura do log");
        assert_eq!(posicoes[1].preco_medio_centavos, 0, "preço médio negativo legado vira 0, o ativo fica");
    }

    #[tokio::test]
    async fn migration_29_permite_mesmo_ticker_em_moedas_diferentes() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("pool sqlite em memória deve abrir");
        let mut ate_26 = sqlx::migrate!("./migrations");
        ate_26.migrations.to_mut().retain(|m| m.version <= 26);
        ate_26.run(&pool).await.expect("migrations até a 26 devem rodar");

        sqlx::query(
            "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('PETR4', 3000, 'BRL', '2026-09-16T14:20:00.000Z', 'Yahoo Finance', 'https://x')",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::migrate!("./migrations").run(&pool).await.expect("migration 29 deve rodar");

        let preco_petr4: i64 = sqlx::query_scalar(
            "SELECT preco_centavos FROM portfolio_cotacao_atual WHERE ticker = 'PETR4' AND moeda = 'BRL'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(preco_petr4, 3000, "dado antigo em BRL é preservado");

        let inserido_usd = sqlx::query(
            "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('PETR4', 600, 'USD', '2026-09-16T14:21:00.000Z', 'Yahoo Finance', 'https://x')",
        )
        .execute(&pool)
        .await;
        assert!(inserido_usd.is_ok(), "aceita mesmo ticker em moeda diferente");

        let inserido_duplicado = sqlx::query(
            "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('PETR4', 3500, 'BRL', '2026-09-16T14:22:00.000Z', 'Yahoo Finance', 'https://x')",
        )
        .execute(&pool)
        .await;
        assert!(inserido_duplicado.is_err(), "recusa mesmo ticker na mesma moeda");
    }

    async fn inserir_mov(pool: &SqlitePool, hash: &str) -> Result<sqlx::sqlite::SqliteQueryResult, sqlx::Error> {
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, arquivo_nome, arquivo_sha256, linha_arquivo, hash_linha) \
             VALUES ('2026-10-06','credito','compra','Tesouro IPCA+ 2050','TESOURO IPCA+ 2050','tesouro', \
             250000, 27785, 'b3_xlsx', 'a.xlsx', 'sha', 2, ?) ON CONFLICT(hash_linha) DO NOTHING",
        )
        .bind(hash)
        .execute(pool)
        .await
    }

    #[tokio::test]
    async fn migracao_b3_livro_so_de_inclusao_e_sem_duplicata() {
        let pool = pool_migrado().await;
        assert_eq!(inserir_mov(&pool, "h1").await.unwrap().rows_affected(), 1);
        assert_eq!(inserir_mov(&pool, "h1").await.unwrap().rows_affected(), 0, "mesmo hash não entra de novo");

        let update = sqlx::query("UPDATE portfolio_movimentacoes SET valor_centavos = 1").execute(&pool).await;
        assert!(update.unwrap_err().to_string().contains("só de inclusão"));
        let delete = sqlx::query("DELETE FROM portfolio_movimentacoes").execute(&pool).await;
        assert!(delete.unwrap_err().to_string().contains("só de inclusão"));
    }

    #[tokio::test]
    async fn migracao_b3_check_recusa_lixo_mesmo_com_on_conflict() {
        let pool = pool_migrado().await;
        let r = sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES ('2026-10-06','credito','compra','X','X','tesouro', -1, 0, 'manual', 'h') \
             ON CONFLICT(hash_linha) DO NOTHING",
        )
        .execute(&pool)
        .await;
        assert!(r.is_err(), "quantidade negativa é erro, não 'já existia'");
    }

    #[tokio::test]
    async fn migracao_b3_vinculo_registra_log() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('TESOURO IPCA+ 2050', 'id-1')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE portfolio_vinculos SET ativo_id = NULL WHERE ativo_chave = 'TESOURO IPCA+ 2050'")
            .execute(&pool)
            .await
            .unwrap();
        let ops: Vec<String> = sqlx::query_scalar("SELECT operacao FROM portfolio_vinculos_log ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(ops, vec!["insert", "update"]);
    }

    #[test]
    fn aplicar_micros_nao_trunca_em_silencio() {
        assert_eq!(aplicar_micros(i64::MAX, 2 * MICRO), i64::MAX);
        assert_eq!(aplicar_micros(i64::MIN, 2 * MICRO), i64::MIN);
        assert_eq!(aplicar_micros(1_000, 500_000), 500); // caso normal intacto
    }

    #[tokio::test]
    async fn mesmo_codigo_em_duas_moedas_mantem_os_dois_precos() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "XYZ", 10, 3000, "BRL")).await.unwrap();
        criar_logic(&pool, ativo("acao_us", "XYZ", 5, 9999, "USD")).await.unwrap();

        cotar(&pool, "XYZ", 3000, "BRL", "2026-10-01T10:00:00.000Z").await;
        cotar(&pool, "XYZ", 9999, "USD", "2026-10-01T10:00:01.000Z").await;

        let posicoes = listar_logic(&pool).await.unwrap();
        let pos_brl = posicoes.iter().find(|p| p.ticker == "XYZ" && p.moeda == "BRL").unwrap();
        let pos_usd = posicoes.iter().find(|p| p.ticker == "XYZ" && p.moeda == "USD").unwrap();

        assert_eq!(pos_brl.preco_atual_centavos, Some(3000), "preco em BRL nao deve ser sobrescrito pelo preco em USD");
        assert_eq!(pos_usd.preco_atual_centavos, Some(9999), "preco em USD deve ser registrado");
    }

    #[tokio::test]
    async fn cotacao_do_dia_nunca_apaga_posicao_sem_cotacao() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 100, 3000, "BRL")).await.unwrap();
        criar_logic(&pool, ativo("acao", "VALE3", 100, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3500, "BRL", "2026-10-01T10:00:00.000Z").await;

        let posicoes = listar_logic(&pool).await.unwrap();
        assert_eq!(posicoes.len(), 2, "ativo sem cotação continua listado");
        let vale3 = posicoes.iter().find(|p| p.ticker == "VALE3").unwrap();
        assert_eq!(vale3.preco_atual_centavos, None);
        let petr4 = posicoes.iter().find(|p| p.ticker == "PETR4").unwrap();
        assert_eq!(petr4.preco_atual_centavos, Some(3500));
        assert_eq!(petr4.valor_atual_centavos, Some(350_000));
    }

    #[tokio::test]
    async fn cotacao_calcula_lucro_prejuizo_centavos_brl_na_posicao() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 100, 3000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3500, "BRL", "2026-10-01T10:00:00.000Z").await;

        let posicoes = listar_logic(&pool).await.unwrap();
        let petr4 = &posicoes[0];
        assert_eq!(petr4.preco_atual_centavos, Some(3500));
        assert_eq!(petr4.valor_atual_centavos, Some(350_000));
        assert_eq!(petr4.valor_atual_centavos_brl, Some(350_000));
        assert_eq!(petr4.lucro_prejuizo_centavos_brl, Some(50_000));
    }

    #[tokio::test]
    async fn listar_logic_usa_indice_no_join_de_cotacao_atual() {
        let pool = pool_migrado().await;
        let plano: Vec<(i64, i64, i64, String)> = sqlx::query_as(
            "EXPLAIN QUERY PLAN \
             SELECT a.id, a.tipo, a.ticker, a.ticker_global, a.quantidade_micros, a.preco_medio_centavos, a.moeda, \
                    c.preco_centavos, c.data_hora_consulta, c.fonte_nome, c.fonte_url \
             FROM portfolio_ativos a \
             LEFT JOIN portfolio_cotacao_atual c ON c.ticker = a.ticker AND c.moeda = a.moeda \
             ORDER BY a.criado_em, a.rowid, a.id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let linhas: Vec<String> = plano.into_iter().map(|l| l.3).collect();
        let junta = linhas.join(" | ");
        assert!(
            junta.contains("INDEX") || junta.contains("PRIMARY KEY") || junta.contains("USING INDEX"),
            "join com portfolio_cotacao_atual deve usar índice da chave primária (ticker, moeda): {junta}"
        );
    }

    #[tokio::test]
    async fn atualizar_cotacoes_busca_ptax_quando_yahoo_de_ativo_usd_falha() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao_us", "AAPL", 10, 20_000, "USD")).await.unwrap();
        cotar(&pool, "AAPL", 22_000, "USD", "2026-09-01T10:00:00.000Z").await;

        let mut ptax_chamada = false;
        let res = atualizar_cotacoes_com(
            &pool,
            None,
            |lote| async move { vec![Err("Yahoo HTTP 429".to_string()); lote.len()] },
            || {
                ptax_chamada = true;
                async {
                    Ok(cotacoes::TaxaBruta {
                        taxa_micros: 5_500_000,
                        fonte_nome: "BCB".into(),
                        fonte_url: "https://bcb.test".into(),
                    })
                }
            },
        )
        .await
        .unwrap();

        assert!(ptax_chamada, "PTAX deve ser consultada quando há ativo USD na carteira mesmo se Yahoo falhar");
        assert_eq!(res.atualizados, 0);
        assert_eq!(res.falhas.len(), 1);
        assert_eq!(res.falhas[0].ticker, "AAPL");
        assert_eq!(res.posicoes[0].valor_atual_centavos_brl, Some(1_210_000));
    }

    #[tokio::test]
    async fn atualizar_cotacoes_nao_busca_ptax_quando_escopo_nao_tem_ativo_usd() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao_us", "AAPL", 10, 20_000, "USD")).await.unwrap();
        criar_logic(&pool, ativo("acao", "PETR4", 10, 3_000, "BRL")).await.unwrap();

        let mut ptax_chamada = false;
        let res = atualizar_cotacoes_com(
            &pool,
            Some(&["acao"]),
            |lote| async move {
                assert_eq!(lote.len(), 1);
                assert_eq!(lote[0].ticker, "PETR4");
                vec![Ok(cotacoes::CotacaoBruta {
                    preco_centavos: 3_500,
                    moeda: "BRL".into(),
                    fonte_nome: "Yahoo".into(),
                    fonte_url: "https://yahoo.test".into(),
                    fechamento_anterior_centavos: None,
                })]
            },
            || {
                ptax_chamada = true;
                async {
                    Ok(cotacoes::TaxaBruta {
                        taxa_micros: 5_500_000,
                        fonte_nome: "BCB".into(),
                        fonte_url: "https://bcb.test".into(),
                    })
                }
            },
        )
        .await
        .unwrap();

        assert!(!ptax_chamada, "sem ativo USD no lote filtrado, PTAX não deve ser chamada");
        assert_eq!(res.atualizados, 1);
        assert!(res.falhas.is_empty());
    }

    #[tokio::test]
    async fn listar_logic_sem_b3_em_nao_consulta_tabelas_b3() {
        let pool = pool_migrado().await;
        criar_logic(&pool, ativo("acao", "PETR4", 10, 3_000, "BRL")).await.unwrap();
        cotar(&pool, "PETR4", 3_500, "BRL", "2026-10-01T10:00:00.000Z").await;
        sqlx::query("DROP TABLE portfolio_vinculos").execute(&pool).await.unwrap();
        sqlx::query("DROP TABLE portfolio_movimentacoes").execute(&pool).await.unwrap();

        let mut conn = pool.acquire().await.unwrap();
        let posicoes = listar_logic_sem_b3_em(&mut conn).await.unwrap();
        assert_eq!(posicoes.len(), 1);
        assert_eq!(posicoes[0].valor_atual_centavos_brl, Some(35_000));
        assert!(!posicoes[0].controlado_b3);
        assert_eq!(posicoes[0].valor_liquido_centavos, None);
    }

    #[tokio::test]
    async fn complementar_b3_nao_consulta_movimentos_para_renda_variavel() {
        let pool = pool_migrado().await;
        let id = criar_logic(&pool, ativo("acao", "PETR4", 10, 3_000, "BRL")).await.unwrap().posicoes[0].id.clone();
        cotar(&pool, "PETR4", 3_500, "BRL", "2026-10-01T10:00:00.000Z").await;
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('PETR4', ?)")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DROP TABLE portfolio_movimentacoes").execute(&pool).await.unwrap();

        let mut conn = pool.acquire().await.unwrap();
        let mut posicoes = listar_logic_sem_b3_em(&mut conn).await.unwrap();
        complementar_b3(&mut conn, &mut posicoes, chrono::NaiveDate::from_ymd_opt(2026, 10, 10).unwrap())
            .await
            .unwrap();
        assert!(posicoes[0].controlado_b3);
        assert_eq!(posicoes[0].valor_liquido_centavos, Some(35_000));
        assert_eq!(posicoes[0].ir_estimado_centavos, Some(0));
    }
}
