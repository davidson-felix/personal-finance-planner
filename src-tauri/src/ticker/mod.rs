//! Ticker de mercado: paridade de ativos com o app v1 — 6 moedas (Dólar,
//! Euro, Libra, Peso Chileno, Peso Argentino, Lira Turca, via `conversor`),
//! Bitcoin/Ouro/Ibovespa/Dow Jones/S&P 500/Nasdaq (Yahoo Finance, via
//! `portfolio::cotacoes`) e os principais ativos da carteira (via
//! `portfolio::listar_logic`) — tudo reaproveitado de módulos que já buscam
//! essas cotações, nunca uma segunda fonte de verdade nem uma segunda API
//! integrada só pro ticker.
//!
//! Preferência de exibir/ocultar (o interruptor de leitura limpa)
//! fica em `app_config`, mesma tabela/padrão de `icon_theme` — visível por
//! padrão, lembrada entre sessões.
//!
//! Dólar/Euro/Libra/Peso Chileno/Peso Argentino/Lira Turca aqui refletem a
//! PTAX/AwesomeAPI já buscadas pelo Conversor de Moedas (fechamento oficial
//! do dia, ou câmbio intradiário pras moedas fora do PTAX), não uma fonte
//! nova só pra esta barra, reaproveitando o cache diário que já existe.
//!
//! Cada item carrega sua proveniência (`fonteNome`/`fonteUrl`/`obtidoEm`)
//! pro frontend mostrar "fonte + horário" via `AuditoriaFonte` — nunca um
//! valor sem rastro de origem.

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;

use crate::caminhos::{gravar_config, ler_config};
use crate::conversor;
use crate::db::Db;
use crate::portfolio::{self, cotacoes::HttpState};

const CHAVE_PREFERENCIA: &str = "ticker_visivel";
/// A frase do investidor do dia desliga separada das cotações: quem quer
/// silenciar o mercado pode querer manter a frase, e vice-versa.
const CHAVE_FRASE: &str = "frase_visivel";
const MAX_ATIVOS_CARTEIRA: usize = 3;

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TickerItem {
    pub rotulo: String,
    /// Ponto fixo ×100 — mesma convenção de `valor_centavos` usada no resto
    /// do app, mesmo quando `unidade` não é dinheiro (Ibovespa é pontos de
    /// índice, não R$).
    pub valor_centavos: i64,
    /// Quantas unidades `valor_centavos` cotam: 1, ou 100/1.000/10.000… para
    /// moeda que vale menos de R$ 1,00 (o iene, os pesos) — como os bancos cotam.
    pub lote: i64,
    pub unidade: String,
    pub fonte_nome: Option<String>,
    pub fonte_url: Option<String>,
    pub obtido_em: Option<String>,
    /// Variação desde o fechamento anterior, em pontos-base (41 = +0,41%).
    /// `None` = fonte sem fechamento anterior: a tela não mostra seta.
    pub variacao_bps: Option<i64>,
    /// Bandeira ou emblema do item (código de `public/bandeiras` ou `public/marcadores`),
    /// decidido na origem: moeda, índice, ativo do Yahoo ou `tipo` do ativo da carteira.
    pub marcador: Option<String>,
}

#[derive(Debug, Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TickerDados {
    pub itens: Vec<TickerItem>,
    pub obtido_em: String,
}

/// Visível por padrão — mesmo contrato de "ausência de linha = valor-padrão"
/// de `janela::tema_salvo`/`seguranca_read`. Serve às duas faixas do rodapé
/// (cotações e frase do dia), cada uma com a própria chave.
pub(crate) async fn preferencia_lida(pool: &SqlitePool, chave: &str) -> Result<bool, String> {
    Ok(ler_config(pool, chave).await?.map(|v| v == "true").unwrap_or(true))
}

async fn preferencia_gravar(pool: &SqlitePool, chave: &str, visivel: bool) -> Result<(), String> {
    gravar_config(pool, chave, if visivel { "true" } else { "false" }).await
}

#[tauri::command]
pub async fn ticker_preferencia_ler(db: State<'_, Db>) -> Result<bool, String> {
    preferencia_lida(&db.0, CHAVE_PREFERENCIA).await
}

#[tauri::command]
pub async fn ticker_preferencia_definir(db: State<'_, Db>, visivel: bool) -> Result<(), String> {
    preferencia_gravar(&db.0, CHAVE_PREFERENCIA, visivel).await
}

#[tauri::command]
pub async fn frase_preferencia_ler(db: State<'_, Db>) -> Result<bool, String> {
    preferencia_lida(&db.0, CHAVE_FRASE).await
}

#[tauri::command]
pub async fn frase_preferencia_definir(db: State<'_, Db>, visivel: bool) -> Result<(), String> {
    preferencia_gravar(&db.0, CHAVE_FRASE, visivel).await
}

/// Taxa do conversor em BRL × 10⁹; um centavo são 10⁷ dessas unidades.
const NANOS_POR_CENTAVO: i64 = 10_000_000;
const NANOS_POR_REAL: i128 = 1_000_000_000;

/// `valor / divisor` meio-para-cima em módulo (mesma regra das
/// calculadoras), sem passar por float. `None` se não couber em `i64` —
/// preço de fonte externa absurdo vira erro, nunca um valor saturado.
fn dividir_para_centavos(valor: i128, divisor: i128) -> Option<i64> {
    i64::try_from(crate::calculadoras::taxa::dividir(valor, divisor)).ok()
}

/// `(atual − anterior) / anterior` em pontos-base, meio-para-cima e sem float.
/// Base zero ou negativa não tem variação que faça sentido: `None`.
fn variacao_bps(atual: i128, anterior: i128) -> Option<i64> {
    if anterior <= 0 {
        return None;
    }
    i64::try_from(crate::calculadoras::taxa::dividir((atual - anterior) * 10_000, anterior)).ok()
}

/// R$ 1,00: abaixo disso, 1 unidade com 2 casas diz pouco ("R$ 0,16") ou
/// nada ("R$ 0,00").
const PISO_EXIBICAO_CENTAVOS: i64 = 100;
/// Depois da unidade, o lote pula direto para 100 e cresce ×10 (1.000,
/// 10.000…), como as mesas de câmbio cotam iene e coroas. Lote 10 não é
/// convenção de banco e daria um dígito a menos: "100 = R$ 77,36" em vez de
/// "10 = R$ 7,74" para o yuan.
const PRIMEIRO_LOTE: i64 = 100;
const FATOR_LOTE: i64 = 10;
/// Teto do lote: taxa zero ou absurda de pequena não gira para sempre. A
/// moeda mais fraca do catálogo (peso colombiano) fica em 1.000.
const LOTE_MAXIMO: i64 = 1_000_000;

/// O menor lote (1, 100, 1.000, 10.000…) cujo valor, já arredondado a
/// centavos, chega a R$ 1,00 — e o valor dele. Moeda fraca demais até para
/// `LOTE_MAXIMO` fica nele.
fn lote_e_valor(taxa_brl_nanos: i64) -> Option<(i64, i64)> {
    let valor_do =
        |lote: i64| dividir_para_centavos(i128::from(taxa_brl_nanos) * i128::from(lote), i128::from(NANOS_POR_CENTAVO));
    let unidade = valor_do(1)?;
    if unidade >= PISO_EXIBICAO_CENTAVOS {
        return Some((1, unidade));
    }
    let mut lote = PRIMEIRO_LOTE;
    loop {
        let centavos = valor_do(lote)?;
        if centavos >= PISO_EXIBICAO_CENTAVOS || lote >= LOTE_MAXIMO {
            return Some((lote, centavos));
        }
        lote *= FATOR_LOTE;
    }
}

fn item_moeda(
    rotulo: &str,
    taxa: &conversor::TaxaConversor,
    obtido_em: &str,
    marcador: &str,
) -> Result<TickerItem, String> {
    let (lote, valor_centavos) =
        lote_e_valor(taxa.taxa_brl_nanos).ok_or_else(|| format!("{rotulo} em reais saiu fora da escala"))?;
    Ok(TickerItem {
        rotulo: rotulo.to_string(),
        valor_centavos,
        lote,
        unidade: "R$".to_string(),
        fonte_nome: Some(taxa.fonte_nome.clone()),
        fonte_url: Some(taxa.fonte_url.clone()),
        obtido_em: Some(obtido_em.to_string()),
        variacao_bps: taxa
            .taxa_anterior_brl_nanos
            .and_then(|anterior| variacao_bps(taxa.taxa_brl_nanos.into(), anterior.into())),
        marcador: Some(marcador.to_string()),
    })
}

/// Bandeira da bolsa do ativo da carteira, pelo `tipo` (nunca pelo nome do ticker).
fn marcador_carteira(posicao: &portfolio::PosicaoComCotacao) -> Option<String> {
    match posicao.tipo.as_str() {
        "acao" | "fii" | "bdr" | "etf_global" | "tesouro_direto" => Some("BRL".to_string()),
        "acao_us" | "etf_us" => Some("USD".to_string()),
        "cripto" => {
            if posicao.ticker.starts_with("BTC") {
                Some("BTC".to_string())
            } else {
                Some("CRIPTO".to_string())
            }
        }
        _ => {
            if posicao.moeda == "BRL" {
                Some("BRL".to_string())
            } else if posicao.moeda == "USD" {
                Some("USD".to_string())
            } else {
                None
            }
        }
    }
}

/// As `n` posições de maior valor atual em BRL, cada uma mostrando o preço
/// por unidade (não o valor total da posição) — o que um ticker mostra é
/// cotação, não patrimônio. Posição sem cotação ainda (nunca rodou
/// "Atualizar cotações") fica de fora: não tem preço pra mostrar.
fn maiores_ativos(posicoes: &[portfolio::PosicaoComCotacao], n: usize) -> Vec<TickerItem> {
    let mut ordenado: Vec<&portfolio::PosicaoComCotacao> =
        posicoes.iter().filter(|p| p.preco_atual_centavos.is_some()).collect();
    ordenado.sort_by_key(|p| std::cmp::Reverse(p.valor_atual_centavos_brl.unwrap_or(0)));

    ordenado
        .into_iter()
        .take(n)
        .map(|p| TickerItem {
            rotulo: p.ticker.clone(),
            valor_centavos: p.preco_atual_centavos.unwrap_or(0),
            lote: 1,
            unidade: if p.moeda == "USD" { "US$" } else { "R$" }.to_string(),
            fonte_nome: p.cotacao_fonte_nome.clone(),
            fonte_url: p.cotacao_fonte_url.clone(),
            obtido_em: p.cotacao_obtida_em.clone(),
            // A carteira só guarda o último preço; sem o de ontem, sem seta.
            variacao_bps: None,
            marcador: marcador_carteira(p),
        })
        .collect()
}

/// Coleta best-effort: cada fonte tem seu próprio `match`, uma falhando não
/// derruba as outras (mesma resiliência de `portfolio::atualizar_cotacoes_logic`).
/// Nunca retorna `Err` — pior caso é uma barra com menos itens.
/// Rótulo exibido -> código ISO 4217 buscado em `ConversorTaxas.taxas` — as
/// 6 moedas de câmbio do ticker (paridade v1), todas já cobertas por
/// `conversor::obter_taxas` (PTAX pras 4 primeiras, AwesomeAPI pras 2
/// últimas — ver `MOEDAS_PTAX`/`MOEDAS_AWESOMEAPI`).
const MOEDAS_TICKER: &[(&str, &str)] = &[
    ("Dólar", "USD"),
    ("Euro", "EUR"),
    ("Libra", "GBP"),
    ("Peso Chileno", "CLP"),
    ("Peso Argentino", "ARS"),
    ("Lira Turca", "TRY"),
];

/// Como o preço do Yahoo vira o valor exibido.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Conversao {
    Nenhuma,
    /// Cotado em dólar no Yahoo e exibido em reais pela taxa do Dólar que o
    /// conversor já buscou — nenhuma fonte de câmbio nova.
    DolarParaReal,
}

/// Rótulo exibido, símbolo Yahoo Finance, unidade e conversão — os ativos do
/// ticker buscados via Yahoo (paridade v1: Bitcoin, Ouro, Ibovespa e os 3
/// índices americanos). `GC=F` é o contrato futuro do ouro na COMEX, mesmo
/// símbolo mostrado em finance.yahoo.com/quote/GC=F. Bitcoin vem de `BTC-USD`
/// porque o Yahoo tirou o `BTC-BRL` do ar (set/2026: "symbol may be delisted").
const ATIVOS_YAHOO_TICKER: &[(&str, &str, &str, Conversao, &str)] = &[
    ("Bitcoin", "BTC-USD", "R$", Conversao::DolarParaReal, "BTC"),
    ("Ouro", "GC=F", "US$/oz", Conversao::Nenhuma, "XAU"),
    ("Ibovespa", "^BVSP", "pts", Conversao::Nenhuma, "BRL"),
    ("Dow Jones", "^DJI", "pts", Conversao::Nenhuma, "USD"),
    ("S&P 500", "^GSPC", "pts", Conversao::Nenhuma, "USD"),
    ("Nasdaq", "^IXIC", "pts", Conversao::Nenhuma, "USD"),
];

const FONTE_SELIC_NOME: &str = "Banco Central do Brasil";
const FONTE_SELIC_URL: &str = "https://www.bcb.gov.br/controleinflacao/taxaselic";
const FONTE_CDI_NOME: &str = "B3 (Taxa DI)";
const FONTE_CDI_URL: &str =
    "https://www.b3.com.br/pt_br/market-data-e-indices/indices/indices-de-segmentos-e-setoriais/di/";
const MICRO_PCT_POR_CENTAVO: i128 = 10_000;

async fn ler_taxa_referencia_serie(
    pool: &SqlitePool,
    serie: &str,
    rotulo: &str,
    fonte_nome: &str,
    fonte_url: &str,
) -> Result<Option<TickerItem>, String> {
    let linhas: Vec<(i64, String)> = sqlx::query_as(
        "SELECT valor_micro_pct, obtido_em \
         FROM taxas_referencia \
         WHERE serie = ? \
         ORDER BY data_referencia DESC, id DESC \
         LIMIT 2",
    )
    .bind(serie)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("ler taxas_referencia ({serie}): {e}"))?;

    let Some((atual_micro, obtido_em)) = linhas.first() else {
        return Ok(None);
    };
    let valor_centavos = dividir_para_centavos(i128::from(*atual_micro), MICRO_PCT_POR_CENTAVO)
        .ok_or_else(|| format!("{rotulo} saiu fora da escala"))?;
    let variacao = linhas
        .get(1)
        .and_then(|(anterior_micro, _)| variacao_bps(i128::from(*atual_micro), i128::from(*anterior_micro)));

    Ok(Some(TickerItem {
        rotulo: rotulo.to_string(),
        valor_centavos,
        lote: 1,
        unidade: "% a.a.".to_string(),
        fonte_nome: Some(fonte_nome.to_string()),
        fonte_url: Some(fonte_url.to_string()),
        obtido_em: Some(obtido_em.clone()),
        variacao_bps: variacao,
        marcador: Some("BRL".to_string()),
    }))
}

/// Lê SELIC e CDI já registrados em `taxas_referencia` (0 ms, sem rede).
pub(crate) async fn taxas_referencia_ticker(pool: &SqlitePool) -> Result<Vec<TickerItem>, String> {
    let mut itens = Vec::new();
    for (serie, rotulo, fonte_nome, fonte_url) in
        [("selic_meta", "SELIC", FONTE_SELIC_NOME, FONTE_SELIC_URL), ("cdi", "CDI", FONTE_CDI_NOME, FONTE_CDI_URL)]
    {
        if let Some(item) = ler_taxa_referencia_serie(pool, serie, rotulo, fonte_nome, fonte_url).await? {
            itens.push(item);
        }
    }
    Ok(itens)
}

/// Monta o item de um ativo do Yahoo. Na conversão, a proveniência cita as
/// duas fontes; sem a taxa do Dólar, falha — mostrar o preço em dólar com
/// rótulo "R$" seria um valor errado com cara de certo.
fn item_yahoo(
    rotulo: &str,
    unidade: &str,
    cotacao: portfolio::cotacoes::CotacaoBruta,
    conversao: Conversao,
    dolar: Option<&conversor::TaxaConversor>,
    obtido_em: &str,
    marcador: &str,
) -> Result<TickerItem, String> {
    let preco = i128::from(cotacao.preco_centavos);
    let preco_anterior = cotacao.fechamento_anterior_centavos.map(i128::from);
    let (valor_centavos, fonte_nome, variacao) = match conversao {
        Conversao::Nenhuma => (
            cotacao.preco_centavos,
            cotacao.fonte_nome,
            preco_anterior.and_then(|anterior| variacao_bps(preco, anterior)),
        ),
        Conversao::DolarParaReal => {
            let dolar = dolar.ok_or_else(|| format!("sem cotação do Dólar para converter {rotulo} em reais"))?;
            (
                dividir_para_centavos(
                    i128::from(cotacao.preco_centavos) * i128::from(dolar.taxa_brl_nanos),
                    NANOS_POR_REAL,
                )
                .ok_or_else(|| format!("{rotulo} convertido em reais saiu fora da escala"))?,
                format!("{} × {}", cotacao.fonte_nome, dolar.fonte_nome),
                // Em reais, a variação soma a do ativo e a do dólar: sem o
                // dólar de ontem, não há como saber — fica sem seta.
                preco_anterior.zip(dolar.taxa_anterior_brl_nanos).and_then(|(anterior, dolar_anterior)| {
                    variacao_bps(preco * i128::from(dolar.taxa_brl_nanos), anterior * i128::from(dolar_anterior))
                }),
            )
        }
    };
    Ok(TickerItem {
        rotulo: rotulo.to_string(),
        valor_centavos,
        lote: 1,
        unidade: unidade.to_string(),
        fonte_nome: Some(fonte_nome),
        fonte_url: Some(cotacao.fonte_url),
        obtido_em: Some(obtido_em.to_string()),
        variacao_bps: variacao,
        marcador: Some(marcador.to_string()),
    })
}

pub(crate) async fn montar_dados(pool: &SqlitePool, http: &HttpState) -> TickerDados {
    let mut itens = Vec::new();
    let mut dolar = None;

    // Fases separadas por fonte: `cambio` (cache diário em disco ou PTAX/
    // AwesomeAPI), `yahoo` (uma requisição por ativo) e `sqlite` (carteira).
    use crate::apm::fase;
    match fase("cambio", conversor::obter_taxas(pool, http)).await {
        Ok(taxas) => {
            for (rotulo, codigo) in MOEDAS_TICKER {
                let Some(t) = taxas.taxas.get(*codigo) else { continue };
                match item_moeda(rotulo, t, &taxas.obtido_em, codigo) {
                    Ok(item) => itens.push(item),
                    Err(e) => tracing::warn!("câmbio fora do ticker: {e}"),
                }
            }
            dolar = taxas.taxas.get("USD").cloned();
        }
        Err(e) => tracing::warn!("falha ao buscar PTAX/AwesomeAPI: {e}"),
    }

    // As requisições ao Yahoo são independentes: em série somavam ~1,35 s
    // (6 × ~225 ms, perf.log de 23/09/2026) com a barra vazia; juntas custam a
    // mais lenta. `join_all` preserva a ordem da barra e roda na mesma tarefa,
    // então as `fase`s continuam somando no `detalhar`.
    let cotacoes = futures_util::future::join_all(
        ATIVOS_YAHOO_TICKER
            .iter()
            .map(|(_, simbolo, ..)| fase("yahoo", portfolio::cotacoes::buscar_yahoo(http.client(), simbolo))),
    )
    .await;
    for ((rotulo, _, unidade, conversao, marcador), cotacao) in ATIVOS_YAHOO_TICKER.iter().zip(cotacoes) {
        let item = cotacao.and_then(|c| {
            item_yahoo(rotulo, unidade, c, *conversao, dolar.as_ref(), &chrono::Local::now().to_rfc3339(), marcador)
        });
        match item {
            Ok(item) => itens.push(item),
            Err(e) => tracing::warn!("falha ao buscar {rotulo}: {e}"),
        }
    }

    match fase("taxas_referencia", taxas_referencia_ticker(pool)).await {
        Ok(taxas) => itens.extend(taxas),
        Err(e) => tracing::warn!("falha ao ler taxas de referência do banco: {e}"),
    }

    match fase("sqlite", portfolio::listar_logic(pool)).await {
        Ok(posicoes) => itens.extend(maiores_ativos(&posicoes, MAX_ATIVOS_CARTEIRA)),
        Err(e) => tracing::warn!("falha ao listar carteira: {e}"),
    }

    TickerDados { itens, obtido_em: chrono::Local::now().to_rfc3339() }
}

#[tauri::command]
pub async fn ticker_dados(db: State<'_, Db>, http: State<'_, HttpState>) -> Result<TickerDados, String> {
    Ok(crate::apm::detalhar("ticker_dados", montar_dados(&db.0, &http)).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn preferencia_lida_sem_configuracao_e_visivel_por_padrao() {
        let pool = pool_migrado().await;
        assert!(preferencia_lida(&pool, CHAVE_PREFERENCIA).await.unwrap());
    }

    #[tokio::test]
    async fn preferencia_lida_devolve_o_que_foi_gravado() {
        let pool = pool_migrado().await;
        gravar_config(&pool, CHAVE_PREFERENCIA, "false").await.unwrap();
        assert!(!preferencia_lida(&pool, CHAVE_PREFERENCIA).await.unwrap());
    }

    #[tokio::test]
    async fn frase_do_dia_e_visivel_por_padrao() {
        let pool = pool_migrado().await;
        assert!(preferencia_lida(&pool, CHAVE_FRASE).await.unwrap());
    }

    #[tokio::test]
    async fn desligar_a_frase_nao_desliga_as_cotacoes() {
        let pool = pool_migrado().await;
        gravar_config(&pool, CHAVE_FRASE, "false").await.unwrap();
        assert!(!preferencia_lida(&pool, CHAVE_FRASE).await.unwrap());
        assert!(preferencia_lida(&pool, CHAVE_PREFERENCIA).await.unwrap());
    }

    #[test]
    fn item_moeda_converte_taxa_para_centavos_arredondando() {
        let taxa = conversor::TaxaConversor {
            taxa_brl_nanos: 5_432_100_000,
            taxa_anterior_brl_nanos: None,
            fonte_nome: "Banco Central do Brasil (PTAX)".to_string(),
            fonte_url: "https://www.bcb.gov.br/estabilidadefinanceira/historicocotacoes".to_string(),
        };
        let item = item_moeda("Dólar", &taxa, "2026-09-20T10:00:00-03:00", "USD").unwrap();
        assert_eq!(item.valor_centavos, 543);
        assert_eq!(item.lote, 1);
        assert_eq!(item.unidade, "R$");
        assert_eq!(item.fonte_nome.as_deref(), Some("Banco Central do Brasil (PTAX)"));
        assert_eq!(item.obtido_em.as_deref(), Some("2026-09-20T10:00:00-03:00"));
    }

    #[test]
    fn moeda_forte_fica_no_lote_de_uma_unidade() {
        // USD 5,1986 (PTAX do cache real, 2026-09-25).
        assert_eq!(lote_e_valor(5_198_600_000), Some((1, 520)));
    }

    #[test]
    fn peso_argentino_vira_lote_de_1000_e_nunca_zero() {
        // ARS 0,00336822 (cache real): 1 daria "R$ 0,00" e 100, R$ 0,34.
        assert_eq!(lote_e_valor(3_368_220), Some((1_000, 337)));
    }

    #[test]
    fn iene_vira_lote_de_100_como_os_bancos_cotam() {
        // JPY 0,03301 (PTAX do cache real): 100 ienes = R$ 3,30.
        assert_eq!(lote_e_valor(33_010_000), Some((100, 330)));
    }

    #[test]
    fn moeda_entre_dez_centavos_e_um_real_pula_do_1_para_o_100() {
        // Yuan 0,773584 e peso uruguaio 0,125796 (cache real): sem lote 10.
        assert_eq!(lote_e_valor(773_584_000), Some((100, 7_736)));
        assert_eq!(lote_e_valor(125_796_000), Some((100, 1_258)));
    }

    #[test]
    fn moedas_fracas_sobem_de_dez_em_dez_ate_chegar_a_um_real() {
        // Won, peso chileno e peso colombiano (cache real) ficam em 1.000.
        assert_eq!(lote_e_valor(3_828_890), Some((1_000, 383)));
        assert_eq!(lote_e_valor(5_387_000), Some((1_000, 539)));
        assert_eq!(lote_e_valor(1_550_980), Some((1_000, 155)));
        // Guarani ~0,00013: 1.000 dá R$ 0,13, então 10.000 = R$ 1,30.
        assert_eq!(lote_e_valor(130_000), Some((10_000, 130)));
    }

    #[test]
    fn taxa_zero_ou_infima_para_no_lote_maximo_sem_girar_para_sempre() {
        assert_eq!(lote_e_valor(0), Some((LOTE_MAXIMO, 0)));
        assert_eq!(lote_e_valor(1), Some((LOTE_MAXIMO, 0)));
    }

    #[test]
    fn fronteira_de_um_real_usa_o_valor_arredondado_a_centavos() {
        assert_eq!(lote_e_valor(1_000_000_000), Some((1, 100)), "R$ 1,00 exato fica em 1 unidade");
        assert_eq!(lote_e_valor(995_000_000), Some((1, 100)), "R$ 0,995 arredonda para R$ 1,00");
        assert_eq!(lote_e_valor(994_999_999), Some((100, 9_950)), "R$ 0,9949… daria R$ 0,99: vai ao lote de 100");
        assert_eq!(lote_e_valor(10_000_000), Some((100, 100)), "100 × R$ 0,01 = R$ 1,00 exato fica no 100");
        assert_eq!(lote_e_valor(9_949_999), Some((1_000, 995)), "100 daria R$ 0,99: vai ao 1.000");
    }

    #[test]
    fn item_do_peso_argentino_leva_o_lote_para_a_tela() {
        let taxa = conversor::TaxaConversor {
            taxa_brl_nanos: 3_368_220,
            taxa_anterior_brl_nanos: None,
            fonte_nome: "f".into(),
            fonte_url: "u".into(),
        };
        let item = item_moeda("Peso Argentino", &taxa, "agora", "ARS").unwrap();
        assert_eq!((item.lote, item.valor_centavos), (1_000, 337));
        let json = serde_json::to_value(&item).unwrap();
        assert!(json["lote"].is_i64() && json["valorCentavos"].is_i64());
    }

    fn cotacao_yahoo(preco_centavos: i64, moeda: &str) -> portfolio::cotacoes::CotacaoBruta {
        portfolio::cotacoes::CotacaoBruta {
            preco_centavos,
            moeda: moeda.to_string(),
            fonte_nome: "Yahoo Finance".to_string(),
            fonte_url: "https://finance.yahoo.com/quote/BTC-USD".to_string(),
            fechamento_anterior_centavos: None,
        }
    }

    fn dolar(taxa_brl_nanos: i64) -> conversor::TaxaConversor {
        conversor::TaxaConversor {
            taxa_brl_nanos,
            taxa_anterior_brl_nanos: None,
            fonte_nome: "Banco Central do Brasil (PTAX)".to_string(),
            fonte_url: "https://www.bcb.gov.br/estabilidadefinanceira/historicocotacoes".to_string(),
        }
    }

    #[test]
    fn variacao_em_pontos_base_arredonda_meio_para_cima_e_recusa_base_invalida() {
        assert_eq!(variacao_bps(10_041, 10_000), Some(41));
        assert_eq!(variacao_bps(9_877, 10_000), Some(-123));
        assert_eq!(variacao_bps(100_005, 100_000), Some(1), "0,5 bp arredonda para longe de zero");
        assert_eq!(variacao_bps(10_000, 10_000), Some(0));
        assert_eq!(variacao_bps(10_000, 0), None);
        assert_eq!(variacao_bps(10_000, -5), None);
    }

    #[test]
    fn moeda_varia_desde_o_fechamento_anterior_e_sem_ele_nao_inventa() {
        let mut taxa = dolar(5_020_500_000);
        assert_eq!(item_moeda("Dólar", &taxa, "agora", "USD").unwrap().variacao_bps, None);
        taxa.taxa_anterior_brl_nanos = Some(5_000_000_000);
        let item = item_moeda("Dólar", &taxa, "agora", "USD").unwrap();
        assert_eq!(item.variacao_bps, Some(41));
        assert_eq!(serde_json::to_value(&item).unwrap()["variacaoBps"], 41);
    }

    #[test]
    fn indice_varia_pelo_fechamento_anterior_do_yahoo() {
        let mut ibov = cotacao_yahoo(11_000_000, "BRL");
        ibov.fechamento_anterior_centavos = Some(10_000_000);
        let item = item_yahoo("Ibovespa", "pts", ibov, Conversao::Nenhuma, None, "agora", "BRL").unwrap();
        assert_eq!(item.variacao_bps, Some(1_000));
    }

    #[test]
    fn bitcoin_em_reais_varia_junto_com_o_dolar() {
        // BTC +1% em dólar e dólar +1%: em reais, +2,01%.
        let mut btc = cotacao_yahoo(10_100_000, "USD");
        btc.fechamento_anterior_centavos = Some(10_000_000);
        let mut usd = dolar(5_050_000_000);
        usd.taxa_anterior_brl_nanos = Some(5_000_000_000);
        let item =
            item_yahoo("Bitcoin", "R$", btc.clone(), Conversao::DolarParaReal, Some(&usd), "agora", "BTC").unwrap();
        assert_eq!(item.variacao_bps, Some(201));
        // Sem o dólar de ontem, a variação em reais seria chute: fica sem.
        usd.taxa_anterior_brl_nanos = None;
        let item = item_yahoo("Bitcoin", "R$", btc, Conversao::DolarParaReal, Some(&usd), "agora", "BTC").unwrap();
        assert_eq!(item.variacao_bps, None);
    }

    #[test]
    fn bitcoin_busca_btc_usd_e_converte_para_real() {
        // BTC-BRL saiu do Yahoo ("symbol may be delisted", set/2026) — o par
        // em reais não existe mais; só o em dólar.
        let bitcoin = ATIVOS_YAHOO_TICKER.iter().find(|(rotulo, ..)| *rotulo == "Bitcoin").expect("Bitcoin no ticker");
        assert_eq!(bitcoin.1, "BTC-USD");
        assert_eq!(bitcoin.2, "R$");
        assert_eq!(bitcoin.3, Conversao::DolarParaReal);
    }

    #[test]
    fn item_yahoo_em_dolar_multiplica_pela_taxa_do_dolar_e_cita_as_duas_fontes() {
        let item = item_yahoo(
            "Bitcoin",
            "R$",
            cotacao_yahoo(8_548_210, "USD"),
            Conversao::DolarParaReal,
            Some(&dolar(5_500_000_000)),
            "2026-09-23T10:00:00-03:00",
            "BTC",
        )
        .unwrap();

        assert_eq!(item.valor_centavos, 47_015_155);
        assert_eq!(item.unidade, "R$");
        assert_eq!(item.fonte_nome.as_deref(), Some("Yahoo Finance × Banco Central do Brasil (PTAX)"));
        assert_eq!(item.fonte_url.as_deref(), Some("https://finance.yahoo.com/quote/BTC-USD"));
    }

    #[test]
    fn item_yahoo_em_dolar_sem_taxa_do_dolar_falha_em_vez_de_mostrar_dolar_como_real() {
        let erro = item_yahoo(
            "Bitcoin",
            "R$",
            cotacao_yahoo(8_548_210, "USD"),
            Conversao::DolarParaReal,
            None,
            "2026-09-23T10:00:00-03:00",
            "BTC",
        )
        .unwrap_err();
        assert!(erro.contains("Dólar"), "{erro}");
    }

    #[test]
    fn item_yahoo_sem_conversao_mantem_o_preco() {
        let item =
            item_yahoo("Ibovespa", "pts", cotacao_yahoo(14_512_300, "BRL"), Conversao::Nenhuma, None, "agora", "BRL")
                .unwrap();
        assert_eq!(item.valor_centavos, 14_512_300);
        assert_eq!(item.fonte_nome.as_deref(), Some("Yahoo Finance"));
    }

    fn posicao(
        ticker: &str,
        preco_atual_centavos: Option<i64>,
        valor_atual_brl: Option<i64>,
    ) -> portfolio::PosicaoComCotacao {
        portfolio::PosicaoComCotacao {
            id: ticker.to_string(),
            tipo: "acao".to_string(),
            ticker: ticker.to_string(),
            ticker_global: None,
            quantidade_micros: 1_000_000,
            preco_medio_centavos: 1000,
            moeda: "BRL".to_string(),
            preco_atual_centavos,
            valor_atual_centavos: preco_atual_centavos,
            valor_atual_centavos_brl: valor_atual_brl,
            lucro_prejuizo_centavos_brl: None,
            cotacao_obtida_em: None,
            cotacao_fonte_nome: None,
            cotacao_fonte_url: None,
            controlado_b3: false,
            valor_liquido_centavos: None,
            ir_estimado_centavos: None,
            custodia_estimada_centavos: None,
            lotes_liquido: None,
        }
    }

    #[test]
    fn maiores_ativos_ignora_posicao_sem_cotacao_ainda() {
        let posicoes = vec![posicao("PETR4", None, None), posicao("VALE3", Some(6500), Some(650_000))];
        let itens = maiores_ativos(&posicoes, 3);
        assert_eq!(itens.len(), 1);
        assert_eq!(itens[0].rotulo, "VALE3");
        assert_eq!(itens[0].valor_centavos, 6500);
    }

    #[test]
    fn maiores_ativos_ordena_pelo_valor_da_posicao_e_respeita_o_limite() {
        let posicoes = vec![
            posicao("PEQUENA", Some(1000), Some(10_000)),
            posicao("GRANDE", Some(2000), Some(1_000_000)),
            posicao("MEDIA", Some(1500), Some(500_000)),
        ];
        let itens = maiores_ativos(&posicoes, 2);
        assert_eq!(itens.len(), 2);
        assert_eq!(itens[0].rotulo, "GRANDE");
        assert_eq!(itens[1].rotulo, "MEDIA");
    }

    // decisão D-VG-16 de 03/11: bandeira da bolsa ou emblema em toda cotação, inclusive os ativos da carteira
    #[test]
    fn maiores_ativos_define_marcador_por_tipo() {
        let mut p_acao = posicao("PETR4", Some(3000), Some(300_000));
        p_acao.tipo = "acao".to_string();

        let mut p_us = posicao("AAPL", Some(20000), Some(200_000));
        p_us.tipo = "acao_us".to_string();
        p_us.moeda = "USD".to_string();

        let mut p_eth = posicao("ETH", Some(1500000), Some(150_000));
        p_eth.tipo = "cripto".to_string();

        let mut p_btc = posicao("BTC", Some(50000000), Some(500_000));
        p_btc.tipo = "cripto".to_string();

        let itens = maiores_ativos(&[p_btc, p_acao, p_us, p_eth], 4);
        assert_eq!(itens[0].rotulo, "BTC");
        assert_eq!(itens[0].marcador.as_deref(), Some("BTC"));
        assert_eq!(itens[1].rotulo, "PETR4");
        assert_eq!(itens[1].marcador.as_deref(), Some("BRL"));
        assert_eq!(itens[2].rotulo, "AAPL");
        assert_eq!(itens[2].marcador.as_deref(), Some("USD"));
        assert_eq!(itens[3].rotulo, "ETH");
        assert_eq!(itens[3].marcador.as_deref(), Some("CRIPTO"));
    }

    async fn inserir_taxa_referencia(
        pool: &SqlitePool,
        serie: &str,
        codigo_sgs: i64,
        data_referencia: &str,
        valor_micro_pct: i64,
        obtido_em: &str,
    ) {
        sqlx::query(
            "INSERT INTO taxas_referencia (serie, codigo_sgs, data_referencia, valor_micro_pct, fonte_url, obtido_em) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(serie)
        .bind(codigo_sgs)
        .bind(data_referencia)
        .bind(valor_micro_pct)
        .bind("https://api.bcb.gov.br/dados/serie/bcdata.sgs/dados")
        .bind(obtido_em)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn taxas_referencia_ticker_vazia_sem_registros() {
        let pool = pool_migrado().await;
        let itens = taxas_referencia_ticker(&pool).await.unwrap();
        assert!(itens.is_empty());
    }

    #[tokio::test]
    async fn taxas_referencia_ticker_emite_selic_e_cdi_com_marcador_brl_e_urls_oficiais() {
        let pool = pool_migrado().await;
        inserir_taxa_referencia(&pool, "selic_meta", 432, "2026-12-03", 11_750_000, "2026-12-03T12:00:00Z").await;
        inserir_taxa_referencia(&pool, "cdi", 4389, "2026-12-03", 11_650_000, "2026-12-03T12:05:00Z").await;

        let itens = taxas_referencia_ticker(&pool).await.unwrap();
        assert_eq!(itens.len(), 2);

        let selic = &itens[0];
        assert_eq!(selic.rotulo, "SELIC");
        assert_eq!(selic.valor_centavos, 1_175);
        assert_eq!(selic.lote, 1);
        assert_eq!(selic.unidade, "% a.a.");
        assert_eq!(selic.marcador.as_deref(), Some("BRL"));
        assert_eq!(selic.fonte_url.as_deref(), Some(FONTE_SELIC_URL));
        assert_eq!(selic.obtido_em.as_deref(), Some("2026-12-03T12:00:00Z"));
        assert_eq!(selic.variacao_bps, None);

        let cdi = &itens[1];
        assert_eq!(cdi.rotulo, "CDI");
        assert_eq!(cdi.valor_centavos, 1_165);
        assert_eq!(cdi.lote, 1);
        assert_eq!(cdi.unidade, "% a.a.");
        assert_eq!(cdi.marcador.as_deref(), Some("BRL"));
        assert_eq!(cdi.fonte_url.as_deref(), Some(FONTE_CDI_URL));
        assert_eq!(cdi.obtido_em.as_deref(), Some("2026-12-03T12:05:00Z"));
        assert_eq!(cdi.variacao_bps, None);
    }

    #[tokio::test]
    async fn taxas_referencia_ticker_calcula_variacao_bps_quando_ha_registro_anterior() {
        let pool = pool_migrado().await;
        inserir_taxa_referencia(&pool, "selic_meta", 432, "2026-12-01", 10_000_000, "2026-12-01T12:00:00Z").await;
        inserir_taxa_referencia(&pool, "selic_meta", 432, "2026-12-02", 10_500_000, "2026-12-02T12:00:00Z").await;
        inserir_taxa_referencia(&pool, "cdi", 4389, "2026-12-01", 10_000_000, "2026-12-01T12:00:00Z").await;
        inserir_taxa_referencia(&pool, "cdi", 4389, "2026-12-02", 10_000_000, "2026-12-02T12:00:00Z").await;

        let itens = taxas_referencia_ticker(&pool).await.unwrap();
        assert_eq!(itens.len(), 2);
        assert_eq!(itens[0].valor_centavos, 1_050);
        assert_eq!(itens[0].variacao_bps, Some(500));
        assert_eq!(itens[1].valor_centavos, 1_000);
        assert_eq!(itens[1].variacao_bps, Some(0));
    }
}
