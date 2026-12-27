//! Taxas de referência oficiais para a comparação de Juros Compostos ("No
//! CDI (bruto)" e "Na poupança"), direto do SGS do Banco Central:
//!
//! | Série | SGS | Unidade publicada | Uso |
//! |---|---|---|---|
//! | CDI anualizado base 252 | 4389 | % ao ano, 2 casas | taxa do CDI |
//! | Poupança (regras a partir de 04/05/2012) | 195 | % no período (mês), 4 casas, TR embutida | taxa da poupança |
//! | Selic meta (Copom) | 432 | % ao ano, 2 casas | só conferência da regra da poupança |
//!
//! Nada de número inventado: série que não respondeu (ou respondeu lixo)
//! fica `None` e a tela a mostra indisponível — nunca zero. Todo valor vem
//! com a data de referência, a URL exata consultada e a marca de
//! desatualizado (mais de 5 dias úteis, `conferencia.rs`).
//!
//! Atualização: o SGS publica o CDI uma vez por dia útil (em D+1) e a
//! poupança por data de aniversário, então não há "tempo real". O cache em
//! disco (`taxas_referencia_v1.json`) vale no máximo 6 h; a tela pede de novo
//! ao abrir a sub-aba e o Rust só vai à rede se ele venceu. Rodada sem CDI
//! ou sem poupança não vira cache — a próxima abertura tenta de novo. Cada
//! rodada deixa os valores lidos no log append-only `taxas_referencia`
//! (0017, `registro.rs`).

mod conferencia;
mod registro;
mod sgs;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::{DateTime, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

use crate::concorrencia::bloqueante_com_vaga;
use crate::db::Db;
use crate::portfolio::cotacoes::HttpState;
use sgs::LeituraSgs;

const NOME_CACHE: &str = "taxas_referencia_v1.json";

/// Validade do cache. O SGS não publica mais de uma vez por dia útil; 6 h
/// pegam a publicação da manhã sem martelar a API.
const VALIDADE_CACHE_HORAS: i64 = 6;

const FONTE_NOME: &str = "Banco Central do Brasil — SGS";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Serie {
    Cdi,
    Poupanca,
    SelicMeta,
}

impl Serie {
    const fn codigo_sgs(self) -> i64 {
        match self {
            Self::Cdi => 4389,
            Self::Poupanca => 195,
            Self::SelicMeta => 432,
        }
    }

    /// Valor da coluna `serie` em `taxas_referencia`.
    const fn chave(self) -> &'static str {
        match self {
            Self::Cdi => "cdi",
            Self::Poupanca => "poupanca",
            Self::SelicMeta => "selic_meta",
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaxaReferencia {
    pub codigo_sgs: i64,
    /// `AAAA-MM-DD` do valor publicado (no CDI, o dia útil; na poupança, o aniversário).
    pub data_referencia: String,
    /// Milionésimos de ponto percentual: CDI ao ano, poupança ao mês.
    pub valor_micro_pct: i64,
    pub fonte_nome: String,
    /// URL exata consultada — abre o dado oficial no navegador.
    pub fonte_url: String,
    /// Mais de 5 dias úteis desde `data_referencia`. Calculada a cada leitura, não no cache.
    #[serde(default)]
    pub desatualizada: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaxasReferencia {
    /// `None` = sem taxa hoje (sem rede e sem cache, ou resposta inválida).
    pub cdi: Option<TaxaReferencia>,
    pub poupanca: Option<TaxaReferencia>,
    /// RFC 3339 local da rodada de rede que produziu os valores.
    pub obtido_em: String,
}

fn ler_cache(caminho: &Path, agora: DateTime<Local>) -> Option<TaxasReferencia> {
    let taxas: TaxasReferencia = serde_json::from_slice(&std::fs::read(caminho).ok()?).ok()?;
    let obtido = DateTime::parse_from_rfc3339(&taxas.obtido_em).ok()?;
    let idade = agora.signed_duration_since(obtido);
    // Idade negativa (relógio voltou) também invalida: melhor buscar de novo.
    (idade >= chrono::Duration::zero() && idade <= chrono::Duration::hours(VALIDADE_CACHE_HORAS)).then_some(taxas)
}

/// Disco do cache na vaga de trabalho pesado: a runtime nunca lê arquivo.
/// Cache ausente, vencido ou ilegível vira `None` (e a rodada de rede).
async fn ler_cache_na_vaga(caminho: &Path, agora: DateTime<Local>) -> Option<TaxasReferencia> {
    let caminho = caminho.to_path_buf();
    bloqueante_com_vaga(move || ler_cache(&caminho, agora)).await.ok().flatten()
}

fn gravar_json(caminho: &Path, json: &[u8]) {
    if let Err(e) = crate::gravacao::gravar_atomico(caminho, json) {
        tracing::warn!("falha ao gravar o cache das taxas de referência em {}: {e}", caminho.display());
    }
}

#[cfg(test)]
fn gravar_cache(caminho: &Path, taxas: &TaxasReferencia) {
    match serde_json::to_vec(taxas) {
        Ok(json) => gravar_json(caminho, &json),
        Err(e) => tracing::warn!("cache das taxas de referência não serializado: {e}"),
    }
}

/// Uma rodada de rede de cada vez no processo inteiro.
fn trava_atualizacao() -> &'static tokio::sync::Mutex<()> {
    static TRAVA: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    TRAVA.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn taxa_vigente(leitura: &LeituraSgs, hoje: NaiveDate) -> Option<TaxaReferencia> {
    let ponto = leitura.mais_recente(hoje)?;
    Some(TaxaReferencia {
        codigo_sgs: leitura.serie.codigo_sgs(),
        data_referencia: ponto.data.format("%Y-%m-%d").to_string(),
        valor_micro_pct: ponto.valor_micro_pct,
        fonte_nome: format!("{FONTE_NOME} nº {}", leitura.serie.codigo_sgs()),
        fonte_url: leitura.url.clone(),
        desatualizada: false,
    })
}

/// Confere a poupança publicada contra a regra legal com a Selic meta
/// vigente no aniversário. Divergência só vai para o log.
fn conferir_poupanca(poupanca: &LeituraSgs, selic: &LeituraSgs, hoje: NaiveDate) {
    let Some(oficial) = poupanca.mais_recente(hoje) else { return };
    let Some(meta) = selic.mais_recente(oficial.data) else {
        tracing::warn!("sem Selic meta até {} para conferir a poupança", oficial.data);
        return;
    };
    if let Some(motivo) = conferencia::divergencia_poupanca(oficial.valor_micro_pct, meta.valor_micro_pct) {
        tracing::warn!("SGS 195 de {}: {motivo}; a tela mostra o valor oficial", oficial.data);
    }
}

async fn registrar_no_banco(pool: &SqlitePool, leituras: &[&LeituraSgs]) {
    match registro::registrar(pool, leituras, &crate::conversor::registro::agora_utc()).await {
        Ok(r) => tracing::info!(
            "taxas de referência: {} novas, {} repetidas, {} recusadas",
            r.novas,
            r.repetidas,
            r.recusadas
        ),
        Err(e) => tracing::warn!("taxas de referência não gravadas no banco (a tela segue pelo cache): {e}"),
    }
}

/// Resposta de rede → leitura, com a falha no log.
fn aceitar(resposta: Result<LeituraSgs, String>) -> Option<LeituraSgs> {
    resposta.inspect_err(|e| tracing::warn!("taxa de referência indisponível: {e}")).ok()
}

/// Busca as três séries em paralelo, confere, registra e grava o cache
/// (só se CDI e poupança vieram).
async fn atualizar(pool: &SqlitePool, http: &HttpState, agora: DateTime<Local>) -> TaxasReferencia {
    let hoje = agora.date_naive();
    let (cdi, poupanca, selic) = tokio::join!(
        sgs::buscar(http.client(), Serie::Cdi, hoje),
        sgs::buscar(http.client(), Serie::Poupanca, hoje),
        sgs::buscar(http.client(), Serie::SelicMeta, hoje),
    );
    let (cdi, poupanca, selic) = (aceitar(cdi), aceitar(poupanca), aceitar(selic));
    if let (Some(p), Some(s)) = (&poupanca, &selic) {
        conferir_poupanca(p, s, hoje);
    }
    let lidas: Vec<&LeituraSgs> = [&cdi, &poupanca, &selic].into_iter().flatten().collect();
    if !lidas.is_empty() {
        registrar_no_banco(pool, &lidas).await;
    }
    let taxas = TaxasReferencia {
        cdi: cdi.as_ref().and_then(|l| taxa_vigente(l, hoje)),
        poupanca: poupanca.as_ref().and_then(|l| taxa_vigente(l, hoje)),
        obtido_em: agora.to_rfc3339(),
    };
    salvar_se_completa(http, &taxas).await;
    taxas
}

/// Serializa aqui (microssegundos) e entrega à vaga só os bytes: pasta e
/// arquivo são disco bloqueante.
async fn salvar_se_completa(http: &HttpState, taxas: &TaxasReferencia) {
    if taxas.cdi.is_none() || taxas.poupanca.is_none() {
        tracing::warn!("rodada de taxas de referência incompleta; cache não gravado");
        return;
    }
    let json = match serde_json::to_vec(taxas) {
        Ok(json) => json,
        Err(e) => return tracing::warn!("cache das taxas de referência não serializado: {e}"),
    };
    let pasta: PathBuf = http.cache_dir.clone();
    let gravou = bloqueante_com_vaga(move || {
        if let Err(e) = std::fs::create_dir_all(&pasta) {
            tracing::warn!("falha ao criar a pasta de cache das taxas: {e}");
        }
        gravar_json(&pasta.join(NOME_CACHE), &json);
    })
    .await;
    if let Err(e) = gravou {
        tracing::warn!("cache das taxas de referência não gravado: {e}");
    }
}

/// Marca, na hora da leitura, o que passou de 5 dias úteis.
fn marcar_desatualizadas(mut taxas: TaxasReferencia, hoje: NaiveDate) -> TaxasReferencia {
    for taxa in [&mut taxas.cdi, &mut taxas.poupanca].into_iter().flatten() {
        taxa.desatualizada = NaiveDate::parse_from_str(&taxa.data_referencia, "%Y-%m-%d")
            .map(|data| conferencia::esta_desatualizada(data, hoje))
            .unwrap_or(true);
    }
    taxas
}

async fn obter(pool: &SqlitePool, http: &HttpState, agora: DateTime<Local>) -> TaxasReferencia {
    let caminho = http.cache_dir.join(NOME_CACHE);
    let taxas = match ler_cache_na_vaga(&caminho, agora).await {
        Some(cache) => cache,
        None => {
            let _vez = trava_atualizacao().lock().await;
            match ler_cache_na_vaga(&caminho, agora).await {
                Some(cache) => cache,
                None => atualizar(pool, http, agora).await,
            }
        }
    };
    marcar_desatualizadas(taxas, agora.date_naive())
}

#[tauri::command]
pub async fn taxas_referencia(db: State<'_, Db>, estado: State<'_, HttpState>) -> Result<TaxasReferencia, String> {
    Ok(obter(&db.0, &estado, Local::now()).await)
}

#[cfg(test)]
mod tests;
