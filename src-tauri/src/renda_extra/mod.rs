//! Renda extra (L8,: comprovantes na pasta Renda Extra e entradas manuais.

use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use tauri::State;

use crate::db::Db;

pub const VALOR_MAXIMO_CENTAVOS: i64 = 1_000_000_000_000;
pub const DESCRICAO_MAXIMA: usize = 80;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinhaRendaExtraDto {
    pub id: i64,
    pub ano: String,
    pub mes: String,
    pub valor_liquido_centavos: i64,
    pub descricao: String,
    pub origem: String,
    pub caminho_documento: Option<String>,
    pub hash_sha256: Option<String>,
    pub confirmado_em: String,
    pub desfeito_em: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinhaCandidatoDto {
    pub id: i64,
    pub ano: String,
    pub mes: String,
    pub valor_centavos: Option<i64>,
    pub descricao: String,
    pub motivo: String,
    pub arquivo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ListaRendaExtraDto {
    pub linhas: Vec<LinhaRendaExtraDto>,
    pub a_confirmar: Vec<LinhaCandidatoDto>,
}

pub fn normalizar_mes(mes: &str) -> Option<String> {
    if matches!(mes, "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12") {
        Some(mes.to_string())
    } else if crate::scanner::mes_valido(mes) {
        crate::scanner::descoberta::mes_num(mes).map(|n| format!("{n:02}"))
    } else {
        None
    }
}

fn linha_de_row(row: &sqlx::sqlite::SqliteRow) -> Result<LinhaRendaExtraDto, String> {
    let valor: i64 = row.try_get("valor_liquido_centavos").map_err(|e| {
        tracing::warn!("renda extra: erro ao ler linha: {e}");
        "Não foi possível ler a renda extra.".to_string()
    })?;
    Ok(LinhaRendaExtraDto {
        id: row.try_get("id").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler id: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        ano: row.try_get("ano").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler ano: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        mes: row.try_get("mes").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler mes: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        valor_liquido_centavos: valor,
        descricao: row.try_get("descricao").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler descricao: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        origem: row.try_get("origem").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler origem: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        caminho_documento: row.try_get("caminho_documento").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler caminho_documento: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        hash_sha256: row.try_get("hash_sha256").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler hash_sha256: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        confirmado_em: row.try_get("confirmado_em").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler confirmado_em: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
        desfeito_em: row.try_get("desfeito_em").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler desfeito_em: {e}");
            "Não foi possível ler a renda extra.".to_string()
        })?,
    })
}

pub async fn adicionar_manual_no_banco(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
    valor_centavos: i64,
    descricao: &str,
) -> Result<LinhaRendaExtraDto, String> {
    if !crate::scanner::ano_valido(ano) {
        return Err("ano inválido".to_string());
    }
    let Some(mes_norm) = normalizar_mes(mes) else {
        return Err("mês inválido".to_string());
    };
    if valor_centavos <= 0 {
        return Err("valor inválido".to_string());
    }
    if valor_centavos > VALOR_MAXIMO_CENTAVOS {
        return Err("valor acima do limite".to_string());
    }
    let descricao_limpa = descricao.trim();
    if descricao_limpa.is_empty() || descricao_limpa.chars().count() > DESCRICAO_MAXIMA {
        return Err("descrição inválida".to_string());
    }

    let row = sqlx::query(
        "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
         VALUES (?, ?, ?, ?, 'manual', NULL, NULL) \
         RETURNING id, ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256, confirmado_em, desfeito_em",
    )
    .bind(ano)
    .bind(&mes_norm)
    .bind(valor_centavos)
    .bind(descricao_limpa)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        tracing::warn!("renda extra: erro ao salvar manual: {e}");
        "Não foi possível gravar a renda extra.".to_string()
    })?;

    linha_de_row(&row)
}

#[derive(Debug, PartialEq, Eq)]
pub enum ErroInserirComprovante {
    JaRegistrado,
    Outro(String),
}

impl std::fmt::Display for ErroInserirComprovante {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::JaRegistrado => write!(f, "comprovante já registrado"),
            Self::Outro(s) => write!(f, "{s}"),
        }
    }
}

impl std::error::Error for ErroInserirComprovante {}

pub async fn inserir_comprovante_no_banco(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
    valor_liquido_centavos: i64,
    descricao: &str,
    caminho_documento: &str,
    hash_sha256: &str,
) -> Result<LinhaRendaExtraDto, ErroInserirComprovante> {
    if !crate::scanner::ano_valido(ano) {
        return Err(ErroInserirComprovante::Outro("ano inválido".to_string()));
    }
    let Some(mes_norm) = normalizar_mes(mes) else {
        return Err(ErroInserirComprovante::Outro("mês inválido".to_string()));
    };
    if valor_liquido_centavos <= 0 {
        return Err(ErroInserirComprovante::Outro("valor inválido".to_string()));
    }
    if valor_liquido_centavos > VALOR_MAXIMO_CENTAVOS {
        return Err(ErroInserirComprovante::Outro("valor acima do limite".to_string()));
    }
    let descricao_limpa = descricao.trim();
    if descricao_limpa.is_empty() || descricao_limpa.chars().count() > DESCRICAO_MAXIMA {
        return Err(ErroInserirComprovante::Outro("descrição inválida".to_string()));
    }
    if hash_sha256.len() != 64 {
        return Err(ErroInserirComprovante::Outro("hash inválido".to_string()));
    }

    let mut tx = pool.begin().await.map_err(|e| {
        tracing::warn!("renda extra: erro ao iniciar transação: {e}");
        ErroInserirComprovante::Outro("Não foi possível gravar a renda extra.".to_string())
    })?;

    let em_candidatos: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM renda_extra_candidatos WHERE hash_sha256 = ? LIMIT 1")
            .bind(hash_sha256)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao conferir hash em candidatos: {e}");
                ErroInserirComprovante::Outro("Não foi possível gravar a renda extra.".to_string())
            })?;

    if em_candidatos.is_some() {
        return Err(ErroInserirComprovante::JaRegistrado);
    }

    let em_renda: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM renda_extra WHERE hash_sha256 = ? AND desfeito_em IS NULL LIMIT 1")
            .bind(hash_sha256)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao conferir hash em renda_extra: {e}");
                ErroInserirComprovante::Outro("Não foi possível gravar a renda extra.".to_string())
            })?;

    if em_renda.is_some() {
        return Err(ErroInserirComprovante::JaRegistrado);
    }

    let row = sqlx::query(
        "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
         VALUES (?, ?, ?, ?, 'comprovante', ?, ?) \
         RETURNING id, ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256, confirmado_em, desfeito_em",
    )
    .bind(ano)
    .bind(&mes_norm)
    .bind(valor_liquido_centavos)
    .bind(descricao_limpa)
    .bind(caminho_documento)
    .bind(hash_sha256)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(ref db_err) if db_err.is_unique_violation() => {
            ErroInserirComprovante::JaRegistrado
        }
        _ => {
            tracing::warn!("renda extra: erro ao salvar comprovante: {e}");
            ErroInserirComprovante::Outro("Não foi possível gravar a renda extra.".to_string())
        }
    })?;

    tx.commit().await.map_err(|e| {
        tracing::warn!("renda extra: erro ao confirmar transação: {e}");
        ErroInserirComprovante::Outro("Não foi possível gravar a renda extra.".to_string())
    })?;

    linha_de_row(&row).map_err(ErroInserirComprovante::Outro)
}

pub async fn listar_no_banco(pool: &SqlitePool, ano: &str, mes: &str) -> Result<Vec<LinhaRendaExtraDto>, String> {
    if !crate::scanner::ano_valido(ano) {
        return Err("ano inválido".to_string());
    }
    let Some(mes_norm) = normalizar_mes(mes) else {
        return Err("mês inválido".to_string());
    };

    let rows = sqlx::query(
        "SELECT id, ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256, confirmado_em, desfeito_em \
         FROM renda_extra \
         WHERE ano = ? AND mes = ? AND desfeito_em IS NULL \
         ORDER BY id ASC",
    )
    .bind(ano)
    .bind(&mes_norm)
    .fetch_all(pool)
    .await
    .map_err(|e| {
        tracing::warn!("renda extra: erro ao listar: {e}");
        "Não foi possível ler a renda extra.".to_string()
    })?;

    let mut resultado = Vec::with_capacity(rows.len());
    for row in rows {
        resultado.push(linha_de_row(&row)?);
    }
    Ok(resultado)
}

pub async fn listar_com_candidatos_no_banco(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
) -> Result<ListaRendaExtraDto, String> {
    let linhas = listar_no_banco(pool, ano, mes).await?;
    let a_confirmar = listar_candidatos_no_banco(pool).await?;
    Ok(ListaRendaExtraDto { linhas, a_confirmar })
}

#[cfg(test)]
pub async fn total_renda_extra_mes(pool: &SqlitePool, ano: &str, mes: &str) -> Result<i64, String> {
    let Some(mes_norm) = normalizar_mes(mes) else {
        return Ok(0);
    };
    let total: Option<i64> = sqlx::query_scalar(
        "SELECT SUM(valor_liquido_centavos) \
         FROM renda_extra \
         WHERE ano = ? AND mes = ? AND desfeito_em IS NULL",
    )
    .bind(ano)
    .bind(&mes_norm)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        tracing::warn!("renda extra: erro ao somar: {e}");
        "Não foi possível ler a renda extra.".to_string()
    })?;

    Ok(total.unwrap_or(0))
}

pub async fn desfazer_no_banco(pool: &SqlitePool, id: i64) -> Result<(), String> {
    sqlx::query(
        "UPDATE renda_extra \
         SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE id = ? AND desfeito_em IS NULL",
    )
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| {
        tracing::warn!("renda extra: erro ao desfazer: {e}");
        "Não foi possível gravar a renda extra.".to_string()
    })?;

    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NaoLido {
    pub arquivo: String,
    pub motivo: String,
}

#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoLeitura {
    pub gravados: u32,
    pub ja_conhecidos: u32,
    pub a_confirmar: u32,
    pub nao_lidos: Vec<NaoLido>,
}

const EXTENSOES: [&str; 5] = ["pdf", "jpg", "jpeg", "png", "webp"];

fn normalizar_para_busca(texto: &str) -> String {
    let mut sem_acentos = String::with_capacity(texto.len());
    for c in texto.trim().to_lowercase().chars() {
        match c {
            'á' | 'à' | 'ã' | 'â' | 'ä' => sem_acentos.push('a'),
            'é' | 'è' | 'ê' | 'ë' => sem_acentos.push('e'),
            'í' | 'ì' | 'î' | 'ï' => sem_acentos.push('i'),
            'ó' | 'ò' | 'õ' | 'ô' | 'ö' => sem_acentos.push('o'),
            'ú' | 'ù' | 'û' | 'ü' => sem_acentos.push('u'),
            'ç' => sem_acentos.push('c'),
            '-' | '_' => sem_acentos.push(' '),
            other => sem_acentos.push(other),
        }
    }
    sem_acentos.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn nome_parece_receita(nome: &str) -> bool {
    let normalizado = normalizar_para_busca(nome);
    normalizado.contains("renda extra") || normalizado.contains("estorno") || normalizado.contains("reembolso")
}

fn pasta_de_movimentacoes(nome: &str) -> bool {
    let normalizado = normalizar_para_busca(nome);
    matches!(normalizado.as_str(), "movimentacoes" | "movimentacao")
}

fn candidato_do_arquivo(
    raiz: &std::path::Path,
    ano: &str,
    mes_formatado: &str,
    caminho: std::path::PathBuf,
    tamanho: u64,
    chaves_recebidas: &std::collections::HashSet<String>,
) -> Option<(String, String, std::path::PathBuf, u64, String)> {
    let nome_arquivo = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let por_nome = nome_parece_receita(&nome_arquivo);
    let chave = crate::scanner::chave_cache(raiz, &caminho);
    let por_leitura = chaves_recebidas.contains(&chave);
    let motivo = if por_nome {
        Some("nome".to_string())
    } else if por_leitura {
        Some("recebido".to_string())
    } else {
        None
    };
    motivo.map(|m| (ano.to_string(), mes_formatado.to_string(), caminho, tamanho, m))
}

type ChaveHashArquivo = (std::path::PathBuf, u64, std::time::SystemTime);

static CACHE_HASH_ARQUIVO: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<ChaveHashArquivo, String>>> =
    std::sync::OnceLock::new();

const LIMITE_CACHE_HASH: usize = 10_000;

fn cache_hash_arquivo() -> &'static std::sync::Mutex<std::collections::HashMap<ChaveHashArquivo, String>> {
    CACHE_HASH_ARQUIVO.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

async fn calcular_hash_com_cache(
    caminho: &std::path::Path,
    tamanho: u64,
    mtime: Option<std::time::SystemTime>,
) -> Result<std::io::Result<String>, String> {
    if let Some(mt) = mtime {
        let chave = (caminho.to_path_buf(), tamanho, mt);
        if let Ok(guard) = cache_hash_arquivo().lock() {
            if let Some(hash) = guard.get(&chave) {
                return Ok(Ok(hash.clone()));
            }
        }
    }
    let c = caminho.to_path_buf();
    let res = crate::concorrencia::bloqueante_com_vaga(move || crate::caixa_entrada::movimento::hash_arquivo(&c))
        .await
        .map_err(|e| {
            tracing::warn!("renda extra: erro na fila de hash: {e}");
            "Não foi possível conferir os comprovantes.".to_string()
        })?;
    if let (Ok(hash), Some(mt)) = (&res, mtime) {
        if let Ok(mut guard) = cache_hash_arquivo().lock() {
            if guard.len() >= LIMITE_CACHE_HASH {
                guard.clear();
            }
            guard.insert((caminho.to_path_buf(), tamanho, mt), hash.clone());
        }
    }
    Ok(res)
}

async fn carregar_hashes_conhecidos(pool: &SqlitePool) -> Result<std::collections::HashSet<String>, String> {
    let hashes: Vec<String> = sqlx::query_scalar(
        "SELECT hash_sha256 FROM renda_extra WHERE hash_sha256 IS NOT NULL \
         UNION \
         SELECT hash_sha256 FROM renda_extra_candidatos WHERE hash_sha256 IS NOT NULL",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| {
        tracing::warn!("renda extra: erro ao pré-carregar hashes conhecidos: {e}");
        "Não foi possível consultar os comprovantes.".to_string()
    })?;
    Ok(hashes.into_iter().collect())
}

struct ArquivoReceita {
    ano: String,
    mes: String,
    caminho: std::path::PathBuf,
    tamanho: u64,
    mtime: Option<std::time::SystemTime>,
    em_receitas: bool,
}

struct CandidatoEncontrado {
    ano: String,
    mes: String,
    caminho: std::path::PathBuf,
    tamanho: u64,
    mtime: Option<std::time::SystemTime>,
    motivo: String,
}

struct PastasVarridas {
    arquivos_receitas: Vec<ArquivoReceita>,
    candidatos_fora: Vec<CandidatoEncontrado>,
}

/// Travessia única de `raiz`: coleta simultaneamente os arquivos em pastas de receita
/// (`AAAA/Contas/MES/<Renda Extra>/` e `AAAA/Receitas/MES/`) e candidatos fora delas
/// (`AAAA/Contas/MES/<outra subpasta>/` e `AAAA/Movimentações/MES/`). Bloqueante.
fn varrer_pastas_renda(raiz: &std::path::Path, chaves_recebidas: &std::collections::HashSet<String>) -> PastasVarridas {
    let mut arquivos_receitas = Vec::new();
    let mut candidatos_fora = Vec::new();
    let Ok(entradas_raiz) = std::fs::read_dir(raiz) else {
        return PastasVarridas { arquivos_receitas, candidatos_fora };
    };
    let mut anos: Vec<String> = entradas_raiz
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir() && e.file_name().to_str().is_some_and(crate::scanner::ano_valido))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    anos.sort();

    let mut vistos = std::collections::HashSet::new();

    for ano in anos {
        // 1. AAAA/Contas/MES/<subpasta>/ — uma única leitura por mês separa Renda Extra das demais subpastas.
        for mes in crate::scanner::listar_meses(raiz, &ano) {
            let Some(num) = crate::scanner::mes_num(&mes) else { continue };
            let mes_formatado = format!("{num:02}");
            let base = raiz.join(&ano).join("Contas").join(&mes);
            let Ok(entradas) = std::fs::read_dir(&base) else { continue };
            for pasta in entradas.filter_map(Result::ok) {
                if !pasta.path().is_dir() {
                    continue;
                }
                let nome_subpasta = pasta.file_name().to_string_lossy().into_owned();
                let eh_renda_extra = crate::scanner::pasta_de_renda_extra(&nome_subpasta);
                let Ok(arquivos) = std::fs::read_dir(pasta.path()) else { continue };
                for a in arquivos.filter_map(Result::ok) {
                    let caminho = a.path();
                    let ext = caminho.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                    let Ok(meta) = a.metadata() else { continue };
                    if !meta.is_file() || !EXTENSOES.contains(&ext.as_str()) {
                        continue;
                    }
                    let tamanho = meta.len();
                    let mtime = meta.modified().ok();
                    if eh_renda_extra {
                        arquivos_receitas.push(ArquivoReceita {
                            ano: ano.clone(),
                            mes: mes_formatado.clone(),
                            caminho,
                            tamanho,
                            mtime,
                            em_receitas: false,
                        });
                    } else if vistos.insert(caminho.clone()) {
                        if let Some((a_c, m_c, c_p, t_c, motivo)) =
                            candidato_do_arquivo(raiz, &ano, &mes_formatado, caminho, tamanho, chaves_recebidas)
                        {
                            candidatos_fora.push(CandidatoEncontrado {
                                ano: a_c,
                                mes: m_c,
                                caminho: c_p,
                                tamanho: t_c,
                                mtime,
                                motivo,
                            });
                        }
                    }
                }
            }
        }

        // 2. Uma única leitura de AAAA/ separa Receitas/MES/ e Movimentações/MES/.
        let Ok(entradas_ano) = std::fs::read_dir(raiz.join(&ano)) else { continue };
        for pasta in entradas_ano.filter_map(Result::ok) {
            if !pasta.path().is_dir() {
                continue;
            }
            let nome = pasta.file_name().to_string_lossy().into_owned();
            if crate::scanner::pasta_de_receitas(&nome) {
                let Ok(meses) = std::fs::read_dir(pasta.path()) else { continue };
                for mes_dir in meses.filter_map(Result::ok) {
                    if !mes_dir.path().is_dir() {
                        continue;
                    }
                    let mes_upper = mes_dir.file_name().to_string_lossy().to_uppercase();
                    let Some(num) = crate::scanner::mes_num(&mes_upper) else { continue };
                    let mes_formatado = format!("{num:02}");
                    let Ok(arquivos) = std::fs::read_dir(mes_dir.path()) else { continue };
                    for a in arquivos.filter_map(Result::ok) {
                        let caminho = a.path();
                        let ext = caminho.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                        let Ok(meta) = a.metadata() else { continue };
                        if meta.is_file() && EXTENSOES.contains(&ext.as_str()) {
                            arquivos_receitas.push(ArquivoReceita {
                                ano: ano.clone(),
                                mes: mes_formatado.clone(),
                                caminho,
                                tamanho: meta.len(),
                                mtime: meta.modified().ok(),
                                em_receitas: true,
                            });
                        }
                    }
                }
            } else if pasta_de_movimentacoes(&nome) {
                let Ok(meses) = std::fs::read_dir(pasta.path()) else { continue };
                for mes_dir in meses.filter_map(Result::ok) {
                    if !mes_dir.path().is_dir() {
                        continue;
                    }
                    let mes_upper = mes_dir.file_name().to_string_lossy().to_uppercase();
                    let Some(num) = crate::scanner::mes_num(&mes_upper) else { continue };
                    let mes_formatado = format!("{num:02}");

                    let Ok(itens_mes) = std::fs::read_dir(mes_dir.path()) else { continue };
                    for item in itens_mes.filter_map(Result::ok) {
                        let Ok(meta) = item.metadata() else { continue };
                        if meta.is_file() {
                            let caminho = item.path();
                            let ext =
                                caminho.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                            if !EXTENSOES.contains(&ext.as_str()) || !vistos.insert(caminho.clone()) {
                                continue;
                            }
                            let mtime = meta.modified().ok();
                            if let Some((a_c, m_c, c_p, t_c, motivo)) =
                                candidato_do_arquivo(raiz, &ano, &mes_formatado, caminho, meta.len(), chaves_recebidas)
                            {
                                candidatos_fora.push(CandidatoEncontrado {
                                    ano: a_c,
                                    mes: m_c,
                                    caminho: c_p,
                                    tamanho: t_c,
                                    mtime,
                                    motivo,
                                });
                            }
                        } else if meta.is_dir() {
                            let Ok(arquivos_sub) = std::fs::read_dir(item.path()) else { continue };
                            for a in arquivos_sub.filter_map(Result::ok) {
                                let caminho = a.path();
                                let ext =
                                    caminho.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                                let Ok(meta_a) = a.metadata() else { continue };
                                if !meta_a.is_file()
                                    || !EXTENSOES.contains(&ext.as_str())
                                    || !vistos.insert(caminho.clone())
                                {
                                    continue;
                                }
                                let mtime = meta_a.modified().ok();
                                if let Some((a_c, m_c, c_p, t_c, motivo)) = candidato_do_arquivo(
                                    raiz,
                                    &ano,
                                    &mes_formatado,
                                    caminho,
                                    meta_a.len(),
                                    chaves_recebidas,
                                ) {
                                    candidatos_fora.push(CandidatoEncontrado {
                                        ano: a_c,
                                        mes: m_c,
                                        caminho: c_p,
                                        tamanho: t_c,
                                        mtime,
                                        motivo,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    PastasVarridas { arquivos_receitas, candidatos_fora }
}

/// Candidatos fora das pastas de receita: AAAA/Contas/MES/<subpasta>/ (menos as de pasta_de_renda_extra)
/// e AAAA/Movimentações/MES/ (direto e subpastas de um nível). Bloqueante.
#[cfg(test)]
pub(crate) fn candidatos_fora_das_pastas(
    raiz: &std::path::Path,
    chaves_recebidas: &std::collections::HashSet<String>,
) -> Vec<(String, String, std::path::PathBuf, u64, String)> {
    varrer_pastas_renda(raiz, chaves_recebidas)
        .candidatos_fora
        .into_iter()
        .map(|c| (c.ano, c.mes, c.caminho, c.tamanho, c.motivo))
        .collect()
}

#[derive(Debug, PartialEq, Eq)]
enum ResultadoGravarCandidato {
    Inserido,
    JaConhecido,
}

struct NovoCandidato<'a> {
    ano: &'a str,
    mes: &'a str,
    valor_centavos: Option<i64>,
    descricao: &'a str,
    motivo: &'a str,
    caminho: &'a std::path::Path,
    hash: &'a str,
}

async fn gravar_candidato(pool: &SqlitePool, cand: &NovoCandidato<'_>) -> Result<ResultadoGravarCandidato, String> {
    let mut tx = pool.begin().await.map_err(|e| {
        tracing::warn!("renda extra: erro ao iniciar transação: {e}");
        "Não deu para guardar o comprovante para confirmar.".to_string()
    })?;

    let em_renda: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM renda_extra WHERE hash_sha256 = ? AND desfeito_em IS NULL LIMIT 1")
            .bind(cand.hash)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao conferir hash em renda_extra: {e}");
                "Não deu para guardar o comprovante para confirmar.".to_string()
            })?;

    if em_renda.is_some() {
        return Ok(ResultadoGravarCandidato::JaConhecido);
    }

    let em_candidatos: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM renda_extra_candidatos WHERE hash_sha256 = ? LIMIT 1")
            .bind(cand.hash)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao conferir hash em candidatos: {e}");
                "Não deu para guardar o comprovante para confirmar.".to_string()
            })?;

    if em_candidatos.is_some() {
        return Ok(ResultadoGravarCandidato::JaConhecido);
    }

    let res = sqlx::query(
        "INSERT INTO renda_extra_candidatos \
         (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(cand.ano)
    .bind(cand.mes)
    .bind(cand.valor_centavos)
    .bind(cand.descricao)
    .bind(cand.motivo)
    .bind(cand.caminho.to_string_lossy().as_ref())
    .bind(cand.hash)
    .execute(&mut *tx)
    .await;

    match res {
        Ok(_) => {
            tx.commit().await.map_err(|e| {
                tracing::warn!("renda extra: erro ao confirmar transação: {e}");
                "Não deu para guardar o comprovante para confirmar.".to_string()
            })?;
            Ok(ResultadoGravarCandidato::Inserido)
        }
        Err(e) => match e {
            sqlx::Error::Database(ref db_err) if db_err.is_unique_violation() => {
                Ok(ResultadoGravarCandidato::JaConhecido)
            }
            _ => {
                tracing::warn!("renda extra: erro ao salvar candidato {:?}: {e}", cand.caminho);
                Err("Não deu para guardar o comprovante para confirmar.".to_string())
            }
        },
    }
}

/// Valor líquido lido do cache do extrator, só se positivo.
async fn valor_lido(pool: &SqlitePool, raiz: &std::path::Path, a: &crate::caixa_entrada::NaCaixa) -> Option<i64> {
    use crate::caixa_entrada::decisao::Leitura;
    match crate::caixa_entrada::leitura_do_cache(pool, raiz, a).await {
        Some(Leitura::Lida { valor_centavos: Some(v), .. }) if v > 0 => Some(v),
        _ => None,
    }
}

static VARREDURA_RENDA: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

type LinhaCacheRenda = (Option<i64>, Option<String>, Option<String>, i64, i64);

/// Processa arquivos já coletados das pastas de receita usando hashes conhecidos pré-carregados.
async fn ler_arquivos_receitas<F, Fut>(
    pool: &SqlitePool,
    raiz: &std::path::Path,
    reler: bool,
    arquivos: Vec<ArquivoReceita>,
    hashes_conhecidos: &mut std::collections::HashSet<String>,
    ler: &F,
) -> Result<ResumoLeitura, String>
where
    F: Fn(std::path::PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let mut resumo = ResumoLeitura::default();
    for ArquivoReceita { ano, mes, caminho, tamanho, mtime, em_receitas } in arquivos {
        let nome = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        // O hash vem antes do OCR: arquivo já registrado (ou desfeito) nunca gasta leitura.
        let Ok(hash) = calcular_hash_com_cache(&caminho, tamanho, mtime).await? else {
            resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo: "Arquivo ilegível no disco.".into() });
            continue;
        };

        if hashes_conhecidos.contains(&hash) {
            if em_receitas {
                let em_renda_ativa = match sqlx::query_scalar::<_, i64>(
                    "SELECT 1 FROM renda_extra WHERE hash_sha256 = ? AND desfeito_em IS NULL LIMIT 1",
                )
                .bind(&hash)
                .fetch_optional(pool)
                .await
                {
                    Ok(opt) => opt,
                    Err(e) => {
                        tracing::warn!("renda extra: erro ao conferir renda ativa por hash: {e}");
                        resumo
                            .nao_lidos
                            .push(NaoLido {
                                arquivo: nome, motivo: "Não foi possível conferir o comprovante.".into()
                            });
                        continue;
                    }
                };
                if em_renda_ativa.is_some() {
                    resumo.ja_conhecidos += 1;
                    continue;
                }

                let cand_row = match sqlx::query(
                    "SELECT id, estado, caminho_documento FROM renda_extra_candidatos WHERE hash_sha256 = ?",
                )
                .bind(&hash)
                .fetch_optional(pool)
                .await
                {
                    Ok(c) => c,
                    Err(e) => {
                        tracing::warn!("renda extra: erro ao buscar candidato por hash: {e}");
                        resumo
                            .nao_lidos
                            .push(NaoLido {
                                arquivo: nome, motivo: "Não foi possível conferir o comprovante.".into()
                            });
                        continue;
                    }
                };

                if let Some(cand) = cand_row {
                    let estado: String = match cand.try_get("estado") {
                        Ok(e) => e,
                        Err(e) => {
                            tracing::warn!("renda extra: erro ao ler estado do candidato: {e}");
                            resumo.nao_lidos.push(NaoLido {
                                arquivo: nome,
                                motivo: "Não foi possível conferir o comprovante.".into(),
                            });
                            continue;
                        }
                    };
                    if estado == "confirmado" {
                        if !reler {
                            resumo.ja_conhecidos += 1;
                            continue;
                        }
                        let id: i64 = match cand.try_get("id") {
                            Ok(i) => i,
                            Err(e) => {
                                tracing::warn!("renda extra: erro ao ler id do candidato: {e}");
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        };
                        let res = sqlx::query(
                            "UPDATE renda_extra_candidatos \
                             SET ano = ?, mes = ?, caminho_documento = ?, estado = 'pendente', decidido_em = NULL \
                             WHERE id = ? AND estado = 'confirmado'",
                        )
                        .bind(&ano)
                        .bind(&mes)
                        .bind(caminho.to_string_lossy().as_ref())
                        .bind(id)
                        .execute(pool)
                        .await;

                        match res {
                            Ok(r) if r.rows_affected() == 1 => {
                                resumo.a_confirmar += 1;
                                continue;
                            }
                            Ok(_) => {
                                resumo.ja_conhecidos += 1;
                                continue;
                            }
                            Err(e) => {
                                tracing::warn!(
                                    "renda extra: erro ao reabrir candidato confirmado sem renda ativa: {e}"
                                );
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        }
                    }
                    if estado == "recusado" || estado == "pendente" {
                        let caminho_guardado: String = match cand.try_get("caminho_documento") {
                            Ok(c) => c,
                            Err(e) => {
                                tracing::warn!("renda extra: erro ao ler caminho do candidato: {e}");
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        };
                        if caminho.to_string_lossy().replace('\\', "/") != caminho_guardado.replace('\\', "/") {
                            let id: i64 = match cand.try_get("id") {
                                Ok(i) => i,
                                Err(e) => {
                                    tracing::warn!("renda extra: erro ao ler id do candidato: {e}");
                                    resumo.nao_lidos.push(NaoLido {
                                        arquivo: nome,
                                        motivo: "Não foi possível conferir o comprovante.".into(),
                                    });
                                    continue;
                                }
                            };
                            let res = sqlx::query(
                                "UPDATE renda_extra_candidatos \
                                 SET ano = ?, mes = ?, caminho_documento = ?, estado = 'pendente', decidido_em = NULL \
                                 WHERE id = ? AND estado IN ('pendente', 'recusado')",
                            )
                            .bind(&ano)
                            .bind(&mes)
                            .bind(caminho.to_string_lossy().as_ref())
                            .bind(id)
                            .execute(pool)
                            .await;

                            match res {
                                Ok(r) if r.rows_affected() == 1 => {
                                    resumo.a_confirmar += 1;
                                    continue;
                                }
                                Ok(_) => {
                                    resumo.ja_conhecidos += 1;
                                    continue;
                                }
                                Err(e) => {
                                    tracing::warn!("renda extra: erro ao atualizar candidato movido: {e}");
                                    resumo.nao_lidos.push(NaoLido {
                                        arquivo: nome,
                                        motivo: "Não foi possível conferir o comprovante.".into(),
                                    });
                                    continue;
                                }
                            }
                        } else {
                            resumo.ja_conhecidos += 1;
                            continue;
                        }
                    }
                }
            }
            resumo.ja_conhecidos += 1;
            continue;
        }

        let chave = crate::scanner::chave_cache(raiz, &caminho);
        let info_cache: Option<LinhaCacheRenda> = match sqlx::query_as(
            "SELECT valor_centavos, confianca, sentido, schema_extrator, tamanho_bytes \
             FROM valores_extraidos WHERE chave_relativa = ?",
        )
        .bind(&chave)
        .fetch_optional(pool)
        .await
        {
            Ok(opt) => opt,
            Err(e) => {
                tracing::warn!("renda extra: erro ao consultar cache do extrator: {e}");
                resumo
                    .nao_lidos
                    .push(NaoLido { arquivo: nome, motivo: "Não foi possível conferir o comprovante.".into() });
                continue;
            }
        };

        let mut valor = None;
        let mut confianca = None;
        let mut sentido = None;
        let mut precisa_ler = false;

        if let Some((v, c, s, schema, tam)) = &info_cache {
            if u64::try_from(*tam).ok() == Some(tamanho) {
                if *schema < 12 {
                    precisa_ler = true;
                } else {
                    valor = v.filter(|&x| x > 0);
                    confianca = c.clone();
                    sentido = s.clone();
                    if valor.is_none() {
                        precisa_ler = true;
                    }
                }
            } else {
                precisa_ler = true;
            }
        } else {
            precisa_ler = true;
        }

        let mut motivo = "Não deu para ler o valor.".to_string();
        if precisa_ler {
            let ja_lido_sem_valor = info_cache.as_ref().is_some_and(|(v, _, _, schema, tam)| {
                u64::try_from(*tam).ok() == Some(tamanho) && *schema >= 12 && v.filter(|&x| x > 0).is_none()
            });
            if ja_lido_sem_valor && !reler {
                motivo = "Lido sem valor. Use «Ler comprovantes agora» para tentar de novo.".to_string();
            } else {
                match ler(caminho.clone()).await {
                    Ok(()) => {
                        let info_pos: Option<LinhaCacheRenda> = match sqlx::query_as(
                            "SELECT valor_centavos, confianca, sentido, schema_extrator, tamanho_bytes \
                             FROM valores_extraidos WHERE chave_relativa = ?",
                        )
                        .bind(&chave)
                        .fetch_optional(pool)
                        .await
                        {
                            Ok(opt) => opt,
                            Err(e) => {
                                tracing::warn!("renda extra: erro ao consultar cache pós-leitura: {e}");
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        };
                        if let Some((v, c, s, schema, tam)) = info_pos {
                            if u64::try_from(tam).ok() == Some(tamanho) {
                                if schema < 12 {
                                    resumo.nao_lidos.push(NaoLido {
                                        arquivo: nome,
                                        motivo: "Não foi possível conferir o comprovante.".into(),
                                    });
                                    continue;
                                }
                                valor = v.filter(|&x| x > 0);
                                confianca = c;
                                sentido = s;
                            }
                        }
                    }
                    Err(e) => {
                        tracing::warn!("renda extra: erro na leitura do extrator: {e}");
                        motivo = "Não deu para ler o comprovante.".to_string();
                    }
                }
            }
        }

        let Some(valor) = valor else {
            resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo });
            continue;
        };
        let stem = caminho.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let descricao: String = stem.trim().chars().take(DESCRICAO_MAXIMA).collect();
        let descricao = if descricao.is_empty() { "Renda extra".to_string() } else { descricao };

        if sentido.as_deref() == Some("enviado") {
            let valor_candidato = match valor {
                v if (1..=VALOR_MAXIMO_CENTAVOS).contains(&v) => Some(v),
                _ => None,
            };
            let cand = NovoCandidato {
                ano: &ano,
                mes: &mes,
                valor_centavos: valor_candidato,
                descricao: &descricao,
                motivo: "enviado_na_pasta",
                caminho: &caminho,
                hash: &hash,
            };
            match gravar_candidato(pool, &cand).await {
                Ok(ResultadoGravarCandidato::Inserido) => {
                    hashes_conhecidos.insert(hash);
                    resumo.a_confirmar += 1;
                }
                Ok(ResultadoGravarCandidato::JaConhecido) => {
                    hashes_conhecidos.insert(hash);
                    resumo.ja_conhecidos += 1;
                }
                Err(motivo_erro) => resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo: motivo_erro }),
            }
            continue;
        }

        let confianca_boa = matches!(confianca.as_deref(), Some("alta") | Some("media"));
        if !confianca_boa {
            let valor_candidato = match valor {
                v if (1..=VALOR_MAXIMO_CENTAVOS).contains(&v) => Some(v),
                _ => None,
            };
            let cand = NovoCandidato {
                ano: &ano,
                mes: &mes,
                valor_centavos: valor_candidato,
                descricao: &descricao,
                motivo: "leitura_incerta",
                caminho: &caminho,
                hash: &hash,
            };
            match gravar_candidato(pool, &cand).await {
                Ok(ResultadoGravarCandidato::Inserido) => {
                    hashes_conhecidos.insert(hash);
                    resumo.a_confirmar += 1;
                }
                Ok(ResultadoGravarCandidato::JaConhecido) => {
                    hashes_conhecidos.insert(hash);
                    resumo.ja_conhecidos += 1;
                }
                Err(motivo_erro) => resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo: motivo_erro }),
            }
            continue;
        }

        match inserir_comprovante_no_banco(pool, &ano, &mes, valor, &descricao, &caminho.to_string_lossy(), &hash).await
        {
            Ok(_) => {
                hashes_conhecidos.insert(hash);
                resumo.gravados += 1;
            }
            Err(ErroInserirComprovante::JaRegistrado) => {
                hashes_conhecidos.insert(hash);
                resumo.ja_conhecidos += 1;
            }
            Err(ErroInserirComprovante::Outro(e)) => resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo: e }),
        }
    }

    Ok(resumo)
}

/// Lê apenas os arquivos dentro das pastas de Receitas.
#[cfg(test)]
async fn ler_arquivos_das_pastas<F, Fut>(
    pool: &SqlitePool,
    raiz: &std::path::Path,
    reler: bool,
    ler: &F,
) -> Result<ResumoLeitura, String>
where
    F: Fn(std::path::PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let r = raiz.to_path_buf();
    let varridas =
        crate::concorrencia::bloqueante_com_vaga(move || varrer_pastas_renda(&r, &std::collections::HashSet::new()))
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro na fila de pastas: {e}");
                "Não foi possível ler as pastas de renda extra.".to_string()
            })?;
    let mut hashes_conhecidos = carregar_hashes_conhecidos(pool).await?;
    ler_arquivos_receitas(pool, raiz, reler, varridas.arquivos_receitas, &mut hashes_conhecidos, ler).await
}

/// Lê o líquido de cada comprovante das pastas Renda Extra e grava. O mês vem da pasta, nunca do texto;
/// o mesmo arquivo (hash) nunca entra duas vezes, nem depois de desfeito.
pub(crate) async fn ler_pastas_no_banco<F, Fut>(
    pool: &SqlitePool,
    raiz: &std::path::Path,
    reler: bool,
    ler: &F,
) -> Result<ResumoLeitura, String>
where
    F: Fn(std::path::PathBuf) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let _trava = VARREDURA_RENDA.lock().await;

    let chaves_linhas: Vec<String> =
        sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos WHERE sentido = 'recebido'")
            .fetch_all(pool)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao consultar comprovantes recebidos: {e}");
                "Não foi possível consultar os comprovantes.".to_string()
            })?;
    let chaves_recebidas: std::collections::HashSet<String> = chaves_linhas.into_iter().collect();

    let mut hashes_conhecidos = carregar_hashes_conhecidos(pool).await?;

    let r_pastas = raiz.to_path_buf();
    let varridas = crate::concorrencia::bloqueante_com_vaga(move || varrer_pastas_renda(&r_pastas, &chaves_recebidas))
        .await
        .map_err(|e| {
            tracing::warn!("renda extra: erro na fila de pastas: {e}");
            "Não foi possível ler as pastas de renda extra.".to_string()
        })?;

    let mut resumo =
        ler_arquivos_receitas(pool, raiz, reler, varridas.arquivos_receitas, &mut hashes_conhecidos, ler).await?;

    for CandidatoEncontrado { ano, mes, caminho, tamanho, mtime, motivo } in varridas.candidatos_fora {
        let nome = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let Ok(hash) = calcular_hash_com_cache(&caminho, tamanho, mtime).await? else {
            resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo: "Arquivo ilegível no disco.".into() });
            continue;
        };

        if hashes_conhecidos.contains(&hash) {
            if reler {
                let cand_row = match sqlx::query("SELECT id, estado FROM renda_extra_candidatos WHERE hash_sha256 = ?")
                    .bind(&hash)
                    .fetch_optional(pool)
                    .await
                {
                    Ok(c) => c,
                    Err(e) => {
                        tracing::warn!("renda extra: erro ao buscar candidato por hash: {e}");
                        resumo
                            .nao_lidos
                            .push(NaoLido {
                                arquivo: nome, motivo: "Não foi possível conferir o comprovante.".into()
                            });
                        continue;
                    }
                };

                if let Some(cand) = cand_row {
                    let estado: String = match cand.try_get("estado") {
                        Ok(e) => e,
                        Err(e) => {
                            tracing::warn!("renda extra: erro ao ler estado do candidato: {e}");
                            resumo.nao_lidos.push(NaoLido {
                                arquivo: nome,
                                motivo: "Não foi possível conferir o comprovante.".into(),
                            });
                            continue;
                        }
                    };
                    if estado == "confirmado" {
                        let em_renda_ativa = match sqlx::query_scalar::<_, i64>(
                            "SELECT 1 FROM renda_extra WHERE hash_sha256 = ? AND desfeito_em IS NULL LIMIT 1",
                        )
                        .bind(&hash)
                        .fetch_optional(pool)
                        .await
                        {
                            Ok(opt) => opt,
                            Err(e) => {
                                tracing::warn!("renda extra: erro ao conferir renda ativa por hash: {e}");
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        };

                        if em_renda_ativa.is_some() {
                            resumo.ja_conhecidos += 1;
                            continue;
                        }

                        let id: i64 = match cand.try_get("id") {
                            Ok(i) => i,
                            Err(e) => {
                                tracing::warn!("renda extra: erro ao ler id do candidato: {e}");
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        };

                        let res = sqlx::query(
                            "UPDATE renda_extra_candidatos \
                             SET estado = 'pendente', decidido_em = NULL \
                             WHERE id = ? AND estado = 'confirmado'",
                        )
                        .bind(id)
                        .execute(pool)
                        .await;

                        match res {
                            Ok(r) if r.rows_affected() == 1 => {
                                resumo.a_confirmar += 1;
                                continue;
                            }
                            Ok(_) => {
                                resumo.ja_conhecidos += 1;
                                continue;
                            }
                            Err(e) => {
                                tracing::warn!(
                                    "renda extra: erro ao reabrir candidato confirmado sem renda ativa: {e}"
                                );
                                resumo.nao_lidos.push(NaoLido {
                                    arquivo: nome,
                                    motivo: "Não foi possível conferir o comprovante.".into(),
                                });
                                continue;
                            }
                        }
                    }
                }
            }
            resumo.ja_conhecidos += 1;
            continue;
        }

        let na_caixa = crate::caixa_entrada::NaCaixa {
            caminho: caminho.clone(),
            tamanho,
            chegada: chrono::Local::now().date_naive(),
        };
        let mut valor = valor_lido(pool, raiz, &na_caixa).await;
        if valor.is_none() && motivo == "nome" {
            let ja_lido = crate::caixa_entrada::leitura_do_cache(pool, raiz, &na_caixa).await.is_some();
            if !ja_lido || reler {
                if let Ok(()) = ler(caminho.clone()).await {
                    valor = valor_lido(pool, raiz, &na_caixa).await;
                }
            }
        }
        let valor = valor.filter(|&v| v <= VALOR_MAXIMO_CENTAVOS);

        let stem = caminho.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let descricao: String = stem.trim().chars().take(DESCRICAO_MAXIMA).collect();
        let descricao = if descricao.is_empty() { "Renda extra".to_string() } else { descricao };

        let cand = NovoCandidato {
            ano: &ano,
            mes: &mes,
            valor_centavos: valor,
            descricao: &descricao,
            motivo: &motivo,
            caminho: &caminho,
            hash: &hash,
        };
        match gravar_candidato(pool, &cand).await {
            Ok(ResultadoGravarCandidato::Inserido) => {
                hashes_conhecidos.insert(hash);
                resumo.a_confirmar += 1;
            }
            Ok(ResultadoGravarCandidato::JaConhecido) => {
                hashes_conhecidos.insert(hash);
                resumo.ja_conhecidos += 1;
            }
            Err(motivo_erro) => resumo.nao_lidos.push(NaoLido { arquivo: nome, motivo: motivo_erro }),
        }
    }

    Ok(resumo)
}

/// Varredura completa no app (OCR do extrator quando falta leitura). Sem raiz: resumo vazio.
async fn ler_pastas_do_app_res(
    app: &tauri::AppHandle,
    pool: &SqlitePool,
    reler: bool,
) -> Result<ResumoLeitura, String> {
    use tauri::Manager;
    let Some(raiz) = crate::caixa_entrada::raiz(pool).await else { return Ok(ResumoLeitura::default()) };
    let extracao = app.state::<crate::extracao::ExtracaoState>();
    let lote = tokio::sync::OnceCell::new();
    let ler = |caminho: std::path::PathBuf| {
        let (lote, extracao) = (&lote, &extracao);
        async move {
            let (raiz_txt, senhas) = lote
                .get_or_init(|| crate::extracao::preparar_lote(pool, std::sync::Arc::clone(&extracao.cofre)))
                .await
                .clone()?;
            let r = crate::extracao::executar_arquivo_unico(app, pool, extracao, &raiz_txt, &senhas, &caminho).await?;
            if r.ok {
                Ok(())
            } else {
                Err(r.erro.unwrap_or_else(|| "extrator sem resposta".into()))
            }
        }
    };
    ler_pastas_no_banco(pool, &raiz, reler, &ler).await
}

/// Varredura em segundo plano usada pela Caixa (registra erro em log sem interromper a triagem).
pub(crate) async fn ler_pastas_do_app(app: &tauri::AppHandle, pool: &SqlitePool, reler: bool) -> ResumoLeitura {
    match ler_pastas_do_app_res(app, pool, reler).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("renda extra: erro na varredura em segundo plano: {e}");
            ResumoLeitura::default()
        }
    }
}

#[tauri::command]
pub async fn renda_extra_ler_pastas(app: tauri::AppHandle, db: State<'_, Db>) -> Result<ResumoLeitura, String> {
    let r = ler_pastas_do_app_res(&app, &db.0, true).await?;
    crate::caixa_entrada::avisar(&app);
    Ok(r)
}

#[tauri::command]
pub async fn renda_extra_listar(db: State<'_, Db>, ano: String, mes: String) -> Result<ListaRendaExtraDto, String> {
    listar_com_candidatos_no_banco(&db.0, &ano, &mes).await
}

#[tauri::command]
pub async fn renda_extra_adicionar_manual(
    db: State<'_, Db>,
    ano: String,
    mes: String,
    valor_centavos: i64,
    descricao: String,
) -> Result<LinhaRendaExtraDto, String> {
    adicionar_manual_no_banco(&db.0, &ano, &mes, valor_centavos, &descricao).await
}

#[tauri::command]
pub async fn renda_extra_desfazer(db: State<'_, Db>, id: i64) -> Result<(), String> {
    desfazer_no_banco(&db.0, id).await
}

pub async fn listar_candidatos_no_banco(pool: &SqlitePool) -> Result<Vec<LinhaCandidatoDto>, String> {
    let rows = sqlx::query(
        "SELECT id, ano, mes, valor_centavos, descricao, motivo, caminho_documento \
         FROM renda_extra_candidatos \
         WHERE estado = 'pendente' \
         ORDER BY ano ASC, mes ASC, id ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| {
        tracing::warn!("renda extra: erro ao listar candidatos: {e}");
        "Não foi possível ler os comprovantes a confirmar.".to_string()
    })?;

    let mut resultado = Vec::with_capacity(rows.len());
    for row in rows {
        let caminho: String = row.try_get("caminho_documento").map_err(|e| {
            tracing::warn!("renda extra: erro ao ler caminho_documento do candidato: {e}");
            "Não foi possível ler os comprovantes a confirmar.".to_string()
        })?;
        let arquivo = std::path::Path::new(&caminho)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| caminho.clone());
        resultado.push(LinhaCandidatoDto {
            id: row.try_get("id").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler id do candidato: {e}");
                "Não foi possível ler os comprovantes a confirmar.".to_string()
            })?,
            ano: row.try_get("ano").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler ano do candidato: {e}");
                "Não foi possível ler os comprovantes a confirmar.".to_string()
            })?,
            mes: row.try_get("mes").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler mes do candidato: {e}");
                "Não foi possível ler os comprovantes a confirmar.".to_string()
            })?,
            valor_centavos: row.try_get("valor_centavos").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler valor_centavos do candidato: {e}");
                "Não foi possível ler os comprovantes a confirmar.".to_string()
            })?,
            descricao: row.try_get("descricao").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler descricao do candidato: {e}");
                "Não foi possível ler os comprovantes a confirmar.".to_string()
            })?,
            motivo: row.try_get("motivo").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler motivo do candidato: {e}");
                "Não foi possível ler os comprovantes a confirmar.".to_string()
            })?,
            arquivo,
        });
    }
    Ok(resultado)
}

pub async fn decidir_candidato_no_banco(
    pool: &SqlitePool,
    id: i64,
    decisao: &str,
    valor_centavos_param: Option<i64>,
) -> Result<(), String> {
    match decisao {
        "somar" => {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|e| {
                tracing::warn!("renda extra: erro ao iniciar transação: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            let cand = sqlx::query(
                "SELECT id, ano, mes, valor_centavos, descricao, caminho_documento, hash_sha256, estado \
                 FROM renda_extra_candidatos \
                 WHERE id = ?",
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao buscar candidato: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;

            let Some(cand) = cand else {
                return Err("candidato não encontrado".to_string());
            };

            let estado: String = cand.try_get("estado").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler estado do candidato: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            if estado != "pendente" {
                return Err("candidato não está pendente".to_string());
            }

            let cand_valor: Option<i64> = cand.try_get("valor_centavos").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler valor_centavos do candidato: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            let valor = valor_centavos_param.or(cand_valor);
            let Some(valor) = valor else {
                return Err("Informe o valor.".to_string());
            };
            if valor <= 0 {
                return Err("Informe o valor.".to_string());
            }
            if valor > VALOR_MAXIMO_CENTAVOS {
                return Err("valor acima do limite".to_string());
            }

            let ano: String = cand.try_get("ano").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler ano: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            let mes: String = cand.try_get("mes").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler mes: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            let descricao: String = cand.try_get("descricao").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler descricao: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            let caminho: String = cand.try_get("caminho_documento").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler caminho_documento: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            let hash: String = cand.try_get("hash_sha256").map_err(|e| {
                tracing::warn!("renda extra: erro ao ler hash_sha256: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;

            sqlx::query(
                "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
                 VALUES (?, ?, ?, ?, 'comprovante', ?, ?)",
            )
            .bind(&ano)
            .bind(&mes)
            .bind(valor)
            .bind(&descricao)
            .bind(&caminho)
            .bind(&hash)
            .execute(&mut *tx)
            .await
            .map_err(|e| match e {
                sqlx::Error::Database(ref db_err) if db_err.is_unique_violation() => {
                    "comprovante já registrado".to_string()
                }
                _ => {
                    tracing::warn!("renda extra: erro ao salvar renda extra: {e}");
                    "Não foi possível gravar a decisão.".to_string()
                }
            })?;

            let res = sqlx::query(
                "UPDATE renda_extra_candidatos \
                 SET estado = 'confirmado', decidido_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), valor_centavos = ? \
                 WHERE id = ? AND estado = 'pendente'",
            )
            .bind(valor)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao atualizar candidato: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;

            if res.rows_affected() != 1 {
                return Err("Esse comprovante já foi decidido.".to_string());
            }

            tx.commit().await.map_err(|e| {
                tracing::warn!("renda extra: erro ao confirmar transação: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;
            Ok(())
        }
        "recusar" => {
            let res = sqlx::query(
                "UPDATE renda_extra_candidatos \
                 SET estado = 'recusado', decidido_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
                 WHERE id = ? AND estado = 'pendente'",
            )
            .bind(id)
            .execute(pool)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao recusar candidato: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;

            if res.rows_affected() == 0 {
                return Err("candidato não está pendente".to_string());
            }
            Ok(())
        }
        "reabrir" => {
            let res = sqlx::query(
                "UPDATE renda_extra_candidatos \
                 SET estado = 'pendente', decidido_em = NULL \
                 WHERE id = ? AND estado = 'recusado'",
            )
            .bind(id)
            .execute(pool)
            .await
            .map_err(|e| {
                tracing::warn!("renda extra: erro ao reabrir candidato: {e}");
                "Não foi possível gravar a decisão.".to_string()
            })?;

            if res.rows_affected() == 0 {
                return Err("candidato não está recusado".to_string());
            }
            Ok(())
        }
        _ => Err(format!("decisão desconhecida: {decisao}")),
    }
}

#[tauri::command]
pub async fn renda_extra_candidato_decidir(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    id: i64,
    decisao: String,
    valor_centavos: Option<i64>,
) -> Result<(), String> {
    decidir_candidato_no_banco(&db.0, id, &decisao, valor_centavos).await?;
    crate::caixa_entrada::avisar(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_teste() -> SqlitePool {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        crate::db::migrar(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn soma_de_duas_rendas_no_mesmo_mes() {
        let pool = pool_teste().await;
        let r1 = adicionar_manual_no_banco(&pool, "2026", "10", 15_000, "Venda teclado").await.unwrap();
        let r2 = adicionar_manual_no_banco(&pool, "2026", "10", 25_000, "Consultoria").await.unwrap();
        assert_eq!(r1.valor_liquido_centavos, 15_000);
        assert_eq!(r2.valor_liquido_centavos, 25_000);
        let lista = listar_no_banco(&pool, "2026", "10").await.unwrap();
        assert_eq!(lista.len(), 2);
        let soma: i64 = lista.iter().map(|item| item.valor_liquido_centavos).sum();
        assert_eq!(soma, 40_000);
        let total = total_renda_extra_mes(&pool, "2026", "10").await.unwrap();
        assert_eq!(total, 40_000);
    }

    #[tokio::test]
    async fn comprovante_repetido_recusado() {
        let pool = pool_teste().await;
        let hash = "a".repeat(64);
        let r1 = inserir_comprovante_no_banco(
            &pool,
            "2026",
            "10",
            10_000,
            "Pix Recebido",
            "C:/docs/2026/Contas/OUT/Renda Extra/pix.pdf",
            &hash,
        )
        .await;
        assert!(r1.is_ok());

        let r2 = inserir_comprovante_no_banco(
            &pool,
            "2026",
            "10",
            10_000,
            "Pix Recebido Copia",
            "C:/docs/2026/Contas/OUT/Renda Extra/pix_copia.pdf",
            &hash,
        )
        .await;
        assert!(r2.is_err(), "mesmo hash ativo deve ser recusado");
    }

    #[tokio::test]
    async fn manual_sem_caminho() {
        let pool = pool_teste().await;
        let erro_com_caminho = sqlx::query(
            "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 1000, 'Manual', 'manual', 'C:/doc.pdf', NULL)",
        )
        .execute(&pool)
        .await;
        assert!(erro_com_caminho.is_err(), "manual com caminho deve violar o CHECK");

        let erro_comprovante_sem_caminho = sqlx::query(
            "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 1000, 'Comprovante', 'comprovante', NULL, NULL)",
        )
        .execute(&pool)
        .await;
        assert!(erro_comprovante_sem_caminho.is_err(), "comprovante sem caminho deve violar o CHECK");
    }

    #[tokio::test]
    async fn desfazer_idempotente() {
        let pool = pool_teste().await;
        let r = adicionar_manual_no_banco(&pool, "2026", "10", 5000, "Aula").await.unwrap();
        assert!(desfazer_no_banco(&pool, r.id).await.is_ok());
        assert!(desfazer_no_banco(&pool, r.id).await.is_ok());

        let lista = listar_no_banco(&pool, "2026", "10").await.unwrap();
        assert_eq!(lista.len(), 0, "linha desfeita não deve constar na lista ativa");
    }

    #[tokio::test]
    async fn valor_zero_ou_acima_do_teto_recusado() {
        let pool = pool_teste().await;
        assert!(adicionar_manual_no_banco(&pool, "2026", "10", 100, "Válido").await.is_ok());
        assert!(adicionar_manual_no_banco(&pool, "2026", "10", 0, "Zero").await.is_err());
        assert!(adicionar_manual_no_banco(&pool, "2026", "10", -100, "Negativo").await.is_err());
        assert!(adicionar_manual_no_banco(&pool, "2026", "10", VALOR_MAXIMO_CENTAVOS + 1, "Acima").await.is_err());
    }

    async fn cache_renda(p: &SqlitePool, chave: &str, tamanho: i64, valor: i64) {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
             arquivo, data_pagamento) VALUES (?, ?, 'alta', ?, 12, 'x', '2026-10-05')",
        )
        .bind(chave)
        .bind(valor)
        .bind(tamanho)
        .execute(p)
        .await
        .unwrap();
    }

    fn pasta_do_mes(raiz: &std::path::Path) -> std::path::PathBuf {
        let d = raiz.join("2026").join("Contas").join("OUT").join("Renda Extra");
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[tokio::test]
    async fn ler_pastas_grava_com_o_mes_da_pasta_e_nao_duplica() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(pasta_do_mes(tmp.path()).join("pix-recebido.pdf"), b"abc").unwrap();
        cache_renda(&pool, "2026/contas/out/renda extra/pix-recebido.pdf", 3, 12_345).await;
        let ler = |_| async { Ok(()) };
        let r1 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r1.gravados, r1.ja_conhecidos, r1.nao_lidos.len()), (1, 0, 0));
        let lista = listar_no_banco(&pool, "2026", "10").await.unwrap();
        assert_eq!(lista.len(), 1);
        assert_eq!((lista[0].valor_liquido_centavos, lista[0].origem.as_str()), (12_345, "comprovante"));
        let r2 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r2.gravados, r2.ja_conhecidos), (0, 1));
        assert_eq!(listar_no_banco(&pool, "2026", "10").await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn comprovante_desfeito_nao_volta_na_proxima_leitura() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(pasta_do_mes(tmp.path()).join("a.pdf"), b"abc").unwrap();
        cache_renda(&pool, "2026/contas/out/renda extra/a.pdf", 3, 5_000).await;
        let ler = |_| async { Ok(()) };
        ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        let id = listar_no_banco(&pool, "2026", "10").await.unwrap()[0].id;
        desfazer_no_banco(&pool, id).await.unwrap();
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r.gravados, r.ja_conhecidos), (0, 1));
        assert!(listar_no_banco(&pool, "2026", "10").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn arquivo_sem_valor_lido_vai_a_nao_lidos_e_nao_grava() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(pasta_do_mes(tmp.path()).join("borrado.jpg"), b"abc").unwrap();
        let ler = |_| async { Err("sem leitura".to_string()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r.gravados, r.nao_lidos.len()), (0, 1));
        assert_eq!(r.nao_lidos[0].arquivo, "borrado.jpg");
        assert!(listar_no_banco(&pool, "2026", "10").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn arquivo_ja_lido_sem_valor_nao_refaz_o_ocr_sozinho_mas_o_botao_refaz() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(pasta_do_mes(tmp.path()).join("borrado.jpg"), b"abc").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, tamanho_bytes, \
             schema_extrator, arquivo) VALUES ('2026/contas/out/renda extra/borrado.jpg', NULL, 'nenhuma', 'x', 3, 15, 'x')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let chamadas = std::sync::atomic::AtomicUsize::new(0);
        let ler = |_| {
            chamadas.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Ok(()) }
        };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((chamadas.load(std::sync::atomic::Ordering::SeqCst), r.nao_lidos.len()), (0, 1));
        ler_pastas_no_banco(&pool, tmp.path(), true, &ler).await.unwrap();
        assert_eq!(chamadas.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn arquivo_ja_registrado_e_reconhecido_pelo_hash_antes_de_gastar_ocr() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(pasta_do_mes(tmp.path()).join("a.pdf"), b"abc").unwrap();
        cache_renda(&pool, "2026/contas/out/renda extra/a.pdf", 3, 5_000).await;
        let sem_ocr = |_| async { Ok(()) };
        ler_pastas_no_banco(&pool, tmp.path(), false, &sem_ocr).await.unwrap();
        sqlx::query("DELETE FROM valores_extraidos").execute(&pool).await.unwrap();
        let chamadas = std::sync::atomic::AtomicUsize::new(0);
        let ler = |_| {
            chamadas.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Ok(()) }
        };
        let r = ler_pastas_no_banco(&pool, tmp.path(), true, &ler).await.unwrap();
        assert_eq!((chamadas.load(std::sync::atomic::Ordering::SeqCst), r.ja_conhecidos), (0, 1));
    }

    #[tokio::test]
    async fn desfazer_comprovante_nao_apaga_o_arquivo() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let arquivo = pasta_do_mes(tmp.path()).join("comprovante.pdf");
        std::fs::write(&arquivo, b"abc").unwrap();
        cache_renda(&pool, "2026/contas/out/renda extra/comprovante.pdf", 3, 5_000).await;
        let ler = |_| async { Ok(()) };
        ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        let id = listar_no_banco(&pool, "2026", "10").await.unwrap()[0].id;
        desfazer_no_banco(&pool, id).await.unwrap();
        assert!(arquivo.exists());
    }

    #[tokio::test]
    async fn candidato_com_o_mesmo_hash_nao_entra_duas_vezes() {
        let pool = pool_teste().await;
        let hash = "a".repeat(64);
        let r1 = sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 10000, 'Pix recebido', 'recebido', 'C:/docs/pix.pdf', ?)",
        )
        .bind(&hash)
        .execute(&pool)
        .await;
        assert!(r1.is_ok(), "primeiro insert deve funcionar: {r1:?}");

        let r2 = sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 10000, 'Pix repetido', 'recebido', 'C:/docs/pix2.pdf', ?)",
        )
        .bind(&hash)
        .execute(&pool)
        .await;
        assert!(r2.is_err(), "mesmo hash deve ser recusado por UNIQUE");
    }

    #[tokio::test]
    async fn candidato_recusa_motivo_e_estado_fora_da_lista() {
        let pool = pool_teste().await;
        let hash1 = "1".repeat(64);
        let hash2 = "2".repeat(64);
        let hash3 = "3".repeat(64);

        let erro_motivo = sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 10000, 'Teste', 'invalido', 'C:/docs/t1.pdf', ?)",
        )
        .bind(&hash1)
        .execute(&pool)
        .await;
        assert!(erro_motivo.is_err(), "motivo fora da lista deve falhar no CHECK");

        let erro_estado = sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256, estado) \
             VALUES ('2026', '10', 10000, 'Teste', 'nome', 'C:/docs/t2.pdf', ?, 'invalido')",
        )
        .bind(&hash2)
        .execute(&pool)
        .await;
        assert!(erro_estado.is_err(), "estado fora da lista deve falhar no CHECK");

        let ok_valido = sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256, estado) \
             VALUES ('2026', '10', 10000, 'Teste', 'enviado_na_pasta', 'C:/docs/t3.pdf', ?, 'confirmado')",
        )
        .bind(&hash3)
        .execute(&pool)
        .await;
        assert!(ok_valido.is_ok(), "motivo e estado válidos devem passar: {ok_valido:?}");
    }

    #[tokio::test]
    async fn ler_pastas_grava_o_que_esta_em_receitas_do_mes() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("estorno.pdf"), b"abc").unwrap();
        cache_renda(&pool, "2026/receitas/nov/estorno.pdf", 3, 8_000).await;
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(r.gravados, 1);
        assert_eq!(r.ja_conhecidos, 0);
        assert_eq!(r.nao_lidos.len(), 0);
    }

    #[tokio::test]
    async fn ano_so_com_receitas_e_sem_contas_tambem_e_lido() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2025").join("Receitas").join("DEZ");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("pix.pdf"), b"abc").unwrap();
        cache_renda(&pool, "2025/receitas/dez/pix.pdf", 3, 4_500).await;
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(r.gravados, 1);
        let lista = listar_no_banco(&pool, "2025", "12").await.unwrap();
        assert_eq!(lista.len(), 1);
        assert_eq!(lista[0].valor_liquido_centavos, 4_500);
    }

    #[tokio::test]
    async fn pix_enviado_na_pasta_de_receita_vira_candidato_e_nao_soma() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("pix-enviado.pdf"), b"abc").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/pix-enviado.pdf', 15000, 'baixa', 3, 12, 'x', '2026-11-05', 'enviado')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);
        let pendentes: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM renda_extra_candidatos WHERE estado = 'pendente'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(pendentes, 1);
        assert_eq!(r.a_confirmar, 1);
        assert_eq!(r.gravados, 0);
    }

    #[tokio::test]
    async fn candidato_recusado_nao_volta_na_proxima_leitura() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("pix-enviado.pdf"), b"abc").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/pix-enviado.pdf', 15000, 'baixa', 3, 12, 'x', '2026-11-05', 'enviado')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let ler = |_| async { Ok(()) };
        let r1 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r1.gravados, r1.a_confirmar), (0, 1));
        sqlx::query("UPDATE renda_extra_candidatos SET estado = 'recusado' WHERE estado = 'pendente'")
            .execute(&pool)
            .await
            .unwrap();
        let r2 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r2.gravados, r2.ja_conhecidos, r2.a_confirmar), (0, 1, 0));
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);
    }

    #[tokio::test]
    async fn erro_ao_ler_o_sentido_nao_soma_o_comprovante() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("pix-enviado.pdf"), b"abc").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/pix-enviado.pdf', 15000, 'baixa', 3, 12, 'x', '2026-11-05', 'enviado')",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query("ALTER TABLE valores_extraidos RENAME COLUMN sentido TO sentido_x").execute(&pool).await.unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_arquivos_das_pastas(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);
        assert_eq!(r.gravados, 0);
        assert_eq!(r.nao_lidos.len(), 1);
        assert_eq!(r.nao_lidos[0].motivo, "Não foi possível conferir o comprovante.");

        let err = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap_err();
        assert!(!err.is_empty());
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);
    }

    #[test]
    fn nome_parece_receita_reconhece_e_recusa() {
        assert!(nome_parece_receita("Renda Extra (Data Annotation) pago.jpg"));
        assert!(nome_parece_receita("ESTORNO loja.pdf"));
        assert!(nome_parece_receita("reembolso-plano.png"));
        assert!(!nome_parece_receita("Luz.pdf"));
        assert!(!nome_parece_receita("Extrato.pdf"));
    }

    #[tokio::test]
    async fn comprovante_com_nome_de_renda_extra_em_movimentacoes_vira_candidato_e_nao_soma() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Movimentações").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("Renda Extra Freelance.pdf"), b"abc").unwrap();
        cache_renda(&pool, "2026/movimentações/nov/renda extra freelance.pdf", 3, 50_000).await;
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);
        let pendentes: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM renda_extra_candidatos WHERE estado = 'pendente' AND motivo = 'nome'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(pendentes, 1);
        assert_eq!(r.a_confirmar, 1);
        assert_eq!(r.gravados, 0);
    }

    #[test]
    fn candidatos_em_movimentacoes_direto_e_em_subpasta_de_um_nivel() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta_mes = tmp.path().join("2026").join("Movimentações").join("NOV");
        let subpasta = pasta_mes.join("Banco Inter");
        std::fs::create_dir_all(&subpasta).unwrap();

        let arq_direto = pasta_mes.join("ESTORNO direto.pdf");
        std::fs::write(&arq_direto, b"direto").unwrap();

        let arq_sub = subpasta.join("comprovante-pix.pdf");
        std::fs::write(&arq_sub, b"sub").unwrap();

        let chave_sub = crate::scanner::chave_cache(tmp.path(), &arq_sub);
        let mut chaves = std::collections::HashSet::new();
        chaves.insert(chave_sub);

        let candidatos = candidatos_fora_das_pastas(tmp.path(), &chaves);
        assert_eq!(candidatos.len(), 2);

        let c_direto = candidatos.iter().find(|c| c.2 == arq_direto).expect("direto deve ser candidato");
        assert_eq!(c_direto.0, "2026");
        assert_eq!(c_direto.1, "11");
        assert_eq!(c_direto.4, "nome");

        let c_sub = candidatos.iter().find(|c| c.2 == arq_sub).expect("subpasta deve ser candidato");
        assert_eq!(c_sub.0, "2026");
        assert_eq!(c_sub.1, "11");
        assert_eq!(c_sub.4, "recebido");
    }

    #[tokio::test]
    async fn pix_recebido_em_contas_vira_candidato() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Contas").join("NOV").join("Nubank");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("comprovante-transferencia.pdf"), b"xyz").unwrap();
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/contas/nov/nubank/comprovante-transferencia.pdf', 25000, 'baixa', 3, 12, 'x', '2026-11-10', 'recebido')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);
        let row = sqlx::query("SELECT valor_centavos, motivo FROM renda_extra_candidatos WHERE estado = 'pendente'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let valor: i64 = row.get("valor_centavos");
        let motivo: String = row.get("motivo");
        assert_eq!(valor, 25000);
        assert_eq!(motivo, "recebido");
        assert_eq!(r.a_confirmar, 1);
        assert_eq!(r.gravados, 0);
    }

    #[tokio::test]
    async fn arquivo_ja_somado_nao_vira_candidato() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Contas").join("NOV").join("Lojas");
        std::fs::create_dir_all(&pasta).unwrap();
        let caminho = pasta.join("ESTORNO loja.pdf");
        std::fs::write(&caminho, b"conteudo-estorno").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&caminho).unwrap();

        sqlx::query(
            "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 15000, 'Estorno loja', 'comprovante', 'qualquer', ?)",
        )
        .bind(&hash)
        .execute(&pool)
        .await
        .unwrap();

        cache_renda(&pool, "2026/contas/nov/lojas/estorno loja.pdf", 16, 15000).await;
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(r.a_confirmar, 0);
        assert_eq!(r.ja_conhecidos, 1);
        let pendentes: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM renda_extra_candidatos WHERE estado = 'pendente'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(pendentes, 0);
    }

    #[tokio::test]
    async fn somar_candidato_grava_renda_extra_e_marca_confirmado() {
        let pool = pool_teste().await;
        let hash = "c".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 20000, 'Reembolso curso', 'nome', 'C:/docs/2026/Contas/NOV/reembolso.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();

        decidir_candidato_no_banco(&pool, id, "somar", None).await.unwrap();

        let row = sqlx::query("SELECT estado, decidido_em FROM renda_extra_candidatos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado: String = row.get("estado");
        let decidido_em: Option<String> = row.get("decidido_em");
        assert_eq!(estado, "confirmado");
        assert!(decidido_em.is_some());

        let total = total_renda_extra_mes(&pool, "2026", "11").await.unwrap();
        assert_eq!(total, 20000);

        let rendas = listar_no_banco(&pool, "2026", "11").await.unwrap();
        assert_eq!(rendas.len(), 1);
        assert_eq!(rendas[0].origem, "comprovante");
        assert_eq!(rendas[0].hash_sha256.as_deref(), Some(hash.as_str()));
        assert_eq!(rendas[0].caminho_documento.as_deref(), Some("C:/docs/2026/Contas/NOV/reembolso.pdf"));

        let pendentes = listar_candidatos_no_banco(&pool).await.unwrap();
        assert_eq!(pendentes.len(), 0);
    }

    #[tokio::test]
    async fn somar_sem_valor_recusa_e_nada_muda() {
        let pool = pool_teste().await;
        let hash = "d".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', NULL, 'Candidato sem valor', 'nome', 'C:/docs/2026/Contas/NOV/cand.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();

        let err = decidir_candidato_no_banco(&pool, id, "somar", None).await.unwrap_err();
        assert_eq!(err, "Informe o valor.");

        let row = sqlx::query("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado: String = row.get("estado");
        assert_eq!(estado, "pendente");

        let total = total_renda_extra_mes(&pool, "2026", "11").await.unwrap();
        assert_eq!(total, 0);
    }

    #[tokio::test]
    async fn recusar_e_reabrir_voltam_ao_pendente() {
        let pool = pool_teste().await;
        let hash = "e".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 10000, 'Pix enviado', 'enviado_na_pasta', 'C:/docs/2026/Receitas/NOV/pix.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();

        let antes = listar_candidatos_no_banco(&pool).await.unwrap();
        assert_eq!(antes.len(), 1);
        assert_eq!(antes[0].arquivo, "pix.pdf");

        decidir_candidato_no_banco(&pool, id, "recusar", None).await.unwrap();

        let recusados = listar_candidatos_no_banco(&pool).await.unwrap();
        assert_eq!(recusados.len(), 0);

        let row = sqlx::query("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado: String = row.get("estado");
        assert_eq!(estado, "recusado");

        decidir_candidato_no_banco(&pool, id, "reabrir", None).await.unwrap();

        let reabertos = listar_candidatos_no_banco(&pool).await.unwrap();
        assert_eq!(reabertos.len(), 1);
        assert_eq!(reabertos[0].id, id);

        let row2 = sqlx::query("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado2: String = row2.get("estado");
        assert_eq!(estado2, "pendente");
    }

    #[tokio::test]
    async fn decisao_desconhecida_e_recusada() {
        let pool = pool_teste().await;
        let hash = "f".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 10000, 'Outro', 'nome', 'C:/docs/outro.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();

        let err = decidir_candidato_no_banco(&pool, id, "desconhecida", None).await.unwrap_err();
        assert!(!err.is_empty());
    }

    #[tokio::test]
    async fn somar_duas_vezes_o_mesmo_candidato_falha_na_segunda() {
        let pool = pool_teste().await;
        let hash = "b".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 15000, 'Reembolso loja', 'nome', 'C:/docs/reembolso.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();

        decidir_candidato_no_banco(&pool, id, "somar", None).await.unwrap();

        let err = decidir_candidato_no_banco(&pool, id, "somar", None).await.unwrap_err();
        assert!(!err.is_empty());
    }

    #[tokio::test]
    async fn lista_devolve_linhas_do_mes_e_candidatos_pendentes_de_todos_os_meses() {
        let pool = pool_teste().await;
        adicionar_manual_no_banco(&pool, "2026", "10", 20_000, "Bico outubro").await.unwrap();

        let h1 = "1".repeat(64);
        sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 15000, 'Estorno out', 'nome', 'C:/docs/estorno.pdf', ?)",
        )
        .bind(&h1)
        .execute(&pool)
        .await
        .unwrap();

        let h2 = "2".repeat(64);
        sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '08', 25000, 'Reembolso ago', 'recebido', 'C:/docs/reembolso.pdf', ?)",
        )
        .bind(&h2)
        .execute(&pool)
        .await
        .unwrap();

        let h3 = "3".repeat(64);
        sqlx::query(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256, estado) \
             VALUES ('2026', '09', 10000, 'Pix recusado', 'enviado_na_pasta', 'C:/docs/pix.pdf', ?, 'recusado')",
        )
        .bind(&h3)
        .execute(&pool)
        .await
        .unwrap();

        let resultado = listar_com_candidatos_no_banco(&pool, "2026", "10").await.unwrap();
        assert_eq!(resultado.linhas.len(), 1);
        assert_eq!(resultado.linhas[0].descricao, "Bico outubro");
        assert_eq!(resultado.a_confirmar.len(), 2);
        assert_eq!(resultado.a_confirmar[0].ano, "2026");
        assert_eq!(resultado.a_confirmar[0].mes, "08");
        assert_eq!(resultado.a_confirmar[1].ano, "2026");
        assert_eq!(resultado.a_confirmar[1].mes, "10");
    }

    #[tokio::test]
    async fn cache_de_schema_antigo_e_relido_antes_de_somar() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        let caminho = pasta.join("pix-antigo.pdf");
        std::fs::write(&caminho, b"conteudo-antigo").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/pix-antigo.pdf', 15000, 'alta', 15, 11, 'pix-antigo.pdf', '2026-11-05', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let chamadas = std::sync::atomic::AtomicUsize::new(0);
        let pool_ler = pool.clone();
        let ler = |_| {
            chamadas.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let p = pool_ler.clone();
            async move {
                sqlx::query(
                    "UPDATE valores_extraidos SET schema_extrator = 12, sentido = 'enviado' WHERE chave_relativa = '2026/receitas/nov/pix-antigo.pdf'",
                )
                .execute(&p)
                .await
                .unwrap();
                Ok(())
            }
        };

        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(chamadas.load(std::sync::atomic::Ordering::SeqCst), 1, "leitor deve ter sido chamado");
        assert_eq!(r.gravados, 0);
        assert_eq!(r.a_confirmar, 1);
    }

    #[tokio::test]
    async fn pix_enviado_com_valor_acima_do_teto_vira_candidato_sem_valor() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        let caminho = pasta.join("pix-alto.pdf");
        std::fs::write(&caminho, b"conteudo-alto").unwrap();

        let valor_acima = VALOR_MAXIMO_CENTAVOS + 1;
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/pix-alto.pdf', ?, 'alta', 13, 12, 'pix-alto.pdf', '2026-11-05', 'enviado')",
        )
        .bind(valor_acima)
        .execute(&pool)
        .await
        .unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.gravados, 0);
        assert_eq!(r.a_confirmar, 1);

        let cand = sqlx::query("SELECT valor_centavos, motivo FROM renda_extra_candidatos WHERE estado = 'pendente'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let valor: Option<i64> = cand.get("valor_centavos");
        let motivo: String = cand.get("motivo");
        assert_eq!(valor, None, "valor acima do teto deve virar NULL para o usuário digitar");
        assert_eq!(motivo, "enviado_na_pasta");
    }

    #[tokio::test]
    async fn comprovante_ja_registrado_no_meio_da_varredura_conta_como_conhecido() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        let caminho = pasta.join("comprovante-corrida.pdf");
        std::fs::write(&caminho, b"conteudo-corrida").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&caminho).unwrap();

        let pool_ler = pool.clone();
        let caminho_doc = caminho.to_string_lossy().into_owned();
        let hash_clone = hash.clone();
        let ler = move |_| {
            let p = pool_ler.clone();
            let c_doc = caminho_doc.clone();
            let h = hash_clone.clone();
            async move {
                sqlx::query(
                    "INSERT INTO renda_extra (ano, mes, valor_liquido_centavos, descricao, origem, caminho_documento, hash_sha256) \
                     VALUES ('2026', '11', 10000, 'Renda corrida', 'comprovante', ?, ?)",
                )
                .bind(&c_doc)
                .bind(&h)
                .execute(&p)
                .await
                .unwrap();

                sqlx::query(
                    "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
                     VALUES ('2026/receitas/nov/comprovante-corrida.pdf', 10000, 'alta', 16, 12, 'comprovante-corrida.pdf', '2026-11-05', 'recebido')",
                )
                .execute(&p)
                .await
                .unwrap();

                Ok(())
            }
        };

        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!(r.gravados, 0);
        assert_eq!(r.ja_conhecidos, 1);
        assert_eq!(r.nao_lidos.len(), 0);
    }

    #[tokio::test]
    async fn somar_sem_marcar_o_candidato_desfaz_a_soma() {
        let pool = pool_teste().await;
        let hash = "d".repeat(64);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', 20000, 'Reembolso teste', 'nome', 'C:/docs/2026/Contas/NOV/reembolso.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE TRIGGER impedir_update_candidato_teste \
             BEFORE UPDATE ON renda_extra_candidatos \
             BEGIN \
                 SELECT RAISE(IGNORE); \
             END;",
        )
        .execute(&pool)
        .await
        .unwrap();

        let res = decidir_candidato_no_banco(&pool, id, "somar", None).await;
        assert_eq!(res.unwrap_err(), "Esse comprovante já foi decidido.");

        let total = total_renda_extra_mes(&pool, "2026", "11").await.unwrap();
        assert_eq!(total, 0, "a inserção em renda_extra deve ser desfeita");
    }

    #[tokio::test]
    async fn erro_do_banco_nao_vaza_para_a_mensagem() {
        let pool = pool_teste().await;
        sqlx::query("DROP TABLE renda_extra_candidatos").execute(&pool).await.unwrap();

        let err = listar_candidatos_no_banco(&pool).await.unwrap_err();
        assert_eq!(err, "Não foi possível ler os comprovantes a confirmar.");
        assert!(!err.to_lowercase().contains("sqlite"), "não pode vazar sqlite na mensagem");
        assert!(!err.to_lowercase().contains("table"), "não pode vazar table na mensagem");
    }

    #[tokio::test]
    async fn comprovante_de_confianca_baixa_na_pasta_vira_candidato_com_o_valor_lido() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        let caminho = pasta.join("recibo-incerto.pdf");
        std::fs::write(&caminho, b"conteudo-incerto").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/recibo-incerto.pdf', 12345, 'baixa', 16, 12, 'recibo-incerto.pdf', '2026-11-05', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.gravados, 0);
        assert_eq!(r.a_confirmar, 1);

        let cand = sqlx::query("SELECT valor_centavos, motivo FROM renda_extra_candidatos WHERE estado = 'pendente'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let valor: Option<i64> = cand.get("valor_centavos");
        let motivo: String = cand.get("motivo");
        assert_eq!(valor, Some(12345));
        assert_eq!(motivo, "leitura_incerta");
    }

    #[tokio::test]
    async fn comprovante_de_confianca_alta_na_pasta_continua_somando_sozinho() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        let caminho = pasta.join("recibo-certo.pdf");
        std::fs::write(&caminho, b"conteudo-certo").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES ('2026/receitas/nov/recibo-certo.pdf', 12345, 'alta', 14, 12, 'recibo-certo.pdf', '2026-11-05', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.gravados, 1);
        assert_eq!(r.a_confirmar, 0);
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 12345);
    }

    #[tokio::test]
    async fn candidato_nao_grava_hash_que_ja_e_renda_ativa() {
        let pool = pool_teste().await;
        let hash = "a".repeat(64);
        inserir_comprovante_no_banco(
            &pool,
            "2026",
            "10",
            12345,
            "Pix recebido",
            "C:/docs/2026/Receitas/OUT/pix.pdf",
            &hash,
        )
        .await
        .unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(12345),
            descricao: "Pix recebido",
            motivo: "nome",
            caminho: std::path::Path::new("C:/docs/2026/Receitas/OUT/pix.pdf"),
            hash: &hash,
        };
        let res = gravar_candidato(&pool, &cand).await.unwrap();
        assert!(matches!(res, ResultadoGravarCandidato::JaConhecido));

        let qtd_renda: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM renda_extra WHERE desfeito_em IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
        let qtd_candidatos: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM renda_extra_candidatos").fetch_one(&pool).await.unwrap();
        assert_eq!(qtd_renda, 1);
        assert_eq!(qtd_candidatos, 0);
        assert_eq!(qtd_renda + qtd_candidatos, 1);
    }

    #[tokio::test]
    async fn renda_nao_grava_hash_que_ja_e_candidato() {
        let pool = pool_teste().await;
        let hash = "b".repeat(64);
        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(54321),
            descricao: "Comprovante",
            motivo: "recebido",
            caminho: std::path::Path::new("C:/docs/2026/Movimentações/OUT/doc.pdf"),
            hash: &hash,
        };
        let res_cand = gravar_candidato(&pool, &cand).await.unwrap();
        assert!(matches!(res_cand, ResultadoGravarCandidato::Inserido));

        let res_renda = inserir_comprovante_no_banco(
            &pool,
            "2026",
            "10",
            54321,
            "Comprovante",
            "C:/docs/2026/Receitas/OUT/doc.pdf",
            &hash,
        )
        .await;
        assert_eq!(res_renda.unwrap_err(), ErroInserirComprovante::JaRegistrado);

        let qtd_renda: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM renda_extra WHERE desfeito_em IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
        let qtd_candidatos: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM renda_extra_candidatos").fetch_one(&pool).await.unwrap();
        assert_eq!(qtd_renda, 0);
        assert_eq!(qtd_candidatos, 1);
    }

    #[tokio::test]
    async fn varreduras_simultaneas_rodam_uma_de_cada_vez() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("c1.pdf"), b"comprovante-1").unwrap();
        std::fs::write(pasta.join("c2.pdf"), b"comprovante-2").unwrap();

        let ativas = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let max_ativas = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

        let ativas_clonada = std::sync::Arc::clone(&ativas);
        let max_clonada = std::sync::Arc::clone(&max_ativas);
        let ler = move |_| {
            let ativas = std::sync::Arc::clone(&ativas_clonada);
            let max = std::sync::Arc::clone(&max_clonada);
            async move {
                let atual = ativas.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                max.fetch_max(atual, std::sync::atomic::Ordering::SeqCst);
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                ativas.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            }
        };

        let f1 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler);
        let f2 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler);
        let (r1, r2) = tokio::join!(f1, f2);
        assert!(r1.is_ok() && r2.is_ok());

        let max_obs = max_ativas.load(std::sync::atomic::Ordering::SeqCst);
        assert_eq!(max_obs, 1);
    }

    #[tokio::test]
    async fn recusado_movido_para_receitas_volta_a_pendente_e_nao_soma() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta_mov = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta_mov).unwrap();
        let arquivo_orig = pasta_mov.join("recusado.pdf");
        std::fs::write(&arquivo_orig, b"conteudo-recusado-1").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo_orig).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(15000),
            descricao: "Recusado",
            motivo: "nome",
            caminho: &arquivo_orig,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        decidir_candidato_no_banco(&pool, cand_id, "recusar", None).await.unwrap();

        // Move para Receitas/NOV
        let pasta_rec = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta_rec).unwrap();
        let arquivo_novo = pasta_rec.join("recusado.pdf");
        std::fs::rename(&arquivo_orig, &arquivo_novo).unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.a_confirmar, 1);
        assert_eq!(r.gravados, 0);
        assert_eq!(total_renda_extra_mes(&pool, "2026", "11").await.unwrap(), 0);

        let row = sqlx::query(
            "SELECT ano, mes, estado, caminho_documento, decidido_em FROM renda_extra_candidatos WHERE id = ?",
        )
        .bind(cand_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        let estado: String = row.try_get("estado").unwrap();
        let ano: String = row.try_get("ano").unwrap();
        let mes: String = row.try_get("mes").unwrap();
        let caminho_doc: String = row.try_get("caminho_documento").unwrap();
        let decidido_em: Option<String> = row.try_get("decidido_em").unwrap();

        assert_eq!(estado, "pendente");
        assert_eq!(ano, "2026");
        assert_eq!(mes, "11");
        assert_eq!(caminho_doc, arquivo_novo.to_string_lossy());
        assert!(decidido_em.is_none());
    }

    #[tokio::test]
    async fn pendente_movido_para_receitas_atualiza_mes_e_caminho() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta_mov = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta_mov).unwrap();
        let arquivo_orig = pasta_mov.join("pendente.pdf");
        std::fs::write(&arquivo_orig, b"conteudo-pendente-1").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo_orig).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(20000),
            descricao: "Pendente",
            motivo: "nome",
            caminho: &arquivo_orig,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();

        // Move para Receitas/NOV
        let pasta_rec = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta_rec).unwrap();
        let arquivo_novo = pasta_rec.join("pendente.pdf");
        std::fs::rename(&arquivo_orig, &arquivo_novo).unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.a_confirmar, 1);
        assert_eq!(r.gravados, 0);

        let row = sqlx::query("SELECT ano, mes, estado, caminho_documento FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado: String = row.try_get("estado").unwrap();
        let ano: String = row.try_get("ano").unwrap();
        let mes: String = row.try_get("mes").unwrap();
        let caminho_doc: String = row.try_get("caminho_documento").unwrap();

        assert_eq!(estado, "pendente");
        assert_eq!(ano, "2026");
        assert_eq!(mes, "11");
        assert_eq!(caminho_doc, arquivo_novo.to_string_lossy());
    }

    #[tokio::test]
    async fn recusado_que_continua_fora_de_receitas_segue_recusado() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta_mov = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta_mov).unwrap();
        let arquivo = pasta_mov.join("Renda Extra Fica.pdf");
        std::fs::write(&arquivo, b"conteudo-recusado-fica").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(10000),
            descricao: "Recusado Fica",
            motivo: "nome",
            caminho: &arquivo,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        decidir_candidato_no_banco(&pool, cand_id, "recusar", None).await.unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.ja_conhecidos, 1);
        assert_eq!(r.a_confirmar, 0);

        let estado: String = sqlx::query_scalar("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(estado, "recusado");
    }

    #[tokio::test]
    async fn confirmado_movido_para_receitas_nao_reabre() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta_mov = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta_mov).unwrap();
        let arquivo_orig = pasta_mov.join("confirmado.pdf");
        std::fs::write(&arquivo_orig, b"conteudo-confirmado-1").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo_orig).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(30000),
            descricao: "Confirmado",
            motivo: "nome",
            caminho: &arquivo_orig,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        decidir_candidato_no_banco(&pool, cand_id, "somar", None).await.unwrap();

        // Move para Receitas/NOV
        let pasta_rec = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta_rec).unwrap();
        let arquivo_novo = pasta_rec.join("confirmado.pdf");
        std::fs::rename(&arquivo_orig, &arquivo_novo).unwrap();

        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.ja_conhecidos, 1);
        assert_eq!(r.a_confirmar, 0);

        let estado: String = sqlx::query_scalar("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(estado, "confirmado");
    }

    #[tokio::test]
    async fn remover_renda_de_candidato_nao_reaparece_na_varredura_automatica() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta).unwrap();
        let arquivo = pasta.join("Renda Extra Bico.pdf");
        std::fs::write(&arquivo, b"conteudo-bico-1").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(15000),
            descricao: "Renda Extra Bico",
            motivo: "nome",
            caminho: &arquivo,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();

        decidir_candidato_no_banco(&pool, cand_id, "somar", None).await.unwrap();

        let renda_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        desfazer_no_banco(&pool, renda_id).await.unwrap();

        // Varredura automática: reler = false
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();

        assert_eq!(r.a_confirmar, 0);
        assert_eq!(r.ja_conhecidos, 1);

        let estado: String = sqlx::query_scalar("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(estado, "confirmado");
    }

    #[tokio::test]
    async fn ler_comprovantes_agora_reoferece_a_renda_removida_como_a_confirmar() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta).unwrap();
        let arquivo = pasta.join("Renda Extra Bico.pdf");
        std::fs::write(&arquivo, b"conteudo-bico-2").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(15000),
            descricao: "Renda Extra Bico",
            motivo: "nome",
            caminho: &arquivo,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();

        decidir_candidato_no_banco(&pool, cand_id, "somar", None).await.unwrap();

        let renda_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        desfazer_no_banco(&pool, renda_id).await.unwrap();

        // Botão manual «Ler comprovantes agora»: reler = true
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), true, &ler).await.unwrap();

        assert_eq!(r.a_confirmar, 1);
        assert_eq!(r.ja_conhecidos, 0);

        let row = sqlx::query("SELECT estado, decidido_em FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado: String = row.try_get("estado").unwrap();
        let decidido_em: Option<String> = row.try_get("decidido_em").unwrap();
        assert_eq!(estado, "pendente");
        assert!(decidido_em.is_none());
    }

    #[tokio::test]
    async fn renda_de_candidato_ainda_ativa_nao_e_reoferecida_nem_no_botao() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Movimentações").join("OUT");
        std::fs::create_dir_all(&pasta).unwrap();
        let arquivo = pasta.join("Renda Extra Bico.pdf");
        std::fs::write(&arquivo, b"conteudo-bico-3").unwrap();
        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo).unwrap();

        let cand = NovoCandidato {
            ano: "2026",
            mes: "10",
            valor_centavos: Some(15000),
            descricao: "Renda Extra Bico",
            motivo: "nome",
            caminho: &arquivo,
            hash: &hash,
        };
        gravar_candidato(&pool, &cand).await.unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();

        decidir_candidato_no_banco(&pool, cand_id, "somar", None).await.unwrap();

        // Renda NÃO é desfeita; continua ativa.
        // Botão manual «Ler comprovantes agora»: reler = true
        let ler = |_| async { Ok(()) };
        let r = ler_pastas_no_banco(&pool, tmp.path(), true, &ler).await.unwrap();

        assert_eq!(r.a_confirmar, 0);
        assert_eq!(r.ja_conhecidos, 1);

        let estado: String = sqlx::query_scalar("SELECT estado FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(estado, "confirmado");
    }

    #[tokio::test]
    async fn ler_comprovantes_agora_reoferece_receita_removida_da_pasta_receitas() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        let arquivo = pasta.join("recibo-incerto.pdf");
        std::fs::write(&arquivo, b"conteudo-incerto-receitas").unwrap();
        let chave = crate::scanner::chave_cache(tmp.path(), &arquivo);
        sqlx::query(
            "INSERT INTO valores_extraidos \
             (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, data_pagamento, sentido) \
             VALUES (?, 25000, 'baixa', ?, 12, 'recibo-incerto.pdf', '2026-11-10', 'recebido')",
        )
        .bind(&chave)
        .bind(b"conteudo-incerto-receitas".len() as i64)
        .execute(&pool)
        .await
        .unwrap();

        let ler = |_| async { Ok(()) };
        let r1 = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r1.gravados, r1.a_confirmar), (0, 1));

        let hash = crate::caixa_entrada::movimento::hash_arquivo(&arquivo).unwrap();
        let cand_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra_candidatos WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        decidir_candidato_no_banco(&pool, cand_id, "somar", None).await.unwrap();

        let renda_id: i64 = sqlx::query_scalar("SELECT id FROM renda_extra WHERE hash_sha256 = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
        desfazer_no_banco(&pool, renda_id).await.unwrap();

        // Varredura automática (reler = false) não reoferece a receita removida.
        let r_auto = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap();
        assert_eq!((r_auto.a_confirmar, r_auto.ja_conhecidos), (0, 1));

        // Botão manual «Ler comprovantes agora» (reler = true) deve reoferecer como pendente.
        let r_manual = ler_pastas_no_banco(&pool, tmp.path(), true, &ler).await.unwrap();
        assert_eq!(r_manual.a_confirmar, 1);
        assert_eq!(r_manual.ja_conhecidos, 0);

        let row = sqlx::query("SELECT estado, decidido_em FROM renda_extra_candidatos WHERE id = ?")
            .bind(cand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let estado: String = row.try_get("estado").unwrap();
        let decidido_em: Option<String> = row.try_get("decidido_em").unwrap();
        assert_eq!(estado, "pendente");
        assert!(decidido_em.is_none());
    }

    #[tokio::test]
    async fn erro_ao_consultar_chaves_recebidas_nao_passa_calado() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Contas").join("NOV").join("Nubank");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("comprovante-transferencia.pdf"), b"abc").unwrap();

        sqlx::query("DROP TABLE valores_extraidos").execute(&pool).await.unwrap();

        let ler = |_| async { Ok(()) };
        let err = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap_err();
        assert!(!err.is_empty());
        assert!(!err.to_lowercase().contains("sqlite"));
        assert!(!err.to_lowercase().contains("valores_extraidos"));
    }

    #[tokio::test]
    async fn erro_ao_consultar_cache_em_receitas_nao_dispara_ocr() {
        let pool = pool_teste().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("2026").join("Receitas").join("NOV");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("recibo.pdf"), b"abc").unwrap();

        sqlx::query("DROP TABLE valores_extraidos").execute(&pool).await.unwrap();

        let chamadas = std::sync::atomic::AtomicUsize::new(0);
        let ler = |_| {
            chamadas.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Ok(()) }
        };
        let err = ler_pastas_no_banco(&pool, tmp.path(), false, &ler).await.unwrap_err();
        assert_eq!(chamadas.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(!err.is_empty());
        assert!(!err.to_lowercase().contains("sqlite"));
        assert!(!err.to_lowercase().contains("valores_extraidos"));
    }

    #[test]
    fn normalizar_mes_recusa_strings_de_dois_bytes_nao_numericas() {
        assert_eq!(normalizar_mes("01").as_deref(), Some("01"));
        assert_eq!(normalizar_mes("12").as_deref(), Some("12"));
        assert_eq!(normalizar_mes("NOV").as_deref(), Some("11"));
        assert!(normalizar_mes("0a").is_none());
        assert!(normalizar_mes("0:").is_none());
        assert!(normalizar_mes("1 ").is_none());
        assert!(normalizar_mes("00").is_none());
        assert!(normalizar_mes("13").is_none());
    }

    #[tokio::test]
    async fn valor_acima_do_teto_retorna_valor_acima_do_limite() {
        let pool = pool_teste().await;
        let err_manual =
            adicionar_manual_no_banco(&pool, "2026", "10", VALOR_MAXIMO_CENTAVOS + 1, "Acima").await.unwrap_err();
        assert_eq!(err_manual, "valor acima do limite");

        let hash_comp = "e".repeat(64);
        let err_comp = inserir_comprovante_no_banco(
            &pool,
            "2026",
            "10",
            VALOR_MAXIMO_CENTAVOS + 1,
            "Comprovante acima",
            "C:/docs/2026/Receitas/OUT/acima.pdf",
            &hash_comp,
        )
        .await
        .unwrap_err();
        assert_eq!(err_comp, ErroInserirComprovante::Outro("valor acima do limite".to_string()));

        let hash_cand = "f".repeat(64);
        let cand_id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '11', NULL, 'Acima candidato', 'nome', 'C:/docs/2026/Contas/NOV/acima.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash_cand)
        .fetch_one(&pool)
        .await
        .unwrap();

        let err_cand =
            decidir_candidato_no_banco(&pool, cand_id, "somar", Some(VALOR_MAXIMO_CENTAVOS + 1)).await.unwrap_err();
        assert_eq!(err_cand, "valor acima do limite");
    }

    #[tokio::test]
    async fn decidir_candidato_somar_concorrente_em_arquivo_nao_falha_por_sqlite_busy() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_db = tmp.path().join("renda.db");
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(crate::db::opcoes_conexao(&caminho_db))
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();

        let hash_cand = "c".repeat(64);
        let cand_id: i64 = sqlx::query_scalar(
            "INSERT INTO renda_extra_candidatos (ano, mes, valor_centavos, descricao, motivo, caminho_documento, hash_sha256) \
             VALUES ('2026', '10', 25000, 'Freelance', 'nome', 'C:/docs/2026/Contas/OUT/f.pdf', ?) \
             RETURNING id",
        )
        .bind(&hash_cand)
        .fetch_one(&pool)
        .await
        .unwrap();

        let (r1, r2) = tokio::join!(
            decidir_candidato_no_banco(&pool, cand_id, "somar", None),
            decidir_candidato_no_banco(&pool, cand_id, "somar", None),
        );

        let oks = [&r1, &r2].iter().filter(|r| r.is_ok()).count();
        let errs: Vec<&str> = [&r1, &r2].iter().filter_map(|r| r.as_ref().err().map(String::as_str)).collect();
        assert_eq!(oks, 1, "exatamente uma decisão deve confirmar: r1={r1:?}, r2={r2:?}");
        assert_eq!(
            errs,
            vec!["candidato não está pendente"],
            "segunda chamada deve ver candidato já decidido, sem SQLITE_BUSY"
        );
    }

    #[tokio::test]
    async fn varrer_pastas_unificada_separa_receitas_e_candidatos_e_cache_hash_recalcula_ao_mudar() {
        let tmp = tempfile::tempdir().unwrap();
        let dir_rec = tmp.path().join("2026").join("Receitas").join("NOV");
        let dir_ext = tmp.path().join("2026").join("Contas").join("NOV").join("Renda Extra");
        let dir_out = tmp.path().join("2026").join("Contas").join("NOV").join("Lojas");
        std::fs::create_dir_all(&dir_rec).unwrap();
        std::fs::create_dir_all(&dir_ext).unwrap();
        std::fs::create_dir_all(&dir_out).unwrap();

        let arq_rec = dir_rec.join("pix.pdf");
        let arq_ext = dir_ext.join("bico.pdf");
        let arq_out = dir_out.join("estorno.pdf");
        std::fs::write(&arq_rec, b"1111").unwrap();
        std::fs::write(&arq_ext, b"2222").unwrap();
        std::fs::write(&arq_out, b"3333").unwrap();

        let varridas = varrer_pastas_renda(tmp.path(), &std::collections::HashSet::new());
        assert_eq!(varridas.arquivos_receitas.len(), 2);
        assert!(varridas.arquivos_receitas.iter().any(|a| a.caminho == arq_rec && a.em_receitas));
        assert!(varridas.arquivos_receitas.iter().any(|a| a.caminho == arq_ext && !a.em_receitas));
        assert_eq!(varridas.candidatos_fora.len(), 1);
        assert_eq!(varridas.candidatos_fora[0].caminho, arq_out);

        let meta1 = std::fs::metadata(&arq_rec).unwrap();
        let h1 = calcular_hash_com_cache(&arq_rec, meta1.len(), meta1.modified().ok()).await.unwrap().unwrap();
        let h1_cache = calcular_hash_com_cache(&arq_rec, meta1.len(), meta1.modified().ok()).await.unwrap().unwrap();
        assert_eq!(h1, h1_cache);

        std::fs::write(&arq_rec, b"1111-alterado").unwrap();
        let meta2 = std::fs::metadata(&arq_rec).unwrap();
        let h2 = calcular_hash_com_cache(&arq_rec, meta2.len(), meta2.modified().ok()).await.unwrap().unwrap();
        assert_ne!(h1, h2, "alteração de tamanho/mtime deve invalidar cache de SHA-256");

        let pool = pool_teste().await;
        let pre = carregar_hashes_conhecidos(&pool).await.unwrap();
        assert!(pre.is_empty());
        inserir_comprovante_no_banco(&pool, "2026", "11", 10_000, "Pix", &arq_rec.to_string_lossy(), &h2)
            .await
            .unwrap();
        let apos = carregar_hashes_conhecidos(&pool).await.unwrap();
        assert!(apos.contains(&h2));
    }
}
