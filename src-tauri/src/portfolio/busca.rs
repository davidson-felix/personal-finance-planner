//! Sugestões ao digitar no "Novo ativo": código, nome, tipo e moeda já
//! prontos para gravar. Ações, FIIs, BDRs, ETFs, EUA e cripto vêm da busca
//! do Yahoo (mesma fonte das cotações); títulos do Tesouro vêm do CSV que
//! o app já guarda em cache. O parse é puro e testável; a rede fica numa
//! função fina.

use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::State;

use super::cotacoes::{self, HttpState};

const URL_BUSCA_YAHOO: &str = "https://query2.finance.yahoo.com/v1/finance/search";
/// Busca é interativa: espera menos que a atualização de cotações (15 s).
const TIMEOUT_BUSCA: Duration = Duration::from_secs(5);
const MAX_SUGESTOES: usize = 6;
/// O Yahoo devolve resultados de bolsas que o app não cota; pedimos mais
/// que `MAX_SUGESTOES` para sobrar o suficiente depois do filtro.
const RESULTADOS_PEDIDOS: &str = "15";
const TERMO_MINIMO: usize = 2;
const TERMO_MAXIMO: usize = 40;
/// Códigos de bolsa americana no Yahoo: Nasdaq (NMS/NGM/NCM), NYSE (NYQ),
/// NYSE American (ASE), NYSE Arca (PCX) e Cboe BZX (BTS).
const BOLSAS_EUA: [&str; 7] = ["NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS"];
/// Sufixo numérico dos BDRs na B3 (ex.: AAPL34, IVVB39 é ETF-BDR).
const SUFIXOS_BDR: [&str; 6] = ["31", "32", "33", "34", "35", "39"];

#[derive(Deserialize)]
struct RespostaBusca {
    #[serde(default)]
    quotes: Vec<ResultadoBusca>,
}

#[derive(Deserialize)]
struct ResultadoBusca {
    symbol: String,
    #[serde(rename = "quoteType", default)]
    quote_type: String,
    #[serde(default)]
    exchange: String,
    shortname: Option<String>,
    longname: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SugestaoAtivo {
    /// Código como a carteira grava (`PETR4`, `AAPL`, `BTC-USD`).
    pub simbolo: String,
    pub nome: String,
    pub tipo: &'static str,
    pub moeda: &'static str,
    pub bolsa: &'static str,
}

fn parece_fundo_imobiliario(nome: &str) -> bool {
    let nome = nome.to_lowercase();
    ["fii", "fundo de investimento imob", "fdo inv imob", "imobili"].iter().any(|trecho| nome.contains(trecho))
}

/// Tipo e moeda do app para um resultado do Yahoo; `None` para o que o
/// app não cota (outras bolsas, índices, futuros, cripto fora de USD).
fn classificar(resultado: &ResultadoBusca, nome: &str) -> Option<SugestaoAtivo> {
    let sugestao = |simbolo: &str, tipo, moeda, bolsa| {
        Some(SugestaoAtivo { simbolo: simbolo.to_string(), nome: nome.to_string(), tipo, moeda, bolsa })
    };
    let quote_type = resultado.quote_type.as_str();

    if let Some(codigo) = resultado.symbol.strip_suffix(".SA") {
        // Código da B3 termina em dígito; `PETR4F` (fracionário) e
        // `PETR4Q` são variantes do mesmo papel e só poluiriam a lista.
        if !codigo.ends_with(|c: char| c.is_ascii_digit()) {
            return None;
        }
        return match quote_type {
            "ETF" => sugestao(codigo, "etf_global", "BRL", "B3"),
            "EQUITY" | "MUTUALFUND" if SUFIXOS_BDR.iter().any(|s| codigo.ends_with(s)) => {
                sugestao(codigo, "bdr", "BRL", "B3")
            }
            "EQUITY" | "MUTUALFUND" if parece_fundo_imobiliario(nome) => sugestao(codigo, "fii", "BRL", "B3"),
            "EQUITY" => sugestao(codigo, "acao", "BRL", "B3"),
            _ => None,
        };
    }
    if quote_type == "CRYPTOCURRENCY" && resultado.symbol.ends_with("-USD") {
        return sugestao(&resultado.symbol, "cripto", "USD", "Cripto");
    }
    if BOLSAS_EUA.contains(&resultado.exchange.as_str()) && !resultado.symbol.contains('.') {
        return match quote_type {
            "EQUITY" => sugestao(&resultado.symbol, "acao_us", "USD", "EUA"),
            "ETF" => sugestao(&resultado.symbol, "etf_us", "USD", "EUA"),
            _ => None,
        };
    }
    None
}

fn parsear_busca(corpo: &str) -> Result<Vec<SugestaoAtivo>, String> {
    let resposta: RespostaBusca =
        serde_json::from_str(corpo).map_err(|e| format!("resposta inesperada da busca do Yahoo Finance: {e}"))?;

    let mut sugestoes: Vec<SugestaoAtivo> = Vec::new();
    for resultado in &resposta.quotes {
        let nome = resultado.longname.as_deref().or(resultado.shortname.as_deref()).unwrap_or(&resultado.symbol);
        if let Some(sugestao) = classificar(resultado, nome.trim()) {
            if !sugestoes.iter().any(|s| s.simbolo == sugestao.simbolo) {
                sugestoes.push(sugestao);
            }
        }
        if sugestoes.len() == MAX_SUGESTOES {
            break;
        }
    }
    Ok(sugestoes)
}

async fn buscar_yahoo(client: &reqwest::Client, termo: &str) -> Result<Vec<SugestaoAtivo>, String> {
    // `parse_with_params` codifica o termo digitado (espaço, "&", acento).
    let url = reqwest::Url::parse_with_params(
        URL_BUSCA_YAHOO,
        [("q", termo), ("quotesCount", RESULTADOS_PEDIDOS), ("newsCount", "0"), ("listsCount", "0")],
    )
    .map_err(|e| format!("termo de busca inválido: {e}"))?;
    let corpo = tokio::time::timeout(TIMEOUT_BUSCA, client.get(url).send())
        .await
        .map_err(|_| "tempo esgotado buscando no Yahoo Finance".to_string())?
        .map_err(|e| format!("falha ao buscar no Yahoo Finance: {e}"))?
        .text()
        .await
        .map_err(|e| format!("falha ao ler a busca do Yahoo Finance: {e}"))?;
    parsear_busca(&corpo)
}

/// Termo curto demais (ou longo demais) devolve lista vazia sem ir à rede.
#[tauri::command]
pub async fn portfolio_buscar_ativos(http: State<'_, HttpState>, termo: String) -> Result<Vec<SugestaoAtivo>, String> {
    let termo = termo.trim();
    if !(TERMO_MINIMO..=TERMO_MAXIMO).contains(&termo.chars().count()) {
        return Ok(Vec::new());
    }
    buscar_yahoo(http.client(), termo).await
}

/// Títulos à venda hoje, no formato de código que a cotação procura.
#[tauri::command]
pub async fn portfolio_titulos_tesouro(http: State<'_, HttpState>) -> Result<Vec<cotacoes::TituloTesouro>, String> {
    let bytes = cotacoes::buscar_csv_tesouro(http.client(), &http.cache_dir).await?;
    // Varrer 14 MB de CSV é trabalho pesado de CPU: na vaga, fora da runtime.
    crate::concorrencia::bloqueante_com_vaga(move || cotacoes::listar_titulos_tesouro(&bytes)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESPOSTA: &str = r#"{"quotes":[
        {"symbol":"PETR4.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"PETROBRAS   PN","longname":"Petróleo Brasileiro S.A. - Petrobras"},
        {"symbol":"HGLG11.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"FII CSHG LOG CI","longname":"CSHG Logística - Fundo de Investimento Imobiliário"},
        {"symbol":"AAPL34.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"APPLE DRN"},
        {"symbol":"IVVB11.SA","quoteType":"ETF","exchange":"SAO","shortname":"ISHARES S&P 500 CI"},
        {"symbol":"AAPL","quoteType":"EQUITY","exchange":"NMS","shortname":"Apple Inc.","longname":"Apple Inc."},
        {"symbol":"VOO","quoteType":"ETF","exchange":"PCX","shortname":"Vanguard S&P 500 ETF"},
        {"symbol":"BTC-USD","quoteType":"CRYPTOCURRENCY","exchange":"CCC","shortname":"Bitcoin USD"},
        {"symbol":"BTC-EUR","quoteType":"CRYPTOCURRENCY","exchange":"CCC","shortname":"Bitcoin EUR"},
        {"symbol":"VOD.L","quoteType":"EQUITY","exchange":"LSE","shortname":"VODAFONE GROUP"},
        {"symbol":"^BVSP","quoteType":"INDEX","exchange":"SAO","shortname":"IBOVESPA"}
    ]}"#;

    fn tipos(sugestoes: &[SugestaoAtivo]) -> Vec<(&str, &str, &str)> {
        sugestoes.iter().map(|s| (s.simbolo.as_str(), s.tipo, s.moeda)).collect()
    }

    #[test]
    fn classifica_cada_resultado_no_tipo_e_moeda_do_app() {
        let todas = parsear_busca(RESPOSTA).unwrap();
        // MAX_SUGESTOES corta em 6; confere os 6 primeiros aceitos.
        assert_eq!(
            tipos(&todas),
            vec![
                ("PETR4", "acao", "BRL"),
                ("HGLG11", "fii", "BRL"),
                ("AAPL34", "bdr", "BRL"),
                ("IVVB11", "etf_global", "BRL"),
                ("AAPL", "acao_us", "USD"),
                ("VOO", "etf_us", "USD"),
            ]
        );
        assert_eq!(todas[0].nome, "Petróleo Brasileiro S.A. - Petrobras", "prefere o nome longo");
        assert_eq!(todas[2].nome, "APPLE DRN", "sem nome longo usa o curto");
    }

    #[test]
    fn cripto_so_entra_cotada_em_dolar_e_outras_bolsas_ficam_de_fora() {
        let corpo = r#"{"quotes":[
            {"symbol":"BTC-EUR","quoteType":"CRYPTOCURRENCY","exchange":"CCC","shortname":"Bitcoin EUR"},
            {"symbol":"BTC-USD","quoteType":"CRYPTOCURRENCY","exchange":"CCC","shortname":"Bitcoin USD"},
            {"symbol":"VOD.L","quoteType":"EQUITY","exchange":"LSE","shortname":"VODAFONE"},
            {"symbol":"^BVSP","quoteType":"INDEX","exchange":"SAO","shortname":"IBOVESPA"},
            {"symbol":"GC=F","quoteType":"FUTURE","exchange":"CMX","shortname":"Gold"}
        ]}"#;
        assert_eq!(tipos(&parsear_busca(corpo).unwrap()), vec![("BTC-USD", "cripto", "USD")]);
    }

    #[test]
    fn resultado_repetido_ou_variante_da_b3_aparece_uma_vez() {
        let corpo = r#"{"quotes":[
            {"symbol":"PETR4.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"PETROBRAS PN"},
            {"symbol":"PETR4.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"PETROBRAS PN"},
            {"symbol":"PETR4F.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"PETROBRAS PN"},
            {"symbol":"PETR4Q.SA","quoteType":"EQUITY","exchange":"SAO","shortname":"PETROBRAS PN"}
        ]}"#;
        assert_eq!(tipos(&parsear_busca(corpo).unwrap()), vec![("PETR4", "acao", "BRL")], "sem repetição nem variante");
    }

    #[test]
    fn resposta_sem_quotes_ou_malformada() {
        assert!(parsear_busca(r#"{"count":0}"#).unwrap().is_empty());
        assert!(parsear_busca("não é json").unwrap_err().contains("Yahoo Finance"));
    }

    #[test]
    fn contrato_json_da_sugestao() {
        let s = &parsear_busca(
            r#"{"quotes":[{"symbol":"AAPL","quoteType":"EQUITY","exchange":"NMS","shortname":"Apple"}]}"#,
        )
        .unwrap()[0];
        let json = serde_json::to_value(s).unwrap();
        let chaves: std::collections::BTreeSet<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(chaves, ["bolsa", "moeda", "nome", "simbolo", "tipo"].into());
    }

    #[test]
    fn busca_de_ativo_com_resposta_corrompida() {
        let err_html = parsear_busca("<!DOCTYPE html><html><body>Error 429</body></html>").unwrap_err();
        assert!(err_html.contains("Yahoo Finance"));

        let err_cortado = parsear_busca(r#"{"quotes":[{"symbol":"AAPL""#).unwrap_err();
        assert!(err_cortado.contains("Yahoo Finance"));

        assert!(parsear_busca(r#"{"quotes":[]}"#).unwrap().is_empty());

        let err_sem_symbol = parsear_busca(r#"{"quotes":[{"quoteType":"EQUITY"}]}"#).unwrap_err();
        assert!(err_sem_symbol.contains("Yahoo Finance"));

        // Símbolos com caracteres reservados (^, =, .) e bolsas não mapeadas são filtrados
        let reservados = r#"{"quotes":[
            {"symbol":"^BVSP","quoteType":"INDEX","exchange":"SAO","shortname":"Ibov"},
            {"symbol":"GC=F","quoteType":"FUTURE","exchange":"CMX","shortname":"Gold"},
            {"symbol":"BRK.B","quoteType":"EQUITY","exchange":"NYQ","shortname":"Berkshire"}
        ]}"#;
        let resultado = parsear_busca(reservados).unwrap();
        assert!(resultado.is_empty(), "índices, futuros e símbolos com ponto são filtrados sem pânico");
    }
}
