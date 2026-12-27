//! Conversor de moedas: cotação do dia e histórico para as 34 moedas do
//! catálogo (`src/lib/moedas.ts`). PTAX (Banco Central) para as 10 moedas
//! que ele cobre; AwesomeAPI para as demais. Moeda que nenhuma fonte cobre
//! fica fora do catálogo; a que não responder num dia fica sem taxa —
//! nunca um número inventado.
//!
//! Taxa em inteiro: `taxa_brl_nanos` = quantos bilionésimos de real vale 1
//! unidade da moeda (USD 5,4321 → 5_432_100_000). A conversão na tela é
//! uma multiplicação e uma divisão inteiras.
//!
//! Operacional × histórico: a cotação atual (`conversor_taxas`, lida na
//! abertura e pelo ticker) e a série do gráfico (`conversor_historico`,
//! lida só para as duas moedas selecionadas) ficam em caches separados.
//! Os dois saem da mesma rodada de rede — uma chamada por moeda, em
//! paralelo, no máximo uma vez por dia útil — e uma trava impede que duas
//! telas abertas ao mesmo tempo disparem duas rodadas. Cada rodada
//! bem-sucedida também deixa seus pontos (dias já fechados) no log
//! append-only `conversor_cotacoes` (`registro.rs`, migration 0014): o JSON
//! é o cache operacional, o banco é o histórico com proveniência. O gráfico
//! lê os dois, cortados por data (`periodo.rs`).

mod fontes;
pub(crate) mod periodo;
pub(crate) mod registro;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Local;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

use crate::concorrencia::bloqueante_com_vaga;
use crate::db::Db;
use crate::portfolio::cotacoes::{cache_valido, HttpState};
use periodo::Periodo;

/// `_v2`: o cache antigo guardava a taxa em `f64` e não é mais lido.
/// `_v3`: passou a guardar a taxa anterior (variação do dia no ticker); o
/// `_v2` do dia não a tem e deixaria as moedas sem seta até o dia seguinte.
const NOME_CACHE_TAXAS: &str = "conversor_taxas_v3.json";
const NOME_CACHE_HISTORICO: &str = "conversor_historico_v2.json";

/// Requisições simultâneas por rodada. Todas em série levavam segundos;
/// todas de uma vez arriscam o limite de taxa da AwesomeAPI.
const REQUISICOES_SIMULTANEAS: usize = 8;

const URL_PTAX: &str = "https://www.bcb.gov.br/estabilidadefinanceira/historicocotacoes";
const URL_AWESOMEAPI: &str = "https://docs.awesomeapi.com.br/api-de-moedas";
pub(crate) const NOME_PTAX: &str = "Banco Central do Brasil (PTAX)";
const NOME_AWESOMEAPI: &str = "AwesomeAPI (câmbio)";

/// As únicas moedas com série oficial no PTAX (confirmado em 2026-09 em
/// `.../PTAX/versao/v1/odata/Moedas`).
const MOEDAS_PTAX: &[&str] = &["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "SEK", "NOK", "DKK"];

/// Moedas do catálogo fora da PTAX, em sincronia manual com
/// `src/lib/moedas.ts` (mesma disciplina de `types/domain.ts`). DOP, IDR,
/// ISK, MAD, MYR, PAB, QAR e VND saíram em 2026-09: a AwesomeAPI responde
/// `404 CoinNotExists`, a PTAX não as cobre e nenhuma aparecia nos caches
/// reais — eram 8 requisições e 8 avisos por dia para mostrar "sem cotação".
const MOEDAS_AWESOMEAPI: &[&str] = &[
    "NZD", "ARS", "CLP", "UYU", "COP", "PEN", "MXN", "PLN", "CZK", "HUF", "TRY", "ILS", "AED", "SAR", "CNY", "KRW",
    "HKD", "SGD", "THB", "PHP", "INR", "ZAR", "EGP", "CRC",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fonte {
    Ptax,
    AwesomeApi,
}

impl Fonte {
    fn de(moeda: &str) -> Option<Self> {
        if MOEDAS_PTAX.contains(&moeda) {
            Some(Self::Ptax)
        } else if MOEDAS_AWESOMEAPI.contains(&moeda) {
            Some(Self::AwesomeApi)
        } else {
            None
        }
    }

    fn nome(self) -> &'static str {
        match self {
            Self::Ptax => NOME_PTAX,
            Self::AwesomeApi => NOME_AWESOMEAPI,
        }
    }

    fn url(self) -> &'static str {
        match self {
            Self::Ptax => URL_PTAX,
            Self::AwesomeApi => URL_AWESOMEAPI,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaxaConversor {
    /// BRL × 10⁹ por 1 unidade da moeda.
    pub taxa_brl_nanos: i64,
    /// Penúltimo ponto da série (fechamento do dia útil anterior), para a
    /// variação do dia no ticker. `default`: o cache gravado antes não tem.
    #[serde(default)]
    pub taxa_anterior_brl_nanos: Option<i64>,
    pub fonte_nome: String,
    pub fonte_url: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConversorTaxas {
    /// Chave = código ISO 4217. Moeda ausente = sem taxa disponível.
    pub taxas: HashMap<String, TaxaConversor>,
    pub obtido_em: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PontoCambio {
    /// `AAAA-MM-DD`.
    pub data: String,
    pub taxa_brl_nanos: i64,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoricoMoeda {
    pub moeda: String,
    /// Um ponto por dia com cotação, do mais antigo ao mais recente, só
    /// dentro da janela do período (dias corridos). Vazio quando a fonte não
    /// respondeu — o gráfico diz isso, não inventa.
    pub pontos: Vec<PontoCambio>,
    /// `AAAA-MM-DD` do primeiro ponto quando o histórico começa depois do
    /// início da janela; `None` quando a cobre (ou no período "tudo").
    pub historico_desde: Option<String>,
    pub fonte_nome: String,
    pub fonte_url: String,
}

/// Séries por moeda, como gravadas no cache histórico.
pub(crate) type SeriesPorMoeda = HashMap<String, Vec<PontoCambio>>;

fn ler_cache<T: DeserializeOwned>(caminho: &Path) -> Option<T> {
    if !cache_valido(caminho) {
        return None;
    }
    serde_json::from_slice(&std::fs::read(caminho).ok()?).ok()
}

/// Disco do cache na vaga de trabalho pesado: a runtime nunca lê arquivo.
/// Cache ausente, vencido ou ilegível vira `None` (e a rodada de rede).
async fn ler_cache_na_vaga<T: DeserializeOwned + Send + 'static>(caminho: &Path) -> Option<T> {
    let caminho = caminho.to_path_buf();
    bloqueante_com_vaga(move || ler_cache(&caminho)).await.ok().flatten()
}

fn gravar_json(caminho: &Path, json: &[u8]) {
    if let Err(e) = crate::gravacao::gravar_atomico(caminho, json) {
        tracing::warn!("falha ao gravar cache do conversor em {}: {e}", caminho.display());
    }
}

#[cfg(test)]
fn gravar_cache<T: Serialize>(caminho: &Path, dados: &T) {
    match serde_json::to_vec(dados) {
        Ok(json) => gravar_json(caminho, &json),
        Err(e) => tracing::warn!("cache do conversor não serializado: {e}"),
    }
}

/// Serializa aqui (microssegundos) e entrega à vaga só os bytes: pasta e os
/// dois arquivos são disco bloqueante, gravados numa vaga só.
async fn gravar_caches_na_vaga(cache_dir: &Path, taxas: &ConversorTaxas, series: &SeriesPorMoeda) {
    let (Ok(json_taxas), Ok(json_historico)) = (serde_json::to_vec(taxas), serde_json::to_vec(series)) else {
        tracing::warn!("cache do conversor não serializado");
        return;
    };
    let pasta = cache_dir.to_path_buf();
    let (caminho_taxas, caminho_historico) = caminhos(cache_dir);
    let gravou = bloqueante_com_vaga(move || {
        if let Err(e) = std::fs::create_dir_all(&pasta) {
            tracing::warn!("falha ao criar a pasta de cache do conversor: {e}");
        }
        gravar_json(&caminho_taxas, &json_taxas);
        gravar_json(&caminho_historico, &json_historico);
    })
    .await;
    if let Err(e) = gravou {
        tracing::warn!("cache do conversor não gravado: {e}");
    }
}

fn caminhos(cache_dir: &Path) -> (PathBuf, PathBuf) {
    (cache_dir.join(NOME_CACHE_TAXAS), cache_dir.join(NOME_CACHE_HISTORICO))
}

/// Janela curta para `obter_series_do_cache` não repetir 34 requisições HTTP
/// logo após `atualizar()` voltar vazia (rede fora do ar).
const JANELA_FALHA_VAZIA: Duration = Duration::from_secs(30);

/// Uma rodada de rede de cada vez no processo inteiro.
fn trava_atualizacao() -> &'static tokio::sync::Mutex<()> {
    static TRAVA: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    TRAVA.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn falhas_vazias_recentes() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    static FALHAS: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    FALHAS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn registrar_falha_vazia(cache_dir: &Path) {
    if let Ok(mut mapa) = falhas_vazias_recentes().lock() {
        let agora = Instant::now();
        mapa.retain(|_, instante| agora.duration_since(*instante) < JANELA_FALHA_VAZIA);
        mapa.insert(cache_dir.to_path_buf(), agora);
    }
}

fn limpar_falha_vazia(cache_dir: &Path) {
    if let Ok(mut mapa) = falhas_vazias_recentes().lock() {
        mapa.remove(cache_dir);
    }
}

fn falha_vazia_recente(cache_dir: &Path) -> bool {
    let Ok(mut mapa) = falhas_vazias_recentes().lock() else {
        return false;
    };
    let agora = Instant::now();
    mapa.retain(|_, instante| agora.duration_since(*instante) < JANELA_FALHA_VAZIA);
    mapa.contains_key(cache_dir)
}

/// Recebe o `Client` por valor (é um `Arc` por dentro) para rodar numa
/// tarefa própria do `JoinSet`.
async fn buscar_serie(
    client: reqwest::Client,
    moeda: &'static str,
) -> (&'static str, Result<Vec<PontoCambio>, String>) {
    let serie = match Fonte::de(moeda) {
        Some(Fonte::Ptax) => fontes::buscar_ptax(&client, moeda).await,
        _ => fontes::buscar_awesomeapi(&client, moeda).await,
    };
    (moeda, serie)
}

/// Busca a série de cada moeda em paralelo, limitado a
/// `REQUISICOES_SIMULTANEAS`. Tarefa interrompida vira aviso, não pânico.
async fn buscar_todas(http: &HttpState) -> Vec<(&'static str, Result<Vec<PontoCambio>, String>)> {
    let limite = Arc::new(tokio::sync::Semaphore::new(REQUISICOES_SIMULTANEAS));
    let mut tarefas = tokio::task::JoinSet::new();
    for moeda in MOEDAS_PTAX.iter().chain(MOEDAS_AWESOMEAPI).copied() {
        let (client, limite) = (http.client().clone(), Arc::clone(&limite));
        tarefas.spawn(async move {
            let _vaga = limite.acquire_owned().await;
            buscar_serie(client, moeda).await
        });
    }
    let mut respostas = Vec::with_capacity(tarefas.len());
    while let Some(resultado) = tarefas.join_next().await {
        match resultado {
            Ok(resposta) => respostas.push(resposta),
            Err(e) => tracing::warn!("busca de câmbio interrompida: {e}"),
        }
    }
    respostas
}

/// Cotação atual (último ponto de cada série) e as séries por moeda.
fn montar_rodada(respostas: Vec<(&'static str, Result<Vec<PontoCambio>, String>)>) -> (ConversorTaxas, SeriesPorMoeda) {
    let mut taxas = HashMap::new();
    let mut series = HashMap::new();
    for (moeda, resposta) in respostas {
        match resposta {
            Ok(serie) => {
                if let (Some(ultimo), Some(fonte)) = (serie.last(), Fonte::de(moeda)) {
                    let anterior = serie.len().checked_sub(2).map(|i| serie[i].taxa_brl_nanos);
                    taxas.insert(
                        moeda.to_string(),
                        TaxaConversor {
                            taxa_brl_nanos: ultimo.taxa_brl_nanos,
                            taxa_anterior_brl_nanos: anterior,
                            fonte_nome: fonte.nome().to_string(),
                            fonte_url: fonte.url().to_string(),
                        },
                    );
                }
                series.insert(moeda.to_string(), serie);
            }
            Err(e) => tracing::warn!("câmbio de {moeda} indisponível: {e}"),
        }
    }
    (ConversorTaxas { taxas, obtido_em: Local::now().to_rfc3339() }, series)
}

/// Grava a rodada no histórico analítico do banco. Falha aqui nunca chega
/// à tela: o cache JSON já foi gravado e é ele que a tela lê.
async fn registrar_no_banco(pool: &SqlitePool, series: &SeriesPorMoeda) {
    match registro::registrar_rodada(pool, series, Local::now().date_naive(), &registro::agora_utc()).await {
        Ok(r) => tracing::info!(
            "histórico de câmbio: {} novas, {} repetidas, {} recusadas",
            r.novas,
            r.repetidas,
            r.recusadas
        ),
        Err(e) => tracing::warn!("histórico de câmbio não gravado no banco (a tela segue pelo cache): {e}"),
    }
}

/// Busca a série de cada moeda, monta a cotação atual com o último ponto
/// de cada uma e grava os dois caches e o histórico do banco. Nunca falha
/// por uma moeda: a que não responder fica fora do mapa.
async fn atualizar(pool: &SqlitePool, http: &HttpState) -> (ConversorTaxas, SeriesPorMoeda) {
    let (atuais, series) = montar_rodada(buscar_todas(http).await);
    // Rodada sem nenhuma cotação (rede fora do ar) não vira cache: gravado,
    // ele valeria o dia inteiro e deixaria tudo em "—" mesmo com a rede de
    // volta. Sem cache, a próxima abertura tenta de novo.
    if atuais.taxas.is_empty() {
        tracing::warn!("nenhuma cotação de câmbio respondeu; cache não gravado");
        registrar_falha_vazia(&http.cache_dir);
        return (atuais, series);
    }
    limpar_falha_vazia(&http.cache_dir);
    gravar_caches_na_vaga(&http.cache_dir, &atuais, &series).await;
    registrar_no_banco(pool, &series).await;
    (atuais, series)
}

/// Cotação atual de cada moeda — do cache do dia ou de uma rodada nova.
/// `pub(crate)` para o ticker reaproveitar sem segunda busca de Dólar/Euro.
pub(crate) async fn obter_taxas(pool: &SqlitePool, http: &HttpState) -> Result<ConversorTaxas, String> {
    let (caminho_taxas, _) = caminhos(&http.cache_dir);
    if let Some(cache) = ler_cache_na_vaga(&caminho_taxas).await {
        return Ok(cache);
    }
    let _vez = trava_atualizacao().lock().await;
    if let Some(cache) = ler_cache_na_vaga(&caminho_taxas).await {
        return Ok(cache);
    }
    Ok(atualizar(pool, http).await.0)
}

/// Séries do cache do dia — ou de uma rodada nova, se o cache venceu.
async fn obter_series_do_cache(pool: &SqlitePool, http: &HttpState) -> SeriesPorMoeda {
    let (_, caminho_historico) = caminhos(&http.cache_dir);
    if let Some(series) = ler_cache_na_vaga(&caminho_historico).await {
        return series;
    }
    let _vez = trava_atualizacao().lock().await;
    if let Some(series) = ler_cache_na_vaga(&caminho_historico).await {
        return series;
    }
    if falha_vazia_recente(&http.cache_dir) {
        return SeriesPorMoeda::new();
    }
    atualizar(pool, http).await.1
}

/// Série de uma moeda no período: banco (`vw_conversor_cotacao_diaria`)
/// unido ao cache do dia, cortada por data. Banco ilegível vira aviso no
/// log e a série segue só pelo cache — os 30 dias nunca dependem do banco.
async fn obter_historico(
    pool: &SqlitePool,
    http: &HttpState,
    moeda: &str,
    periodo: Periodo,
) -> Result<HistoricoMoeda, String> {
    let fonte = Fonte::de(moeda).ok_or_else(|| format!("moeda sem fonte de câmbio: {moeda}"))?;
    let series = obter_series_do_cache(pool, http).await;
    let banco = periodo::ler_banco(pool, moeda, periodo).await.unwrap_or_else(|e| {
        tracing::warn!("{e}; o gráfico segue só pelo cache do dia");
        Vec::new()
    });
    let cache = series.get(moeda).map(Vec::as_slice).unwrap_or_default();
    let janela = periodo::recortar(periodo::unir(banco, cache), periodo);
    Ok(HistoricoMoeda {
        moeda: moeda.to_string(),
        pontos: janela.pontos,
        historico_desde: janela.historico_desde,
        fonte_nome: fonte.nome().to_string(),
        fonte_url: fonte.url().to_string(),
    })
}

#[tauri::command]
pub async fn conversor_taxas(db: State<'_, Db>, estado: State<'_, HttpState>) -> Result<ConversorTaxas, String> {
    obter_taxas(&db.0, &estado).await
}

#[tauri::command]
pub async fn conversor_historico(
    db: State<'_, Db>,
    estado: State<'_, HttpState>,
    moeda: String,
    periodo: Option<Periodo>,
) -> Result<HistoricoMoeda, String> {
    obter_historico(&db.0, &estado, &moeda.trim().to_uppercase(), periodo.unwrap_or_default()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portfolio::teste::pool_migrado;

    fn http(cache_dir: &Path) -> HttpState {
        HttpState::com_client(reqwest::Client::new(), cache_dir.to_path_buf())
    }

    fn http_sem_rede(cache_dir: &Path) -> HttpState {
        let client =
            reqwest::Client::builder().proxy(reqwest::Proxy::all("http://127.0.0.1:9").unwrap()).build().unwrap();
        HttpState::com_client(client, cache_dir.to_path_buf())
    }

    #[test]
    fn catalogo_sem_moeda_repetida_entre_as_fontes() {
        assert_eq!(MOEDAS_PTAX.len() + MOEDAS_AWESOMEAPI.len(), 34);
        assert!(MOEDAS_PTAX.iter().all(|m| !MOEDAS_AWESOMEAPI.contains(m)));
        assert_eq!(Fonte::de("BRL"), None, "real não tem câmbio contra si mesmo");
    }

    #[test]
    fn moedas_que_nenhuma_fonte_cota_ficam_fora_do_catalogo() {
        for moeda in ["DOP", "IDR", "ISK", "MAD", "MYR", "PAB", "QAR", "VND"] {
            assert_eq!(Fonte::de(moeda), None, "{moeda}: AwesomeAPI responde 404 e a PTAX não cobre");
        }
    }

    #[tokio::test]
    async fn taxas_vem_do_cache_do_dia_sem_rede() {
        let tmp = tempfile::tempdir().unwrap();
        let mut taxas = HashMap::new();
        taxas.insert(
            "USD".to_string(),
            TaxaConversor {
                taxa_brl_nanos: 5_432_100_000,
                taxa_anterior_brl_nanos: None,
                fonte_nome: NOME_PTAX.into(),
                fonte_url: URL_PTAX.into(),
            },
        );
        gravar_cache(&tmp.path().join(NOME_CACHE_TAXAS), &ConversorTaxas { taxas, obtido_em: "hoje".into() });

        let lidas = obter_taxas(&pool_migrado().await, &http(tmp.path())).await.unwrap();
        assert_eq!(lidas.taxas["USD"].taxa_brl_nanos, 5_432_100_000);
    }

    #[tokio::test]
    async fn historico_vem_do_cache_e_moeda_sem_serie_volta_vazia() {
        let tmp = tempfile::tempdir().unwrap();
        let mut series = SeriesPorMoeda::new();
        series.insert("EUR".into(), vec![PontoCambio { data: "2026-09-24".into(), taxa_brl_nanos: 6_000_000_000 }]);
        gravar_cache(&tmp.path().join(NOME_CACHE_HISTORICO), &series);

        let pool = pool_migrado().await;
        let eur = obter_historico(&pool, &http(tmp.path()), "EUR", Periodo::Dias30).await.unwrap();
        assert_eq!(eur.pontos.len(), 1);
        assert_eq!(eur.fonte_nome, NOME_PTAX);
        let ars = obter_historico(&pool, &http(tmp.path()), "ARS", Periodo::Dias30).await.unwrap();
        assert!(ars.pontos.is_empty(), "sem série no cache = gráfico vazio, não inventado");
        assert_eq!(ars.fonte_nome, NOME_AWESOMEAPI);
    }

    #[tokio::test]
    async fn historico_de_moeda_fora_do_catalogo_e_recusado() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(obter_historico(&pool_migrado().await, &http(tmp.path()), "XYZ", Periodo::Dias30)
            .await
            .unwrap_err()
            .contains("XYZ"));
    }

    fn serie_diaria(moeda: &str, datas: &[&str]) -> SeriesPorMoeda {
        let pontos = datas.iter().map(|d| PontoCambio { data: (*d).into(), taxa_brl_nanos: 5_000_000_000 }).collect();
        SeriesPorMoeda::from([(moeda.to_string(), pontos)])
    }

    #[tokio::test]
    async fn trinta_dias_com_banco_vazio_vem_do_cache_cortado_por_data() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = serie_diaria("PLN", &["2025-02-27", "2026-08-24", "2026-09-23"]);
        gravar_cache(&tmp.path().join(NOME_CACHE_HISTORICO), &cache);

        let pln = obter_historico(&pool_migrado().await, &http(tmp.path()), "PLN", Periodo::Dias30).await.unwrap();
        let datas: Vec<&str> = pln.pontos.iter().map(|p| p.data.as_str()).collect();
        assert_eq!(datas, ["2026-08-24", "2026-09-23"], "a cotação de 19 meses atrás não entra nos 30 dias");
        assert_eq!(pln.historico_desde, None);
    }

    #[tokio::test]
    async fn periodo_longo_le_o_banco_e_soma_o_ponto_de_hoje_do_cache() {
        let tmp = tempfile::tempdir().unwrap();
        gravar_cache(&tmp.path().join(NOME_CACHE_HISTORICO), &serie_diaria("USD", &["2026-09-24", "2026-09-25"]));
        let pool = pool_migrado().await;
        let banco = serie_diaria("USD", &["2026-03-10", "2026-06-10", "2026-09-24"]);
        let hoje = chrono::NaiveDate::from_ymd_opt(2026, 9, 25).unwrap();
        registro::registrar_rodada(&pool, &banco, hoje, "2026-09-25T12:00:00.000Z").await.unwrap();

        let seis_meses = obter_historico(&pool, &http(tmp.path()), "USD", Periodo::Meses6).await.unwrap();
        let datas: Vec<&str> = seis_meses.pontos.iter().map(|p| p.data.as_str()).collect();
        assert_eq!(datas, ["2026-06-10", "2026-09-24", "2026-09-25"]);
        assert_eq!(seis_meses.historico_desde, None);

        let um_ano = obter_historico(&pool, &http(tmp.path()), "USD", Periodo::Ano1).await.unwrap();
        assert_eq!(um_ano.pontos.len(), 4);
        assert_eq!(um_ano.historico_desde.as_deref(), Some("2026-03-10"), "o banco só começa em março");
    }

    #[test]
    fn periodo_no_ipc_usa_os_codigos_da_tela() {
        for (texto, periodo) in
            [("30d", Periodo::Dias30), ("6m", Periodo::Meses6), ("1a", Periodo::Ano1), ("tudo", Periodo::Tudo)]
        {
            assert_eq!(serde_json::from_value::<Periodo>(serde_json::json!(texto)).unwrap(), periodo);
        }
        assert_eq!(Periodo::default(), Periodo::Dias30);
    }

    #[tokio::test]
    async fn leitura_do_cache_passa_pela_vaga_de_trabalho_pesado() {
        let tmp = tempfile::tempdir().unwrap();
        let mut series = SeriesPorMoeda::new();
        series.insert("EUR".into(), vec![PontoCambio { data: "2026-09-24".into(), taxa_brl_nanos: 6_000_000_000 }]);
        gravar_cache(&tmp.path().join(NOME_CACHE_HISTORICO), &series);
        let pool = pool_migrado().await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let eur = obter_historico(&pool, &http(tmp.path()), "EUR", Periodo::Dias30).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser lido com uma vaga em mãos");
        presas.devolver().await;
        assert_eq!(eur.pontos.len(), 1);
    }

    #[tokio::test]
    async fn gravar_os_caches_cria_a_pasta_e_passa_pela_vaga() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("ainda").join("nao").join("existe");
        let taxas = ConversorTaxas { taxas: HashMap::new(), obtido_em: "hoje".into() };
        let series = SeriesPorMoeda::new();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        gravar_caches_na_vaga(&pasta, &taxas, &series).await;
        assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser gravado com uma vaga em mãos");
        presas.devolver().await;

        let (caminho_taxas, caminho_historico) = caminhos(&pasta);
        assert!(caminho_taxas.is_file() && caminho_historico.is_file());
    }

    #[test]
    fn cache_antigo_em_float_nao_e_lido() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join(NOME_CACHE_TAXAS);
        std::fs::write(&caminho, r#"{"taxas":{"USD":{"taxaBrl":5.43,"fonteNome":"x","fonteUrl":"y"}},"obtidoEm":"x"}"#)
            .unwrap();
        assert!(ler_cache::<ConversorTaxas>(&caminho).is_none());
    }

    #[test]
    fn contrato_das_taxas_e_do_historico_so_inteiros() {
        let taxa = TaxaConversor {
            taxa_brl_nanos: 3_407_810,
            taxa_anterior_brl_nanos: Some(3_400_000),
            fonte_nome: "f".into(),
            fonte_url: "u".into(),
        };
        let json = serde_json::to_value(&taxa).unwrap();
        assert!(json["taxaBrlNanos"].is_i64());
        assert!(json["taxaAnteriorBrlNanos"].is_i64());
        assert_eq!(json.as_object().unwrap().len(), 4);

        let historico = HistoricoMoeda {
            moeda: "ARS".into(),
            pontos: vec![PontoCambio { data: "2026-09-25".into(), taxa_brl_nanos: 3_407_810 }],
            historico_desde: Some("2026-09-01".into()),
            fonte_nome: "f".into(),
            fonte_url: "u".into(),
        };
        let json = serde_json::to_value(&historico).unwrap();
        let chaves: std::collections::BTreeSet<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(chaves, ["fonteNome", "fonteUrl", "historicoDesde", "moeda", "pontos"].into());
        assert!(json["pontos"][0]["taxaBrlNanos"].is_i64());
    }

    #[test]
    fn rodada_guarda_o_ponto_anterior_para_a_variacao_do_dia() {
        let ponto = |data: &str, taxa| PontoCambio { data: data.into(), taxa_brl_nanos: taxa };
        let (taxas, _) = montar_rodada(vec![
            ("USD", Ok(vec![ponto("2026-09-24", 5_000_000_000), ponto("2026-09-25", 5_020_500_000)])),
            ("EUR", Ok(vec![ponto("2026-09-25", 6_000_000_000)])),
        ]);
        assert_eq!(taxas.taxas["USD"].taxa_anterior_brl_nanos, Some(5_000_000_000));
        assert_eq!(taxas.taxas["EUR"].taxa_anterior_brl_nanos, None, "série de um ponto não tem anterior");
    }

    #[test]
    fn cache_gravado_antes_da_variacao_continua_legivel() {
        let taxa: TaxaConversor =
            serde_json::from_str(r#"{"taxaBrlNanos":5432100000,"fonteNome":"f","fonteUrl":"u"}"#).unwrap();
        assert_eq!(taxa.taxa_anterior_brl_nanos, None);
    }

    #[tokio::test]
    async fn atualizar_sem_rede_devolve_vazio_e_nao_grava_caches_nem_banco() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_migrado().await;
        let http = http_sem_rede(tmp.path());

        let (atuais, series) = atualizar(&pool, &http).await;
        assert!(atuais.taxas.is_empty());
        assert!(series.is_empty());

        let (caminho_taxas, caminho_historico) = caminhos(tmp.path());
        assert!(!caminho_taxas.exists(), "cache de taxas não deve ser gravado sem rede");
        assert!(!caminho_historico.exists(), "cache histórico não deve ser gravado sem rede");

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conversor_cotacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 0, "nenhuma cotação deve ser gravada no banco");
    }

    #[tokio::test]
    async fn obter_taxas_com_cache_corrompido_e_sem_rede_devolve_ok_vazio() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join(NOME_CACHE_TAXAS);
        let pool = pool_migrado().await;
        let http = http_sem_rede(tmp.path());

        // Lixo total no cache
        std::fs::write(&caminho, "lixo não é json").unwrap();
        let res = obter_taxas(&pool, &http).await.unwrap();
        assert!(res.taxas.is_empty());

        // JSON cortado no meio
        std::fs::write(&caminho, r#"{"taxas":{"USD":{"taxaBrlNanos":5000"#).unwrap();
        let res = obter_taxas(&pool, &http).await.unwrap();
        assert!(res.taxas.is_empty());
    }

    #[tokio::test]
    async fn obter_historico_com_cache_corrompido_e_sem_rede_devolve_pontos_do_banco() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_migrado().await;
        let http = http_sem_rede(tmp.path());

        // Banco com 2 pontos de USD
        sqlx::query(
            "INSERT INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em) VALUES \
             ('USD', '2026-09-01', 5000000000, 'PTAX', 'https://bcb.gov.br', '2026-09-01T12:00:00.000Z'), \
             ('USD', '2026-09-02', 5100000000, 'PTAX', 'https://bcb.gov.br', '2026-09-02T12:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Cache histórico com lixo
        let (_, caminho_historico) = caminhos(tmp.path());
        std::fs::write(&caminho_historico, "lixo total no cache historico").unwrap();

        let hist = obter_historico(&pool, &http, "USD", Periodo::Tudo).await.unwrap();
        assert_eq!(hist.pontos.len(), 2);
        assert_eq!(hist.pontos[0].data, "2026-09-01");
        assert_eq!(hist.pontos[0].taxa_brl_nanos, 5_000_000_000);
        assert_eq!(hist.pontos[1].data, "2026-09-02");
        assert_eq!(hist.pontos[1].taxa_brl_nanos, 5_100_000_000);
    }

    #[tokio::test]
    async fn obter_taxas_seguido_de_obter_historico_sem_rede_nao_repete_buscar_todas() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let conexoes = Arc::new(AtomicUsize::new(0));
        let contador = Arc::clone(&conexoes);
        let servidor = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                contador.fetch_add(1, Ordering::SeqCst);
                drop(stream);
            }
        });

        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_migrado().await;
        let client =
            reqwest::Client::builder().proxy(reqwest::Proxy::all(format!("http://{addr}")).unwrap()).build().unwrap();
        let http = HttpState::com_client(client, tmp.path().to_path_buf());

        let taxas = obter_taxas(&pool, &http).await.unwrap();
        assert!(taxas.taxas.is_empty());
        let tentativas_apos_taxas = conexoes.load(Ordering::SeqCst);
        assert!(tentativas_apos_taxas > 0, "obter_taxas deve tentar a rede quando não há cache");

        let hist = obter_historico(&pool, &http, "USD", Periodo::Dias30).await.unwrap();
        assert!(hist.pontos.is_empty());
        assert_eq!(
            conexoes.load(Ordering::SeqCst),
            tentativas_apos_taxas,
            "obter_historico em seguida não pode repetir buscar_todas após falha vazia recente"
        );

        servidor.abort();
    }
}
