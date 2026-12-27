//! Caixa de entrada do celular: triagem dos comprovantes que o Syncthing
//! deixa em `<raiz>\Caixa de entrada`.

pub mod decisao;
pub mod movimento;
pub mod nome;
pub mod receita;
pub mod regras;
pub mod sincronia;

use crate::concorrencia::bloqueante_com_vaga;
use chrono::NaiveDate;
use decisao::{decidir, Destino, Entrada, Leitura, RegraAplicada, TipoRegra};
use movimento::{Movido, NovoMovimento, Organizado};
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;
use tauri::{AppHandle, Emitter, Manager, State};

/// Pasta da caixa, dentro da raiz de documentos.
pub const PASTA_CAIXA: &str = "Caixa de entrada";
const EXTENSOES: [&str; 5] = ["jpg", "jpeg", "png", "webp", "pdf"];
/// Trava 1: tamanho igual em duas leituras com este intervalo = chegou inteiro.
const ESPERA_ESTAVEL: std::time::Duration = std::time::Duration::from_secs(2);
/// Primeiro schema do extrator que lê o destinatário: leitura mais velha roda de novo.
const SCHEMA_COM_DESTINATARIO: i64 = 9;
/// `SCHEMA_EXTRATOR` do `extrator_valores.py` (teste confere): linha gravada
/// à mão neste schema não é relida pela varredura.
pub(crate) const SCHEMA_EXTRATOR: i64 = 18;
/// Últimos movimentos da aba "Organizados" (spec §8).
const LIMITE_ORGANIZADOS: i64 = 30;

#[derive(Default)]
pub struct CaixaState {
    /// Uma triagem por vez: a abertura e o vigia nunca leem o mesmo arquivo juntos.
    triagem: tokio::sync::Mutex<()>,
    /// Quem mexe em arquivo da caixa (triagem, confirmar, lixeira, desfazer).
    /// Fica presa só durante a decisão e o recorte, nunca durante o OCR:
    /// confirmar na tela não espera a leitura de outro comprovante.
    fila: tokio::sync::Mutex<()>,
    /// Último erro ao mover cada arquivo da caixa (spec §9: o motivo aparece na tela).
    falhas: FalhasAoMover,
    /// Segundos desde 1970 da última triagem completa (ronda, vigia, abertura ou botão).
    ultima_triagem: std::sync::atomic::AtomicI64,
}

/// Arquivo que a triagem quis mover e não conseguiu: fica na caixa e
/// aparece como pendente com o erro, até sair dela ou mover numa próxima vez.
#[derive(Default)]
pub(crate) struct FalhasAoMover(std::sync::Mutex<HashMap<PathBuf, String>>);

impl FalhasAoMover {
    fn mapa(&self) -> std::sync::MutexGuard<'_, HashMap<PathBuf, String>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn anotar(&self, caminho: &Path, erro: String) {
        self.mapa().insert(caminho.to_path_buf(), erro);
    }

    fn esquecer(&self, caminho: &Path) {
        self.mapa().remove(caminho);
    }

    /// Fica só quem ainda está na caixa.
    fn manter(&self, na_caixa: &HashSet<PathBuf>) {
        self.mapa().retain(|p, _| na_caixa.contains(p));
    }

    fn de(&self, caminho: &Path) -> Option<String> {
        self.mapa().get(caminho).cloned()
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumoTriagem {
    pub movidos: usize,
    pub pendentes: usize,
    /// Arquivos que a triagem deixou para depois (leitura que falhou, cópia em andamento).
    pub a_retomar: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pendente {
    pub caminho: String,
    pub arquivo: String,
    pub motivo: String,
    /// Cópia de outro comprovante (duplicado, possível duplicado, conflito
    /// do Syncthing): a tela oferece "Mandar para a Lixeira".
    pub duplicado: bool,
    pub nome_sugerido: String,
    pub valor_centavos: Option<i64>,
    pub data_pagamento: Option<String>,
    pub destinatario: Option<String>,
    pub categoria_sugerida: Option<String>,
    pub nao_gasto_sugerido: bool,
    pub tipo: crate::proventos::tipos::TipoPendente,
    pub liquido_centavos: Option<i64>,
    pub mes_referencia: Option<String>,
    pub ano_referencia: Option<String>,
    pub decomposicao: Option<crate::extracao::DecomposicaoHolerite>,
    pub candidato_id: Option<i64>,
    pub motivo_candidato: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmacao {
    pub caminho: String,
    pub nome: String,
    pub valor_centavos: i64,
    pub data_pagamento: String,
    pub nao_gasto: bool,
    pub categoria: Option<String>,
    pub lembrar: bool,
    pub destinatario: Option<String>,
}

/// O arquivo está direto na caixa (sem subpasta)? Compara sem caixa alta e
/// com `/` ou `\`, como o Windows. Única porta de entrada para mover e
/// mandar para a Lixeira.
pub fn esta_na_caixa(raiz: &Path, caminho: &Path) -> bool {
    let normalizar = |p: &Path| p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase();
    let caixa = normalizar(&raiz.join(PASTA_CAIXA));
    caminho.parent().is_some_and(|pai| normalizar(pai) == caixa)
}

/// Valida que `origem` é um arquivo regular (não symlink) diretamente dentro da pasta
/// canônica `<raiz>/Caixa de entrada`. Devolve o caminho canônico da origem. Bloqueante.
pub(crate) fn validar_na_caixa_canonica(raiz: &Path, origem: &Path) -> Result<PathBuf, String> {
    if !esta_na_caixa(raiz, origem) {
        return Err("o arquivo não está na caixa de entrada".into());
    }
    let meta = std::fs::symlink_metadata(origem).map_err(|_| "o arquivo não está na caixa de entrada".to_string())?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("o arquivo não está na caixa de entrada".into());
    }
    let caixa_canon =
        raiz.join(PASTA_CAIXA).canonicalize().map_err(|_| "o arquivo não está na caixa de entrada".to_string())?;
    let origem_canon = origem.canonicalize().map_err(|_| "o arquivo não está na caixa de entrada".to_string())?;
    if origem_canon.parent() != Some(caixa_canon.as_path()) {
        return Err("o arquivo não está na caixa de entrada".into());
    }
    Ok(origem_canon)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PastaDeRenda {
    Contracheques,
    Mista,
}

pub fn pasta_de_renda(raiz: &Path, pasta: &Path) -> Option<PastaDeRenda> {
    let norm = |p: &Path| p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string();
    let r_str = norm(raiz);
    let p_str = norm(pasta);

    let relativo = if !r_str.is_empty() && p_str.to_lowercase().starts_with(&r_str.to_lowercase()) {
        let sobra = p_str.get(r_str.len()..)?;
        sobra.strip_prefix('/')?
    } else if pasta.is_relative() {
        p_str.as_str()
    } else {
        return None;
    };

    let partes: Vec<&str> = relativo.split('/').filter(|s| !s.is_empty()).collect();
    if partes.len() != 2 {
        return None;
    }

    let p0 = crate::scanner::normalizacao::sem_acento(partes[0]);
    let p1 = crate::scanner::normalizacao::sem_acento(partes[1]);

    if p0 == "proventos" && p1 == "contracheques de pagamento" {
        return Some(PastaDeRenda::Contracheques);
    }

    if crate::scanner::ano_valido(partes[0])
        && ((p1.starts_with("contracheque") && p1.contains("pagamento"))
            || (p1.starts_with("comprovante") && p1.contains("rendimento")))
    {
        return Some(PastaDeRenda::Mista);
    }

    None
}

fn tipo_na_pasta_mista_com_cache(
    cache: Option<&CacheLinha>,
    arquivo: &NaCaixa,
) -> Option<crate::proventos::tipos::TipoPendente> {
    use crate::proventos::tipos::TipoPendente;
    if let Some(linha) = cache {
        if u64::try_from(linha.tamanho_bytes).ok() == Some(arquivo.tamanho) {
            if linha.schema_extrator >= 11 {
                if let Some(meses) = crate::extracao::meses_do_informe_de_json(linha.meses_informe.as_deref()) {
                    if !meses.is_empty() {
                        return None;
                    }
                }
            }
            if linha.schema_extrator >= 10
                && (linha.liquido_centavos.is_some()
                    || linha.mes_referencia.is_some()
                    || linha.ano_referencia.is_some())
            {
                return Some(TipoPendente::HoleriteMensal);
            }
        }
    }

    let nome = arquivo.caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let nome_norm = crate::scanner::normalizacao::sem_acento(&nome);
    static RE_INFORME_CR: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re_informe_cr = RE_INFORME_CR.get_or_init(|| regex::Regex::new(r"^cr\d+-\d{4}\.pdf$").unwrap());
    if nome_norm.contains("comprovante") || nome_norm.contains("informe") || re_informe_cr.is_match(&nome_norm) {
        None
    } else {
        Some(TipoPendente::HoleriteMensal)
    }
}

#[cfg(test)]
pub(crate) async fn tipo_na_pasta_mista(
    pool: &SqlitePool,
    raiz: &Path,
    arquivo: &NaCaixa,
) -> Option<crate::proventos::tipos::TipoPendente> {
    let linha = buscar_cache_linha(pool, raiz, &arquivo.caminho).await.unwrap_or_else(|e| {
        tracing::warn!("caixa: cache do tipo ilegível: {e}");
        None
    });
    tipo_na_pasta_mista_com_cache(linha.as_ref(), arquivo)
}

pub fn subpasta_vigiada(raiz: &Path, caminho: &Path) -> Option<PastaDeRenda> {
    let pai = caminho.parent()?;
    pasta_de_renda(raiz, pai)
}

/// Dia em que o arquivo chegou à caixa: injetado para os testes não
/// dependerem do relógio (`chegada_do_arquivo` no app).
pub(crate) type ChegadaDe = fn(&Path, NaiveDate) -> NaiveDate;

fn chegada_de_metadata(meta: Option<&std::fs::Metadata>, hoje: NaiveDate) -> NaiveDate {
    meta.and_then(|m| m.created().or_else(|_| m.modified()).ok())
        .map(|t| chrono::DateTime::<chrono::Local>::from(t).date_naive())
        .unwrap_or(hoje)
}

/// Dia (hora local) em que o Syncthing criou o arquivo; sem data de
/// criação, a da última gravação; sem nenhuma, `hoje`. Bloqueante.
#[cfg(test)]
fn chegada_do_arquivo(caminho: &Path, hoje: NaiveDate) -> NaiveDate {
    chegada_de_metadata(std::fs::metadata(caminho).ok().as_ref(), hoje)
}

fn no_fuso<Tz: chrono::TimeZone>(utc: &str, fuso: &Tz) -> Option<chrono::NaiveDateTime> {
    chrono::DateTime::parse_from_rfc3339(utc).ok().map(|d| d.with_timezone(fuso).naive_local())
}

/// `registrado_em` (UTC no banco) como ISO sem fuso, na hora de `fuso`.
/// Texto que não é data volta como veio.
fn hora_no_fuso<Tz: chrono::TimeZone>(utc: &str, fuso: &Tz) -> String {
    no_fuso(utc, fuso).map(|d| d.format("%Y-%m-%dT%H:%M:%S").to_string()).unwrap_or_else(|| utc.to_string())
}

/// `registrado_em` na hora local, para a tela.
pub(crate) fn hora_local(utc: &str) -> String {
    hora_no_fuso(utc, &chrono::Local)
}

/// Dia local de um `registrado_em` (UTC no banco).
pub(crate) fn dia_local(utc: &str) -> Option<NaiveDate> {
    no_fuso(utc, &chrono::Local).map(|d| d.date())
}

#[derive(Debug, Clone)]
pub(crate) struct NaCaixa {
    pub(crate) caminho: PathBuf,
    pub(crate) tamanho: u64,
    pub(crate) chegada: NaiveDate,
}

/// Sufixo de arquivo em trânsito (download ou sincronização em andamento): ainda não é o comprovante.
const SUFIXOS_EM_TRANSITO: [&str; 4] = ["tmp", "crdownload", "part", "partial"];

/// Nome cuja extensão o leitor não conhece. "Padaria 12.50" e "Dr. Silva" entram:
/// o texto depois do último ponto é parte do nome digitado no celular, não
/// extensão. Provisório (`.x`, `~x`) e arquivo em trânsito não contam.
pub(crate) fn sem_extensao_lida(caminho: &Path) -> bool {
    let nome = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if nome.starts_with('.') || nome.starts_with('~') {
        return false;
    }
    let Some(ext) = caminho.extension().map(|e| e.to_string_lossy().to_lowercase()) else { return true };
    !EXTENSOES.contains(&ext.as_str()) && !SUFIXOS_EM_TRANSITO.contains(&ext.as_str())
}

/// Extensão pelo começo do arquivo (JPEG, PNG, WebP, PDF); `None` se não reconhece.
fn extensao_pelo_conteudo(cabecalho: &[u8]) -> Option<&'static str> {
    match cabecalho {
        [0xFF, 0xD8, 0xFF, ..] => Some("jpg"),
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [b'%', b'P', b'D', b'F', ..] => Some("pdf"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        _ => None,
    }
}

/// O celular perde a extensão quando o nome é digitado por cima ("Aluguel OUT26
/// pago"), e sem extensão a triagem e o vigia ignoravam o comprovante em
/// silêncio. Acrescenta a extensão que o conteúdo mostra, sem sobrescrever
/// nada: se o nome com extensão já existe, o arquivo fica como está. Bloqueante.
fn acrescentar_extensao_pelo_conteudo(caixa: &Path) {
    use std::io::Read;
    let Ok(es) = std::fs::read_dir(caixa) else { return };
    for e in es.filter_map(Result::ok) {
        let caminho = e.path();
        let nome = e.file_name().to_string_lossy().into_owned();
        if !sem_extensao_lida(&caminho) || !e.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let mut cabecalho = [0u8; 12];
        let lidos = std::fs::File::open(&caminho).and_then(|mut f| f.read(&mut cabecalho)).unwrap_or(0);
        let Some(ext) = extensao_pelo_conteudo(&cabecalho[..lidos]) else { continue };
        let destino = caixa.join(format!("{nome}.{ext}"));
        if destino.exists() {
            tracing::warn!("caixa: {nome:?} sem extensão não renomeado, já existe {ext}");
            continue;
        }
        if let Err(erro) = std::fs::rename(&caminho, &destino) {
            tracing::warn!("caixa: não consegui acrescentar .{ext} a {nome:?}: {erro}");
        }
    }
}

#[derive(Debug, Clone)]
struct EntradaCaixa {
    item: NaCaixa,
    mtime: Option<SystemTime>,
}

fn listar_pasta_interna(pasta: &Path, hoje: NaiveDate, chegada_de: Option<ChegadaDe>, v: &mut Vec<EntradaCaixa>) {
    let Ok(es) = std::fs::read_dir(pasta) else {
        return;
    };
    for e in es.filter_map(Result::ok) {
        if !e.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let n = e.file_name().to_string_lossy().to_lowercase();
        if n.ends_with(".tmp") || n.starts_with(".syncthing.") || n.starts_with('~') {
            continue;
        }
        let caminho = e.path();
        if !caminho.extension().is_some_and(|x| EXTENSOES.contains(&x.to_string_lossy().to_lowercase().as_str())) {
            continue;
        }
        let meta = e.metadata().ok();
        let tamanho = meta.as_ref().map_or(0, std::fs::Metadata::len);
        let mtime = meta.as_ref().and_then(|m| m.modified().ok());
        let chegada = match chegada_de {
            Some(f) => f(&caminho, hoje),
            None => chegada_de_metadata(meta.as_ref(), hoje),
        };
        v.push(EntradaCaixa { item: NaCaixa { caminho, tamanho, chegada }, mtime });
    }
}

/// Comprovantes soltos na caixa (sem subpasta, sem temporário do Syncthing),
/// em ordem de nome. Somente leitura (não renomeia arquivos). Bloqueante.
fn listar_caixa_com_mtime(raiz: &Path, hoje: NaiveDate, chegada_de: Option<ChegadaDe>) -> Vec<EntradaCaixa> {
    let mut v = Vec::new();
    listar_pasta_interna(&raiz.join(PASTA_CAIXA), hoje, chegada_de, &mut v);
    listar_pasta_interna(&raiz.join("Proventos").join("Contracheques de Pagamento"), hoje, chegada_de, &mut v);
    if let Ok(entradas) = std::fs::read_dir(raiz) {
        let mut anos: Vec<_> = entradas
            .filter_map(Result::ok)
            .filter(|e| {
                e.file_type().is_ok_and(|t| t.is_dir())
                    && e.file_name().to_str().is_some_and(crate::scanner::ano_valido)
            })
            .map(|e| e.path())
            .collect();
        anos.sort();
        for ano_path in anos {
            if let Ok(subentradas) = std::fs::read_dir(&ano_path) {
                let mut subs: Vec<_> = subentradas
                    .filter_map(Result::ok)
                    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                    .map(|e| e.path())
                    .collect();
                subs.sort();
                for sub_path in subs {
                    if pasta_de_renda(raiz, &sub_path) == Some(PastaDeRenda::Mista) {
                        listar_pasta_interna(&sub_path, hoje, chegada_de, &mut v);
                    }
                }
            }
        }
    }
    v.sort_by(|a, b| a.item.caminho.cmp(&b.item.caminho));
    v
}

#[cfg(test)]
fn listar_caixa(raiz: &Path, hoje: NaiveDate, chegada_de: ChegadaDe) -> Vec<NaCaixa> {
    listar_caixa_com_mtime(raiz, hoje, Some(chegada_de)).into_iter().map(|e| e.item).collect()
}

fn stat_tamanhos(caminhos: &[PathBuf]) -> HashMap<PathBuf, u64> {
    caminhos
        .iter()
        .filter_map(|p| {
            let m = std::fs::metadata(p).ok()?;
            m.is_file().then(|| (p.clone(), m.len()))
        })
        .collect()
}

async fn stat_tamanhos_async(caminhos: &[PathBuf]) -> HashMap<PathBuf, u64> {
    let lista = caminhos.to_vec();
    bloqueante_com_vaga(move || stat_tamanhos(&lista)).await.unwrap_or_else(|e| {
        tracing::warn!("caixa: stat dos arquivos falhou: {e}");
        HashMap::new()
    })
}

async fn arquivos_da_caixa_com_mtime(raiz: &Path, hoje: NaiveDate, chegada_de: Option<ChegadaDe>) -> Vec<EntradaCaixa> {
    let raiz = raiz.to_path_buf();
    bloqueante_com_vaga(move || listar_caixa_com_mtime(&raiz, hoje, chegada_de)).await.unwrap_or_else(|e| {
        tracing::warn!("caixa: listagem falhou: {e}");
        Vec::new()
    })
}

#[derive(Debug, Clone)]
struct CacheLinha {
    valor_centavos: Option<i64>,
    data_pagamento: Option<String>,
    destinatario: Option<String>,
    schema_extrator: i64,
    confianca: String,
    tamanho_bytes: i64,
    liquido_centavos: Option<i64>,
    mes_referencia: Option<String>,
    ano_referencia: Option<String>,
    decomposicao_json: Option<String>,
    sentido: Option<String>,
    meses_informe: Option<String>,
}

impl CacheLinha {
    fn leitura(&self, tamanho: u64) -> Option<Leitura> {
        if self.schema_extrator < SCHEMA_COM_DESTINATARIO || u64::try_from(self.tamanho_bytes).ok() != Some(tamanho) {
            return None;
        }
        if self.confianca == "nenhuma"
            && self.valor_centavos.is_none()
            && self.data_pagamento.is_none()
            && self.destinatario.is_none()
        {
            return Some(Leitura::Falhou);
        }
        Some(Leitura::Lida {
            valor_centavos: self.valor_centavos,
            data_pagamento: self.data_pagamento.as_deref().and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()),
            destinatario: self.destinatario.clone().filter(|d| nome::parece_nome(d)),
        })
    }

    fn holerite(&self, tamanho: u64) -> Option<HoleriteCache> {
        if self.schema_extrator < 10 || u64::try_from(self.tamanho_bytes).ok() != Some(tamanho) {
            return None;
        }
        if self.schema_extrator < SCHEMA_EXTRATOR && (self.mes_referencia.is_none() || self.ano_referencia.is_none()) {
            return None;
        }
        if self.liquido_centavos.is_none() && self.mes_referencia.is_none() && self.ano_referencia.is_none() {
            return None;
        }
        let decomposicao = crate::extracao::DecomposicaoHolerite::de_json(self.decomposicao_json.as_deref());
        Some(HoleriteCache {
            liquido_centavos: self.liquido_centavos,
            mes_referencia: self.mes_referencia.clone(),
            ano_referencia: self.ano_referencia.clone(),
            decomposicao,
            schema: self.schema_extrator,
        })
    }

    fn sentido(&self, tamanho: u64) -> Option<String> {
        if self.schema_extrator < 12 || u64::try_from(self.tamanho_bytes).ok() != Some(tamanho) {
            return None;
        }
        self.sentido.clone()
    }

    fn meses_informe(&self, tamanho: u64) -> Option<Vec<crate::extracao::MesDoInforme>> {
        if self.schema_extrator < 11 || u64::try_from(self.tamanho_bytes).ok() != Some(tamanho) {
            return None;
        }
        crate::extracao::meses_do_informe_de_json(self.meses_informe.as_deref())
    }

    fn situacao_subpasta(&self, tamanho: u64, reler_falhas: bool) -> LeituraSubpasta {
        if let Some(h) = self.holerite(tamanho) {
            // Schema 18 altera a competência para mês de pagamento efetivo em contracheques do empregador: cache anterior precisa ser relido.
            if h.liquido_centavos.is_some()
                && h.mes_referencia.is_some()
                && h.ano_referencia.is_some()
                && h.schema >= SCHEMA_EXTRATOR
            {
                return LeituraSubpasta::JaLida;
            }
        }
        if self.meses_informe(tamanho).is_some_and(|m| !m.is_empty()) {
            return LeituraSubpasta::JaLida;
        }
        if self.schema_extrator >= SCHEMA_EXTRATOR && u64::try_from(self.tamanho_bytes).ok() == Some(tamanho) {
            if reler_falhas {
                LeituraSubpasta::LerAgora
            } else {
                LeituraSubpasta::FalhouSemReler
            }
        } else {
            LeituraSubpasta::LerAgora
        }
    }
}

fn linha_para_cache(row: &sqlx::sqlite::SqliteRow) -> Result<(String, CacheLinha), sqlx::Error> {
    let chave: String = row.try_get("chave_relativa")?;
    let linha = CacheLinha {
        valor_centavos: row.try_get("valor_centavos")?,
        data_pagamento: row.try_get("data_pagamento")?,
        destinatario: row.try_get("destinatario")?,
        schema_extrator: row.try_get("schema_extrator")?,
        confianca: row.try_get("confianca")?,
        tamanho_bytes: row.try_get("tamanho_bytes")?,
        liquido_centavos: row.try_get("liquido_centavos")?,
        mes_referencia: row.try_get("mes_referencia")?,
        ano_referencia: row.try_get("ano_referencia")?,
        decomposicao_json: row.try_get("decomposicao_json")?,
        sentido: row.try_get("sentido")?,
        meses_informe: row.try_get("meses_informe")?,
    };
    Ok((chave, linha))
}

async fn buscar_cache_linha(pool: &SqlitePool, raiz: &Path, caminho: &Path) -> Result<Option<CacheLinha>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT chave_relativa, valor_centavos, data_pagamento, destinatario, schema_extrator, confianca, \
         tamanho_bytes, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json, sentido, meses_informe \
         FROM valores_extraidos WHERE chave_relativa = ?",
    )
    .bind(crate::scanner::chave_cache(raiz, caminho))
    .fetch_optional(pool)
    .await?;
    row.as_ref().map(linha_para_cache).transpose().map(|opt| opt.map(|(_, l)| l))
}

async fn carregar_cache_mapa(pool: &SqlitePool) -> Result<HashMap<String, CacheLinha>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT chave_relativa, valor_centavos, data_pagamento, destinatario, schema_extrator, confianca, \
         tamanho_bytes, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json, sentido, meses_informe \
         FROM valores_extraidos",
    )
    .fetch_all(pool)
    .await?;
    rows.iter().map(linha_para_cache).collect()
}

/// Leitura do OCR guardada no cache. `None`: ainda não lido, lido por um
/// extrator anterior ao destinatário, ou de outro arquivo que tinha o mesmo
/// nome (tamanho diferente, a mesma regra de reaproveitar do `varrer` do
/// Python). Linha `sem_leitura` (OCR indisponível, timeout, arquivo
/// ilegível: confiança "nenhuma" e nada lido) é `Falhou`.
pub(crate) async fn leitura_do_cache(pool: &SqlitePool, raiz: &Path, arquivo: &NaCaixa) -> Option<Leitura> {
    let linha = buscar_cache_linha(pool, raiz, &arquivo.caminho).await.unwrap_or_else(|e| {
        tracing::warn!("caixa: cache do OCR ilegível: {e}");
        None
    })?;
    linha.leitura(arquivo.tamanho)
}

struct HoleriteCache {
    liquido_centavos: Option<i64>,
    mes_referencia: Option<String>,
    ano_referencia: Option<String>,
    decomposicao: Option<crate::extracao::DecomposicaoHolerite>,
    schema: i64,
}

#[cfg(test)]
async fn holerite_do_cache(pool: &SqlitePool, raiz: &Path, arquivo: &NaCaixa) -> Option<HoleriteCache> {
    let linha = buscar_cache_linha(pool, raiz, &arquivo.caminho).await.unwrap_or_else(|e| {
        tracing::warn!("caixa: cache do holerite ilegível: {e}");
        None
    })?;
    linha.holerite(arquivo.tamanho)
}

pub(crate) async fn holerite_ja_confirmado(pool: &SqlitePool, caminho: &str) -> bool {
    sqlx::query("SELECT 1 FROM proventos_historico WHERE desfeito_em IS NULL AND caminho_documento = ? LIMIT 1")
        .bind(caminho)
        .fetch_optional(pool)
        .await
        .unwrap_or_else(|e| {
            // Em caso de erro na consulta, não esconde o holerite da caixa de entrada.
            tracing::warn!("caixa: erro ao verificar proventos_historico para {caminho}: {e}");
            None
        })
        .is_some()
}

pub(crate) async fn contracheque_tirado_da_caixa(pool: &SqlitePool, caminho: &str) -> bool {
    sqlx::query("SELECT 1 FROM caixa_contracheques_tirados WHERE caminho = ? LIMIT 1")
        .bind(caminho)
        .fetch_optional(pool)
        .await
        .unwrap_or_else(|e| {
            // Em caso de erro na consulta, não esconde o contracheque da caixa de entrada.
            tracing::warn!("caixa: erro ao verificar caixa_contracheques_tirados para {caminho}: {e}");
            None
        })
        .is_some()
}

pub(crate) async fn tirar_contracheque_no_banco(pool: &SqlitePool, caminho: &str) -> Result<(), String> {
    if caminho.is_empty() || caminho.len() > 1024 {
        return Err("caminho inválido".to_string());
    }
    sqlx::query("INSERT OR IGNORE INTO caixa_contracheques_tirados (caminho) VALUES (?)")
        .bind(caminho)
        .execute(pool)
        .await
        .map_err(|e| format!("erro ao tirar contracheque da caixa: {e}"))?;
    Ok(())
}

pub(crate) async fn voltar_contracheque_no_banco(pool: &SqlitePool, caminho: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM caixa_contracheques_tirados WHERE caminho = ?")
        .bind(caminho)
        .execute(pool)
        .await
        .map_err(|e| format!("erro ao voltar contracheque para a caixa: {e}"))?;
    Ok(())
}

struct Avaliacao {
    leitura: Leitura,
    regra: Option<RegraAplicada>,
    destino: Destino,
}

#[derive(Default)]
struct ContextoAvaliacao {
    regras: tokio::sync::OnceCell<Vec<regras::Regra>>,
    nomes: tokio::sync::OnceCell<regras::IndiceCategoriasPorNome>,
}

impl ContextoAvaliacao {
    async fn regras(&self, pool: &SqlitePool) -> Result<&[regras::Regra], String> {
        self.regras.get_or_try_init(|| regras::listar(pool)).await.map(Vec::as_slice)
    }

    async fn nomes(&self, pool: &SqlitePool) -> Result<&regras::IndiceCategoriasPorNome, String> {
        self.nomes.get_or_try_init(|| regras::indice_categorias_por_nome(pool)).await
    }
}

async fn avaliar_com_banco(
    pool: &SqlitePool,
    ctx: &ContextoAvaliacao,
    arquivo: &NaCaixa,
    mtime: Option<SystemTime>,
    hoje: NaiveDate,
    ainda_chegando: bool,
    leitura: &Leitura,
) -> Result<(Option<RegraAplicada>, Destino), String> {
    let caminho = arquivo.caminho.as_path();
    let (dest_ocr, valor, data) = match leitura {
        Leitura::Lida { destinatario, valor_centavos, data_pagamento } => {
            (destinatario.clone(), *valor_centavos, *data_pagamento)
        }
        Leitura::Falhou | Leitura::NaoLida => (None, None, None),
    };
    let chave = dest_ocr.as_deref().map(nome::chave_destinatario).unwrap_or_default();
    let regras = ctx.regras(pool).await?;
    let regra = (!chave.is_empty())
        .then(|| regras::resolver(regras, &chave))
        .flatten()
        .map(|r| RegraAplicada { nome: r.nome.clone(), tipo: r.tipo.clone() });
    let mut maior = if chave.is_empty() { None } else { regras::maior_pago(pool, &chave).await? };
    let stem = caminho.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    // Foto sem regra de destinatário: o nome que o usuário já usou antes decide a categoria.
    let regra = match (regra, nome::chave_do_nome(&stem)) {
        (None, Some(k)) if chave.is_empty() => match ctx.nomes(pool).await?.consultar(&k) {
            Some((categoria, maior_do_nome)) => {
                maior = Some(maior_do_nome);
                Some(RegraAplicada { nome: format!("do nome «{stem}»"), tipo: TipoRegra::Gasto { categoria } })
            }
            None => None,
        },
        (r, _) => r,
    };
    let c = caminho.to_path_buf();
    let tamanho = arquivo.tamanho;
    let hash =
        bloqueante_com_vaga(move || movimento::hash_arquivo_cacheado(&c, tamanho, mtime).ok()).await.ok().flatten();
    let (duplicado, desfeito) = match &hash {
        Some(h) => (regras::por_hash(pool, h).await?, regras::desfeito(pool, h).await?),
        None => (None, false),
    };
    let possivel = match (valor, data) {
        (Some(v), Some(d)) if !chave.is_empty() => regras::por_assinatura(pool, v, &d.to_string(), &chave).await?,
        _ => None,
    };
    let destino = decidir(&Entrada {
        stem: &stem,
        ainda_chegando,
        leitura,
        chegada: arquivo.chegada,
        hoje,
        regra: regra.as_ref(),
        maior_ja_pago: maior,
        duplicado_hash: duplicado.as_ref(),
        possivel_duplicado: possivel.as_deref(),
        desfeito,
    });
    Ok((regra, destino))
}

/// Monta a `Entrada` (regra, histórico, duplicados e desfeitos vindos do
/// banco) e decide. Arquivo ilegível no disco não tem hash: sem duplicado.
/// Se `caixa_regras` ou `caixa_movimentos` falhar, registra `tracing::warn!` e
/// devolve `Destino::Revisar` (fail-closed) para não mover nem tratar como não-desfeito/não-duplicado.
async fn avaliar_com_contexto(
    pool: &SqlitePool,
    ctx: &ContextoAvaliacao,
    arquivo: &NaCaixa,
    mtime: Option<SystemTime>,
    hoje: NaiveDate,
    ainda_chegando: bool,
    leitura: Leitura,
) -> Avaliacao {
    match avaliar_com_banco(pool, ctx, arquivo, mtime, hoje, ainda_chegando, &leitura).await {
        Ok((regra, destino)) => Avaliacao { leitura, regra, destino },
        Err(e) => {
            tracing::warn!("caixa: avaliação bloqueada por erro no banco para {}: {e}", arquivo.caminho.display());
            Avaliacao {
                leitura,
                regra: None,
                destino: Destino::Revisar {
                    motivo: "Falha ao consultar regras ou histórico no banco".to_string(),
                    descartavel: false,
                },
            }
        }
    }
}

enum LeituraSubpasta {
    JaLida,
    LerAgora,
    FalhouSemReler,
}

/// Núcleo testável da triagem. `ler` roda o OCR de um arquivo sem leitura
/// boa no cache (no app, `extracao::executar_arquivo_unico`; nos testes,
/// uma leitura falsa). O OCR roda fora da `fila`; decidir e recortar, dentro.
/// `reler_falhas`: só a abertura tenta de novo o arquivo que o OCR já não
/// leu; a triagem do vigia lê apenas o que ainda não foi lido.
#[allow(clippy::too_many_arguments)]
async fn triar_pasta_com_fonte<F, Fut>(
    pool: &SqlitePool,
    raiz: &Path,
    hoje: NaiveDate,
    chegada_de: Option<ChegadaDe>,
    fila: &tokio::sync::Mutex<()>,
    falhas: &FalhasAoMover,
    reler_falhas: bool,
    ler: &F,
) -> ResumoTriagem
where
    F: Fn(PathBuf) -> Fut,
    Fut: Future<Output = Result<(), String>>,
{
    let raiz_ext = raiz.to_path_buf();
    let _ = bloqueante_com_vaga(move || acrescentar_extensao_pelo_conteudo(&raiz_ext.join(PASTA_CAIXA))).await;
    let antes = arquivos_da_caixa_com_mtime(raiz, hoje, chegada_de).await;
    if antes.is_empty() {
        // Caixa vazia: nenhuma falha de movimento anterior ainda vale.
        falhas.manter(&HashSet::new());
        return ResumoTriagem::default();
    }
    let caminhos_antes: Vec<PathBuf> = antes.iter().map(|a| a.item.caminho.clone()).collect();
    tokio::time::sleep(if cfg!(test) { std::time::Duration::ZERO } else { ESPERA_ESTAVEL }).await;
    let depois = stat_tamanhos_async(&caminhos_antes).await;
    let (estaveis, chegando): (Vec<EntradaCaixa>, Vec<EntradaCaixa>) =
        antes.into_iter().partition(|a| depois.get(&a.item.caminho) == Some(&a.item.tamanho));
    let mut a_retomar = chegando.len();

    let cache_antes = match carregar_cache_mapa(pool).await {
        Ok(m) => m,
        Err(e) => {
            tracing::warn!("caixa: cache ilegível antes da leitura: {e}");
            return ResumoTriagem { a_retomar: estaveis.len() + chegando.len(), ..ResumoTriagem::default() };
        }
    };
    let mut leu_algo = false;
    for a in &estaveis {
        let linha = cache_antes.get(&crate::scanner::chave_cache(raiz, &a.item.caminho));
        let precisa_ler = if subpasta_vigiada(raiz, &a.item.caminho).is_some() {
            match linha {
                Some(c) => match c.situacao_subpasta(a.item.tamanho, reler_falhas) {
                    LeituraSubpasta::JaLida => false,
                    LeituraSubpasta::LerAgora => true,
                    LeituraSubpasta::FalhouSemReler => {
                        a_retomar += 1;
                        false
                    }
                },
                None => true,
            }
        } else {
            match linha.and_then(|c| c.leitura(a.item.tamanho)) {
                Some(Leitura::Lida { .. }) => false,
                Some(Leitura::Falhou) => {
                    if !reler_falhas {
                        a_retomar += 1;
                    }
                    reler_falhas
                }
                _ => true,
            }
        };
        if precisa_ler {
            leu_algo = true;
            if let Err(e) = ler(a.item.caminho.clone()).await {
                tracing::warn!("caixa: leitura falhou para {}: {e}", a.item.caminho.display());
            }
        }
    }

    let _vez = fila.lock().await;
    // Confirmado ou mandado para a Lixeira enquanto o OCR rodava: já saiu da caixa.
    let ainda_la: HashSet<PathBuf> = stat_tamanhos_async(&caminhos_antes).await.into_keys().collect();
    let cache_depois = if leu_algo { carregar_cache_mapa(pool).await } else { Ok(cache_antes) };
    let ctx = ContextoAvaliacao::default();
    let mut resumo = ResumoTriagem { a_retomar, ..ResumoTriagem::default() };
    for a in estaveis.iter().filter(|a| ainda_la.contains(&a.item.caminho)) {
        if subpasta_vigiada(raiz, &a.item.caminho).is_some() {
            continue;
        }
        let mapa = match &cache_depois {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!("caixa: cache do sentido ilegível: {e}");
                resumo.pendentes += 1;
                continue;
            }
        };
        let linha = mapa.get(&crate::scanner::chave_cache(raiz, &a.item.caminho));
        if linha.and_then(|c| c.sentido(a.item.tamanho)).as_deref() == Some("recebido") {
            resumo.pendentes += 1;
            continue;
        }
        let leitura = linha.and_then(|c| c.leitura(a.item.tamanho)).unwrap_or(Leitura::NaoLida);
        let Avaliacao { leitura, regra, destino } =
            avaliar_com_contexto(pool, &ctx, &a.item, a.mtime, hoje, false, leitura).await;
        match &destino {
            Destino::Ignorar => {}
            Destino::Revisar { .. } => resumo.pendentes += 1,
            Destino::Gasto { .. } | Destino::NaoGasto { .. } => {
                let Leitura::Lida { valor_centavos, data_pagamento, destinatario } = &leitura else { continue };
                let motivo = match (&regra, &destino) {
                    (Some(r), Destino::Gasto { categoria, .. }) => format!("regra {} → {categoria}", r.nome),
                    (Some(r), _) => format!("regra {} → não é gasto", r.nome),
                    _ => "regra".to_string(),
                };
                let novo = NovoMovimento {
                    valor_centavos: *valor_centavos,
                    data_pagamento: data_pagamento.map(|d| d.to_string()),
                    destinatario_chave: destinatario.as_deref().map(nome::chave_destinatario),
                    destinatario_nome: None,
                    motivo,
                    automatico: true,
                };
                match movimento::mover(pool, raiz, &a.item.caminho, &destino, novo).await {
                    Ok(_) => {
                        falhas.esquecer(&a.item.caminho);
                        resumo.movidos += 1;
                    }
                    Err(e) => {
                        tracing::warn!("caixa: não moveu {}: {e}", a.item.caminho.display());
                        falhas.anotar(&a.item.caminho, e);
                        resumo.pendentes += 1;
                    }
                }
            }
        }
    }
    falhas.manter(&ainda_la);
    resumo
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn triar_pasta<F, Fut>(
    pool: &SqlitePool,
    raiz: &Path,
    hoje: NaiveDate,
    chegada_de: ChegadaDe,
    fila: &tokio::sync::Mutex<()>,
    falhas: &FalhasAoMover,
    reler_falhas: bool,
    ler: &F,
) -> ResumoTriagem
where
    F: Fn(PathBuf) -> Fut,
    Fut: Future<Output = Result<(), String>>,
{
    triar_pasta_com_fonte(pool, raiz, hoje, Some(chegada_de), fila, falhas, reler_falhas, ler).await
}

/// Tudo o que está na caixa esperando o usuário, com o que o OCR leu. Somente leitura.
async fn pendentes_da_pasta_com_fonte(
    pool: &SqlitePool,
    raiz: &Path,
    hoje: NaiveDate,
    chegada_de: Option<ChegadaDe>,
    falhas: &FalhasAoMover,
) -> Vec<Pendente> {
    let entradas = arquivos_da_caixa_com_mtime(raiz, hoje, chegada_de).await;
    if entradas.is_empty() {
        return Vec::new();
    }
    let cache_mapa = carregar_cache_mapa(pool).await.unwrap_or_else(|e| {
        tracing::warn!("caixa: erro ao carregar cache da caixa: {e}");
        HashMap::new()
    });
    let dic = match crate::scanner::dicionario::carregar(pool).await {
        Ok(d) => Some(d),
        Err(e) => {
            tracing::warn!("caixa: erro ao carregar dicionário: {e}");
            None
        }
    };
    let ctx = ContextoAvaliacao::default();
    let mut v = Vec::new();
    for entry in entradas {
        let a = entry.item;
        let linha = cache_mapa.get(&crate::scanner::chave_cache(raiz, &a.caminho));
        if let Some(pasta) = subpasta_vigiada(raiz, &a.caminho) {
            let eh_holerite = match pasta {
                PastaDeRenda::Contracheques => true,
                PastaDeRenda::Mista => tipo_na_pasta_mista_com_cache(linha, &a).is_some(),
            };
            if !eh_holerite {
                continue;
            }
            if holerite_ja_confirmado(pool, &a.caminho.to_string_lossy()).await
                || contracheque_tirado_da_caixa(pool, &a.caminho.to_string_lossy()).await
            {
                continue;
            }
            let mut decomposicao = None;
            let (liquido, mes_ref, ano_ref) = match linha.and_then(|c| c.holerite(a.tamanho)) {
                Some(h) => {
                    decomposicao = if h.liquido_centavos.is_some() { h.decomposicao } else { None };
                    (h.liquido_centavos, h.mes_referencia, h.ano_referencia)
                }
                None => (None, None, None),
            };
            let stem = a.caminho.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            v.push(Pendente {
                caminho: a.caminho.to_string_lossy().into_owned(),
                arquivo: a.caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                duplicado: false,
                motivo: "Contracheque de pagamento".to_string(),
                nome_sugerido: stem,
                valor_centavos: liquido,
                data_pagamento: None,
                destinatario: None,
                categoria_sugerida: None,
                nao_gasto_sugerido: false,
                tipo: crate::proventos::tipos::TipoPendente::HoleriteMensal,
                liquido_centavos: liquido,
                mes_referencia: mes_ref,
                ano_referencia: ano_ref,
                decomposicao,
                candidato_id: None,
                motivo_candidato: None,
            });
            continue;
        }
        let leitura = linha.and_then(|c| c.leitura(a.tamanho)).unwrap_or(Leitura::NaoLida);
        if linha.and_then(|c| c.sentido(a.tamanho)).as_deref() == Some("recebido") {
            let (valor, data, dest) = match leitura {
                Leitura::Lida { valor_centavos, data_pagamento, destinatario } => {
                    (valor_centavos, data_pagamento, destinatario)
                }
                Leitura::Falhou | Leitura::NaoLida => (None, None, None),
            };
            let stem = a.caminho.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let exibicao = dest.as_deref().map(nome::exibicao_do_destinatario);
            v.push(Pendente {
                caminho: a.caminho.to_string_lossy().into_owned(),
                arquivo: a.caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                duplicado: false,
                motivo: "Pix recebido".to_string(),
                nome_sugerido: nome::nome_base(&stem, exibicao.as_deref()),
                valor_centavos: valor,
                data_pagamento: data.map(|d| d.to_string()),
                destinatario: exibicao,
                categoria_sugerida: None,
                nao_gasto_sugerido: false,
                tipo: crate::proventos::tipos::TipoPendente::ReceitaRecebida,
                liquido_centavos: None,
                mes_referencia: None,
                ano_referencia: None,
                decomposicao: None,
                candidato_id: None,
                motivo_candidato: None,
            });
            continue;
        }
        let Avaliacao { leitura, regra, destino } =
            avaliar_com_contexto(pool, &ctx, &a, entry.mtime, hoje, false, leitura).await;
        let (motivo, duplicado) = match destino {
            Destino::Revisar { motivo, descartavel } => (motivo, descartavel),
            // A triagem quis mover e não conseguiu: o arquivo continua aqui (spec §9).
            Destino::Gasto { .. } | Destino::NaoGasto { .. } => match falhas.de(&a.caminho) {
                Some(erro) => (format!("Não deu para mover: {erro}"), false),
                None => continue,
            },
            Destino::Ignorar => continue,
        };
        let (valor, data, dest) = match leitura {
            Leitura::Lida { valor_centavos, data_pagamento, destinatario } => {
                (valor_centavos, data_pagamento, destinatario)
            }
            Leitura::Falhou | Leitura::NaoLida => (None, None, None),
        };
        let stem = a.caminho.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let exibicao = dest.as_deref().map(nome::exibicao_do_destinatario);
        let tipo = regra.as_ref().map(|r| &r.tipo);
        let categoria_sugerida = match tipo {
            Some(TipoRegra::Gasto { categoria }) => Some(categoria.clone()),
            Some(TipoRegra::NaoGasto) => None,
            None => dic.as_ref().and_then(|d| {
                let tokens: Vec<String> = crate::scanner::normalizacao::tokenizar(&stem)
                    .into_iter()
                    .filter(|t| !d.tokens_ruido.contains(t) && !t.chars().all(|c| c.is_ascii_digit()))
                    .collect();
                d.classificar_entidade(&tokens).map(|(_, entidade)| entidade.categoria.clone())
            }),
        };
        v.push(Pendente {
            caminho: a.caminho.to_string_lossy().into_owned(),
            arquivo: a.caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            duplicado,
            motivo,
            nome_sugerido: nome::nome_base(&stem, exibicao.as_deref()),
            valor_centavos: valor,
            data_pagamento: data.map(|d| d.to_string()),
            destinatario: exibicao,
            categoria_sugerida,
            nao_gasto_sugerido: matches!(tipo, Some(TipoRegra::NaoGasto)),
            tipo: crate::proventos::tipos::TipoPendente::Comprovante,
            liquido_centavos: None,
            mes_referencia: None,
            ano_referencia: None,
            decomposicao: None,
            candidato_id: None,
            motivo_candidato: None,
        });
    }
    v
}

#[cfg(test)]
pub(crate) async fn pendentes_da_pasta(
    pool: &SqlitePool,
    raiz: &Path,
    hoje: NaiveDate,
    chegada_de: ChegadaDe,
    falhas: &FalhasAoMover,
) -> Vec<Pendente> {
    pendentes_da_pasta_com_fonte(pool, raiz, hoje, Some(chegada_de), falhas).await
}

/// Confirmação na tela: confere tudo antes de mexer no disco, recorta e,
/// com "Lembrar", cria ou corrige a regra do destinatário.
pub(crate) async fn confirmar_logic(pool: &SqlitePool, raiz: &Path, c: Confirmacao) -> Result<Movido, String> {
    let origem = PathBuf::from(&c.caminho);
    let (r, o) = (raiz.to_path_buf(), origem.clone());
    bloqueante_com_vaga(move || validar_na_caixa_canonica(&r, &o)).await??;
    if c.valor_centavos <= 0 {
        return Err("Valor inválido.".into());
    }
    let dest_nome = c.destinatario.clone().filter(|d| !d.trim().is_empty());
    let novo = NovoMovimento {
        valor_centavos: Some(c.valor_centavos),
        data_pagamento: Some(c.data_pagamento.clone()),
        destinatario_chave: dest_nome.as_deref().map(nome::chave_destinatario).filter(|k| !k.is_empty()),
        destinatario_nome: dest_nome.clone(),
        motivo: "confirmado na tela".into(),
        automatico: false,
    };
    movimento::validar(&novo)?;
    let data = NaiveDate::parse_from_str(&c.data_pagamento, "%Y-%m-%d").map_err(|_| "Data inválida.".to_string())?;
    let tipo = if c.nao_gasto {
        TipoRegra::NaoGasto
    } else {
        TipoRegra::Gasto { categoria: regras::categoria_valida(c.categoria.as_deref().unwrap_or_default())? }
    };
    let (ano, mes) = decisao::mes_de(data);
    let nome_base = nome::nome_base(&c.nome, dest_nome.as_deref());
    let destino = match &tipo {
        TipoRegra::NaoGasto => Destino::NaoGasto { ano, mes, nome_base },
        TipoRegra::Gasto { categoria } => Destino::Gasto { ano, mes, categoria: categoria.clone(), nome_base },
    };
    let lembrar = if c.lembrar { novo.destinatario_chave.as_ref().and(dest_nome) } else { None };
    let movido = movimento::mover(pool, raiz, &origem, &destino, novo).await?;
    // O arquivo já está no lugar certo: regra que não gravou não desfaz isso.
    if let Some(d) = lembrar {
        if let Err(e) = regras::gravar(pool, &d, &tipo).await {
            tracing::warn!("caixa: regra para {d} não gravou: {e}");
        }
    }
    Ok(movido)
}

pub(crate) async fn raiz_ou_erro(pool: &SqlitePool) -> Result<Option<PathBuf>, String> {
    crate::caminhos::ler_config(pool, "raiz_documentos").await.map(|v| v.map(PathBuf::from))
}

pub(crate) async fn raiz(pool: &SqlitePool) -> Option<PathBuf> {
    match raiz_ou_erro(pool).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("caixa: erro ao ler pasta de documentos: {e}");
            None
        }
    }
}

async fn exigir_raiz(pool: &SqlitePool) -> Result<PathBuf, String> {
    raiz_ou_erro(pool).await?.ok_or_else(|| "pasta de documentos não configurada".to_string())
}

fn hoje() -> NaiveDate {
    chrono::Local::now().date_naive()
}

const EVENTO_CAIXA: &str = "caixa:atualizada";
const EVENTO_DADOS: &str = "dados:atualizados";

fn eventos_triagem(movidos: usize) -> &'static [&'static str] {
    if movidos > 0 {
        &[EVENTO_DADOS]
    } else {
        &[EVENTO_CAIXA]
    }
}

fn eventos_renda_extra(gravados: u32, a_confirmar: u32) -> &'static [&'static str] {
    if gravados > 0 {
        &[EVENTO_DADOS]
    } else if a_confirmar > 0 {
        &[EVENTO_CAIXA]
    } else {
        &[]
    }
}

fn avisar_eventos(app: &AppHandle, eventos: &[&str]) {
    for evento in eventos {
        if let Err(e) = app.emit(evento, ()) {
            tracing::warn!("falha ao emitir {evento}: {e}");
        }
    }
}

/// Avisa apenas a Caixa (`caixa:atualizada`), sem disparar recarga de `scan`/`renda`.
pub(crate) fn avisar_caixa(app: &AppHandle) {
    avisar_eventos(app, &[EVENTO_CAIXA]);
}

/// Avisa que contas/renda também mudaram (`dados:atualizados`, que no front já invalida `caixa`).
pub(crate) fn avisar(app: &AppHandle) {
    avisar_eventos(app, &[EVENTO_DADOS]);
}

fn raiz_pode_triar(raiz: &Path) -> bool {
    raiz.is_dir()
}

/// Triagem completa (abertura e vigia). Sem raiz válida: não faz nada.
/// `reler_falhas`: só a abertura tenta de novo o arquivo que o OCR não leu; o
/// vigia lê apenas o que ainda não foi lido. Arquivo que a leitura não resolve
/// fica como "Leitura indisponível".
pub async fn triar(app: &AppHandle, pool: &SqlitePool, reler_falhas: bool) -> ResumoTriagem {
    let estado = app.state::<CaixaState>();
    let _uma_por_vez = estado.triagem.lock().await;
    let Some(raiz) = raiz(pool).await else { return ResumoTriagem::default() };
    let raiz_check = raiz.clone();
    if !bloqueante_com_vaga(move || raiz_pode_triar(&raiz_check)).await.unwrap_or(false) {
        estado.falhas.manter(&HashSet::new());
        return ResumoTriagem::default();
    }
    let extracao = app.state::<crate::extracao::ExtracaoState>();
    // Raiz e senhas de PDF carregadas uma vez, só se algum arquivo precisar de OCR.
    let lote = tokio::sync::OnceCell::new();
    let ler = |caminho: PathBuf| {
        let (lote, extracao) = (&lote, &extracao);
        async move {
            let (raiz_txt, senhas) =
                lote.get_or_init(|| crate::extracao::preparar_lote(pool, Arc::clone(&extracao.cofre))).await.clone()?;
            let r = crate::extracao::executar_arquivo_unico(app, pool, extracao, &raiz_txt, &senhas, &caminho).await?;
            if r.ok {
                Ok(())
            } else {
                Err(r.erro.unwrap_or_else(|| "extrator sem resposta".into()))
            }
        }
    };
    let resumo =
        triar_pasta_com_fonte(pool, &raiz, hoje(), None, &estado.fila, &estado.falhas, reler_falhas, &ler).await;
    if resumo.movidos > 0 {
        tracing::info!("caixa: {} comprovante(s) organizado(s), {} para confirmar", resumo.movidos, resumo.pendentes);
    }
    avisar_eventos(app, eventos_triagem(resumo.movidos));
    // Renda extra em segundo plano: a Caixa não espera o OCR dela nem segura o lock da triagem.
    let (app_bg, pool_bg) = (app.clone(), pool.clone());
    tauri::async_runtime::spawn(async move {
        let renda = crate::renda_extra::ler_pastas_do_app(&app_bg, &pool_bg, false).await;
        if renda.gravados > 0 || renda.a_confirmar > 0 {
            tracing::info!("renda extra: {} comprovante(s) novo(s)", renda.gravados);
            avisar_eventos(&app_bg, eventos_renda_extra(renda.gravados, renda.a_confirmar));
        }
    });
    estado.ultima_triagem.store(chrono::Utc::now().timestamp(), std::sync::atomic::Ordering::Relaxed);
    resumo
}

/// Botão «Puxar da Caixa»: triagem na hora, relendo também o que a leitura não resolveu.
#[tauri::command]
pub async fn caixa_puxar_agora(app: AppHandle, db: State<'_, crate::db::Db>) -> Result<ResumoTriagem, String> {
    Ok(triar(&app, &db.0, true).await)
}

/// Segundos desde 1970 da última triagem; 0 se ainda não houve nenhuma nesta abertura.
#[tauri::command]
pub fn caixa_ultima_triagem(estado: State<'_, CaixaState>) -> i64 {
    estado.ultima_triagem.load(std::sync::atomic::Ordering::Relaxed)
}

pub(crate) async fn anexar_candidatos(pool: &SqlitePool, mut itens: Vec<Pendente>) -> Vec<Pendente> {
    match crate::renda_extra::listar_candidatos_no_banco(pool).await {
        Ok(candidatos) => {
            for c in candidatos {
                itens.push(Pendente {
                    caminho: format!("candidato:{}", c.id),
                    arquivo: c.arquivo,
                    motivo: "Receita para confirmar".to_string(),
                    duplicado: false,
                    nome_sugerido: c.descricao,
                    valor_centavos: c.valor_centavos,
                    data_pagamento: None,
                    destinatario: None,
                    categoria_sugerida: None,
                    nao_gasto_sugerido: false,
                    tipo: crate::proventos::tipos::TipoPendente::ReceitaAConfirmar,
                    liquido_centavos: None,
                    mes_referencia: Some(c.mes),
                    ano_referencia: Some(c.ano),
                    decomposicao: None,
                    candidato_id: Some(c.id),
                    motivo_candidato: Some(c.motivo),
                });
            }
        }
        Err(e) => {
            tracing::warn!("caixa: erro ao listar candidatos a confirmar: {e}");
        }
    }
    itens
}

pub(crate) async fn pendentes_logic(pool: &SqlitePool, falhas: &FalhasAoMover) -> Result<Vec<Pendente>, String> {
    let Some(raiz) = raiz_ou_erro(pool).await? else { return Ok(Vec::new()) };
    let itens = pendentes_da_pasta_com_fonte(pool, &raiz, hoje(), None, falhas).await;
    Ok(anexar_candidatos(pool, itens).await)
}

#[tauri::command]
pub async fn caixa_pendentes(
    db: State<'_, crate::db::Db>,
    estado: State<'_, CaixaState>,
) -> Result<Vec<Pendente>, String> {
    pendentes_logic(&db.0, &estado.falhas).await
}

#[tauri::command]
pub async fn caixa_confirmar(
    app: AppHandle,
    db: State<'_, crate::db::Db>,
    estado: State<'_, CaixaState>,
    confirmacao: Confirmacao,
) -> Result<Movido, String> {
    let _vez = estado.fila.lock().await;
    let raiz = exigir_raiz(&db.0).await?;
    let caminho = PathBuf::from(&confirmacao.caminho);
    let r = confirmar_logic(&db.0, &raiz, confirmacao).await;
    if r.is_ok() {
        estado.falhas.esquecer(&caminho);
        avisar(&app);
    } else {
        avisar_caixa(&app);
    }
    r
}

#[tauri::command]
pub async fn caixa_lixeira(
    app: AppHandle,
    db: State<'_, crate::db::Db>,
    estado: State<'_, CaixaState>,
    caminho: String,
) -> Result<(), String> {
    let _vez = estado.fila.lock().await;
    let raiz = exigir_raiz(&db.0).await?;
    let r = movimento::mandar_para_lixeira(&db.0, &raiz, Path::new(&caminho), "duplicado, mandado pelo usuário").await;
    if r.is_ok() {
        estado.falhas.esquecer(Path::new(&caminho));
    }
    avisar_caixa(&app);
    r
}

#[tauri::command]
pub async fn caixa_tirar_contracheque(app: AppHandle, db: State<'_, crate::db::Db>, caminho: String) -> Result<(), String> {
    let r = tirar_contracheque_no_banco(&db.0, &caminho).await;
    avisar_caixa(&app);
    r
}

#[tauri::command]
pub async fn caixa_voltar_contracheque(app: AppHandle, db: State<'_, crate::db::Db>, caminho: String) -> Result<(), String> {
    let r = voltar_contracheque_no_banco(&db.0, &caminho).await;
    avisar_caixa(&app);
    r
}

#[tauri::command]
pub async fn caixa_desfazer(
    app: AppHandle,
    db: State<'_, crate::db::Db>,
    estado: State<'_, CaixaState>,
    id: i64,
) -> Result<String, String> {
    let _vez = estado.fila.lock().await;
    let raiz = exigir_raiz(&db.0).await?;
    let r = movimento::desfazer(&db.0, &raiz, id).await;
    if r.is_ok() {
        avisar(&app);
    } else {
        avisar_caixa(&app);
    }
    r
}

#[tauri::command]
pub async fn caixa_organizados(db: State<'_, crate::db::Db>) -> Result<Vec<Organizado>, String> {
    movimento::organizados(&db.0, LIMITE_ORGANIZADOS).await
}

#[tauri::command]
pub async fn caixa_categorias(db: State<'_, crate::db::Db>) -> Result<Vec<String>, String> {
    regras::categorias(&db.0).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::sync::atomic::{AtomicUsize, Ordering};

    async fn pool() -> SqlitePool {
        let p = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&p).await.unwrap();
        p
    }

    /// Leitura de um arquivo de 1 byte (o tamanho dos arquivos dos testes).
    async fn cache(p: &SqlitePool, chave: &str, valor: i64, data: &str, dest: &str) {
        cache_de(p, chave, 1, valor, data, dest).await;
    }

    async fn cache_de(p: &SqlitePool, chave: &str, tamanho: i64, valor: i64, data: &str, dest: &str) {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, data_pagamento, destinatario) VALUES (?, ?, 'baixa', ?, 9, 'x', ?, ?)",
        )
        .bind(chave)
        .bind(valor)
        .bind(tamanho)
        .bind(data)
        .bind(dest)
        .execute(p)
        .await
        .unwrap();
    }

    /// Linha que o extrator grava quando não leu nada (`sem_leitura`).
    async fn cache_sem_leitura(p: &SqlitePool, chave: &str) {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, tamanho_bytes, \
             schema_extrator, arquivo) VALUES (?, NULL, 'nenhuma', 'Tesseract OCR nao encontrado', 1, 9, 'x')",
        )
        .bind(chave)
        .execute(p)
        .await
        .unwrap();
    }

    /// Datas fixas: o teste não depende do dia em que roda.
    fn hoje() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 10, 11).unwrap()
    }

    fn chegou_hoje(_: &Path, hoje: NaiveDate) -> NaiveDate {
        hoje
    }

    async fn triar_sem_ocr(p: &SqlitePool, raiz: &Path) -> ResumoTriagem {
        let fila = tokio::sync::Mutex::new(());
        triar_pasta(p, raiz, hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &|_| async { Ok(()) }).await
    }

    async fn pendentes(p: &SqlitePool, raiz: &Path) -> Vec<Pendente> {
        pendentes_da_pasta(p, raiz, hoje(), chegou_hoje, &FalhasAoMover::default()).await
    }

    fn caixa_com(raiz: &Path, arquivos: &[(&str, &[u8])]) -> PathBuf {
        let caixa = raiz.join(PASTA_CAIXA);
        std::fs::create_dir_all(&caixa).unwrap();
        for (nome, conteudo) in arquivos {
            std::fs::write(caixa.join(nome), conteudo).unwrap();
        }
        caixa
    }

    async fn regra_ifood(p: &SqlitePool) {
        regras::gravar(p, "Ifood", &TipoRegra::Gasto { categoria: "Alimentação".into() }).await.unwrap();
    }

    async fn movimentos(p: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM caixa_movimentos").fetch_one(p).await.unwrap()
    }

    async fn regras_da_padaria(p: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM caixa_regras WHERE destinatario_chave = 'padaria nova'")
            .fetch_one(p)
            .await
            .unwrap()
    }

    fn confirmacao(caminho: &Path) -> Confirmacao {
        Confirmacao {
            caminho: caminho.to_string_lossy().into_owned(),
            nome: "Pão".into(),
            valor_centavos: 1990,
            data_pagamento: "2026-10-09".into(),
            nao_gasto: false,
            categoria: Some("Alimentação".into()),
            lembrar: true,
            destinatario: Some("Padaria Nova".into()),
        }
    }

    #[tokio::test]
    async fn conhecido_vai_para_a_subpasta_e_novo_fica() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        let caixa = caixa_com(tmp.path(), &[("IMG-1.jpg", b"a"), ("IMG-2.jpg", b"b")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        cache(&p, "caixa de entrada/img-2.jpg", 1890, "2026-10-09", "Padaria Nova").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (1, 1));
        assert!(tmp.path().join("2026/Contas/OUT/Alimentação/Ifood pago.jpg").is_file());
        assert!(caixa.join("IMG-2.jpg").is_file());
        let motivo: String = sqlx::query_scalar("SELECT motivo FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        assert_eq!(motivo, "regra Ifood → Alimentação");
    }

    #[tokio::test]
    async fn triar_duas_vezes_seguidas_nao_move_de_novo() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        // O segundo arquivo fica pendente: a segunda triagem tem o que reavaliar.
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a"), ("IMG-2.jpg", b"b")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        cache(&p, "caixa de entrada/img-2.jpg", 1890, "2026-10-09", "Padaria Nova").await;
        let lidos = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        let primeira =
            triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        let segunda =
            triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!((primeira.movidos, primeira.pendentes), (1, 1));
        assert_eq!((segunda.movidos, segunda.pendentes), (0, 1));
        assert_eq!(movimentos(&p).await, 1);
        assert_eq!(lidos.load(Ordering::SeqCst), 0, "leitura em cache não roda o OCR de novo");
        assert!(tmp.path().join("2026/Contas/OUT/Alimentação/Ifood pago.jpg").is_file());
        assert!(!tmp.path().join("2026/Contas/OUT/Alimentação/Ifood 2 pago.jpg").exists());
    }

    /// Movimento antigo que ensina o nome: `origem` termina no nome da foto.
    async fn ensinar_nome(p: &SqlitePool, origem: &str, categoria: &str, valor: i64, hash: &str) {
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, valor_centavos, data_pagamento,              tipo, categoria, motivo, automatico) VALUES ('mover', ?, 'd/x pago.jpg', ?, ?, '2026-10-01', 'gasto', ?,              'm', 0)",
        )
        .bind(origem)
        .bind(hash.repeat(64))
        .bind(valor)
        .bind(categoria)
        .execute(p)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn foto_com_nome_ja_usado_vai_sozinha_para_a_categoria() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel (1).jpg", "Combustível", 6000, "b").await;
        caixa_com(tmp.path(), &[("Combustivel (2).jpg", b"x")]);
        cache(&p, "caixa de entrada/combustivel (2).jpg", 7000, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (1, 0));
        assert!(tmp.path().join("2026/Contas/OUT/Combustível/Combustivel (2) pago.jpg").is_file());
        let motivo: String =
            sqlx::query_scalar("SELECT motivo FROM caixa_movimentos WHERE automatico = 1").fetch_one(&p).await.unwrap();
        assert!(motivo.contains("nome") && motivo.contains("Combustível"), "{motivo}");
    }

    /// Foto com o nome certo e dois usos, mas o OCR leu um destinatário: quem decide é o usuário.
    #[tokio::test]
    async fn nome_nao_vence_destinatario_lido_pelo_ocr() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel (1).jpg", "Combustível", 6000, "b").await;
        caixa_com(tmp.path(), &[("Combustivel.jpg", b"x")]);
        cache(&p, "caixa de entrada/combustivel.jpg", 7000, "2026-10-10", "Pix Ana Exemplo").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn nome_com_um_uso_so_pede_confirmacao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        caixa_com(tmp.path(), &[("Combustivel.jpg", b"x")]);
        cache(&p, "caixa de entrada/combustivel.jpg", 7000, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn nome_ja_marcado_como_nao_gasto_pede_confirmacao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Troca.jpg", "Outros", 1000, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Troca (1).jpg", "Outros", 1000, "b").await;
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, valor_centavos, data_pagamento, \
             tipo, categoria, motivo, automatico) VALUES ('mover', 'C:/docs/Caixa de entrada/Troca (2).jpg', 'd/x.jpg', \
             ?, 1000, '2026-10-01', 'nao_gasto', NULL, 'm', 0)",
        )
        .bind("c".repeat(64))
        .execute(&p)
        .await
        .unwrap();
        caixa_com(tmp.path(), &[("Troca.jpg", b"x")]);
        cache(&p, "caixa de entrada/troca.jpg", 1000, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn nome_generico_nunca_vira_regra_mesmo_com_varios_usos() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Foto.jpg", "Mercado", 1000, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Foto (1).jpg", "Mercado", 1000, "b").await;
        caixa_com(tmp.path(), &[("Foto.jpg", b"x")]);
        cache(&p, "caixa de entrada/foto.jpg", 1000, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn foto_com_nome_nunca_usado_continua_pendente() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        caixa_com(tmp.path(), &[("Sacolao.jpg", b"x")]);
        cache(&p, "caixa de entrada/sacolao.jpg", 1270, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn nome_com_valor_acima_do_dobro_do_maior_ja_pago_pede_confirmacao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel (1).jpg", "Combustível", 6000, "b").await;
        caixa_com(tmp.path(), &[("Combustivel.jpg", b"x")]);
        cache(&p, "caixa de entrada/combustivel.jpg", 6830 * 2 + 1, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn nome_que_ja_foi_para_duas_categorias_pede_confirmacao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Coca.jpg", "Alimentação", 500, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Coca (2).jpg", "Mercado", 500, "b").await;
        caixa_com(tmp.path(), &[("Coca.jpg", b"x")]);
        cache(&p, "caixa de entrada/coca.jpg", 500, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn movimento_desfeito_nao_ensina_o_nome() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel (1).jpg", "Combustível", 6830, "c").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, movimento_desfeito_id, origem, destino, hash_sha256, motivo,              automatico) VALUES ('desfazer', (SELECT MAX(id) FROM caixa_movimentos), 'o', 'd', ?, 'm', 0)",
        )
        .bind("a".repeat(64))
        .execute(&p)
        .await
        .unwrap();
        caixa_com(tmp.path(), &[("Combustivel (3).jpg", b"x")]);
        cache(&p, "caixa de entrada/combustivel (3).jpg", 7000, "2026-10-10", "").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
    }

    #[tokio::test]
    async fn sem_cache_roda_a_leitura_fora_da_fila_e_tria() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        let fila = tokio::sync::Mutex::new(());
        let ler = |caminho: PathBuf| {
            let (p, fila, raiz) = (&p, &fila, tmp.path());
            async move {
                assert!(fila.try_lock().is_ok(), "a fila não fica presa durante o OCR");
                cache(p, &crate::scanner::chave_cache(raiz, &caminho), 9691, "2026-10-10", "IFOOD.COM").await;
                Ok(())
            }
        };
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!((r.movidos, r.pendentes), (1, 0));
        assert!(tmp.path().join("2026/Contas/OUT/Alimentação/Ifood pago.jpg").is_file());
    }

    #[tokio::test]
    async fn so_a_abertura_tenta_de_novo_a_leitura_que_falhou() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache_sem_leitura(&p, "caixa de entrada/img-1.jpg").await;
        let lidos = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Err("extrator indisponível".to_string()) }
        };
        let falhas = FalhasAoMover::default();
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &ler).await;
        assert_eq!((r.movidos, r.pendentes, lidos.load(Ordering::SeqCst)), (0, 1, 0), "o vigia não relê falha");
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, true, &ler).await;
        assert_eq!(lidos.load(Ordering::SeqCst), 1, "a abertura tenta de novo");
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.len(), 1);
        assert_eq!(pend[0].motivo, "Leitura indisponível");
        assert_eq!((pend[0].valor_centavos, pend[0].data_pagamento.as_deref()), (None, None));
    }

    #[tokio::test]
    async fn leitura_que_falhou_fica_marcada_para_retomar_pela_ronda() {
        // Sem esse sinal o app aberto por dias nunca relê a foto: só a abertura relia.
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache_sem_leitura(&p, "caixa de entrada/img-1.jpg").await;
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| async { Err("extrator indisponível".to_string()) };
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(r.a_retomar, 1);
        let vazia = tempfile::tempdir().unwrap();
        caixa_com(vazia.path(), &[]);
        let r = triar_pasta(&p, vazia.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(r.a_retomar, 0, "caixa vazia não pede ronda");
    }

    #[tokio::test]
    async fn arquivo_ainda_nao_lido_aguarda_leitura_em_vez_de_indisponivel() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        let lidos = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        let falhas = FalhasAoMover::default();
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &ler).await;
        assert_eq!(lidos.load(Ordering::SeqCst), 1, "sem cache nenhum, o vigia lê");
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend[0].motivo, "Aguardando leitura");
    }

    #[tokio::test]
    async fn caixa_vazia_esquece_as_falhas_de_movimento() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[]);
        let falhas = FalhasAoMover::default();
        falhas.anotar(&caixa.join("sumiu.jpg"), "erro antigo".into());
        let fila = tokio::sync::Mutex::new(());
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &|_| async { Ok(()) }).await;
        assert!(falhas.de(&caixa.join("sumiu.jpg")).is_none());
    }

    #[tokio::test]
    async fn arquivo_novo_com_nome_de_um_antigo_nao_herda_a_leitura() {
        // "Mercado.jpg" de outro dia ficou no cache (3 bytes); chegou outro de 1 byte.
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        let caixa = caixa_com(tmp.path(), &[("Mercado.jpg", b"a")]);
        cache_de(&p, "caixa de entrada/mercado.jpg", 3, 9691, "2026-10-10", "IFOOD.COM").await;
        let lidos = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Err("extrator indisponível".to_string()) }
        };
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(lidos.load(Ordering::SeqCst), 1, "tamanho diferente: lê de novo");
        assert_eq!((r.movidos, r.pendentes), (0, 1), "o valor do arquivo antigo não move o novo");
        assert!(caixa.join("Mercado.jpg").is_file());
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!((pend[0].motivo.as_str(), pend[0].valor_centavos), ("Aguardando leitura", None));
    }

    #[tokio::test]
    async fn schema_velho_no_cache_roda_a_leitura_de_novo() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        sqlx::query("UPDATE valores_extraidos SET schema_extrator = 8").execute(&p).await.unwrap();
        let lidos = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(lidos.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn duplicado_por_hash_fica_e_aparece_como_duplicado() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        let caixa = caixa_com(tmp.path(), &[("IMG-1.jpg", b"mesmo")]);
        cache_de(&p, "caixa de entrada/img-1.jpg", 5, 9691, "2026-10-10", "IFOOD.COM").await;
        triar_sem_ocr(&p, tmp.path()).await;
        std::fs::write(caixa.join("IMG-9.jpg"), b"mesmo").unwrap();
        cache_de(&p, "caixa de entrada/img-9.jpg", 5, 9691, "2026-10-10", "IFOOD.COM").await;
        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.len(), 1);
        assert!(pend[0].duplicado);
        assert!(pend[0].motivo.starts_with("Duplicado de Ifood pago.jpg"), "{}", pend[0].motivo);
    }

    #[tokio::test]
    async fn possivel_duplicado_e_conflito_podem_ir_para_a_lixeira() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        triar_sem_ocr(&p, tmp.path()).await;
        // Outro print do mesmo pagamento (hash diferente) e uma cópia de conflito do Syncthing.
        caixa_com(tmp.path(), &[("IMG-2.jpg", b"b"), ("IMG-3.sync-conflict-20261010-1.jpg", b"c")]);
        cache(&p, "caixa de entrada/img-2.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        let pend = pendentes(&p, tmp.path()).await;
        let resumo: Vec<(&str, bool)> = pend.iter().map(|x| (x.motivo.as_str(), x.duplicado)).collect();
        assert_eq!(resumo, [("Possível duplicado de Ifood pago.jpg", true), ("Conflito do Syncthing", true)]);
    }

    #[tokio::test]
    async fn desfeito_volta_pendente_e_a_triagem_nao_move_de_novo() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        triar_sem_ocr(&p, tmp.path()).await;
        let id: i64 = sqlx::query_scalar("SELECT id FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        movimento::desfazer(&p, tmp.path(), id).await.unwrap();

        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.len(), 1);
        assert_eq!(pend[0].motivo, "Desfeito, escolha de novo");
        assert!(!pend[0].duplicado, "o movimento desfeito não conta como duplicado");
        assert_eq!(pend[0].categoria_sugerida.as_deref(), Some("Alimentação"));

        // A nova escolha do usuário vale e corrige a regra.
        let c = Confirmacao {
            nome: "Ifood".into(),
            valor_centavos: 9691,
            data_pagamento: "2026-10-10".into(),
            categoria: Some("Lazer".into()),
            destinatario: Some("Ifood".into()),
            ..confirmacao(Path::new(&pend[0].caminho))
        };
        let movido = confirmar_logic(&p, tmp.path(), c).await.unwrap();
        assert_eq!(movido.destino_relativo, "2026/Contas/OUT/Lazer/Ifood pago.jpg");
        let todas = regras::listar(&p).await.unwrap();
        assert_eq!(regras::resolver(&todas, "ifood").unwrap().tipo, TipoRegra::Gasto { categoria: "Lazer".into() });
    }

    #[tokio::test]
    async fn confirmar_grava_valor_editado_no_cache_e_aprende_a_regra() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        cache(&p, "caixa de entrada/img-2.jpg", 1890, "2026-10-09", "Padaria Nova").await;
        // Valor e data editados na tela.
        let c = Confirmacao { data_pagamento: "2026-10-05".into(), ..confirmacao(&caixa.join("IMG-2.jpg")) };
        let movido = confirmar_logic(&p, tmp.path(), c).await.unwrap();
        assert_eq!(movido.destino_relativo, "2026/Contas/OUT/Alimentação/Pão pago.jpg");
        let linha = linha_do_cache(&p, "2026/contas/out/alimentação/pão pago.jpg").await;
        assert_eq!(linha, confirmada(Some("Padaria Nova")));
        let automatico: i64 =
            sqlx::query_scalar("SELECT automatico FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        assert_eq!(automatico, 0);
        assert!(regras::resolver(&regras::listar(&p).await.unwrap(), "padaria nova").is_some());
    }

    type LinhaConfirmada = (Option<i64>, Option<String>, String, Option<String>, i64, i64, String, Option<String>);

    async fn linha_do_cache(p: &SqlitePool, chave: &str) -> LinhaConfirmada {
        sqlx::query_as(
            "SELECT valor_centavos, data_pagamento, confianca, motivo, schema_extrator, tamanho_bytes, arquivo, \
             destinatario FROM valores_extraidos WHERE chave_relativa = ?",
        )
        .bind(chave)
        .fetch_one(p)
        .await
        .unwrap()
    }

    /// O que a confirmação de `IMG-2.jpg` (1 byte, R$ 19,90 em 05/10) deixa no cache.
    fn confirmada(destinatario: Option<&str>) -> LinhaConfirmada {
        (
            Some(1990),
            Some("2026-10-05".into()),
            "alta".into(),
            None,
            SCHEMA_EXTRATOR,
            1,
            "Pão pago.jpg".into(),
            destinatario.map(String::from),
        )
    }

    async fn confirmar_img2(p: &SqlitePool, raiz: &Path) {
        let caixa = raiz.join(PASTA_CAIXA);
        let c = Confirmacao { data_pagamento: "2026-10-05".into(), ..confirmacao(&caixa.join("IMG-2.jpg")) };
        confirmar_logic(p, raiz, c).await.unwrap();
    }

    #[tokio::test]
    async fn confirmar_sem_linha_no_cache_grava_o_que_o_usuario_digitou() {
        // Sidecar caiu ou deu timeout: nenhuma linha, a tela mostrou "Leitura indisponível".
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        confirmar_img2(&p, tmp.path()).await;
        let linha = linha_do_cache(&p, "2026/contas/out/alimentação/pão pago.jpg").await;
        assert_eq!(linha, confirmada(Some("Padaria Nova")));
    }

    #[tokio::test]
    async fn confirmar_sobre_sem_leitura_troca_pela_confirmacao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        cache_sem_leitura(&p, "caixa de entrada/img-2.jpg").await;
        confirmar_img2(&p, tmp.path()).await;
        let linha = linha_do_cache(&p, "2026/contas/out/alimentação/pão pago.jpg").await;
        assert_eq!(linha, confirmada(Some("Padaria Nova")));
        let restantes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&p).await.unwrap();
        assert_eq!(restantes, 1, "a linha da caixa mudou de chave, não ficou duplicada");
    }

    #[tokio::test]
    async fn confirmar_sobre_schema_velho_sobe_para_o_atual() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        cache(&p, "caixa de entrada/img-2.jpg", 1890, "2026-10-09", "PADARIA NOVA").await;
        sqlx::query("UPDATE valores_extraidos SET schema_extrator = 8, tamanho_bytes = 999").execute(&p).await.unwrap();
        confirmar_img2(&p, tmp.path()).await;
        let linha = linha_do_cache(&p, "2026/contas/out/alimentação/pão pago.jpg").await;
        assert_eq!(linha, confirmada(Some("Padaria Nova")));
    }

    #[tokio::test]
    async fn confirmar_e_desfazer_devolve_o_que_foi_confirmado() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        confirmar_img2(&p, tmp.path()).await;
        let id: i64 = sqlx::query_scalar("SELECT id FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        movimento::desfazer(&p, tmp.path(), id).await.unwrap();
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.len(), 1);
        assert_eq!(pend[0].motivo, "Desfeito, escolha de novo");
        assert_eq!(
            (pend[0].valor_centavos, pend[0].data_pagamento.as_deref(), pend[0].destinatario.as_deref()),
            (Some(1990), Some("2026-10-05"), Some("Padaria Nova"))
        );
    }

    #[test]
    fn schema_extrator_acompanha_o_python() {
        let fonte = include_str!("../../resources/python/extrator_valores.py");
        let linha = fonte.lines().find(|l| l.starts_with("SCHEMA_EXTRATOR = ")).expect("SCHEMA_EXTRATOR no Python");
        assert_eq!(linha.trim_start_matches("SCHEMA_EXTRATOR = ").trim().parse::<i64>().unwrap(), SCHEMA_EXTRATOR);
    }

    #[tokio::test]
    async fn confirmar_nao_gasto_vai_para_movimentacoes_sem_lembrar() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("IMG-3.jpg", b"c")]);
        let c = Confirmacao {
            nome: "IMG-3".into(),
            nao_gasto: true,
            categoria: None,
            lembrar: false,
            ..confirmacao(&caixa.join("IMG-3.jpg"))
        };
        let movido = confirmar_logic(&p, tmp.path(), c).await.unwrap();
        assert_eq!(movido.destino_relativo, "2026/Movimentações/OUT/Padaria Nova pago.jpg");
        assert_eq!(regras_da_padaria(&p).await, 0, "sem lembrar, nenhuma regra");
    }

    #[tokio::test]
    async fn confirmar_recusa_dado_ruim_sem_mexer_em_nada() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        std::fs::write(tmp.path().join("fora.jpg"), b"x").unwrap();
        let base = confirmacao(&caixa.join("IMG-2.jpg"));
        let casos = [
            Confirmacao { caminho: tmp.path().join("fora.jpg").to_string_lossy().into_owned(), ..base.clone() },
            Confirmacao { caminho: caixa.join("sumiu.jpg").to_string_lossy().into_owned(), ..base.clone() },
            Confirmacao { data_pagamento: "09/10/2026".into(), ..base.clone() },
            Confirmacao { data_pagamento: "2026-10-9".into(), ..base.clone() },
            Confirmacao { valor_centavos: 0, ..base.clone() },
            Confirmacao { valor_centavos: -5, ..base.clone() },
            Confirmacao { categoria: None, ..base.clone() },
            Confirmacao { categoria: Some("a/b".into()), ..base.clone() },
        ];
        for c in casos {
            let rotulo = format!("{c:?}");
            assert!(confirmar_logic(&p, tmp.path(), c).await.is_err(), "{rotulo}");
        }
        let zero = Confirmacao { valor_centavos: 0, ..base.clone() };
        assert_eq!(confirmar_logic(&p, tmp.path(), zero).await.unwrap_err(), "Valor inválido.");
        assert!(caixa.join("IMG-2.jpg").is_file());
        assert_eq!(movimentos(&p).await, 0);
        assert_eq!(regras_da_padaria(&p).await, 0, "dado recusado não ensina regra");
    }

    #[tokio::test]
    async fn pendente_traz_o_que_o_ocr_leu_e_a_sugestao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regras::gravar(&p, "Padaria Nova", &TipoRegra::Gasto { categoria: "Mercado".into() }).await.unwrap();
        caixa_com(tmp.path(), &[("IMG-2.jpg", b"b")]);
        // 4x o maior já pago: pede confirmação mesmo com regra conhecida.
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, valor_centavos, data_pagamento, \
             destinatario_chave, tipo, categoria, motivo, automatico) VALUES ('mover', 'o', 'd/Padaria pago.jpg', ?, \
             500, '2026-10-01', 'padaria nova', 'gasto', 'Mercado', 'm', 1)",
        )
        .bind("f".repeat(64))
        .execute(&p)
        .await
        .unwrap();
        cache(&p, "caixa de entrada/img-2.jpg", 2000, "2026-10-09", "PADARIA NOVA").await;
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.len(), 1);
        let x = &pend[0];
        assert_eq!(x.arquivo, "IMG-2.jpg");
        assert_eq!(x.motivo, "R$ 20,00 é 4,0x o maior já pago a Padaria Nova");
        assert_eq!(x.nome_sugerido, "Padaria Nova pago");
        assert_eq!(x.valor_centavos, Some(2000));
        assert_eq!(x.data_pagamento.as_deref(), Some("2026-10-09"));
        assert_eq!(x.destinatario.as_deref(), Some("Padaria Nova"));
        assert_eq!(x.categoria_sugerida.as_deref(), Some("Mercado"));
        assert!(!x.nao_gasto_sugerido && !x.duplicado);
    }

    #[tokio::test]
    async fn destinatario_que_e_lixo_de_ocr_nao_vira_destinatario_novo() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a"), ("IMG-2.jpg", b"b")]);
        cache(&p, "caixa de entrada/img-1.jpg", 2000, "2026-10-09", "Tac eee dede dede dede dd E A").await;
        cache(&p, "caixa de entrada/img-2.jpg", 3000, "2026-10-09", "Padaria Nova").await;
        let pend = pendentes(&p, tmp.path()).await;
        let lixo = pend.iter().find(|x| x.arquivo == "IMG-1.jpg").unwrap();
        assert_eq!(lixo.destinatario, None, "a tela não oferece «Lembrar para»");
        assert_eq!(lixo.motivo, "Destinatário ilegível");
        assert_eq!(lixo.nome_sugerido, "Comprovante pago");
        let bom = pend.iter().find(|x| x.arquivo == "IMG-2.jpg").unwrap();
        assert_eq!(bom.destinatario.as_deref(), Some("Padaria Nova"));
        assert_eq!(bom.motivo, "Destinatário novo");
    }

    #[tokio::test]
    async fn caixa_ignora_subpasta_temporarios_e_extensao_fora_da_lista() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(
            tmp.path(),
            &[
                ("a.tmp", b"1"),
                (".syncthing.IMG-1.jpg.tmp", b"2"),
                ("~IMG.jpg", b"3"),
                ("notas.txt", b"4"),
                ("IMG-5.PNG", b"5"),
            ],
        );
        std::fs::create_dir_all(caixa.join("sub")).unwrap();
        std::fs::write(caixa.join("sub/IMG-6.jpg"), b"6").unwrap();
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.iter().map(|x| x.arquivo.as_str()).collect::<Vec<_>>(), ["IMG-5.PNG"]);
    }

    #[tokio::test]
    async fn caixa_acha_comprovante_sem_extensao_pelo_conteudo_e_acrescenta_a_extensao() {
        // O celular renomeia "IMG.jpg" para "Aluguel OUT26 pago" e perde a extensão.
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(
            tmp.path(),
            &[
                ("Aluguel OUT26 pago", &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F']),
                ("Creatina 1kg", &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
                ("Recibo", b"%PDF-1.7"),
                ("Foto web", &[b'R', b'I', b'F', b'F', 0x10, 0, 0, 0, b'W', b'E', b'B', b'P']),
                ("anotacao", b"so texto"),
            ],
        );
        triar_sem_ocr(&p, tmp.path()).await;
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(
            pend.iter().map(|x| x.arquivo.as_str()).collect::<Vec<_>>(),
            ["Aluguel OUT26 pago.jpg", "Creatina 1kg.png", "Foto web.webp", "Recibo.pdf"]
        );
        assert!(!caixa.join("Aluguel OUT26 pago").exists(), "o original sem extensão foi renomeado");
        assert!(caixa.join("anotacao").exists(), "formato desconhecido não é mexido");
    }

    #[tokio::test]
    async fn nome_digitado_com_ponto_conta_como_sem_extensao_e_ganha_a_extensao_do_conteudo() {
        // "Padaria 12.50": o ".50" é parte do nome digitado, não extensão; sumia da caixa em silêncio.
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let jpeg: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F'];
        let caixa = caixa_com(
            tmp.path(),
            &[("Padaria 12.50", jpeg), ("Dr. Silva", b"%PDF-1.7"), ("baixando.crdownload", jpeg)],
        );
        triar_sem_ocr(&p, tmp.path()).await;
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.iter().map(|x| x.arquivo.as_str()).collect::<Vec<_>>(), ["Dr. Silva.pdf", "Padaria 12.50.jpg"]);
        assert!(caixa.join("baixando.crdownload").exists(), "download em andamento não é renomeado");
    }

    #[test]
    fn sem_extensao_lida_olha_a_lista_do_leitor_e_nao_so_a_presenca_de_ponto() {
        assert!(sem_extensao_lida(Path::new("Aluguel OUT26 pago")));
        assert!(sem_extensao_lida(Path::new("Padaria 12.50")));
        assert!(sem_extensao_lida(Path::new("Mercado 3.5kg")));
        assert!(!sem_extensao_lida(Path::new("IMG-1.JPG")));
        assert!(!sem_extensao_lida(Path::new("baixando.crdownload")));
        assert!(!sem_extensao_lida(Path::new(".syncthing.x.tmp")));
        assert!(!sem_extensao_lida(Path::new("~lock")));
    }

    #[tokio::test]
    async fn sem_extensao_nao_sobrescreve_arquivo_que_ja_tem_o_nome_com_extensao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let jpeg: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F'];
        let antigo: &[u8] = &[0xFF, 0xD8, 0xFF, 1, 2, 3];
        let caixa = caixa_com(tmp.path(), &[("Corte de Cabelo", jpeg), ("Corte de Cabelo.jpg", antigo)]);
        triar_sem_ocr(&p, tmp.path()).await;
        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.iter().map(|x| x.arquivo.as_str()).collect::<Vec<_>>(), ["Corte de Cabelo.jpg"]);
        assert!(caixa.join("Corte de Cabelo").exists(), "o sem extensão fica, para o usuário decidir");
        assert_eq!(std::fs::read(caixa.join("Corte de Cabelo.jpg")).unwrap(), antigo);
    }

    #[tokio::test]
    async fn pendentes_da_pasta_e_somente_leitura_nao_renomeia_sem_extensao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let jpeg: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F'];
        let caixa = caixa_com(tmp.path(), &[("SemExt", jpeg)]);
        assert!(pendentes(&p, tmp.path()).await.is_empty());
        assert!(caixa.join("SemExt").exists(), "pendentes_da_pasta não pode renomear arquivos no disco");
        assert!(!caixa.join("SemExt.jpg").exists());

        triar_sem_ocr(&p, tmp.path()).await;
        assert!(!caixa.join("SemExt").exists());
        assert!(caixa.join("SemExt.jpg").exists(), "triar_pasta é quem acrescenta a extensão");
    }

    #[tokio::test]
    async fn sem_caixa_nao_faz_nada() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        assert_eq!(triar_sem_ocr(&p, tmp.path()).await, ResumoTriagem::default());
        assert!(pendentes(&p, tmp.path()).await.is_empty());
    }

    #[tokio::test]
    async fn mover_que_falha_fica_pendente_com_o_motivo() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        let caixa = caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;
        // Um ARQUIVO no lugar da pasta "2026" faz o recorte falhar.
        std::fs::write(tmp.path().join("2026"), b"bloqueio").unwrap();
        let (fila, falhas) = (tokio::sync::Mutex::new(()), FalhasAoMover::default());
        let sem_ocr = |_| async { Ok(()) };

        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &sem_ocr).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1));
        let pend = pendentes_da_pasta(&p, tmp.path(), hoje(), chegou_hoje, &falhas).await;
        assert_eq!(pend.len(), 1, "a falha não some da tela");
        assert!(pend[0].motivo.starts_with("Não deu para mover: "), "{}", pend[0].motivo);
        assert_eq!(pend[0].categoria_sugerida.as_deref(), Some("Alimentação"));
        assert_eq!((pend[0].valor_centavos, pend[0].duplicado), (Some(9691), false));
        assert!(caixa.join("IMG-1.jpg").is_file());

        // Desbloqueado, a triagem seguinte move e o motivo sai junto.
        std::fs::remove_file(tmp.path().join("2026")).unwrap();
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &sem_ocr).await;
        assert_eq!((r.movidos, r.pendentes), (1, 0));
        assert!(falhas.de(&caixa.join("IMG-1.jpg")).is_none());
        assert!(pendentes_da_pasta(&p, tmp.path(), hoje(), chegou_hoje, &falhas).await.is_empty());
    }

    #[test]
    fn falha_de_quem_saiu_da_caixa_e_esquecida() {
        let falhas = FalhasAoMover::default();
        let (fica, saiu) = (PathBuf::from("C:/c/a.jpg"), PathBuf::from("C:/c/b.jpg"));
        falhas.anotar(&fica, "x".into());
        falhas.anotar(&saiu, "y".into());
        falhas.manter(&HashSet::from([fica.clone()]));
        assert_eq!((falhas.de(&fica).as_deref(), falhas.de(&saiu)), (Some("x"), None));
        falhas.esquecer(&fica);
        assert!(falhas.de(&fica).is_none());
    }

    #[test]
    fn chegada_do_arquivo_le_o_disco_e_cai_no_hoje_sem_arquivo() {
        let tmp = tempfile::tempdir().unwrap();
        let reserva = NaiveDate::from_ymd_opt(2000, 1, 1).unwrap();
        assert_eq!(chegada_do_arquivo(&tmp.path().join("nao-existe.jpg"), reserva), reserva);
        std::fs::write(tmp.path().join("a.jpg"), b"a").unwrap();
        assert!(chegada_do_arquivo(&tmp.path().join("a.jpg"), reserva) > reserva);
    }

    #[test]
    fn registrado_em_utc_vira_hora_local() {
        let brasilia = chrono::FixedOffset::west_opt(3 * 3600).unwrap();
        assert_eq!(hora_no_fuso("2026-10-11T01:30:00.000Z", &brasilia), "2026-10-10T22:30:00");
        assert_eq!(hora_no_fuso("lixo", &brasilia), "lixo");
    }

    #[test]
    fn contratos_ipc_em_camel_case() {
        assert_contrato(
            &Pendente {
                caminho: "c".into(),
                arquivo: "a".into(),
                motivo: "m".into(),
                duplicado: false,
                nome_sugerido: "n".into(),
                valor_centavos: Some(1),
                data_pagamento: None,
                destinatario: None,
                categoria_sugerida: None,
                nao_gasto_sugerido: false,
                tipo: crate::proventos::tipos::TipoPendente::Comprovante,
                liquido_centavos: None,
                mes_referencia: None,
                ano_referencia: None,
                decomposicao: None,
                candidato_id: None,
                motivo_candidato: None,
            },
            &[
                "caminho",
                "arquivo",
                "motivo",
                "duplicado",
                "nomeSugerido",
                "valorCentavos",
                "dataPagamento",
                "destinatario",
                "categoriaSugerida",
                "naoGastoSugerido",
                "tipo",
                "liquidoCentavos",
                "mesReferencia",
                "anoReferencia",
                "decomposicao",
                "candidatoId",
                "motivoCandidato",
            ],
        );
        assert_contrato(
            &Organizado {
                id: 1,
                registrado_em: "2026-10-10T22:30:00".into(),
                destino: "d".into(),
                tipo: Some("gasto".into()),
                categoria: None,
                automatico: true,
                desfeito: false,
            },
            &["id", "registradoEm", "destino", "tipo", "categoria", "automatico", "desfeito"],
        );
        assert_contrato(&Movido { id: 1, destino_relativo: "d".into() }, &["id", "destinoRelativo"]);
        assert_contrato(&ResumoTriagem::default(), &["movidos", "pendentes", "aRetomar"]);
        let c: Confirmacao = serde_json::from_value(serde_json::json!({
            "caminho": "c", "nome": "n", "valorCentavos": 100, "dataPagamento": "2026-10-09",
            "naoGasto": false, "categoria": "Casa", "lembrar": true, "destinatario": null
        }))
        .unwrap();
        assert_eq!((c.valor_centavos, c.categoria.as_deref(), c.destinatario), (100, Some("Casa"), None));
    }

    #[test]
    fn esta_na_caixa_so_primeiro_nivel_e_sem_caixa_alta() {
        let raiz = Path::new("C:/Docs");
        assert!(esta_na_caixa(raiz, Path::new("C:/Docs/Caixa de entrada/IMG-1.jpg")));
        assert!(esta_na_caixa(raiz, Path::new("c:/docs/caixa de entrada/IMG-1.jpg")));
        assert!(esta_na_caixa(raiz, Path::new(r"C:\Docs\Caixa de entrada\IMG-1.jpg")));
        assert!(!esta_na_caixa(raiz, Path::new("C:/Docs/Caixa de entrada/sub/IMG-1.jpg")));
        assert!(!esta_na_caixa(raiz, Path::new("C:/Docs/2026/Contas/OUT/a.jpg")));
        assert!(!esta_na_caixa(raiz, Path::new("C:/Docs/solto.jpg")));
    }

    #[test]
    fn subpasta_vigiada_reconhece_contracheques_e_comprovantes_anuais() {
        let raiz = Path::new("C:/Docs");
        assert_eq!(
            subpasta_vigiada(raiz, Path::new("C:/Docs/Proventos/Contracheques de Pagamento/holerite.pdf")),
            Some(PastaDeRenda::Contracheques)
        );
        assert_eq!(
            subpasta_vigiada(raiz, Path::new("c:/docs/proventos/contracheques de pagamento/holerite.pdf")),
            Some(PastaDeRenda::Contracheques)
        );
        assert_eq!(
            subpasta_vigiada(raiz, Path::new(r"C:\Docs\Proventos\Contracheques de Pagamento\holerite.pdf")),
            Some(PastaDeRenda::Contracheques)
        );
        assert_eq!(
            subpasta_vigiada(raiz, Path::new("C:/Docs/Proventos/Comprovantes de Rendimento Anual/informe.pdf")),
            None
        );
        assert_eq!(subpasta_vigiada(raiz, Path::new("C:/Docs/Caixa de entrada/comprovante.jpg")), None);
        assert_eq!(subpasta_vigiada(raiz, Path::new("C:/Docs/Proventos/Outra/arquivo.pdf")), None);
        assert_eq!(subpasta_vigiada(raiz, Path::new("C:/Docs/solto.pdf")), None);
    }

    #[test]
    fn pasta_de_renda_reconhece_pastas_dos_anos_e_recusa_fora_ou_profundas() {
        let raiz = Path::new("C:/Docs");

        // Aceita as 4 pastas reais
        assert_eq!(
            pasta_de_renda(raiz, &raiz.join("2023").join("Comprovante de Rendimento Anual")),
            Some(PastaDeRenda::Mista)
        );
        assert_eq!(
            pasta_de_renda(raiz, &raiz.join("2024").join("Contracheques de Pagamento e Comprovante de Rendimento Anual")),
            Some(PastaDeRenda::Mista)
        );
        assert_eq!(
            pasta_de_renda(raiz, &raiz.join("2025").join("Contracheques de Pagamento e Comprovantes de Rendimento Anual")),
            Some(PastaDeRenda::Mista)
        );
        assert_eq!(
            pasta_de_renda(raiz, &raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual")),
            Some(PastaDeRenda::Mista)
        );

        // Aceita estrutura antiga
        assert_eq!(
            pasta_de_renda(raiz, &raiz.join("Proventos").join("Contracheques de Pagamento")),
            Some(PastaDeRenda::Contracheques)
        );
        assert_eq!(pasta_de_renda(raiz, &raiz.join("Proventos").join("Comprovantes de Rendimento Anual")), None);

        // Recusa pasta mais funda
        assert_eq!(
            pasta_de_renda(
                raiz,
                &raiz
                    .join("2025")
                    .join("Locações")
                    .join("Locação Brisa")
                    .join("Documentação")
                    .join("Contracheques de Pagamento")
            ),
            None
        );

        // Recusa pasta de ano com nome sem relação
        assert_eq!(pasta_de_renda(raiz, &raiz.join("2026").join("Contas").join("OUT")), None);
        assert_eq!(pasta_de_renda(raiz, &raiz.join("2026").join("Impostos")), None);
        assert_eq!(pasta_de_renda(raiz, &raiz.join("2026").join("Outra")), None);

        // Recusa pasta fora ou raiz
        assert_eq!(pasta_de_renda(raiz, &raiz.join("Caixa de entrada")), None);
        assert_eq!(pasta_de_renda(raiz, raiz), None);
    }

    #[tokio::test]
    async fn tipo_na_pasta_mista_distingue_por_cache_ou_nome() {
        use crate::proventos::tipos::TipoPendente;
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();

        let pasta = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&pasta).unwrap();

        // 1. Cache com meses -> informe
        let arq_meses = pasta.join("Informe.pdf");
        std::fs::write(&arq_meses, b"x").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, confianca, tamanho_bytes, schema_extrator, arquivo, meses_informe) \
             VALUES (?, 'alta', 1, 11, 'Informe.pdf', ?)",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_meses))
        .bind(r#"[{"anoReferencia":"2026","mesReferencia":"01","liquidoCentavos":610000}]"#)
        .execute(&p)
        .await
        .unwrap();
        let na_caixa_meses =
            NaCaixa { caminho: arq_meses, tamanho: 1, chegada: chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap() };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa_meses).await, None);

        // 2. Cache com líquido -> contracheque
        let arq_liq = pasta.join("Holerite.pdf");
        std::fs::write(&arq_liq, b"y").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, confianca, tamanho_bytes, schema_extrator, arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, 'alta', 1, 10, 'Holerite.pdf', 700000, '05', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_liq))
        .execute(&p)
        .await
        .unwrap();
        let na_caixa_liq =
            NaCaixa { caminho: arq_liq, tamanho: 1, chegada: chrono::NaiveDate::from_ymd_opt(2026, 5, 1).unwrap() };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa_liq).await, Some(TipoPendente::HoleriteMensal));

        // 3. Sem cache e nome 'Informe 2025.pdf' -> informe (descartado)
        let arq_sem_cache_inf = pasta.join("Informe 2025.pdf");
        std::fs::write(&arq_sem_cache_inf, b"z").unwrap();
        let na_caixa_inf = NaCaixa {
            caminho: arq_sem_cache_inf,
            tamanho: 1,
            chegada: chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
        };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa_inf).await, None);

        // 4. Sem cache e nome '2026-05.pdf' -> contracheque
        let arq_sem_cache_bil = pasta.join("2026-05.pdf");
        std::fs::write(&arq_sem_cache_bil, b"w").unwrap();
        let na_caixa_bil = NaCaixa {
            caminho: arq_sem_cache_bil,
            tamanho: 1,
            chegada: chrono::NaiveDate::from_ymd_opt(2026, 5, 1).unwrap(),
        };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa_bil).await, Some(TipoPendente::HoleriteMensal));

        // 5. Sem cache e nome 'cr1234567-2023.pdf' -> informe (descartado)
        let arq_sem_cache_cr = pasta.join("cr1234567-2023.pdf");
        std::fs::write(&arq_sem_cache_cr, b"a").unwrap();
        let na_caixa_cr = NaCaixa {
            caminho: arq_sem_cache_cr,
            tamanho: 1,
            chegada: chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
        };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa_cr).await, None);

        // 6. Sem cache e nome 'cc1234567-012026.pdf' -> contracheque
        let arq_sem_cache_bp = pasta.join("cc1234567-012026.pdf");
        std::fs::write(&arq_sem_cache_bp, b"b").unwrap();
        let na_caixa_bp = NaCaixa {
            caminho: arq_sem_cache_bp,
            tamanho: 1,
            chegada: chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
        };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa_bp).await, Some(TipoPendente::HoleriteMensal));
    }

    #[test]
    fn pasta_de_renda_recusa_pasta_de_ano_que_nao_e_de_renda() {
        let raiz = Path::new("C:/Docs");
        for nome in ["Comprovantes de Despesas Médicas", "Comprovantes", "__EXC_CONTRACHEQUES_PASSAGEM__", "__EXC_CONTRACHEQUE_UNICO__"] {
            assert_eq!(pasta_de_renda(raiz, &raiz.join("2026").join(nome)), None, "{nome} não é pasta de renda");
        }
        for nome in [
            "Contracheques de Pagamento",
            "Comprovante de Rendimento Anual",
            "Comprovantes de Rendimento Anual",
            "Contracheques de Pagamento e Comprovante de Rendimento Anual",
        ] {
            assert_eq!(pasta_de_renda(raiz, &raiz.join("2026").join(nome)), Some(PastaDeRenda::Mista), "{nome}");
        }
    }

    #[test]
    fn pasta_de_renda_nao_entra_em_panico_com_raiz_cujo_minusculo_muda_de_tamanho() {
        let raiz = Path::new("C:/\u{130}");
        let pasta = Path::new("C:/i\u{307}/2026/Contracheques de Pagamento");
        assert_eq!(pasta_de_renda(raiz, pasta), None);
    }

    #[test]
    fn listar_caixa_inclui_pastas_de_renda_dos_anos() {
        let tmp = tempfile::tempdir().unwrap();
        let raiz = tmp.path();

        // Caixa de entrada normal
        let dir_caixa = raiz.join("Caixa de entrada");
        std::fs::create_dir_all(&dir_caixa).unwrap();
        std::fs::write(dir_caixa.join("Recibo.pdf"), b"%PDF-1.4").unwrap();

        // Pasta de renda 2026
        let dir_2026 = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir_2026).unwrap();
        std::fs::write(dir_2026.join("Holerite_05.pdf"), b"%PDF-1.4").unwrap();

        // Pasta mais funda de 2025 (não pode entrar)
        let dir_funda =
            raiz.join("2025").join("Locações").join("Locação Brisa").join("Documentação").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir_funda).unwrap();
        std::fs::write(dir_funda.join("Outro.pdf"), b"%PDF-1.4").unwrap();

        let hoje = chrono::NaiveDate::from_ymd_opt(2026, 10, 27).unwrap();
        let lista = listar_caixa(raiz, hoje, |_, h| h);

        let nomes: Vec<_> =
            lista.iter().map(|a| a.caminho.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert!(nomes.contains(&"Recibo.pdf".to_string()));
        assert!(nomes.contains(&"Holerite_05.pdf".to_string()));
        assert!(!nomes.contains(&"Outro.pdf".to_string()), "pasta funda não deve ser listada");
    }

    #[tokio::test]
    async fn pendentes_monta_renda_em_pasta_mista_com_tipo_certo() {
        use crate::proventos::tipos::TipoPendente;
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();

        let dir = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Contracheque
        let arq_contracheque = dir.join("Contracheque_2026_06.pdf");
        std::fs::write(&arq_contracheque, b"%PDF-1.4").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', 8, 10, 'Contracheque_2026_06.pdf', 700000, '06', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_contracheque))
        .execute(&p)
        .await
        .unwrap();

        // 2. Informe
        let arq_informe = dir.join("Informe_2026.pdf");
        std::fs::write(&arq_informe, b"%PDF-1.4").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, confianca, tamanho_bytes, schema_extrator, arquivo, meses_informe) \
             VALUES (?, 'alta', 8, 11, 'Informe_2026.pdf', ?)",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_informe))
        .bind(r#"[{"anoReferencia":"2026","mesReferencia":"01","liquidoCentavos":610000}]"#)
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, raiz).await;
        assert_eq!(lista.len(), 1);

        let contracheque = lista.iter().find(|x| x.arquivo == "Contracheque_2026_06.pdf").unwrap();
        assert_eq!(contracheque.tipo, TipoPendente::HoleriteMensal);
        assert_eq!(contracheque.liquido_centavos, Some(700000));
        assert_eq!(contracheque.motivo, "Contracheque de pagamento");
        assert!(!lista.iter().any(|x| x.arquivo == "Informe_2026.pdf"));
    }

    #[tokio::test]
    async fn pendentes_leva_a_decomposicao_do_contracheque_e_deixa_vazio_sem_ela() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir_contracheques = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir_contracheques).unwrap();
        std::fs::write(dir_contracheques.join("Holerite_2026_05.pdf"), b"x").unwrap();
        std::fs::write(dir_contracheques.join("Holerite_2026_04.pdf"), b"x").unwrap();
        let decomposicao = r#"{"brutoCentavos":1000000,"descontosCentavos":300000,"saudeCentavos":30000,
            "emprestimoCentavos":100000,"previdenciaCentavos":150000,"impostoCentavos":100000,
            "rubricas":[{"nome":"PLANO DE SAUDE","categoria":"saude","valorCentavos":30000}]}"#;
        for (arquivo, mes, json) in
            [("holerite_2026_05.pdf", "05", Some(decomposicao)), ("holerite_2026_04.pdf", "04", None)]
        {
            sqlx::query(
                "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
                 arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
                 VALUES (?, NULL, 'alta', 1, 15, ?, 700000, ?, '2026', ?)",
            )
            .bind(format!("proventos/contracheques de pagamento/{arquivo}"))
            .bind(arquivo)
            .bind(mes)
            .bind(json)
            .execute(&p)
            .await
            .unwrap();
        }

        let lista = pendentes(&p, tmp.path()).await;
        let com = lista.iter().find(|x| x.arquivo == "Holerite_2026_05.pdf").unwrap();
        let d = com.decomposicao.as_ref().expect("contracheque com decomposição no cache");
        assert_eq!((d.bruto_centavos, d.descontos_centavos), (Some(1_000_000), Some(300_000)));
        assert_eq!(d.rubricas[0].nome, "PLANO DE SAUDE");

        let sem = lista.iter().find(|x| x.arquivo == "Holerite_2026_04.pdf").unwrap();
        assert!(sem.decomposicao.is_none(), "cache sem decomposição: o cartão mostra só o líquido");
    }

    #[tokio::test]
    async fn pendentes_monta_holerite_mensal_e_comprovante_com_tipo_certo() {
        use crate::proventos::tipos::TipoPendente;
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;

        let dir_contracheques = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir_contracheques).unwrap();
        std::fs::write(dir_contracheques.join("Holerite_2026_05.pdf"), b"x").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/holerite_2026_05.pdf', NULL, 'alta', 1, 10, 'Holerite_2026_05.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        let dir_informe = tmp.path().join("Proventos").join("Comprovantes de Rendimento Anual");
        std::fs::create_dir_all(&dir_informe).unwrap();
        std::fs::write(dir_informe.join("Informe_2025.pdf"), b"y").unwrap();
        cache(&p, "proventos/comprovantes de rendimento anual/informe_2025.pdf", 500000, "2026-02-28", "FONTE").await;

        caixa_com(tmp.path(), &[("Comprovante.jpg", b"z")]);
        cache(&p, "caixa de entrada/comprovante.jpg", 1500, "2026-10-10", "Padaria").await;

        let lista = pendentes(&p, tmp.path()).await;
        assert_eq!(lista.len(), 2);

        let holerite = lista.iter().find(|x| x.arquivo == "Holerite_2026_05.pdf").unwrap();
        assert_eq!(holerite.tipo, TipoPendente::HoleriteMensal);
        assert_eq!(holerite.valor_centavos, Some(700000));
        assert_eq!(holerite.liquido_centavos, Some(700000));
        assert_eq!(holerite.mes_referencia.as_deref(), Some("05"));
        assert_eq!(holerite.ano_referencia.as_deref(), Some("2026"));
        assert_eq!(holerite.motivo, "Contracheque de pagamento");
        assert!(!lista.iter().any(|x| x.arquivo == "Informe_2025.pdf"));

        let comum = lista.iter().find(|x| x.arquivo == "Comprovante.jpg").unwrap();
        assert_eq!(comum.tipo, TipoPendente::Comprovante);
        assert_eq!(comum.valor_centavos, Some(1500));
    }

    #[tokio::test]
    async fn arquivo_fora_das_pastas_vigiadas_nao_gera_pendente() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;

        std::fs::write(tmp.path().join("solto.pdf"), b"x").unwrap();
        let outra = tmp.path().join("2026").join("Contas").join("OUT");
        std::fs::create_dir_all(&outra).unwrap();
        std::fs::write(outra.join("Fatura.pdf"), b"y").unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        assert!(lista.is_empty(), "arquivos fora das subpastas vigiadas não devem gerar pendentes");
    }

    #[tokio::test]
    async fn holerite_em_proventos_nao_e_movido_pela_triagem() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir_contracheques = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir_contracheques).unwrap();
        let arquivo = dir_contracheques.join("Holerite_2026_05.pdf");
        std::fs::write(&arquivo, b"x").unwrap();
        cache(&p, "proventos/contracheques de pagamento/holerite_2026_05.pdf", 700000, "2026-05-30", "EMPRESA").await;

        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 0));
        assert!(arquivo.is_file(), "holerite deve permanecer intacto na pasta");
    }

    #[tokio::test]
    async fn holerite_com_schema_10_e_liquido_gera_pendente_com_campos_preenchidos() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_05.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_05.pdf', NULL, 'alta', 1, 10, 'Contracheque_2026_05.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        let item = lista.iter().find(|x| x.arquivo == "Contracheque_2026_05.pdf").unwrap();
        assert_eq!(item.tipo, crate::proventos::tipos::TipoPendente::HoleriteMensal);
        assert_eq!(item.valor_centavos, Some(700000));
        assert_eq!(item.liquido_centavos, Some(700000));
        assert_eq!(item.mes_referencia.as_deref(), Some("05"));
        assert_eq!(item.ano_referencia.as_deref(), Some("2026"));
    }

    #[tokio::test]
    async fn holerite_com_schema_9_gera_pendente_com_valor_none_e_campos_none() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_05.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_05.pdf', NULL, 'alta', 1, 9, 'Contracheque_2026_05.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        let item = lista.iter().find(|x| x.arquivo == "Contracheque_2026_05.pdf").unwrap();
        assert_eq!(item.tipo, crate::proventos::tipos::TipoPendente::HoleriteMensal);
        assert_eq!(item.valor_centavos, None);
        assert_eq!(item.liquido_centavos, None);
        assert_eq!(item.mes_referencia, None);
        assert_eq!(item.ano_referencia, None);
    }

    #[tokio::test]
    async fn holerite_com_schema_antigo_sem_mes_ano_e_descartado_do_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir).unwrap();
        let arq = dir.join("cc1234567-012026.pdf");
        std::fs::write(&arq, b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator,              arquivo, liquido_centavos, mes_referencia, ano_referencia)              VALUES ('2026/contracheques de pagamento e comprovante de rendimento anual/cc1234567-012026.pdf', 700000, 'alta', 1, 13, 'cc1234567-012026.pdf', 700000, NULL, NULL)",
        )
        .execute(&p)
        .await
        .unwrap();

        let na_caixa = NaCaixa { caminho: arq, tamanho: 1, chegada: hoje() };
        let cache = holerite_do_cache(&p, tmp.path(), &na_caixa).await;
        assert!(cache.is_none(), "cache antigo sem mes_referencia/ano_referencia deve ser descartado");
    }

    #[tokio::test]
    async fn triar_pasta_rele_holerite_quando_cache_e_obsoleto() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir).unwrap();
        let arq = dir.join("cc1234567-012026.pdf");
        std::fs::write(&arq, b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator,              arquivo, liquido_centavos, mes_referencia, ano_referencia)              VALUES ('2026/contracheques de pagamento e comprovante de rendimento anual/cc1234567-012026.pdf', 700000, 'alta', 1, 13, 'cc1234567-012026.pdf', 700000, NULL, NULL)",
        )
        .execute(&p)
        .await
        .unwrap();

        let leu = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let leu_clone = leu.clone();
        let ler = move |_| {
            let l = leu_clone.clone();
            async move {
                l.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            }
        };

        let fila = tokio::sync::Mutex::new(());
        let falhas = FalhasAoMover::default();
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &ler).await;

        assert!(
            leu.load(std::sync::atomic::Ordering::SeqCst),
            "triar_pasta deve acionar a leitura quando o cache do holerite é obsoleto"
        );
    }

    /// Contracheque lido antes do schema 15: tem mês, ano e líquido, mas nunca guardou a decomposição.
    async fn triar_contracheque_lido_no_schema(schema: i64) -> bool {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("cc1234567-012026.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('2026/contracheques de pagamento e comprovante de rendimento anual/cc1234567-012026.pdf', 700000, 'alta', 1, ?, 'cc1234567-012026.pdf', 700000, '01', '2026')",
        )
        .bind(schema)
        .execute(&p)
        .await
        .unwrap();

        let leu = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let leu_clone = leu.clone();
        let ler = move |_| {
            let l = leu_clone.clone();
            async move {
                l.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            }
        };
        let fila = tokio::sync::Mutex::new(());
        let falhas = FalhasAoMover::default();
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &falhas, false, &ler).await;
        leu.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[tokio::test]
    async fn triar_pasta_rele_contracheque_com_mes_e_ano_mas_sem_decomposicao_de_schema_antigo() {
        // Regressão: o Contracheque de 2026 ficava vazio porque os contracheques lidos no schema 14 tinham mês e
        // ano, então nada os relia, e a Visão do Ano só fecha mês com a decomposição guardada.
        assert!(
            triar_contracheque_lido_no_schema(SCHEMA_EXTRATOR - 1).await,
            "contracheque de schema anterior sem decomposição precisa ser lido de novo"
        );
    }

    #[tokio::test]
    async fn triar_pasta_nao_rele_contracheque_ja_lido_no_schema_atual_mesmo_sem_decomposicao() {
        // Sem este freio, o contracheque que o extrator não decompõe seria lido a cada abertura do app.
        assert!(
            !triar_contracheque_lido_no_schema(SCHEMA_EXTRATOR).await,
            "leitura no schema atual não se repete sem motivo"
        );
    }

    #[tokio::test]
    async fn triar_pasta_rele_contracheque_de_schema_anterior_com_decomposicao_sem_bruto_nem_descontos() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_11.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_11.pdf', NULL, 'alta', 1, ?, \
                     'Contracheque_2026_11.pdf', 1500000, '11', '2026', '{\"impostoCentavos\":100000}')",
        )
        .bind(SCHEMA_EXTRATOR - 1)
        .execute(&p)
        .await
        .unwrap();

        let leu = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            leu.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(
            leu.load(Ordering::SeqCst),
            1,
            "contracheque FOLHA-EX lido em schema anterior com rubricas mas sem bruto/descontos precisa ser relido"
        );
    }

    #[tokio::test]
    async fn triar_pasta_rele_contracheque_de_schema_anterior_mesmo_com_decomposicao_fechando() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_11.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_11.pdf', NULL, 'alta', 1, ?, \
                     'Contracheque_2026_11.pdf', 900000, '11', '2026', '{\"brutoCentavos\":1500000,\"descontosCentavos\":450000}')",
        )
        .bind(SCHEMA_EXTRATOR - 1)
        .execute(&p)
        .await
        .unwrap();

        let leu = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            leu.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(
            leu.load(Ordering::SeqCst),
            1,
            "contracheque de schema anterior precisa ser relido no schema atual mesmo com decomposicao fechando"
        );
    }

    #[tokio::test]
    async fn pendente_holerite_sem_liquido_preserva_mes_e_ano_lidos() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_11.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_11.pdf', NULL, 'nenhuma', 1, ?, \
                     'Contracheque_2026_11.pdf', NULL, '11', '2026')",
        )
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        let item = lista.iter().find(|x| x.arquivo == "Contracheque_2026_11.pdf").unwrap();
        assert_eq!(item.liquido_centavos, None);
        assert_eq!(item.mes_referencia.as_deref(), Some("11"));
        assert_eq!(item.ano_referencia.as_deref(), Some("2026"));
    }

    #[tokio::test]
    async fn raiz_pode_triar_sem_pasta_caixa_de_entrada_e_triar_pasta_le_subpasta() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(raiz_pode_triar(tmp.path()), "raiz sem pasta 'Caixa de entrada' deve poder triar subpastas vigiadas");
        assert!(!raiz_pode_triar(&tmp.path().join("inexistente")));

        let p = pool().await;
        let pasta = tmp.path().join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("cc1234567-112026.pdf"), b"x").unwrap();

        let leu = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            leu.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(leu.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn triar_pasta_rele_contracheque_modificado_com_tamanho_diferente_no_schema_atual() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let pasta = tmp.path().join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&pasta).unwrap();
        let arq = pasta.join("cc1234567-112026.pdf");
        std::fs::write(&arq, b"xy").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', 1, ?, 'cc1234567-112026.pdf', 900000, '11', '2026')",
        )
        .bind(crate::scanner::chave_cache(tmp.path(), &arq))
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let leu = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            leu.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(leu.load(Ordering::SeqCst), 1, "arquivo alterado (tamanho diferente) deve ser relido pelo vigia");
    }

    #[tokio::test]
    async fn triar_pasta_rele_contracheque_de_schema_anterior_com_bruto_menos_descontos_divergente_do_liquido() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_11.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_11.pdf', NULL, 'alta', 1, ?, \
                     'Contracheque_2026_11.pdf', 1500000, '11', '2026', '{\"brutoCentavos\":1500000,\"descontosCentavos\":450000}')",
        )
        .bind(SCHEMA_EXTRATOR - 1)
        .execute(&p)
        .await
        .unwrap();

        let leu = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            leu.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(leu.load(Ordering::SeqCst), 1, "bruto - descontos != liquido em schema antigo precisa ser relido");
    }

    #[tokio::test]
    async fn pendente_holerite_sem_liquido_nao_expoe_decomposicao() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Contracheque_2026_11.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_11.pdf', NULL, 'nenhuma', 1, ?, \
                     'Contracheque_2026_11.pdf', NULL, '11', '2026', '{\"brutoCentavos\":1500000}')",
        )
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        let item = lista.iter().find(|x| x.arquivo == "Contracheque_2026_11.pdf").unwrap();
        assert_eq!(item.liquido_centavos, None);
        assert_eq!(item.mes_referencia.as_deref(), Some("11"));
        assert!(item.decomposicao.is_none());
    }

    #[tokio::test]
    async fn tipo_na_pasta_mista_reconhece_holerite_sem_liquido_com_mes_ano() {
        use crate::proventos::tipos::TipoPendente;
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();
        let pasta = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&pasta).unwrap();
        let arq = pasta.join("Comprovante_Holerite.pdf");
        std::fs::write(&arq, b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, confianca, tamanho_bytes, schema_extrator, arquivo, liquido_centavos, mes_referencia, ano_referencia, meses_informe) \
             VALUES (?, 'nenhuma', 1, ?, 'Comprovante_Holerite.pdf', NULL, '11', '2026', NULL)",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq))
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let na_caixa = NaCaixa { caminho: arq, tamanho: 1, chegada: hoje() };
        assert_eq!(tipo_na_pasta_mista(&p, raiz, &na_caixa).await, Some(TipoPendente::HoleriteMensal));
    }

    #[tokio::test]
    async fn holerite_confirmado_sai_da_caixa_de_entrada() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        let arq = dir.join("Contracheque_2026_05.pdf");
        std::fs::write(&arq, b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_05.pdf', NULL, 'alta', 1, 10, 'Contracheque_2026_05.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        assert_eq!(lista.len(), 1);
        let caminho = lista[0].caminho.clone();

        crate::proventos::confirmar_no_banco(
            &p,
            "2026".to_string(),
            "05".to_string(),
            700000,
            crate::proventos::tipos::OrigemProvento::Holerite,
            Some(caminho),
            None,
        )
        .await
        .unwrap();

        let lista_depois = pendentes(&p, tmp.path()).await;
        assert_eq!(lista_depois.len(), 0);
    }

    #[tokio::test]
    async fn holerite_desfeito_volta_para_a_caixa_de_entrada() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        let arq = dir.join("Contracheque_2026_05.pdf");
        std::fs::write(&arq, b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_05.pdf', NULL, 'alta', 1, 10, 'Contracheque_2026_05.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        assert_eq!(lista.len(), 1);
        let caminho = lista[0].caminho.clone();

        let confirmado = crate::proventos::confirmar_no_banco(
            &p,
            "2026".to_string(),
            "05".to_string(),
            700000,
            crate::proventos::tipos::OrigemProvento::Holerite,
            Some(caminho),
            None,
        )
        .await
        .unwrap();

        let lista_confirmado = pendentes(&p, tmp.path()).await;
        assert_eq!(lista_confirmado.len(), 0);

        crate::proventos::desfazer_no_banco(&p, confirmado.id).await.unwrap();

        let lista_depois_de_desfazer = pendentes(&p, tmp.path()).await;
        assert_eq!(lista_depois_de_desfazer.len(), 1);
        assert_eq!(lista_depois_de_desfazer[0].arquivo, "Contracheque_2026_05.pdf");
    }

    #[tokio::test]
    async fn holerite_de_outro_caminho_no_mesmo_mes_continua_aparecendo() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir).unwrap();
        let arq1 = dir.join("Contracheque_2026_05_a.pdf");
        let arq2 = dir.join("Contracheque_2026_05_b.pdf");
        std::fs::write(&arq1, b"x").unwrap();
        std::fs::write(&arq2, b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_05_a.pdf', NULL, 'alta', 1, 10, 'Contracheque_2026_05_a.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('proventos/contracheques de pagamento/contracheque_2026_05_b.pdf', NULL, 'alta', 1, 10, 'Contracheque_2026_05_b.pdf', 700000, '05', '2026')",
        )
        .execute(&p)
        .await
        .unwrap();

        let lista = pendentes(&p, tmp.path()).await;
        assert_eq!(lista.len(), 2);

        let item_a = lista.iter().find(|x| x.arquivo == "Contracheque_2026_05_a.pdf").unwrap();
        let caminho_a = item_a.caminho.clone();

        crate::proventos::confirmar_no_banco(
            &p,
            "2026".to_string(),
            "05".to_string(),
            700000,
            crate::proventos::tipos::OrigemProvento::Holerite,
            Some(caminho_a),
            None,
        )
        .await
        .unwrap();

        let lista_depois = pendentes(&p, tmp.path()).await;
        assert_eq!(lista_depois.len(), 1);
        assert_eq!(lista_depois[0].arquivo, "Contracheque_2026_05_b.pdf");
    }

    /// Informe anual no cache com os meses lidos; `meses` é o JSON de `mesesDoInforme`.
    async fn cache_de_informe(p: &SqlitePool, chave: &str, schema: i64, meses: &str) {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, confianca, tamanho_bytes, schema_extrator, arquivo, meses_informe) \
             VALUES (?, 'alta', 1, ?, 'Informe_2026.pdf', ?)",
        )
        .bind(chave)
        .bind(schema)
        .bind(meses)
        .execute(p)
        .await
        .unwrap();
    }

    /// JSON de `mesesDoInforme` de 2026 com os meses 01..=`ate` (valores sintéticos).
    fn meses_sinteticos(ate: u32) -> String {
        let meses: Vec<String> = (1..=ate)
            .map(|m| {
                format!(
                    r#"{{"mesReferencia":"{m:02}","anoReferencia":"2026","liquidoCentavos":{}}}"#,
                    600_000 + m * 1_000
                )
            })
            .collect();
        format!("[{}]", meses.join(","))
    }

    const CHAVE_INFORME: &str = "proventos/comprovantes de rendimento anual/informe_2026.pdf";

    fn informe_na_pasta(raiz: &Path) {
        let dir = raiz.join("Proventos").join("Comprovantes de Rendimento Anual");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Informe_2026.pdf"), b"y").unwrap();
    }

    #[tokio::test]
    async fn informe_anual_nao_gera_pendente_na_caixa() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        informe_na_pasta(tmp.path());
        cache_de_informe(&p, CHAVE_INFORME, 11, &meses_sinteticos(3)).await;

        assert!(pendentes(&p, tmp.path()).await.is_empty(), "informe anual não deve gerar pendente na Caixa");
    }

    async fn cache_com_sentido(
        p: &SqlitePool,
        chave: &str,
        schema: i64,
        valor: i64,
        data: &str,
        dest: &str,
        sentido: Option<&str>,
    ) {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, data_pagamento, destinatario, sentido) VALUES (?, ?, 'baixa', 1, ?, 'x', ?, ?, ?)",
        )
        .bind(chave)
        .bind(valor)
        .bind(schema)
        .bind(data)
        .bind(dest)
        .bind(sentido)
        .execute(p)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn comprovante_recebido_com_regra_existente_nao_move_e_vira_pendente_receita() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("pix.pdf", b"x")]);
        regras::gravar(&p, "Fulano de Tal", &TipoRegra::Gasto { categoria: "Serviços".into() }).await.unwrap();
        let chave = crate::scanner::chave_cache(tmp.path(), &caixa.join("pix.pdf"));
        cache_com_sentido(&p, &chave, 12, 12345, "2026-10-10", "Fulano de Tal", Some("recebido")).await;

        let resumo = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!(resumo.movidos, 0, "recebido nunca é movido pela triagem");
        assert_eq!(resumo.pendentes, 1, "soma nos pendentes da triagem");
        assert_eq!(movimentos(&p).await, 0);

        let lista = pendentes(&p, tmp.path()).await;
        assert_eq!(lista.len(), 1);
        let pendente = &lista[0];
        assert_eq!(pendente.tipo, crate::proventos::tipos::TipoPendente::ReceitaRecebida);
        assert_eq!(pendente.motivo, "Pix recebido");
        assert_eq!(pendente.valor_centavos, Some(12345));
        assert_eq!(pendente.data_pagamento.as_deref(), Some("2026-10-10"));
        assert_eq!(pendente.destinatario.as_deref(), Some("Fulano de Tal"));
    }

    #[tokio::test]
    async fn comprovante_enviado_com_regra_existente_continua_sendo_movido() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("pix_enviado.pdf", b"x")]);
        regras::gravar(&p, "Fulano de Tal", &TipoRegra::Gasto { categoria: "Serviços".into() }).await.unwrap();
        let chave = crate::scanner::chave_cache(tmp.path(), &caixa.join("pix_enviado.pdf"));
        cache_com_sentido(&p, &chave, 12, 12345, "2026-10-10", "Fulano de Tal", Some("enviado")).await;

        let resumo = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!(resumo.movidos, 1, "enviado é movido normalmente pela regra");
        assert_eq!(movimentos(&p).await, 1);
    }

    #[tokio::test]
    async fn comprovante_sem_sentido_com_regra_existente_continua_sendo_movido() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("comprovante.pdf", b"x")]);
        regras::gravar(&p, "Fulano de Tal", &TipoRegra::Gasto { categoria: "Serviços".into() }).await.unwrap();
        let chave = crate::scanner::chave_cache(tmp.path(), &caixa.join("comprovante.pdf"));
        cache_com_sentido(&p, &chave, 12, 12345, "2026-10-10", "Fulano de Tal", None).await;

        let resumo = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!(resumo.movidos, 1, "sentido None é tratado como despesa");
        assert_eq!(movimentos(&p).await, 1);
    }

    #[tokio::test]
    async fn comprovante_recebido_com_schema_antigo_ignora_sentido_e_move_por_regra() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = caixa_com(tmp.path(), &[("antigo.pdf", b"x")]);
        regras::gravar(&p, "Fulano de Tal", &TipoRegra::Gasto { categoria: "Serviços".into() }).await.unwrap();
        let chave = crate::scanner::chave_cache(tmp.path(), &caixa.join("antigo.pdf"));
        // Schema 11: mesmo com sentido gravado, sentido_do_cache exige schema >= 12
        cache_com_sentido(&p, &chave, 11, 12345, "2026-10-10", "Fulano de Tal", Some("recebido")).await;

        let resumo = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!(resumo.movidos, 1, "schema < 12 ignora sentido e move pela regra");
        assert_eq!(movimentos(&p).await, 1);
    }

    #[tokio::test]
    async fn pasta_por_ano_ponta_a_ponta_caixa_e_renda() {
        use crate::proventos::tipos::TipoPendente;
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();

        let dir_2026 = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir_2026).unwrap();

        // 1. Contracheque_2026-05.pdf
        let arq_contracheque = dir_2026.join("Contracheque_2026-05.pdf");
        let conteudo_contracheque = b"%PDF-1.4 contracheque sintetico";
        std::fs::write(&arq_contracheque, conteudo_contracheque).unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', ?, 13, 'Contracheque_2026-05.pdf', 700000, '05', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_contracheque))
        .bind(conteudo_contracheque.len() as i64)
        .execute(&p)
        .await
        .unwrap();

        // 2. Informe_2026.pdf
        let arq_informe = dir_2026.join("Informe_2026.pdf");
        let conteudo_informe = b"%PDF-1.4 informe sintetico";
        std::fs::write(&arq_informe, conteudo_informe).unwrap();
        let meses_json = r#"[{"anoReferencia":"2026","mesReferencia":"01","liquidoCentavos":610000},{"anoReferencia":"2026","mesReferencia":"02","liquidoCentavos":620000}]"#;
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, confianca, tamanho_bytes, schema_extrator, arquivo, meses_informe) \
             VALUES (?, 'alta', ?, 13, 'Informe_2026.pdf', ?)",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_informe))
        .bind(conteudo_informe.len() as i64)
        .bind(meses_json)
        .execute(&p)
        .await
        .unwrap();

        // 3. 2025/Locações/Locação Brisa/Documentação/Contracheques de Pagamento/Brisa_2025-05.pdf (SEM cache)
        let dir_brisa =
            raiz.join("2025").join("Locações").join("Locação Brisa").join("Documentação").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir_brisa).unwrap();
        let arq_brisa = dir_brisa.join("Brisa_2025-05.pdf");
        std::fs::write(&arq_brisa, b"%PDF-1.4 brisa sintetico").unwrap();

        // Verifica:
        // (a) pendentes_da_pasta lista apenas o contracheque com tipo HoleriteMensal e motivo Contracheque de pagamento,
        //     ignorando o informe anual
        let lista = pendentes_da_pasta(&p, raiz, hoje(), chegou_hoje, &FalhasAoMover::default()).await;
        assert_eq!(lista.len(), 1);

        let contracheque = lista.iter().find(|x| x.arquivo == "Contracheque_2026-05.pdf").unwrap();
        assert_eq!(contracheque.tipo, TipoPendente::HoleriteMensal);
        assert_eq!(contracheque.motivo, "Contracheque de pagamento");
        assert_eq!(contracheque.liquido_centavos, Some(700000));
        assert_eq!(contracheque.mes_referencia.as_deref(), Some("05"));
        assert_eq!(contracheque.ano_referencia.as_deref(), Some("2026"));
        assert!(!lista.iter().any(|x| x.arquivo == "Informe_2026.pdf"));

        // (b) o arquivo da Brisa NAO aparece nos pendentes
        assert!(!lista.iter().any(|x| x.arquivo == "Brisa_2025-05.pdf" || x.caminho.contains("Brisa")));
    }

    #[tokio::test]
    async fn contracheque_tirado_nao_volta_a_caixa() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();

        let dir_2026 = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir_2026).unwrap();

        let arq_contracheque = dir_2026.join("Contracheque_2026-05.pdf");
        let conteudo = b"%PDF-1.4 contracheque sintetico";
        std::fs::write(&arq_contracheque, conteudo).unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', ?, 13, 'Contracheque_2026-05.pdf', 700000, '05', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_contracheque))
        .bind(conteudo.len() as i64)
        .execute(&p)
        .await
        .unwrap();

        let lista_antes = pendentes(&p, raiz).await;
        assert_eq!(lista_antes.len(), 1);
        let caminho = arq_contracheque.to_string_lossy().to_string();

        assert!(!contracheque_tirado_da_caixa(&p, &caminho).await);
        tirar_contracheque_no_banco(&p, &caminho).await.unwrap();
        assert!(contracheque_tirado_da_caixa(&p, &caminho).await);

        let lista_depois = pendentes(&p, raiz).await;
        assert!(lista_depois.is_empty(), "contracheque tirado não deve mais aparecer nos pendentes da Caixa");
    }

    #[tokio::test]
    async fn contracheque_voltado_reaparece_na_caixa() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();

        let dir_2026 = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir_2026).unwrap();

        let arq_contracheque = dir_2026.join("Contracheque_2026-05.pdf");
        let conteudo = b"%PDF-1.4 contracheque sintetico";
        std::fs::write(&arq_contracheque, conteudo).unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', ?, 13, 'Contracheque_2026-05.pdf', 700000, '05', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq_contracheque))
        .bind(conteudo.len() as i64)
        .execute(&p)
        .await
        .unwrap();

        let caminho = arq_contracheque.to_string_lossy().to_string();
        tirar_contracheque_no_banco(&p, &caminho).await.unwrap();
        assert!(pendentes(&p, raiz).await.is_empty());

        voltar_contracheque_no_banco(&p, &caminho).await.unwrap();
        assert!(!contracheque_tirado_da_caixa(&p, &caminho).await);

        let lista = pendentes(&p, raiz).await;
        assert_eq!(lista.len(), 1, "contracheque voltado deve reaparecer na Caixa");
        assert_eq!(lista[0].arquivo, "Contracheque_2026-05.pdf");
    }

    #[tokio::test]
    async fn tirar_o_mesmo_contracheque_duas_vezes_nao_falha() {
        let p = pool().await;
        let caminho = "C:/docs/2026/Contracheques/cc123-102026.pdf";

        let r1 = tirar_contracheque_no_banco(&p, caminho).await;
        assert!(r1.is_ok());

        let r2 = tirar_contracheque_no_banco(&p, caminho).await;
        assert!(r2.is_ok(), "inserção repetida deve ser ignorada sem erro");

        let r3 = voltar_contracheque_no_banco(&p, "caminho_inexistente.pdf").await;
        assert!(r3.is_ok(), "voltar contracheque inexistente deve retornar Ok");
    }

    #[tokio::test]
    async fn tirar_contracheque_com_caminho_vazio_ou_longo_recusa_sem_gravar() {
        let p = pool().await;

        let r_vazio = tirar_contracheque_no_banco(&p, "").await;
        assert_eq!(r_vazio.unwrap_err(), "caminho inválido");

        let longo = "a".repeat(1025);
        let r_longo = tirar_contracheque_no_banco(&p, &longo).await;
        assert_eq!(r_longo.unwrap_err(), "caminho inválido");

        let total: i64 = sqlx::query_scalar("SELECT count(*) FROM caixa_contracheques_tirados").fetch_one(&p).await.unwrap();
        assert_eq!(total, 0, "nenhuma linha deve ser gravada para caminhos inválidos");
    }

    #[tokio::test]
    async fn tirar_um_contracheque_nao_esconde_outro_da_mesma_pasta() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let raiz = tmp.path();

        let dir_2026 = raiz.join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir_2026).unwrap();

        let arq1 = dir_2026.join("Contracheque_2026-05.pdf");
        let conteudo1 = b"%PDF-1.4 contracheque 05";
        std::fs::write(&arq1, conteudo1).unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', ?, 13, 'Contracheque_2026-05.pdf', 700000, '05', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq1))
        .bind(conteudo1.len() as i64)
        .execute(&p)
        .await
        .unwrap();

        let arq2 = dir_2026.join("Contracheque_2026-06.pdf");
        let conteudo2 = b"%PDF-1.4 contracheque 06";
        std::fs::write(&arq2, conteudo2).unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES (?, NULL, 'alta', ?, 13, 'Contracheque_2026-06.pdf', 710000, '06', '2026')",
        )
        .bind(crate::scanner::chave_cache(raiz, &arq2))
        .bind(conteudo2.len() as i64)
        .execute(&p)
        .await
        .unwrap();

        let antes = pendentes(&p, raiz).await;
        assert_eq!(antes.len(), 2);

        tirar_contracheque_no_banco(&p, &arq1.to_string_lossy()).await.unwrap();

        let depois = pendentes(&p, raiz).await;
        assert_eq!(depois.len(), 1);
        assert_eq!(depois[0].arquivo, "Contracheque_2026-06.pdf");
    }

    #[tokio::test]
    async fn anexar_candidatos_poe_os_pendentes_no_fim_com_tipo_receita_a_confirmar() {
        let p = pool().await;
        let hash = "f".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 12300, 'Estorno item', 'nome', 'C:/docs/estorno.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&p)
        .await
        .unwrap();

        let itens_iniciais = vec![Pendente {
            caminho: "C:/docs/conta.pdf".to_string(),
            arquivo: "conta.pdf".to_string(),
            duplicado: false,
            motivo: "regra".to_string(),
            nome_sugerido: "conta".to_string(),
            valor_centavos: Some(5000),
            data_pagamento: None,
            destinatario: None,
            categoria_sugerida: None,
            nao_gasto_sugerido: false,
            tipo: crate::proventos::tipos::TipoPendente::Comprovante,
            liquido_centavos: None,
            mes_referencia: None,
            ano_referencia: None,
            decomposicao: None,
            candidato_id: None,
            motivo_candidato: None,
        }];

        let resultado = anexar_candidatos(&p, itens_iniciais).await;
        assert_eq!(resultado.len(), 2);
        let cand = &resultado[1];
        assert_eq!(cand.caminho, format!("candidato:{id}"));
        assert_eq!(cand.tipo, crate::proventos::tipos::TipoPendente::ReceitaAConfirmar);
        assert_eq!(cand.candidato_id, Some(id));
        assert_eq!(cand.motivo_candidato.as_deref(), Some("nome"));
        assert_eq!(cand.mes_referencia.as_deref(), Some("11"));
        assert_eq!(cand.ano_referencia.as_deref(), Some("2026"));
    }

    #[tokio::test]
    async fn anexar_candidatos_sem_tabela_devolve_a_lista_como_veio() {
        let p = pool().await;
        sqlx::query("DROP TABLE renda_extra_candidatos").execute(&p).await.unwrap();

        let itens_iniciais = vec![Pendente {
            caminho: "C:/docs/conta.pdf".to_string(),
            arquivo: "conta.pdf".to_string(),
            duplicado: false,
            motivo: "regra".to_string(),
            nome_sugerido: "conta".to_string(),
            valor_centavos: Some(5000),
            data_pagamento: None,
            destinatario: None,
            categoria_sugerida: None,
            nao_gasto_sugerido: false,
            tipo: crate::proventos::tipos::TipoPendente::Comprovante,
            liquido_centavos: None,
            mes_referencia: None,
            ano_referencia: None,
            decomposicao: None,
            candidato_id: None,
            motivo_candidato: None,
        }];

        let resultado = anexar_candidatos(&p, itens_iniciais).await;
        assert_eq!(resultado.len(), 1);
        assert_eq!(resultado[0].caminho, "C:/docs/conta.pdf");
    }

    #[tokio::test]
    async fn triar_pasta_nao_move_comprovante_quando_caixa_movimentos_falha() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        regra_ifood(&p).await;
        let caixa = caixa_com(tmp.path(), &[("IMG-1.jpg", b"a")]);
        cache(&p, "caixa de entrada/img-1.jpg", 9691, "2026-10-10", "IFOOD.COM").await;

        sqlx::query("DROP TABLE caixa_movimentos").execute(&p).await.unwrap();

        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1), "erro em caixa_movimentos não pode mover comprovante");
        assert!(caixa.join("IMG-1.jpg").is_file(), "comprovante deve permanecer na caixa");
        assert!(!tmp.path().join("2026/Contas/OUT/Alimentação/Ifood pago.jpg").exists());

        let pend = pendentes(&p, tmp.path()).await;
        assert_eq!(pend.len(), 1);
        assert!(!pend[0].duplicado, "falha de banco não deve marcar como duplicado descartável");
        assert_eq!(pend[0].categoria_sugerida, None);
    }

    #[tokio::test]
    async fn triar_pasta_nao_move_comprovante_quando_caixa_regras_falha() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel.jpg", "Combustível", 6830, "a").await;
        ensinar_nome(&p, "C:/docs/Caixa de entrada/Combustivel (1).jpg", "Combustível", 6000, "b").await;
        let caixa = caixa_com(tmp.path(), &[("Combustivel (2).jpg", b"x")]);
        cache(&p, "caixa de entrada/combustivel (2).jpg", 7000, "2026-10-10", "").await;

        sqlx::query("DROP TABLE caixa_regras").execute(&p).await.unwrap();

        let r = triar_sem_ocr(&p, tmp.path()).await;
        assert_eq!((r.movidos, r.pendentes), (0, 1), "erro em caixa_regras não pode mover comprovante");
        assert!(caixa.join("Combustivel (2).jpg").is_file(), "comprovante deve permanecer na caixa");
    }

    #[tokio::test]
    async fn b2_vg_4_raiz_ou_erro_e_pendentes_logic_propagam_erro_sqlite() {
        let p = pool().await;
        assert_eq!(exigir_raiz(&p).await.unwrap_err(), "pasta de documentos não configurada");

        p.close().await;

        let res_raiz = raiz_ou_erro(&p).await;
        assert!(res_raiz.is_err(), "raiz_ou_erro deve propagar erro de banco fechado, veio {res_raiz:?}");

        let res_exigir = exigir_raiz(&p).await;
        assert!(res_exigir.is_err(), "exigir_raiz deve propagar erro de banco fechado, veio {res_exigir:?}");
        assert_ne!(res_exigir.unwrap_err(), "pasta de documentos não configurada");

        let res_pend = pendentes_logic(&p, &FalhasAoMover::default()).await;
        assert!(res_pend.is_err(), "pendentes_logic deve propagar erro de banco fechado, veio {res_pend:?}");
    }

    #[tokio::test]
    async fn b2_vg_8_subpasta_vigiada_com_leitura_que_falhou_no_schema_atual_marca_para_retomar() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir_cc = tmp.path().join("Proventos").join("Contracheques de Pagamento");
        std::fs::create_dir_all(&dir_cc).unwrap();
        std::fs::write(dir_cc.join("cc-01.pdf"), b"x").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, tamanho_bytes, \
             schema_extrator, arquivo, liquido_centavos, mes_referencia, ano_referencia, meses_informe) \
             VALUES ('proventos/contracheques de pagamento/cc-01.pdf', NULL, 'nenhuma', 'OCR falhou', 1, ?, 'cc-01.pdf', NULL, NULL, NULL, NULL)",
        )
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let dir_inf = tmp.path().join("2026").join("Contracheques de Pagamento e Comprovante de Rendimento Anual");
        std::fs::create_dir_all(&dir_inf).unwrap();
        std::fs::write(dir_inf.join("Informe_2026.pdf"), b"y").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, tamanho_bytes, \
             schema_extrator, arquivo, liquido_centavos, mes_referencia, ano_referencia, meses_informe) \
             VALUES ('2026/contracheques de pagamento e comprovante de rendimento anual/informe_2026.pdf', NULL, 'nenhuma', 'OCR falhou', 1, ?, 'Informe_2026.pdf', NULL, NULL, NULL, NULL)",
        )
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let fila = tokio::sync::Mutex::new(());
        let lidos = AtomicUsize::new(0);
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(lidos.load(Ordering::SeqCst), 0, "com reler_falhas=false não relê imediatamente");
        assert_eq!(r.a_retomar, 2, "contracheque e informe com falha de OCR no schema atual devem entrar em a_retomar");
    }

    #[tokio::test]
    async fn unir_na_caixa_sugere_seguro_veicular_pelo_dicionario() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        crate::scanner::dicionario::semear_se_vazio(&p).await.unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('raiz_documentos', ?)")
            .bind(tmp.path().to_string_lossy().as_ref())
            .execute(&p)
            .await
            .unwrap();
        caixa_com(tmp.path(), &[("Clube Exemplo DEZ26 paga.jpg", b"x")]);
        cache(&p, "caixa de entrada/clube exemplo dez26 paga.jpg", 15_000, "2026-10-10", "").await;

        let pend = pendentes_logic(&p, &FalhasAoMover::default()).await.unwrap();
        assert_eq!(pend.len(), 1);
        assert_eq!(pend[0].categoria_sugerida.as_deref(), Some("Seguro Exemplo"));
    }

    #[tokio::test]
    async fn pet_na_caixa_sugere_categoria_pets_pelo_dicionario() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        crate::scanner::dicionario::semear_se_vazio(&p).await.unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('raiz_documentos', ?)")
            .bind(tmp.path().to_string_lossy().as_ref())
            .execute(&p)
            .await
            .unwrap();
        caixa_com(tmp.path(), &[("Racao pet.jpg", b"x")]);
        cache(&p, "caixa de entrada/racao pet.jpg", 10000, "2026-01-15", "").await;

        let pend = pendentes_logic(&p, &FalhasAoMover::default()).await.unwrap();
        assert_eq!(pend.len(), 1);
        assert_eq!(pend[0].categoria_sugerida.as_deref(), Some("Pets"));
    }

    #[test]
    fn eventos_separados_entre_caixa_e_dados() {
        assert_eq!(eventos_triagem(0), &["caixa:atualizada"]);
        assert_eq!(eventos_triagem(2), &["dados:atualizados"]);
        assert!(eventos_renda_extra(0, 0).is_empty());
        assert_eq!(eventos_renda_extra(0, 1), &["caixa:atualizada"]);
        assert_eq!(eventos_renda_extra(1, 0), &["dados:atualizados"]);
        assert_eq!(eventos_renda_extra(1, 2), &["dados:atualizados"]);
    }

    #[test]
    fn validar_na_caixa_canonica_aceita_regular_e_recusa_fora_travessia_e_diretorio() {
        let tmp = tempfile::tempdir().unwrap();
        let caixa = caixa_com(tmp.path(), &[("ok.jpg", b"1")]);
        let fora = tmp.path().join("fora.jpg");
        std::fs::write(&fora, b"2").unwrap();
        let sub = caixa.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        let dentro_sub = sub.join("a.jpg");
        std::fs::write(&dentro_sub, b"3").unwrap();

        let ok = validar_na_caixa_canonica(tmp.path(), &caixa.join("ok.jpg")).unwrap();
        assert_eq!(ok.parent(), Some(caixa.canonicalize().unwrap().as_path()));
        assert!(validar_na_caixa_canonica(tmp.path(), &fora).is_err());
        assert!(validar_na_caixa_canonica(tmp.path(), &dentro_sub).is_err());
        assert!(validar_na_caixa_canonica(tmp.path(), &sub).is_err());
        assert!(validar_na_caixa_canonica(tmp.path(), &caixa.join("../fora.jpg")).is_err());
        assert!(validar_na_caixa_canonica(tmp.path(), &caixa.join("sumiu.jpg")).is_err());

        #[cfg(windows)]
        {
            let link = caixa.join("atalho.jpg");
            if std::os::windows::fs::symlink_file(&fora, &link).is_ok() {
                assert!(validar_na_caixa_canonica(tmp.path(), &link).is_err(), "symlink deve ser recusado");
            }
        }
        #[cfg(unix)]
        {
            let link = caixa.join("atalho.jpg");
            std::os::unix::fs::symlink(&fora, &link).unwrap();
            assert!(validar_na_caixa_canonica(tmp.path(), &link).is_err(), "symlink deve ser recusado");
        }
    }

    #[test]
    fn stat_tamanhos_detecta_removido_e_tamanho_alterado() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a.jpg");
        let b = tmp.path().join("b.jpg");
        std::fs::write(&a, b"123").unwrap();
        std::fs::write(&b, b"12345").unwrap();
        let removido = tmp.path().join("sumiu.jpg");
        let mapa = stat_tamanhos(&[a.clone(), b.clone(), removido.clone()]);
        assert_eq!(mapa.get(&a), Some(&3));
        assert_eq!(mapa.get(&b), Some(&5));
        assert!(!mapa.contains_key(&removido));
    }

    #[tokio::test]
    async fn cache_mapa_consolida_colunas_da_valores_extraidos() {
        let p = pool().await;
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, data_pagamento, destinatario, sentido) VALUES ('caixa de entrada/pix.pdf', 5000, 'alta', 10, ?, \
             'pix.pdf', '2026-10-10', 'Padaria Nova', 'recebido')",
        )
        .bind(SCHEMA_EXTRATOR)
        .execute(&p)
        .await
        .unwrap();

        let mapa = carregar_cache_mapa(&p).await.unwrap();
        let linha = mapa.get("caixa de entrada/pix.pdf").expect("chave presente");
        assert_eq!(linha.sentido(10).as_deref(), Some("recebido"));
        assert!(matches!(linha.leitura(10), Some(Leitura::Lida { valor_centavos: Some(5000), .. })));
        assert!(linha.sentido(99).is_none());
        assert!(linha.leitura(99).is_none());
    }

    #[tokio::test]
    async fn triar_pasta_falha_no_cache_retorna_fail_closed_sem_chamar_ocr() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        caixa_com(tmp.path(), &[("IMG-1.jpg", b"a"), ("IMG-2.jpg", b"b")]);
        sqlx::query("DROP TABLE valores_extraidos").execute(&p).await.unwrap();

        let lidos = AtomicUsize::new(0);
        let fila = tokio::sync::Mutex::new(());
        let ler = |_| {
            lidos.fetch_add(1, Ordering::SeqCst);
            async { Ok(()) }
        };
        let r = triar_pasta(&p, tmp.path(), hoje(), chegou_hoje, &fila, &FalhasAoMover::default(), false, &ler).await;
        assert_eq!(lidos.load(Ordering::SeqCst), 0, "falha de cache não pode disparar OCR na pasta inteira");
        assert_eq!((r.movidos, r.pendentes, r.a_retomar), (0, 0, 2));
    }
}
