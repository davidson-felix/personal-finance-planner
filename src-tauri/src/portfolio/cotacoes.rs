//! Motor de cotação do módulo de carteira: uma função de busca (rede) e
//! uma função de parse (pura, testável) por fonte, mesmo padrão de
//! separação já usado em `extracao::processar_saida` — nunca panica em
//! resposta malformada, sempre `Result<_, String>` com mensagem amigável.

use chrono::{Datelike, Local, NaiveDate, Weekday};

use super::decimal::decimal_para_inteiro;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(15);
const URL_TESOURO_CSV: &str = "https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv";
const URL_PTAX: &str = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.1/dados/ultimos/1?formato=json";
const NOME_CACHE_TESOURO: &str = "tesouro_direto_cache.csv";
/// Moedas que `portfolio_ativos.moeda` aceita.
const MOEDAS_SUPORTADAS: [&str; 2] = ["BRL", "USD"];

/// Cliente HTTP compartilhado, gerido pelo Tauri (`handle.manage(...)`) —
/// construído sob demanda (`OnceLock`) na primeira requisição para não atrasar
/// o cold start nem alocar TLS/DNS quando a sessão não consulta rede.
/// `cache_dir` é o `app_data_dir()`, mesma pasta onde o SQLite já mora.
pub struct HttpState {
    client: OnceLock<reqwest::Client>,
    pub cache_dir: PathBuf,
}

impl HttpState {
    pub fn new(cache_dir: PathBuf) -> Self {
        Self { client: OnceLock::new(), cache_dir }
    }

    #[cfg(test)]
    pub fn com_client(client: reqwest::Client, cache_dir: PathBuf) -> Self {
        let cell = OnceLock::new();
        let _ = cell.set(client);
        Self { client: cell, cache_dir }
    }

    pub fn client(&self) -> &reqwest::Client {
        self.client.get_or_init(|| {
            reqwest::Client::builder()
                .timeout(TIMEOUT)
                // Yahoo Finance devolve 429 pra requisição sem User-Agent
                // de navegador (não é rate limit de verdade) — sem isso
                // toda cotação de ação/FII/BDR/ETF falha.
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
                .build()
                .expect("cliente HTTP deve construir")
        })
    }
}

#[derive(Debug, Clone)]
pub struct CotacaoBruta {
    pub preco_centavos: i64,
    pub moeda: String,
    pub fonte_nome: String,
    pub fonte_url: String,
    /// Fechamento do pregão anterior (`chartPreviousClose` do Yahoo), para a
    /// variação do dia no ticker. `None` quando a fonte não informa.
    pub fechamento_anterior_centavos: Option<i64>,
}

pub struct TaxaBruta {
    pub taxa_micros: i64,
    pub fonte_nome: String,
    pub fonte_url: String,
}

// ---------------------------------------------------------------------
// Yahoo Finance — B3 (ticker + ".SA") ou internacional (ticker puro).
// ---------------------------------------------------------------------

#[derive(Deserialize)]
struct YahooResposta {
    chart: YahooChart,
}
#[derive(Deserialize)]
struct YahooChart {
    result: Option<Vec<YahooResult>>,
}
#[derive(Deserialize)]
struct YahooResult {
    meta: YahooMeta,
}
#[derive(Deserialize)]
struct YahooMeta {
    /// Lido cru (o texto do número JSON) para virar centavos sem `f64`.
    #[serde(rename = "regularMarketPrice")]
    regular_market_price: Option<Box<RawValue>>,
    currency: Option<String>,
    #[serde(rename = "chartPreviousClose")]
    chart_previous_close: Option<Box<RawValue>>,
}

fn url_yahoo(simbolo: &str) -> String {
    format!("https://query1.finance.yahoo.com/v8/finance/chart/{simbolo}?range=5d&interval=1d")
}

/// Página pública do ativo — é o que a auditoria abre. A URL da API devolve
/// JSON cru, que não serve pra conferir o preço de olho. `^` (índices) e `=`
/// (futuros, ex.: `GC=F`) são os únicos caracteres reservados nos símbolos
/// usados pelo app.
fn url_referencia_yahoo(simbolo: &str) -> String {
    format!("https://finance.yahoo.com/quote/{}", simbolo.replace('^', "%5E").replace('=', "%3D"))
}

fn parsear_resposta_yahoo(corpo: &str, simbolo: &str) -> Result<CotacaoBruta, String> {
    let resp: YahooResposta =
        serde_json::from_str(corpo).map_err(|e| format!("resposta inesperada do Yahoo Finance: {e}"))?;
    let resultado = resp
        .chart
        .result
        .and_then(|r| r.into_iter().next())
        .ok_or_else(|| format!("código não encontrado: {simbolo}"))?;
    // Yahoo devolve 0/ausente pra símbolo inexistente — 0 num preço
    // passaria por dado real, então trata como "não encontrado".
    let bruto = resultado.meta.regular_market_price.ok_or_else(|| format!("código não encontrado: {simbolo}"))?;
    let preco_centavos = decimal_para_inteiro(bruto.get(), 2, '.')
        .ok_or_else(|| format!("preço inesperado do Yahoo Finance: {}", bruto.get()))?;
    if preco_centavos <= 0 {
        // Positivo mas abaixo de meio centavo (cripto de fração de centavo)
        // não cabe em centavos; zero ou negativo é símbolo inexistente.
        let positivo = decimal_para_inteiro(bruto.get(), 8, '.').is_some_and(|p| p > 0);
        return Err(if positivo {
            format!("preço de {simbolo} abaixo de 1 centavo não é suportado")
        } else {
            format!("código não encontrado: {simbolo}")
        });
    }
    let fechamento_anterior_centavos = resultado
        .meta
        .chart_previous_close
        .and_then(|bruto| decimal_para_inteiro(bruto.get(), 2, '.'))
        .filter(|centavos| *centavos > 0);
    let moeda = resultado.meta.currency.unwrap_or_else(|| "BRL".to_string());
    if !MOEDAS_SUPORTADAS.contains(&moeda.as_str()) {
        return Err(format!("{simbolo} é cotado em {moeda}; só BRL e USD são suportados"));
    }

    Ok(CotacaoBruta {
        preco_centavos,
        moeda,
        fonte_nome: "Yahoo Finance".to_string(),
        fonte_url: url_referencia_yahoo(simbolo),
        fechamento_anterior_centavos,
    })
}

pub async fn buscar_yahoo(client: &reqwest::Client, simbolo: &str) -> Result<CotacaoBruta, String> {
    let corpo = tokio::time::timeout(TIMEOUT, client.get(url_yahoo(simbolo)).send())
        .await
        .map_err(|_| format!("tempo esgotado consultando Yahoo Finance ({simbolo})"))?
        .map_err(|e| format!("falha ao consultar Yahoo Finance: {e}"))?
        .text()
        .await
        .map_err(|e| format!("falha ao ler resposta do Yahoo Finance: {e}"))?;
    parsear_resposta_yahoo(&corpo, simbolo)
}

// ---------------------------------------------------------------------
// PTAX — Banco Central, série 1 do SGS (dólar comercial venda).
// ---------------------------------------------------------------------

#[derive(Deserialize)]
struct SgsItem {
    valor: String,
}

fn parsear_resposta_ptax(corpo: &str) -> Result<TaxaBruta, String> {
    let itens: Vec<SgsItem> =
        serde_json::from_str(corpo).map_err(|e| format!("resposta inesperada do Banco Central (SGS): {e}"))?;
    let item = itens.first().ok_or_else(|| "Banco Central não devolveu cotação".to_string())?;
    let taxa_micros = decimal_para_inteiro(&item.valor, 6, '.')
        .filter(|t| *t > 0)
        .ok_or_else(|| format!("valor de PTAX inesperado: {}", item.valor))?;

    Ok(TaxaBruta {
        taxa_micros,
        fonte_nome: "Banco Central do Brasil (PTAX, série 1)".to_string(),
        fonte_url: URL_PTAX.to_string(),
    })
}

pub async fn buscar_ptax(client: &reqwest::Client) -> Result<TaxaBruta, String> {
    let corpo = tokio::time::timeout(TIMEOUT, client.get(URL_PTAX).send())
        .await
        .map_err(|_| "tempo esgotado consultando o Banco Central".to_string())?
        .map_err(|e| format!("falha ao consultar o Banco Central: {e}"))?
        .text()
        .await
        .map_err(|e| format!("falha ao ler resposta do Banco Central: {e}"))?;
    parsear_resposta_ptax(&corpo)
}

// ---------------------------------------------------------------------
// Tesouro Direto — CSV do Tesouro Transparente (não há API JSON oficial).
//
// Um único arquivo com TODO o histórico desde sempre (>10MB), delimitado
// por ';', em Latin-1 (ISO-8859-1 — tratado aqui como windows-1252, que é
// um superconjunto compatível pros caracteres acentuados do português).
// Colunas confirmadas por amostragem real em 2026-09:
//   Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;
//   Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha
//
// Não existe código curto oficial de título — o `ticker` de um ativo
// tesouro_direto é uma convenção deste módulo: "<Tipo Titulo> <vencimento
// ISO>", ex. "Tesouro Selic 2031-03-01". O sufixo de data é sempre o
// último token, sempre em formato ISO (10 caracteres, 2 hifens), o que
// permite separar de volta mesmo tipos com várias palavras ("Tesouro
// IPCA+ com Juros Semestrais 2035-05-15").
//
// Usa "PU Venda Manha" (preço de venda) pra valorizar a posição: é o que
// o título renderia se vendido hoje ao Tesouro — mais relevante pra saber
// quanto vale a posição do que o preço de compra de um título novo.
// ---------------------------------------------------------------------

fn dividir_ticker_tesouro(ticker: &str) -> Option<(&str, &str)> {
    let (tipo, data_iso) = ticker.rsplit_once(' ')?;
    let parece_data_iso = data_iso.len() == 10 && data_iso.chars().filter(|c| *c == '-').count() == 2;
    parece_data_iso.then_some((tipo, data_iso))
}

fn data_iso_para_br(data_iso: &str) -> Option<String> {
    let (ano, resto) = data_iso.split_once('-')?;
    let (mes, dia) = resto.split_once('-')?;
    Some(format!("{dia}/{mes}/{ano}"))
}

/// `DD/MM/YYYY` -> `AAAAMMDD` como número: compara datas sem alocar (a
/// comparação direta de `DD/MM/YYYY` como texto daria dezembro depois de
/// janeiro do ano seguinte).
fn data_br_numero(data_br: &str) -> Option<u32> {
    let mut partes = data_br.split('/');
    let dia: u32 = partes.next()?.parse().ok()?;
    let mes: u32 = partes.next()?.parse().ok()?;
    let ano: u32 = partes.next()?.parse().ok()?;
    // Ordenação por data só faz sentido para datas plausíveis: lixo no CSV
    // não pode dar a volta no u32 e eleger uma data antiga como a mais recente.
    if ano > 9999 || !(1..=12).contains(&mes) || !(1..=31).contains(&dia) {
        return None;
    }
    Some(ano * 10_000 + mes * 100 + dia)
}

/// `DD/MM/YYYY` -> `AAAA-MM-DD`.
fn data_br_para_iso(data_br: &str) -> Option<String> {
    let mut partes = data_br.split('/');
    let (dia, mes, ano) = (partes.next()?, partes.next()?, partes.next()?);
    Some(format!("{ano}-{mes}-{dia}"))
}

/// Campos de uma linha do CSV que interessam: tipo, vencimento, data-base e
/// "PU Venda Manha". Sem `Vec` por linha; linha com menos de 8 campos sai.
fn campos_tesouro(linha: &str) -> Option<(&str, &str, &str, &str)> {
    let mut campos = linha.split(';');
    let (tipo, vencimento, data_base) = (campos.next()?, campos.next()?, campos.next()?);
    let pu_venda = campos.nth(3)?;
    campos.next()?; // "PU Base Manha": a linha precisa ter os 8 campos
    Some((tipo, vencimento, data_base, pu_venda))
}

fn decodificar_csv_tesouro(bytes: &[u8]) -> Result<std::borrow::Cow<'_, str>, String> {
    let (corpo, _, teve_erro) = encoding_rs::WINDOWS_1252.decode(bytes);
    if teve_erro {
        return Err("CSV do Tesouro Direto com bytes inválidos".to_string());
    }
    Ok(corpo)
}

fn cotacao_tesouro(preco_centavos: i64) -> CotacaoBruta {
    CotacaoBruta {
        preco_centavos,
        moeda: "BRL".to_string(),
        fonte_nome: "Tesouro Transparente".to_string(),
        fonte_url: URL_TESOURO_CSV.to_string(),
        fechamento_anterior_centavos: None,
    }
}

/// Um título pedido: (tipo, vencimento `DD/MM/AAAA`, melhor `(data AAAAMMDD, preço)` até agora),
/// ou o erro do ticker malformado.
type Procurado<'a> = Result<(&'a str, String, Option<(u32, i64)>), String>;

/// Cota vários títulos numa **única** varredura do CSV (14 MB, ~180 mil
/// linhas): o preço de cada um é o "PU Venda Manha" da data-base mais recente.
/// Devolve um resultado por ticker, na mesma ordem. Síncrona e pesada: quem
/// chama da runtime passa por `bloqueante_com_vaga`.
pub(crate) fn cotar_titulos_tesouro(bytes: &[u8], tickers: &[&str]) -> Vec<Result<CotacaoBruta, String>> {
    let mut procurados: Vec<Procurado<'_>> = tickers
        .iter()
        .map(|ticker| {
            let (tipo, vencimento_iso) = dividir_ticker_tesouro(ticker)
                .ok_or_else(|| format!("ticker de Tesouro Direto em formato inesperado: {ticker}"))?;
            let vencimento_br = data_iso_para_br(vencimento_iso)
                .ok_or_else(|| format!("data de vencimento inválida: {vencimento_iso}"))?;
            Ok((tipo, vencimento_br, None))
        })
        .collect();

    if procurados.iter().any(Result::is_ok) {
        let corpo = match decodificar_csv_tesouro(bytes) {
            Ok(corpo) => corpo,
            Err(e) => return tickers.iter().map(|_| Err(e.clone())).collect(),
        };
        for linha in corpo.lines().skip(1) {
            let Some((tipo, vencimento, data_base, pu_venda)) = campos_tesouro(linha) else { continue };
            for (tipo_procurado, vencimento_br, melhor) in procurados.iter_mut().flatten() {
                if tipo != *tipo_procurado || vencimento != vencimento_br.as_str() {
                    continue;
                }
                let Some(data) = data_br_numero(data_base) else { continue };
                if melhor.is_some_and(|(atual, _)| data <= atual) {
                    continue;
                }
                if let Some(preco) = decimal_para_inteiro(pu_venda, 2, ',').filter(|p| *p > 0) {
                    *melhor = Some((data, preco));
                }
            }
        }
    }

    procurados
        .into_iter()
        .map(|procurado| {
            let (tipo, vencimento_br, melhor) = procurado?;
            melhor
                .map(|(_, preco)| cotacao_tesouro(preco))
                .ok_or_else(|| format!("título não encontrado no Tesouro Transparente: {tipo} ({vencimento_br})"))
        })
        .collect()
}

/// Um título só — os testes comparam com a varredura em lote.
#[cfg(test)]
pub(crate) fn parsear_resposta_tesouro(bytes: &[u8], ticker: &str) -> Result<CotacaoBruta, String> {
    cotar_titulos_tesouro(bytes, &[ticker])
        .pop()
        .unwrap_or_else(|| Err(format!("título não encontrado no Tesouro Transparente: {ticker}")))
}

/// Um título negociável, com o `ticker` no formato que
/// `parsear_resposta_tesouro` procura ("Tesouro Selic 2031-03-01").
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TituloTesouro {
    pub ticker: String,
    pub titulo: String,
    /// `AAAA-MM-DD`.
    pub vencimento: String,
}

/// Títulos da data-base mais recente do CSV — os que o Tesouro ainda
/// precifica hoje. Vencidos saem sozinhos porque não têm linha nessa data.
/// Uma varredura; só as linhas da data mais recente viram `String`. Síncrona e
/// pesada: quem chama da runtime passa por `bloqueante_com_vaga`.
pub(crate) fn listar_titulos_tesouro(bytes: &[u8]) -> Result<Vec<TituloTesouro>, String> {
    let corpo = decodificar_csv_tesouro(bytes)?;

    let mut mais_recente = 0u32;
    let mut da_data: Vec<(&str, &str)> = Vec::new(); // (título, vencimento DD/MM/AAAA)
    for linha in corpo.lines().skip(1) {
        let Some((titulo, vencimento, data_base, _)) = campos_tesouro(linha) else { continue };
        let Some(data) = data_br_numero(data_base) else { continue };
        if data_br_numero(vencimento).is_none() || data < mais_recente {
            continue;
        }
        if data > mais_recente {
            mais_recente = data;
            da_data.clear();
        }
        da_data.push((titulo, vencimento));
    }

    let mut titulos: Vec<TituloTesouro> = da_data
        .into_iter()
        .filter_map(|(titulo, vencimento_br)| {
            let titulo = titulo.trim().to_string();
            let vencimento = data_br_para_iso(vencimento_br)?;
            Some(TituloTesouro { ticker: format!("{titulo} {vencimento}"), titulo, vencimento })
        })
        .collect();
    titulos.sort_by(|a, b| a.titulo.cmp(&b.titulo).then_with(|| a.vencimento.cmp(&b.vencimento)));
    titulos.dedup_by(|a, b| a.ticker == b.ticker);

    if titulos.is_empty() {
        return Err("CSV do Tesouro Direto sem títulos".to_string());
    }
    Ok(titulos)
}

/// Fim de semana "rola" pro último dia útil (sexta) — só o caso pedido
/// explicitamente, sem calendário de feriados.
///
/// `pub(crate)`: reaproveitado por `conversor` (cache diário das taxas
/// PTAX de todas as moedas), mesma regra de validade do cache do Tesouro.
pub(crate) fn data_valida_para_cache(hoje: NaiveDate) -> NaiveDate {
    match hoje.weekday() {
        Weekday::Sat => hoje - chrono::Duration::days(1),
        Weekday::Sun => hoje - chrono::Duration::days(2),
        _ => hoje,
    }
}

/// Cache "válido" = arquivo existe e foi modificado no dia esperado (hoje,
/// ou o último dia útil se hoje for fim de semana) ou depois.
pub(crate) fn cache_valido(caminho: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(caminho) else { return false };
    let Ok(modificado) = meta.modified() else { return false };
    let modificado_local: chrono::DateTime<Local> = modificado.into();
    modificado_local.date_naive() >= data_valida_para_cache(Local::now().date_naive())
}

const NOME_LAST_MODIFIED_TESOURO: &str = "tesouro_direto_cache.last-modified";
const TIMEOUT_HEAD: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AcaoCache {
    UsarCache,
    Baixar,
}

/// Baixa os 14 MB só quando o Tesouro publicou um arquivo novo. Sem
/// resposta do `HEAD` (ou sem o cabeçalho), vale a regra antiga: um por dia.
pub(crate) fn decidir_cache(
    tem_cache: bool,
    cache_de_hoje: bool,
    guardado: Option<&str>,
    remoto: Option<&str>,
) -> AcaoCache {
    match (tem_cache, guardado, remoto) {
        (false, _, _) => AcaoCache::Baixar,
        (true, Some(g), Some(r)) if g == r => AcaoCache::UsarCache,
        (true, _, Some(_)) => AcaoCache::Baixar,
        (true, _, None) if cache_de_hoje => AcaoCache::UsarCache,
        (true, _, None) => AcaoCache::Baixar,
    }
}

async fn last_modified_remoto(client: &reqwest::Client, url: &str) -> Option<String> {
    let resposta = tokio::time::timeout(TIMEOUT_HEAD, client.head(url).send()).await.ok()?.ok()?;
    if !resposta.status().is_success() {
        return None;
    }
    resposta.headers().get(reqwest::header::LAST_MODIFIED)?.to_str().ok().map(str::to_string)
}

/// CSV do Tesouro Direto: o cache em disco vale enquanto o `Last-Modified`
/// do Tesouro não muda (abrir o app cedo não prende o preço de ontem o dia
/// todo). Falha ao gravar o cache novo é só logada: os bytes já estão em
/// mãos. O disco (14 MB) vai para a vaga; a rede segue async.
pub(crate) async fn buscar_csv_tesouro(client: &reqwest::Client, cache_dir: &Path) -> Result<Vec<u8>, String> {
    buscar_csv_tesouro_de(client, cache_dir, URL_TESOURO_CSV).await
}

/// [`buscar_csv_tesouro`] com o endereço aberto, para o teste usar um servidor local.
async fn buscar_csv_tesouro_de(client: &reqwest::Client, cache_dir: &Path, url: &str) -> Result<Vec<u8>, String> {
    let caminho_cache = cache_dir.join(NOME_CACHE_TESOURO);
    let caminho_marca = cache_dir.join(NOME_LAST_MODIFIED_TESOURO);

    let (cache, marca) = (caminho_cache.clone(), caminho_marca.clone());
    let (tem_cache, cache_de_hoje, guardado) = crate::concorrencia::bloqueante_com_vaga(move || {
        (cache.is_file(), cache_valido(&cache), std::fs::read_to_string(&marca).ok().map(|s| s.trim().to_string()))
    })
    .await?;
    let remoto = last_modified_remoto(client, url).await;

    if decidir_cache(tem_cache, cache_de_hoje, guardado.as_deref(), remoto.as_deref()) == AcaoCache::UsarCache {
        let cache = caminho_cache.clone();
        if let Ok(bytes) = crate::concorrencia::bloqueante_com_vaga(move || std::fs::read(&cache)).await? {
            return Ok(bytes);
        }
    }

    let resposta = tokio::time::timeout(TIMEOUT, client.get(url).send())
        .await
        .map_err(|_| "tempo esgotado consultando o Tesouro Transparente".to_string())?
        .map_err(|e| format!("falha ao consultar o Tesouro Transparente: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Tesouro Transparente retornou erro HTTP: {e}"))?;
    let marca_nova = resposta
        .headers()
        .get(reqwest::header::LAST_MODIFIED)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or(remoto);
    let bytes =
        resposta.bytes().await.map_err(|e| format!("falha ao ler resposta do Tesouro Transparente: {e}"))?.to_vec();

    // Os bytes entram na vaga e voltam dela: grava sem copiar os 14 MB.
    let pasta = cache_dir.to_path_buf();
    crate::concorrencia::bloqueante_com_vaga(move || {
        let gravou = std::fs::create_dir_all(&pasta).and_then(|()| std::fs::write(&caminho_cache, &bytes));
        match (gravou, marca_nova) {
            (Err(e), _) => tracing::warn!("falha ao gravar cache do Tesouro Direto: {e}"),
            (Ok(()), Some(m)) => {
                if let Err(e) = std::fs::write(&caminho_marca, m) {
                    tracing::warn!("falha ao gravar a marca do cache do Tesouro: {e}");
                }
            }
            // Sem marca, a próxima busca cai na regra de um por dia.
            (Ok(()), None) => {
                let _ = std::fs::remove_file(&caminho_marca);
            }
        }
        bytes
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// Servidor HTTP mínimo (só `std`, sem dependência nova) no lugar do
    /// Tesouro: responde ao HEAD e ao GET e anota o método de cada pedido.
    fn servidor_tesouro(
        last_modified: Option<&'static str>,
        corpo: &'static [u8],
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        servidor_tesouro_com_status("200 OK", last_modified, corpo)
    }

    fn servidor_tesouro_com_status(
        status: &'static str,
        last_modified: Option<&'static str>,
        corpo: &'static [u8],
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/precotaxatesourodireto.csv", listener.local_addr().unwrap());
        let pedidos = Arc::new(Mutex::new(Vec::new()));
        let anotados = pedidos.clone();
        std::thread::spawn(move || {
            for conexao in listener.incoming() {
                let Ok(mut c) = conexao else { continue };
                let mut recebido = Vec::new();
                let mut pedaco = [0u8; 1024];
                while !recebido.windows(4).any(|j| j == b"\r\n\r\n") {
                    match c.read(&mut pedaco) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => recebido.extend_from_slice(&pedaco[..n]),
                    }
                }
                let metodo = String::from_utf8_lossy(&recebido).split(' ').next().unwrap_or_default().to_string();
                anotados.lock().unwrap().push(metodo.clone());
                let marca = last_modified.map(|lm| format!("Last-Modified: {lm}\r\n")).unwrap_or_default();
                let mut resposta =
                    format!("HTTP/1.1 {status}\r\n{marca}Content-Length: {}\r\nConnection: close\r\n\r\n", corpo.len())
                        .into_bytes();
                if metodo != "HEAD" {
                    resposta.extend_from_slice(corpo);
                }
                let _ = c.write_all(&resposta);
            }
        });
        (url, pedidos)
    }

    #[test]
    fn http_state_constroi_cliente_sob_demanda_e_reutiliza_instancia() {
        let tmp = tempfile::tempdir().unwrap();
        let http = HttpState::new(tmp.path().to_path_buf());
        assert!(http.client.get().is_none(), "não deve construir reqwest::Client antes do primeiro uso");

        let primeiro = http.client() as *const reqwest::Client;
        let segundo = http.client() as *const reqwest::Client;
        assert!(http.client.get().is_some());
        assert_eq!(primeiro, segundo, "deve reutilizar a mesma instância do cliente");
    }

    #[test]
    fn decidir_cache_do_tesouro_pelo_last_modified() {
        use AcaoCache::*;
        let lm = "Sat, 10 Oct 2026 10:22:00 GMT";
        assert_eq!(decidir_cache(false, false, None, Some(lm)), Baixar, "sem cache");
        assert_eq!(decidir_cache(true, false, Some(lm), Some(lm)), UsarCache, "mesmo arquivo, mesmo de ontem");
        assert_eq!(decidir_cache(true, true, Some("antigo"), Some(lm)), Baixar, "baixado hoje cedo, mas mudou");
        assert_eq!(decidir_cache(true, true, None, Some(lm)), Baixar, "cache antigo sem marca: baixa uma vez");
        assert_eq!(decidir_cache(true, true, Some(lm), None), UsarCache, "HEAD falhou: regra antiga, é de hoje");
        assert_eq!(decidir_cache(true, false, Some(lm), None), Baixar, "HEAD falhou e o cache é velho");
    }

    #[tokio::test]
    async fn tesouro_com_a_mesma_marca_usa_o_cache_sem_baixar() {
        let lm = "Mon, 12 Oct 2026 10:20:10 GMT";
        let (url, pedidos) = servidor_tesouro(Some(lm), b"novo");
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join(NOME_CACHE_TESOURO), b"em cache").unwrap();
        std::fs::write(tmp.path().join(NOME_LAST_MODIFIED_TESOURO), lm).unwrap();

        let bytes = buscar_csv_tesouro_de(&reqwest::Client::new(), tmp.path(), &url).await.unwrap();

        assert_eq!(bytes, b"em cache");
        assert_eq!(*pedidos.lock().unwrap(), ["HEAD"], "só o HEAD, sem os 14 MB");
    }

    #[tokio::test]
    async fn tesouro_publicou_outro_arquivo_baixa_e_guarda_a_marca_nova() {
        let lm = "Mon, 12 Oct 2026 10:20:10 GMT";
        let (url, _) = servidor_tesouro(Some(lm), b"novo");
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join(NOME_CACHE_TESOURO), b"de hoje cedo").unwrap();
        std::fs::write(tmp.path().join(NOME_LAST_MODIFIED_TESOURO), "Sun, 11 Oct 2026 10:20:10 GMT").unwrap();

        let bytes = buscar_csv_tesouro_de(&reqwest::Client::new(), tmp.path(), &url).await.unwrap();

        assert_eq!(bytes, b"novo", "o cache era de hoje, mas o Tesouro publicou outro");
        assert_eq!(std::fs::read(tmp.path().join(NOME_CACHE_TESOURO)).unwrap(), b"novo");
        assert_eq!(std::fs::read_to_string(tmp.path().join(NOME_LAST_MODIFIED_TESOURO)).unwrap(), lm);
    }

    #[test]
    fn data_do_tesouro_fora_de_faixa_e_ignorada_em_vez_de_dar_a_volta() {
        assert_eq!(data_br_numero("05/03/2026"), Some(20_260_305));
        assert_eq!(data_br_numero("01/01/999999"), None);
        assert_eq!(data_br_numero("32/01/2026"), None);
        assert_eq!(data_br_numero("01/13/2026"), None);
        assert_eq!(data_br_numero("00/00/2026"), None);
    }
    #[test]
    fn parsear_resposta_yahoo_extrai_preco_e_moeda() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":32.47,"currency":"BRL"}}]}}"#;
        let c = parsear_resposta_yahoo(corpo, "PETR4.SA").unwrap();
        assert_eq!(c.preco_centavos, 3247);
        assert_eq!(c.moeda, "BRL");
        assert_eq!(c.fonte_nome, "Yahoo Finance");
    }

    #[test]
    fn parsear_resposta_yahoo_cita_a_pagina_publica_do_ativo_e_nao_a_api() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":130000.5,"currency":"BRL"}}]}}"#;
        assert_eq!(
            parsear_resposta_yahoo(corpo, "PETR4.SA").unwrap().fonte_url,
            "https://finance.yahoo.com/quote/PETR4.SA"
        );
        assert_eq!(
            parsear_resposta_yahoo(corpo, "^BVSP").unwrap().fonte_url,
            "https://finance.yahoo.com/quote/%5EBVSP"
        );
        assert_eq!(parsear_resposta_yahoo(corpo, "GC=F").unwrap().fonte_url, "https://finance.yahoo.com/quote/GC%3DF");
    }

    #[test]
    fn parsear_resposta_yahoo_result_vazio_devolve_erro_amigavel() {
        let corpo = r#"{"chart":{"result":[]}}"#;
        let erro = parsear_resposta_yahoo(corpo, "XXXX99").unwrap_err();
        assert!(erro.contains("não encontrado"));
    }

    #[test]
    fn parsear_resposta_yahoo_preco_zero_e_tratado_como_nao_encontrado() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":0,"currency":"BRL"}}]}}"#;
        assert!(parsear_resposta_yahoo(corpo, "PETR4.SA").is_err());
    }

    #[test]
    fn parsear_resposta_yahoo_json_invalido_nunca_panica() {
        let erro = parsear_resposta_yahoo("não é json", "PETR4.SA").unwrap_err();
        assert!(erro.contains("Yahoo Finance"));
    }

    #[test]
    fn parsear_resposta_yahoo_nao_passa_por_float() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":32.470001525878906,"currency":"BRL"}}]}}"#;
        assert_eq!(parsear_resposta_yahoo(corpo, "PETR4.SA").unwrap().preco_centavos, 3247);
    }

    #[test]
    fn parsear_resposta_yahoo_preco_abaixo_de_um_centavo_explica_o_motivo() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":1.23e-5,"currency":"USD"}}]}}"#;
        let erro = parsear_resposta_yahoo(corpo, "SHIB-USD").unwrap_err();
        assert!(erro.contains("abaixo de 1 centavo"), "{erro}");
    }

    #[test]
    fn parsear_resposta_yahoo_moeda_fora_de_brl_e_usd_e_recusada() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":250.5,"currency":"GBp"}}]}}"#;
        assert!(parsear_resposta_yahoo(corpo, "VOD.L").unwrap_err().contains("GBp"));
    }

    #[test]
    fn parsear_resposta_yahoo_preco_nulo_e_nao_encontrado() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":null,"currency":"BRL"}}]}}"#;
        assert!(parsear_resposta_yahoo(corpo, "XXXX3.SA").unwrap_err().contains("não encontrado"));
    }

    #[test]
    fn parsear_resposta_ptax_converte_para_micros() {
        let corpo = r#"[{"data":"14/09/2026","valor":"5.4321"}]"#;
        let t = parsear_resposta_ptax(corpo).unwrap();
        assert_eq!(t.taxa_micros, 5_432_100);
    }

    #[test]
    fn parsear_resposta_ptax_lista_vazia_devolve_erro_amigavel() {
        assert!(parsear_resposta_ptax("[]").is_err());
    }

    #[test]
    fn dividir_ticker_tesouro_separa_tipo_e_data_com_varias_palavras() {
        let (tipo, data) = dividir_ticker_tesouro("Tesouro IPCA+ com Juros Semestrais 2035-05-15").unwrap();
        assert_eq!(tipo, "Tesouro IPCA+ com Juros Semestrais");
        assert_eq!(data, "2035-05-15");
    }

    #[test]
    fn dividir_ticker_tesouro_sem_data_iso_devolve_none() {
        assert!(dividir_ticker_tesouro("Tesouro Selic").is_none());
    }

    #[test]
    fn parsear_resposta_tesouro_acha_a_data_base_mais_recente() {
        let csv = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
                   Tesouro Selic;01/03/2031;01/09/2026;0,07;0,08;19700,00;19690,00;19690,00\n\
                   Tesouro Selic;01/03/2031;14/09/2026;0,07;0,08;19810,92;19791,80;19791,80\n\
                   Tesouro Selic;01/03/2028;14/09/2026;0,01;0,02;19871,18;19857,95;19857,95\n";
        let bytes = encoding_rs::WINDOWS_1252.encode(csv).0.into_owned();
        let c = parsear_resposta_tesouro(&bytes, "Tesouro Selic 2031-03-01").unwrap();
        assert_eq!(c.preco_centavos, 1_979_180);
        assert_eq!(c.moeda, "BRL");
    }

    #[test]
    fn parsear_resposta_tesouro_titulo_nao_encontrado_devolve_erro_amigavel() {
        let csv = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
                   Tesouro Selic;01/03/2028;14/09/2026;0,01;0,02;19871,18;19857,95;19857,95\n";
        let bytes = encoding_rs::WINDOWS_1252.encode(csv).0.into_owned();
        let erro = parsear_resposta_tesouro(&bytes, "Tesouro Selic 2031-03-01").unwrap_err();
        assert!(erro.contains("não encontrado"));
    }

    #[test]
    fn parsear_resposta_tesouro_ticker_em_formato_errado_devolve_erro_amigavel() {
        let erro = parsear_resposta_tesouro(b"", "TesouroSelic2031").unwrap_err();
        assert!(erro.contains("formato inesperado"));
    }

    #[test]
    fn listar_titulos_tesouro_so_da_data_base_mais_recente_no_formato_do_ticker() {
        let csv = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
                   Tesouro Selic;01/03/2025;01/09/2024;0,07;0,08;15000,00;14990,00;14990,00\n\
                   Tesouro Selic;01/03/2031;14/09/2026;0,07;0,08;19810,92;19791,80;19791,80\n\
                   Tesouro IPCA+ com Juros Semestrais;15/05/2035;14/09/2026;6,1;6,2;4200,00;4190,00;4190,00\n\
                   Tesouro Selic;01/03/2028;14/09/2026;0,01;0,02;19871,18;19857,95;19857,95\n";
        let bytes = encoding_rs::WINDOWS_1252.encode(csv).0.into_owned();

        let titulos = listar_titulos_tesouro(&bytes).unwrap();

        let tickers: Vec<&str> = titulos.iter().map(|t| t.ticker.as_str()).collect();
        assert_eq!(
            tickers,
            vec![
                "Tesouro IPCA+ com Juros Semestrais 2035-05-15",
                "Tesouro Selic 2028-03-01",
                "Tesouro Selic 2031-03-01",
            ],
            "vencido em 2025 (só tem data-base antiga) fica de fora"
        );
        assert!(parsear_resposta_tesouro(&bytes, &titulos[2].ticker).is_ok(), "o ticker listado é cotável");
    }

    #[test]
    fn listar_titulos_tesouro_csv_vazio_e_erro() {
        assert!(listar_titulos_tesouro(b"Tipo Titulo;Data Vencimento\n").is_err());
    }

    #[test]
    fn data_valida_para_cache_dia_util_e_ele_mesmo() {
        let terca = NaiveDate::from_ymd_opt(2026, 9, 15).unwrap(); // terça-feira
        assert_eq!(data_valida_para_cache(terca), terca);
    }

    #[test]
    fn data_valida_para_cache_sabado_cai_pra_sexta() {
        let sabado = NaiveDate::from_ymd_opt(2026, 9, 19).unwrap();
        let sexta = NaiveDate::from_ymd_opt(2026, 9, 18).unwrap();
        assert_eq!(data_valida_para_cache(sabado), sexta);
    }

    #[test]
    fn data_valida_para_cache_domingo_cai_pra_sexta() {
        let domingo = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let sexta = NaiveDate::from_ymd_opt(2026, 9, 18).unwrap();
        assert_eq!(data_valida_para_cache(domingo), sexta);
    }

    #[test]
    fn cache_valido_arquivo_inexistente_e_invalido() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(!cache_valido(&tmp.path().join("nao-existe.csv")));
    }

    #[test]
    fn cache_valido_arquivo_escrito_agora_e_valido() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join(NOME_CACHE_TESOURO);
        std::fs::write(&caminho, b"conteudo").unwrap();
        assert!(cache_valido(&caminho));
    }

    #[tokio::test]
    async fn buscar_csv_tesouro_le_do_cache_sem_rede_quando_valido() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join(NOME_CACHE_TESOURO);
        std::fs::write(&caminho, b"conteudo em cache").unwrap();

        // HEAD sem `Last-Modified` (ou sem resposta): vale a regra antiga,
        // cache de hoje sem baixar. O servidor local mantém o teste sem internet.
        let (url, pedidos) = servidor_tesouro(None, b"novo");
        let client = reqwest::Client::new();
        let bytes = buscar_csv_tesouro_de(&client, tmp.path(), &url).await.unwrap();
        assert_eq!(bytes, b"conteudo em cache");
        assert!(!pedidos.lock().unwrap().iter().any(|m| m == "GET"));
    }

    #[test]
    fn cotar_titulos_tesouro_numa_varredura_bate_com_a_cotacao_de_cada_titulo() {
        let csv = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
                   Tesouro Selic;01/03/2031;14/09/2026;0,07;0,08;19810,92;19791,80;19791,80\n\
                   Tesouro Selic;01/03/2031;01/09/2026;0,07;0,08;19700,00;19690,00;19690,00\n\
                   Tesouro IPCA+ com Juros Semestrais;15/05/2035;31/12/2025;6,1;6,2;4100,00;4090,00;4090,00\n\
                   Tesouro IPCA+ com Juros Semestrais;15/05/2035;02/01/2026;6,1;6,2;4200,00;4190,00;4190,00\n\
                   linha;quebrada\n";
        let bytes = encoding_rs::WINDOWS_1252.encode(csv).0.into_owned();
        let tickers = [
            "Tesouro Selic 2031-03-01",
            "Tesouro IPCA+ com Juros Semestrais 2035-05-15",
            "Tesouro Selic 2099-01-01",
            "SemData",
        ];

        let r = cotar_titulos_tesouro(&bytes, &tickers);

        assert_eq!(r.len(), 4);
        assert_eq!(r[0].as_ref().unwrap().preco_centavos, 1_979_180, "data-base mais recente, fora de ordem no CSV");
        assert_eq!(r[1].as_ref().unwrap().preco_centavos, 419_000, "virada de ano: 02/01/2026 > 31/12/2025");
        assert!(r[2].as_ref().unwrap_err().contains("não encontrado"));
        assert!(r[3].as_ref().unwrap_err().contains("formato inesperado"));
        for (ticker, cotado) in tickers.iter().zip(&r) {
            let sozinho = parsear_resposta_tesouro(&bytes, ticker);
            assert_eq!(cotado.as_ref().map(|c| c.preco_centavos), sozinho.as_ref().map(|c| c.preco_centavos));
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn buscar_csv_tesouro_le_o_cache_na_vaga_sem_prender_a_runtime() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join(NOME_CACHE_TESOURO), b"conteudo em cache").unwrap();
        let client = reqwest::Client::new();
        let (url, _) = servidor_tesouro(None, b"novo");

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (r, batidas) = crate::concorrencia::batidas_durante(buscar_csv_tesouro_de(&client, tmp.path(), &url)).await;
        let terminou = std::time::Instant::now();

        assert_eq!(r.unwrap(), b"conteudo em cache");
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa lendo o cache: {batidas} batidas");
        presas.devolver().await;
    }

    #[test]
    fn yahoo_le_o_fechamento_anterior_sem_float_e_ignora_ausente() {
        let corpo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":32.47,"chartPreviousClose":31.9,"currency":"BRL"}}]}}"#;
        assert_eq!(parsear_resposta_yahoo(corpo, "PETR4.SA").unwrap().fechamento_anterior_centavos, Some(3190));
        let sem = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":32.47,"currency":"BRL"}}]}}"#;
        assert_eq!(parsear_resposta_yahoo(sem, "PETR4.SA").unwrap().fechamento_anterior_centavos, None);
    }

    #[test]
    fn golden_yahoo_petr4_sa() {
        let corpo = include_str!("../../tests/fixtures/cotacoes/yahoo-petr4-sa.json");
        let c = parsear_resposta_yahoo(corpo, "PETR4.SA").unwrap();
        assert_eq!(c.preco_centavos, 3785);
        assert_eq!(c.moeda, "BRL");
        assert_eq!(c.fechamento_anterior_centavos, Some(3750));
        assert_eq!(c.fonte_url, "https://finance.yahoo.com/quote/PETR4.SA");
        assert_eq!(c.fonte_nome, "Yahoo Finance");
    }

    #[test]
    fn golden_yahoo_aapl_usd() {
        let corpo = include_str!("../../tests/fixtures/cotacoes/yahoo-aapl-usd.json");
        let c = parsear_resposta_yahoo(corpo, "AAPL").unwrap();
        assert_eq!(c.preco_centavos, 22987);
        assert_eq!(c.moeda, "USD");
        assert_eq!(c.fechamento_anterior_centavos, Some(22800));
        assert_eq!(c.fonte_url, "https://finance.yahoo.com/quote/AAPL");
        assert_eq!(c.fonte_nome, "Yahoo Finance");
    }

    #[test]
    fn golden_yahoo_simbolo_inexistente() {
        let corpo = include_str!("../../tests/fixtures/cotacoes/yahoo-simbolo-inexistente.json");
        let erro = parsear_resposta_yahoo(corpo, "INEXISTENTE3.SA").unwrap_err();
        assert!(erro.contains("não encontrado"), "{erro}");
    }

    #[test]
    fn golden_yahoo_vod_gbp() {
        let corpo = include_str!("../../tests/fixtures/cotacoes/yahoo-vod-gbp.json");
        let erro = parsear_resposta_yahoo(corpo, "VOD.L").unwrap_err();
        assert!(erro.contains("GBp") && erro.contains("só BRL e USD são suportados"), "{erro}");
    }

    #[test]
    fn yahoo_respostas_corrompidas_devolvem_erro_sem_panico() {
        let html_limite = include_str!("../../tests/fixtures/cotacoes/yahoo-limite.html");
        let err_html = parsear_resposta_yahoo(html_limite, "PETR4.SA").unwrap_err();
        assert!(err_html.contains("Yahoo Finance") || err_html.contains("não encontrado"), "{err_html}");

        let json_cortado = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":32"#;
        let err_cortado = parsear_resposta_yahoo(json_cortado, "PETR4.SA").unwrap_err();
        assert!(err_cortado.contains("Yahoo Finance") || err_cortado.contains("não encontrado"), "{err_cortado}");

        let preco_texto = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":"32.47","currency":"BRL"}}]}}"#;
        let err_texto = parsear_resposta_yahoo(preco_texto, "PETR4.SA").unwrap_err();
        assert!(err_texto.contains("Yahoo Finance") || err_texto.contains("não encontrado"), "{err_texto}");

        let err_vazio = parsear_resposta_yahoo("", "PETR4.SA").unwrap_err();
        assert!(err_vazio.contains("Yahoo Finance") || err_vazio.contains("não encontrado"), "{err_vazio}");
    }

    #[test]
    fn yahoo_preco_invalido_expoente_negativo_e_menos_zero_recusados() {
        let json_expoente = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":1e999,"currency":"BRL"}}]}}"#;
        let err_expoente = parsear_resposta_yahoo(json_expoente, "PETR4.SA").unwrap_err();
        assert!(err_expoente.contains("Yahoo Finance") || err_expoente.contains("não encontrado"), "{err_expoente}");

        let json_negativo = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":-15.50,"currency":"BRL"}}]}}"#;
        let err_negativo = parsear_resposta_yahoo(json_negativo, "PETR4.SA").unwrap_err();
        assert!(err_negativo.contains("não encontrado"), "{err_negativo}");

        let json_menos_zero = r#"{"chart":{"result":[{"meta":{"regularMarketPrice":-0.0,"currency":"BRL"}}]}}"#;
        let err_menos_zero = parsear_resposta_yahoo(json_menos_zero, "PETR4.SA").unwrap_err();
        assert!(err_menos_zero.contains("não encontrado"), "{err_menos_zero}");
    }

    struct Lcg(u64);
    impl Lcg {
        fn new(seed: u64) -> Self {
            Self(seed)
        }
        fn next_u64(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            self.0
        }
        fn next_range(&mut self, min: i64, max: i64) -> i64 {
            let diff = (max - min + 1) as u64;
            min + (self.next_u64() % diff) as i64
        }
    }

    #[test]
    fn ptax_com_formato_errado_devolve_erro_tratado() {
        let corpo_virgula = r#"[{"valor":"5,4321"}]"#;
        assert!(parsear_resposta_ptax(corpo_virgula).is_err());

        let corpo_numero = r#"[{"valor":5.4321}]"#;
        assert!(parsear_resposta_ptax(corpo_numero).is_err());

        let corpo_objeto = r#"{"valor":"5.4321"}"#;
        assert!(parsear_resposta_ptax(corpo_objeto).is_err());

        assert!(parsear_resposta_ptax(r#"[{"valor":"0"}]"#).is_err());
        assert!(parsear_resposta_ptax(r#"[{"valor":"-1"}]"#).is_err());
        assert!(parsear_resposta_ptax(r#"[{"valor":"NaN"}]"#).is_err());

        let corpo_dois_itens = r#"[{"valor":"5.4321"},{"valor":"5.9999"}]"#;
        let t = parsear_resposta_ptax(corpo_dois_itens).unwrap();
        assert_eq!(t.taxa_micros, 5_432_100);
    }

    #[test]
    fn ptax_propriedade_ida_e_volta_micros_semente_20261016() {
        let mut lcg = Lcg::new(20261016);
        for _ in 0..300 {
            let n = lcg.next_range(1, 100_000_000);
            let s = format!("{}.{:06}", n / 1_000_000, n % 1_000_000);
            let corpo = format!(r#"[{{"valor":"{s}"}}]"#);
            let t = parsear_resposta_ptax(&corpo).unwrap();
            assert_eq!(t.taxa_micros, n);
        }
    }

    #[test]
    fn golden_csv_tesouro_amostra_cotacao_e_listagem() {
        let texto_utf8 = include_str!("../../tests/fixtures/cotacoes/tesouro-amostra.csv");
        let (bytes_latin1, _, _) = encoding_rs::WINDOWS_1252.encode(texto_utf8);

        let titulos = listar_titulos_tesouro(&bytes_latin1).unwrap();
        assert_eq!(titulos.len(), 6);
        assert_eq!(titulos[0].ticker, "Tesouro IPCA+ 2029-05-15");
        assert_eq!(titulos[1].ticker, "Tesouro IPCA+ com Juros Semestrais 2035-05-15");
        assert_eq!(titulos[2].ticker, "Tesouro Prefixado 2027-01-01");
        assert_eq!(titulos[3].ticker, "Tesouro Prefixado com Juros Semestrais 2033-01-01");
        assert_eq!(titulos[4].ticker, "Tesouro Selic 2029-03-01");
        assert_eq!(titulos[5].ticker, "Tesouro Selic 2031-03-01");

        let tickers = [
            "Tesouro IPCA+ 2029-05-15",
            "Tesouro IPCA+ com Juros Semestrais 2035-05-15",
            "Tesouro Prefixado 2027-01-01",
            "Tesouro Prefixado com Juros Semestrais 2033-01-01",
            "Tesouro Selic 2029-03-01",
            "Tesouro Selic 2031-03-01",
        ];
        let cotados = cotar_titulos_tesouro(&bytes_latin1, &tickers);
        assert_eq!(cotados.len(), 6);
        assert_eq!(cotados[0].as_ref().unwrap().preco_centavos, 325_040);
        assert_eq!(cotados[1].as_ref().unwrap().preco_centavos, 419_000);
        assert_eq!(cotados[2].as_ref().unwrap().preco_centavos, 82_050);
        assert_eq!(cotados[3].as_ref().unwrap().preco_centavos, 91_075);
        assert_eq!(cotados[4].as_ref().unwrap().preco_centavos, 1_485_025);
        assert_eq!(cotados[5].as_ref().unwrap().preco_centavos, 1_472_010);

        let texto_crlf = texto_utf8.replace("\r\n", "\n").replace('\n', "\r\n");
        let (bytes_crlf, _, _) = encoding_rs::WINDOWS_1252.encode(&texto_crlf);
        let texto_sem_quebra = texto_crlf.trim_end_matches("\r\n");
        let (bytes_sem_quebra, _, _) = encoding_rs::WINDOWS_1252.encode(texto_sem_quebra);

        let list_crlf = listar_titulos_tesouro(&bytes_crlf).unwrap();
        let list_sem_quebra = listar_titulos_tesouro(&bytes_sem_quebra).unwrap();
        assert_eq!(titulos, list_crlf);
        assert_eq!(titulos, list_sem_quebra);

        let cot_crlf = cotar_titulos_tesouro(&bytes_crlf, &tickers);
        let cot_sem_quebra = cotar_titulos_tesouro(&bytes_sem_quebra, &tickers);
        for i in 0..6 {
            assert_eq!(cotados[i].as_ref().unwrap().preco_centavos, cot_crlf[i].as_ref().unwrap().preco_centavos);
            assert_eq!(cotados[i].as_ref().unwrap().preco_centavos, cot_sem_quebra[i].as_ref().unwrap().preco_centavos);
        }
    }

    #[test]
    fn tesouro_csv_corrompido_devolve_erro_sem_panico() {
        let mut lcg = Lcg::new(20261017);
        let bytes_lixo: Vec<u8> = (0..500).map(|_| lcg.next_u64() as u8).collect();
        assert!(listar_titulos_tesouro(&bytes_lixo).is_err());
        let res_cotar = cotar_titulos_tesouro(&bytes_lixo, &["Tesouro Selic 2029-03-01"]);
        assert!(res_cotar[0].is_err());

        let csv_7_campos = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
            Tesouro Selic;01/03/2029;15/01/2026;0,00;0,05;14850,25;14850,25;14850,25\n\
            Tesouro Invalido;01/01/2030;16/01/2026;0,00;0,05;1000,00;1000,00\n";
        let titulos_7 = listar_titulos_tesouro(csv_7_campos.as_bytes()).unwrap();
        assert_eq!(titulos_7.len(), 1);
        assert_eq!(titulos_7[0].ticker, "Tesouro Selic 2029-03-01");

        let cabecalho_sozinho = b"Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n";
        assert!(listar_titulos_tesouro(cabecalho_sozinho).is_err());
    }

    #[test]
    fn tesouro_pu_zerado_vazio_ou_texto_usa_data_anterior_d2() {
        let csv_zerado = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
            Tesouro Selic;01/03/2029;14/01/2026;0,00;0,05;1000,00;1000,00;1000,00\n\
            Tesouro Selic;01/03/2029;15/01/2026;0,00;0,05;0,00;0,00;0,00\n";
        let r = cotar_titulos_tesouro(csv_zerado.as_bytes(), &["Tesouro Selic 2029-03-01"]);
        assert_eq!(r[0].as_ref().unwrap().preco_centavos, 100_000);

        let csv_vazio = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
            Tesouro Selic;01/03/2029;14/01/2026;0,00;0,05;1000,00;1000,00;1000,00\n\
            Tesouro Selic;01/03/2029;15/01/2026;0,00;0,05;;;;\n";
        let r_vazio = cotar_titulos_tesouro(csv_vazio.as_bytes(), &["Tesouro Selic 2029-03-01"]);
        assert_eq!(r_vazio[0].as_ref().unwrap().preco_centavos, 100_000);

        let csv_texto = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
            Tesouro Selic;01/03/2029;14/01/2026;0,00;0,05;1000,00;1000,00;1000,00\n\
            Tesouro Selic;01/03/2029;15/01/2026;0,00;0,05;abc;abc;abc\n";
        let r_texto = cotar_titulos_tesouro(csv_texto.as_bytes(), &["Tesouro Selic 2029-03-01"]);
        assert_eq!(r_texto[0].as_ref().unwrap().preco_centavos, 100_000);
    }

    #[test]
    fn tesouro_mesma_data_base_vale_primeira_d3_e_vencimento_inexistente() {
        let csv_duplicada = "Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n\
            Tesouro Selic;01/03/2029;15/01/2026;0,00;0,05;1000,00;1000,00;1000,00\n\
            Tesouro Selic;01/03/2029;15/01/2026;0,00;0,05;2000,00;2000,00;2000,00\n";
        let r = cotar_titulos_tesouro(csv_duplicada.as_bytes(), &["Tesouro Selic 2029-03-01"]);
        assert_eq!(r[0].as_ref().unwrap().preco_centavos, 100_000);

        let r_inex = cotar_titulos_tesouro(csv_duplicada.as_bytes(), &["Tesouro Selic 2031-02-30"]);
        assert!(r_inex[0].as_ref().unwrap_err().contains("não encontrado"));
    }

    #[test]
    fn tesouro_propriedade_maior_data_base_bate_com_oraculo_semente_20261018() {
        let mut lcg = Lcg::new(20261018);
        for _ in 0..200 {
            let num_linhas = lcg.next_range(1, 30) as usize;
            let mut csv = String::from("Tipo Titulo;Data Vencimento;Data Base;Taxa Compra Manha;Taxa Venda Manha;PU Compra Manha;PU Venda Manha;PU Base Manha\n");
            let mut oraculo_melhor: Option<(u32, i64)> = None;

            for _ in 0..num_linhas {
                let dia = lcg.next_range(1, 28);
                let mes = lcg.next_range(1, 12);
                let ano = lcg.next_range(2024, 2026);
                let data_base_str = format!("{dia:02}/{mes:02}/{ano}");
                let data_num = (ano * 10_000 + mes * 100 + dia) as u32;

                let tipo_pu = lcg.next_range(0, 4);
                let (pu_str, preco_valido) = match tipo_pu {
                    0 => ("0,00".to_string(), None),
                    1 => ("".to_string(), None),
                    2 => ("lixo".to_string(), None),
                    _ => {
                        let centavos = lcg.next_range(100, 500_000);
                        (format!("{},{:02}", centavos / 100, centavos % 100), Some(centavos))
                    }
                };

                let e_nosso = lcg.next_range(0, 1) == 1;
                let (tipo, venc) =
                    if e_nosso { ("Tesouro Selic", "01/03/2029") } else { ("Tesouro IPCA+", "15/05/2029") };

                csv.push_str(&format!("{tipo};{venc};{data_base_str};0,00;0,00;{pu_str};{pu_str};0,00\n"));

                if e_nosso {
                    if let Some(centavos) = preco_valido {
                        match oraculo_melhor {
                            None => oraculo_melhor = Some((data_num, centavos)),
                            Some((atual_data, _)) if data_num > atual_data => {
                                oraculo_melhor = Some((data_num, centavos));
                            }
                            _ => {}
                        }
                    }
                }
            }

            let res = cotar_titulos_tesouro(csv.as_bytes(), &["Tesouro Selic 2029-03-01"]);
            match (res[0].as_ref(), oraculo_melhor) {
                (Ok(c), Some((_, esperado))) => {
                    assert_eq!(c.preco_centavos, esperado);
                }
                (Err(e), None) => {
                    assert!(e.contains("não encontrado"));
                }
                (res, esp) => {
                    panic!("divergência com o oráculo: res={res:?}, esperado={esp:?}");
                }
            }
        }
    }

    #[test]
    fn cache_valido_com_set_modified_arquivo_velho_e_futuro() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("teste_cache.csv");

        let f = std::fs::File::create(&caminho).unwrap();
        let tres_dias_atras = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 86400);
        f.set_modified(tres_dias_atras).unwrap();
        drop(f);
        assert!(!cache_valido(&caminho));

        let f2 = std::fs::OpenOptions::new().write(true).open(&caminho).unwrap();
        let um_dia_futuro = std::time::SystemTime::now() + std::time::Duration::from_secs(86400);
        f2.set_modified(um_dia_futuro).unwrap();
        drop(f2);
        assert!(cache_valido(&caminho));
    }

    #[test]
    fn data_valida_para_cache_propriedades_e_bordas_bissexto_e_virada_ano() {
        let mut d = NaiveDate::from_ymd_opt(2024, 1, 1).unwrap();
        for _ in 0..800 {
            let valida = data_valida_para_cache(d);
            assert!(valida.weekday() != Weekday::Sat && valida.weekday() != Weekday::Sun);
            assert!(valida <= d);
            let diff = (d - valida).num_days();
            assert!((0..=2).contains(&diff));
            d = d.succ_opt().unwrap();
        }

        let bissexto = NaiveDate::from_ymd_opt(2028, 2, 29).unwrap();
        assert_eq!(data_valida_para_cache(bissexto), bissexto);

        let qui = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        let sex = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
        let sab = NaiveDate::from_ymd_opt(2027, 1, 2).unwrap();
        assert_eq!(data_valida_para_cache(qui), qui);
        assert_eq!(data_valida_para_cache(sex), sex);
        assert_eq!(data_valida_para_cache(sab), sex);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn buscar_csv_tesouro_cache_valido_vazio_devolve_ok_e_cotar_da_nao_encontrado() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_cache = tmp.path().join(NOME_CACHE_TESOURO);
        std::fs::write(&caminho_cache, b"").unwrap();
        // Servidor local sem `Last-Modified`: vale o cache de hoje e a internet fica fora do teste.
        let (url, _pedidos) = servidor_tesouro(None, b"novo");
        let client = reqwest::Client::new();

        let bytes = buscar_csv_tesouro_de(&client, tmp.path(), &url).await.unwrap();
        assert!(bytes.is_empty());

        let tickers = ["Tesouro Selic 2029-03-01", "Tesouro IPCA+ 2029-05-15"];
        let cotados = cotar_titulos_tesouro(&bytes, &tickers);
        assert_eq!(cotados.len(), 2);
        assert!(cotados[0].as_ref().unwrap_err().contains("não encontrado"));
        assert!(cotados[1].as_ref().unwrap_err().contains("não encontrado"));
    }

    #[tokio::test]
    async fn b_rust_5_http_503_html_nao_grava_cache_nem_last_modified() {
        let lm = "Mon, 12 Oct 2026 10:20:10 GMT";
        let (url, _) = servidor_tesouro_com_status("503 Service Unavailable", Some(lm), b"<html>503</html>");
        let tmp = tempfile::tempdir().unwrap();

        let err = buscar_csv_tesouro_de(&reqwest::Client::new(), tmp.path(), &url).await.unwrap_err();
        assert!(!err.is_empty());
        assert!(!tmp.path().join(NOME_CACHE_TESOURO).exists(), "503 HTML não pode ser gravado como cache CSV");
        assert!(!tmp.path().join(NOME_LAST_MODIFIED_TESOURO).exists(), "503 não pode gravar .last-modified");
    }
}
