//! Recorte do arquivo + linha no registro + troca da chave do cache do OCR.
//! Falha em qualquer passo antes do registro deixa o arquivo na caixa.

use super::decisao::Destino;
use super::nome::sanitizar;
use super::regras::movimento_ativo;
use super::{esta_na_caixa, validar_na_caixa_canonica, PASTA_CAIXA};
use crate::concorrencia::bloqueante_com_vaga;
use crate::scanner::chave_cache;
use crate::scanner::descoberta::{ano_valido, mes_valido};
use crate::scanner::normalizacao::sem_acento;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

#[derive(Debug, Clone)]
pub struct NovoMovimento {
    pub valor_centavos: Option<i64>,
    pub data_pagamento: Option<String>,
    pub destinatario_chave: Option<String>,
    /// Destinatário digitado na tela: vai para o cache do OCR quando ele não leu nenhum.
    pub destinatario_nome: Option<String>,
    pub motivo: String,
    pub automatico: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Movido {
    pub id: i64,
    pub destino_relativo: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Organizado {
    pub id: i64,
    pub registrado_em: String,
    pub destino: String,
    pub tipo: Option<String>,
    pub categoria: Option<String>,
    pub automatico: bool,
    pub desfeito: bool,
}

type LinhaOrganizado = (i64, String, String, Option<String>, Option<String>, i64, i64);

/// SHA-256 em hexadecimal minúsculo, lido em blocos (bloqueante).
pub fn hash_arquivo(caminho: &Path) -> std::io::Result<String> {
    let mut arquivo = std::fs::File::open(caminho)?;
    let mut hasher = Sha256::new();
    let mut bloco = vec![0u8; 64 * 1024];
    loop {
        let lidos = arquivo.read(&mut bloco)?;
        if lidos == 0 {
            break;
        }
        hasher.update(&bloco[..lidos]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

type ChaveHashCache = (PathBuf, u64, SystemTime);
const LIMITE_CACHE_HASH: usize = 512;

static CACHE_HASH: OnceLock<Mutex<HashMap<ChaveHashCache, String>>> = OnceLock::new();

fn mapa_hash() -> std::sync::MutexGuard<'static, HashMap<ChaveHashCache, String>> {
    CACHE_HASH.get_or_init(Default::default).lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn hash_arquivo_cacheado_com(
    cache: &Mutex<HashMap<ChaveHashCache, String>>,
    caminho: &Path,
    tamanho: u64,
    mtime: Option<SystemTime>,
    calcular: impl FnOnce(&Path) -> std::io::Result<String>,
) -> std::io::Result<String> {
    let Some(m) = mtime else {
        return calcular(caminho);
    };
    let chave = (caminho.to_path_buf(), tamanho, m);
    if let Some(hit) = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&chave) {
        return Ok(hit.clone());
    }
    let hash = calcular(caminho)?;
    let mut mapa = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if mapa.len() >= LIMITE_CACHE_HASH {
        mapa.clear();
    }
    mapa.insert(chave, hash.clone());
    Ok(hash)
}

/// SHA-256 com cache em memória indexado por `(PathBuf, len, mtime)`. Sem `mtime`, não cacheia.
pub fn hash_arquivo_cacheado(caminho: &Path, tamanho: u64, mtime: Option<SystemTime>) -> std::io::Result<String> {
    hash_arquivo_cacheado_com(CACHE_HASH.get_or_init(Default::default), caminho, tamanho, mtime, hash_arquivo)
}

pub(crate) fn invalidar_cache_hash(caminho: &Path) {
    mapa_hash().retain(|(p, _, _), _| p != caminho);
}

fn relativo(raiz: &Path, caminho: &Path) -> String {
    caminho.strip_prefix(raiz).unwrap_or(caminho).to_string_lossy().replace('\\', "/")
}

fn eh_pago(palavra: &str) -> bool {
    palavra.eq_ignore_ascii_case("pago") || palavra.eq_ignore_ascii_case("paga")
}

/// Contador antes do " pago" final (`Ifood 2 pago`): o scanner apaga
/// `pago 2` (`remover_sufixo_copia`) e o segundo pagamento do mês viraria
/// a mesma conta do primeiro. Sem " pago" no fim, o número vai no fim.
fn com_contador(base: &str, n: u32) -> String {
    if n == 1 {
        return base.to_string();
    }
    match base.rsplit_once(' ') {
        Some((cabeca, fim)) if eh_pago(fim) => format!("{cabeca} {n} {fim}"),
        None if eh_pago(base) => format!("{n} {base}"),
        _ => format!("{base} {n}"),
    }
}

/// Nome sem extensão, sem acento e minúsculo: é assim que o scanner deixa
/// de distinguir dois arquivos.
fn identidade(nome_sem_extensao: &str) -> String {
    sem_acento(nome_sem_extensao.trim())
}

/// Nomes (sem extensão) já usados no mês inteiro: raiz do mês e um nível de
/// subpastas, que é o que o scanner lê. O agrupamento não olha a pasta nem
/// a extensão, então nome repetido em outra subpasta viraria a mesma conta.
fn nomes_do_mes(pasta_mes: &Path) -> HashSet<String> {
    let mut pastas = vec![pasta_mes.to_path_buf()];
    if let Ok(es) = std::fs::read_dir(pasta_mes) {
        pastas.extend(es.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()));
    }
    let mut nomes = HashSet::new();
    for p in pastas {
        if let Ok(es) = std::fs::read_dir(&p) {
            nomes.extend(
                es.filter_map(Result::ok)
                    .map(|e| identidade(&e.path().file_stem().unwrap_or_default().to_string_lossy())),
            );
        }
    }
    nomes
}

/// Primeiro nome livre no mês para `base` (bloqueante: lê o disco).
pub fn nome_livre(pasta_mes: &Path, pasta_destino: &Path, base: &str, ext: &str) -> PathBuf {
    let usados = nomes_do_mes(pasta_mes);
    let mut n = 1;
    loop {
        let stem = com_contador(base, n);
        let nome = if ext.is_empty() { stem.clone() } else { format!("{stem}.{ext}") };
        if !usados.contains(&identidade(&stem)) && !pasta_destino.join(&nome).exists() {
            return pasta_destino.join(nome);
        }
        n += 1;
    }
}

/// `(pasta do mês, pasta de destino, nome base)`; `None` para quem fica na caixa.
pub fn pasta_destino(raiz: &Path, destino: &Destino) -> Option<(PathBuf, PathBuf, String)> {
    match destino {
        Destino::Gasto { ano, mes, categoria, nome_base } if ano_valido(ano) && mes_valido(mes) => {
            let pasta_mes = raiz.join(ano).join("Contas").join(mes);
            Some((pasta_mes.clone(), pasta_mes.join(sanitizar(categoria)), sanitizar(nome_base)))
        }
        Destino::NaoGasto { ano, mes, nome_base } if ano_valido(ano) && mes_valido(mes) => {
            let pasta_mes = raiz.join(ano).join("Movimentações").join(mes);
            Some((pasta_mes.clone(), pasta_mes, sanitizar(nome_base)))
        }
        _ => None,
    }
}

#[cfg(windows)]
const ERRO_OUTRA_UNIDADE: i32 = 17; // ERROR_NOT_SAME_DEVICE
#[cfg(not(windows))]
const ERRO_OUTRA_UNIDADE: i32 = 18; // EXDEV

/// `std::fs::rename` no Windows substitui o alvo; aqui o alvo existente é erro.
#[cfg(windows)]
fn renomear_sem_sobrescrever(origem: &Path, alvo: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let largo = |p: &Path| p.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (de, para) = (largo(origem), largo(alvo));
    // SAFETY: os dois buffers terminam em zero e vivem até o fim da chamada;
    // flags 0 = sem REPLACE_EXISTING e sem COPY_ALLOWED (outra unidade vira erro 17).
    let ok = unsafe { MoveFileExW(de.as_ptr(), para.as_ptr(), 0) };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn renomear_sem_sobrescrever(origem: &Path, alvo: &Path) -> std::io::Result<()> {
    if alvo.exists() {
        return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists));
    }
    std::fs::rename(origem, alvo)
}

/// Entre unidades: copia para um alvo novo, confere o hash e só então apaga a origem.
fn copiar_conferir_apagar(origem: &Path, alvo: &Path) -> Result<(), String> {
    copiar_conferir_apagar_com(origem, alvo, hash_arquivo)
}

/// `hash` injetado só para o teste provar que a conferência vem antes de apagar.
fn copiar_conferir_apagar_com(
    origem: &Path,
    alvo: &Path,
    hash: fn(&Path) -> std::io::Result<String>,
) -> Result<(), String> {
    let falhou = |e: std::io::Error| format!("não foi possível mover: {e}");
    if alvo.exists() {
        return Err(falhou(std::io::Error::from(std::io::ErrorKind::AlreadyExists)));
    }
    // A cópia nasce com extensão que nem o vigia nem o scanner leem e só ganha o nome final
    // depois de conferida: a pasta do mês nunca mostra um comprovante pela metade.
    let mut provisorio = alvo.as_os_str().to_owned();
    provisorio.push(".parcial");
    let provisorio = PathBuf::from(provisorio);
    let mut de = std::fs::File::open(origem).map_err(falhou)?;
    // `create_new`: provisório existente é erro, e daqui para baixo ele é a nossa cópia.
    let mut para = std::fs::OpenOptions::new().write(true).create_new(true).open(&provisorio).map_err(falhou)?;
    let copiou = std::io::copy(&mut de, &mut para).and_then(|_| para.sync_all());
    drop((de, para));
    if let Err(e) = copiou {
        let _ = std::fs::remove_file(&provisorio);
        return Err(falhou(e));
    }
    let iguais = matches!((hash(origem), hash(&provisorio)), (Ok(a), Ok(b)) if a == b);
    if !iguais {
        let _ = std::fs::remove_file(&provisorio);
        return Err("a cópia ficou diferente do original".into());
    }
    if let Err(e) = renomear_sem_sobrescrever(&provisorio, alvo) {
        let _ = std::fs::remove_file(&provisorio);
        return Err(falhou(e));
    }
    if let Err(e) = std::fs::remove_file(origem) {
        // Origem presa: desfaz a cópia para não ficar o mesmo comprovante em dois lugares.
        let _ = std::fs::remove_file(alvo);
        return Err(format!("não foi possível mover: {e}"));
    }
    Ok(())
}

/// Recortar, nunca copiar: `rename` na mesma unidade, nunca sobre um arquivo existente.
pub(crate) fn recortar(origem: &Path, alvo: &Path) -> Result<(), String> {
    recortar_com(origem, alvo, renomear_sem_sobrescrever)
}

/// `renomear` injetado só para o teste simular outra unidade sem ter um segundo disco.
fn recortar_com(origem: &Path, alvo: &Path, renomear: fn(&Path, &Path) -> std::io::Result<()>) -> Result<(), String> {
    match renomear(origem, alvo) {
        Ok(()) => Ok(()),
        Err(e) if e.raw_os_error() == Some(ERRO_OUTRA_UNIDADE) => copiar_conferir_apagar(origem, alvo),
        Err(e) => Err(format!("não foi possível mover: {e}")),
    }
}

/// Parte em disco do `mover` (bloqueante): devolve o alvo, o hash e o tamanho.
fn recortar_para_o_mes(
    raiz: &Path,
    origem: &Path,
    pasta_mes: &Path,
    pasta: &Path,
    base: &str,
) -> Result<(PathBuf, String, u64), String> {
    let ext = origem.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let hash = hash_arquivo(origem).map_err(|e| format!("não foi possível ler o arquivo: {e}"))?;
    std::fs::create_dir_all(pasta).map_err(|e| format!("não foi possível criar a pasta: {e}"))?;
    let raiz_canon = raiz.canonicalize().map_err(|e| e.to_string())?;
    let pasta_canon = pasta.canonicalize().map_err(|e| e.to_string())?;
    if !pasta_canon.starts_with(&raiz_canon) {
        return Err("destino fora da pasta de documentos".into());
    }
    let alvo = nome_livre(pasta_mes, pasta, base, &ext);
    recortar(origem, &alvo)?;
    invalidar_cache_hash(origem);
    let tamanho = std::fs::metadata(&alvo).map(|m| m.len()).unwrap_or(0);
    Ok((alvo, hash, tamanho))
}

/// As mesmas travas do CHECK de `caixa_movimentos`, conferidas ANTES do
/// recorte: erro de dado não pode deixar o arquivo fora da caixa sem registro.
pub(crate) fn validar(novo: &NovoMovimento) -> Result<(), String> {
    if novo.valor_centavos.is_some_and(|v| v < 0) {
        return Err("Valor inválido.".into());
    }
    if let Some(data) = &novo.data_pagamento {
        let formato_iso = data.len() == 10
            && data.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
        if !formato_iso || chrono::NaiveDate::parse_from_str(data, "%Y-%m-%d").is_err() {
            return Err("Data inválida.".into());
        }
    }
    Ok(())
}

pub async fn mover(
    pool: &SqlitePool,
    raiz: &Path,
    origem: &Path,
    destino: &Destino,
    novo: NovoMovimento,
) -> Result<Movido, String> {
    validar(&novo)?;
    if !esta_na_caixa(raiz, origem) {
        return Err("o arquivo não está na caixa de entrada".into());
    }
    let (pasta_mes, pasta, base) = pasta_destino(raiz, destino).ok_or("destino sem pasta")?;
    let (raiz_b, origem_b) = (raiz.to_path_buf(), origem.to_path_buf());
    let (alvo, hash, tamanho) =
        bloqueante_com_vaga(move || recortar_para_o_mes(&raiz_b, &origem_b, &pasta_mes, &pasta, &base)).await??;

    let (tipo, categoria) = match destino {
        Destino::Gasto { categoria, .. } => (Some("gasto"), Some(categoria.clone())),
        Destino::NaoGasto { .. } => (Some("nao_gasto"), None),
        _ => (None, None),
    };
    let destino_rel = relativo(raiz, &alvo);
    let chave_alvo = chave_cache(raiz, &alvo);
    // Queda daqui para baixo: o arquivo já está no lugar certo; fica sem
    // Desfazer (troca aceita na spec §9).
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, valor_centavos, data_pagamento, \
         destinatario_chave, tipo, categoria, motivo, automatico) VALUES ('mover', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         RETURNING id",
    )
    .bind(relativo(raiz, origem))
    .bind(&destino_rel)
    .bind(&hash)
    .bind(novo.valor_centavos)
    .bind(&novo.data_pagamento)
    .bind(&novo.destinatario_chave)
    .bind(tipo)
    .bind(&categoria)
    .bind(&novo.motivo)
    .bind(i64::from(novo.automatico))
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    // O nome é novo no disco: linha velha nessa chave é fantasma e travaria a troca.
    sqlx::query("DELETE FROM valores_extraidos WHERE chave_relativa = ?")
        .bind(&chave_alvo)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    // O valor e a data confirmados (talvez editados na tela) são os que somam;
    // confirmado à mão, o valor deixa de ser "lido por OCR".
    sqlx::query(
        "UPDATE valores_extraidos SET chave_relativa = ?, arquivo = ?, \
           valor_centavos = COALESCE(?, valor_centavos), data_pagamento = COALESCE(?, data_pagamento), \
           confianca = CASE WHEN ? = 1 THEN 'alta' ELSE confianca END, \
           atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
         WHERE chave_relativa = ?",
    )
    .bind(&chave_alvo)
    .bind(alvo.file_name().map(|n| n.to_string_lossy().into_owned()))
    .bind(novo.valor_centavos)
    .bind(&novo.data_pagamento)
    .bind(i64::from(!novo.automatico))
    .bind(chave_cache(raiz, origem))
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if !novo.automatico {
        // Confirmado à mão vale mesmo sem linha (OCR caiu, timeout) ou com
        // leitura velha/vazia: grava no schema atual e no tamanho do arquivo,
        // senão a próxima varredura lê de novo e troca o valor do usuário.
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, tamanho_bytes, \
               schema_extrator, arquivo, data_pagamento, destinatario) VALUES (?, ?, 'alta', NULL, ?, ?, ?, ?, ?) \
             ON CONFLICT(chave_relativa) DO UPDATE SET \
               valor_centavos = COALESCE(excluded.valor_centavos, valor_centavos), confianca = 'alta', motivo = NULL, \
               tamanho_bytes = excluded.tamanho_bytes, schema_extrator = excluded.schema_extrator, \
               arquivo = excluded.arquivo, data_pagamento = COALESCE(excluded.data_pagamento, data_pagamento), \
               destinatario = COALESCE(excluded.destinatario, destinatario), \
               atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        )
        .bind(&chave_alvo)
        .bind(novo.valor_centavos)
        .bind(i64::try_from(tamanho).unwrap_or(i64::MAX))
        .bind(super::SCHEMA_EXTRATOR)
        .bind(alvo.file_name().map(|n| n.to_string_lossy().into_owned()))
        .bind(&novo.data_pagamento)
        .bind(&novo.destinatario_nome)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(Movido { id, destino_relativo: destino_rel })
}

/// Parte em disco do `desfazer` (bloqueante): devolve o caminho na caixa.
fn devolver_a_caixa(raiz: &Path, atual: &Path, nome_original: &str, hash: &str) -> Result<PathBuf, String> {
    if !atual.is_file() {
        return Err("o arquivo não está mais onde foi colocado".into());
    }
    if hash_arquivo(atual).map_err(|e| e.to_string())? != hash {
        return Err("o arquivo mudou depois de organizado; mova à mão".into());
    }
    let caixa = raiz.join(PASTA_CAIXA);
    std::fs::create_dir_all(&caixa).map_err(|e| format!("não foi possível criar a pasta: {e}"))?;
    let p = Path::new(nome_original);
    let base = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let volta = nome_livre(&caixa, &caixa, &base, &ext);
    recortar(atual, &volta)?;
    invalidar_cache_hash(atual);
    Ok(volta)
}

/// Devolve à caixa o arquivo de um `mover` ativo e registra o `desfazer`.
/// Na caixa ele fica pendente ("Desfeito, escolha de novo"): a decisão
/// lê o `desfazer` deste hash no registro.
pub async fn desfazer(pool: &SqlitePool, raiz: &Path, id: i64) -> Result<String, String> {
    let linha: Option<(String, String, String)> = sqlx::query_as(concat!(
        "SELECT origem, destino, hash_sha256 FROM caixa_movimentos WHERE id = ? AND ",
        movimento_ativo!()
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let (origem_rel, destino_rel, hash) = linha.ok_or("esse movimento já foi desfeito ou não existe")?;
    let atual = raiz.join(&destino_rel);
    let nome_original =
        Path::new(&origem_rel).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let (raiz_b, atual_b, hash_b) = (raiz.to_path_buf(), atual.clone(), hash.clone());
    let volta = bloqueante_com_vaga(move || devolver_a_caixa(&raiz_b, &atual_b, &nome_original, &hash_b)).await??;

    match registrar_desfazer(pool, raiz, id, &destino_rel, &hash, &volta, &atual).await {
        Ok(()) => Ok(relativo(raiz, &volta)),
        Err(erro) => {
            // Sem o registro, o `mover` segue ativo: o arquivo volta ao mês, senão a
            // caixa o trataria como duplicado de si mesmo.
            let (volta_b, atual_b) = (volta.clone(), atual.clone());
            if let Ok(Err(e)) = bloqueante_com_vaga(move || recortar(&volta_b, &atual_b)).await {
                tracing::warn!("caixa: desfazer falhou e o arquivo não voltou ao mês: {e}");
            }
            Err(erro)
        }
    }
}

/// Parte do `desfazer` no banco: uma transação só.
async fn registrar_desfazer(
    pool: &SqlitePool,
    raiz: &Path,
    id: i64,
    destino_rel: &str,
    hash: &str,
    volta: &Path,
    atual: &Path,
) -> Result<(), String> {
    let chave_volta = chave_cache(raiz, volta);
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO caixa_movimentos (operacao, movimento_desfeito_id, origem, destino, hash_sha256, motivo, automatico) \
         VALUES ('desfazer', ?, ?, ?, ?, 'desfeito pelo usuário', 0)",
    )
    .bind(id)
    .bind(destino_rel)
    .bind(relativo(raiz, volta))
    .bind(hash)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM valores_extraidos WHERE chave_relativa = ?")
        .bind(&chave_volta)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    // `atualizado_em` muda junto: a varredura em curso não devolve a chave velha (extracao::gravar).
    sqlx::query(
        "UPDATE valores_extraidos SET chave_relativa = ?, arquivo = ?, \
         atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE chave_relativa = ?",
    )
    .bind(&chave_volta)
    .bind(volta.file_name().map(|n| n.to_string_lossy().into_owned()))
    .bind(chave_cache(raiz, atual))
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

fn para_a_lixeira_do_windows(caminho: &Path) -> Result<(), String> {
    trash::delete(caminho).map_err(|e| format!("não foi possível mandar para a Lixeira: {e}"))
}

/// Duplicado vai para a Lixeira do Windows (nunca apaga de vez) e fica no registro.
pub async fn mandar_para_lixeira(pool: &SqlitePool, raiz: &Path, origem: &Path, motivo: &str) -> Result<(), String> {
    mandar_para_lixeira_com(pool, raiz, origem, motivo, para_a_lixeira_do_windows).await
}

/// `descartar` tira o arquivo da caixa (no app, a Lixeira do Windows).
async fn mandar_para_lixeira_com(
    pool: &SqlitePool,
    raiz: &Path,
    origem: &Path,
    motivo: &str,
    descartar: fn(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let (raiz_b, origem_b) = (raiz.to_path_buf(), origem.to_path_buf());
    let hash = bloqueante_com_vaga(move || -> Result<String, String> {
        let origem_canon = validar_na_caixa_canonica(&raiz_b, &origem_b)?;
        let hash = hash_arquivo(&origem_canon).map_err(|e| format!("não foi possível ler o arquivo: {e}"))?;
        descartar(&origem_canon)?;
        invalidar_cache_hash(&origem_canon);
        invalidar_cache_hash(&origem_b);
        Ok(hash)
    })
    .await??;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, motivo, automatico) \
         VALUES ('lixeira', ?, 'Lixeira do Windows', ?, ?, 0)",
    )
    .bind(relativo(raiz, origem))
    .bind(&hash)
    .bind(motivo)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    // O próximo arquivo com esse nome na caixa é outro comprovante: lê do zero.
    sqlx::query("DELETE FROM valores_extraidos WHERE chave_relativa = ?")
        .bind(chave_cache(raiz, origem))
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())
}

/// Últimos `mover` (mais novo primeiro), marcando os já desfeitos; a hora
/// do registro (UTC no banco) já vem na hora local.
pub async fn organizados(pool: &SqlitePool, limite: i64) -> Result<Vec<Organizado>, String> {
    let linhas: Vec<LinhaOrganizado> = sqlx::query_as(
        "SELECT m.id, m.registrado_em, m.destino, m.tipo, m.categoria, m.automatico, \
           EXISTS (SELECT 1 FROM caixa_movimentos d WHERE d.operacao = 'desfazer' AND d.movimento_desfeito_id = m.id) \
         FROM caixa_movimentos m WHERE m.operacao = 'mover' ORDER BY m.id DESC LIMIT ?",
    )
    .bind(limite)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(linhas
        .into_iter()
        .map(|(id, registrado_em, destino, tipo, categoria, automatico, desfeito)| Organizado {
            id,
            registrado_em: super::hora_local(&registrado_em),
            destino,
            tipo,
            categoria,
            automatico: automatico == 1,
            desfeito: desfeito == 1,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::caixa_entrada::decisao::Destino;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> SqlitePool {
        let p = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&p).await.unwrap();
        p
    }

    fn na_caixa(raiz: &Path, nome: &str, conteudo: &[u8]) -> PathBuf {
        let caixa = raiz.join(PASTA_CAIXA);
        std::fs::create_dir_all(&caixa).unwrap();
        let p = caixa.join(nome);
        std::fs::write(&p, conteudo).unwrap();
        p
    }

    fn gasto() -> Destino {
        Destino::Gasto {
            ano: "2026".into(),
            mes: "OUT".into(),
            categoria: "Alimentação".into(),
            nome_base: "iFood pago".into(),
        }
    }

    fn novo() -> NovoMovimento {
        NovoMovimento {
            valor_centavos: Some(9691),
            data_pagamento: Some("2026-10-10".into()),
            destinatario_chave: Some("ifood".into()),
            destinatario_nome: None,
            motivo: "regra iFood → Alimentação".into(),
            automatico: true,
        }
    }

    async fn cache(p: &SqlitePool, chave: &str, arquivo: &str) {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo) \
             VALUES (?, 9691, 'baixa', 3, 9, ?)",
        )
        .bind(chave)
        .bind(arquivo)
        .execute(p)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn mover_recorta_mantem_hash_e_registra() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-1.jpg", b"abc");
        let hash = hash_arquivo(&origem).unwrap();
        let m = mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        assert!(!origem.exists(), "recortar, nunca copiar");
        let destino = tmp.path().join("2026").join("Contas").join("OUT").join("Alimentação").join("iFood pago.jpg");
        assert_eq!(hash_arquivo(&destino).unwrap(), hash);
        assert_eq!(m.destino_relativo, "2026/Contas/OUT/Alimentação/iFood pago.jpg");
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM caixa_movimentos WHERE operacao = 'mover'")
            .fetch_one(&p)
            .await
            .unwrap();
        assert_eq!(n, 1);
    }

    #[tokio::test]
    async fn desfazer_que_falha_no_banco_devolve_o_arquivo_ao_mes() {
        // Sem isto o arquivo voltava à caixa com o `mover` ainda ativo e virava "Duplicado" de si mesmo.
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-1.jpg", b"abc");
        let m = mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        sqlx::query(
            "CREATE TRIGGER recusa_desfazer BEFORE INSERT ON caixa_movimentos WHEN NEW.operacao = 'desfazer' \
             BEGIN SELECT RAISE(ABORT, 'banco recusou'); END",
        )
        .execute(&p)
        .await
        .unwrap();
        assert!(desfazer(&p, tmp.path(), m.id).await.is_err());
        assert!(tmp.path().join(&m.destino_relativo).is_file(), "o arquivo continua onde o movimento ativo diz");
        assert!(!origem.exists(), "nada volta à caixa sem o registro do desfazer");
        sqlx::query("DROP TRIGGER recusa_desfazer").execute(&p).await.unwrap();
        assert!(desfazer(&p, tmp.path(), m.id).await.is_ok(), "tentar de novo funciona");
    }

    #[test]
    fn hash_e_o_sha256_do_conteudo() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a.bin");
        std::fs::write(&a, b"abc").unwrap();
        assert_eq!(hash_arquivo(&a).unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[tokio::test]
    async fn nao_gasto_vai_para_movimentacoes() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-2.jpg", b"exa");
        let d = Destino::NaoGasto { ano: "2026".into(), mes: "OUT".into(), nome_base: "EXA pago".into() };
        mover(&p, tmp.path(), &origem, &d, novo()).await.unwrap();
        assert!(tmp.path().join("2026").join("Movimentações").join("OUT").join("EXA pago.jpg").is_file());
    }

    #[tokio::test]
    async fn nunca_sobrescreve() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let pasta = tmp.path().join("2026").join("Contas").join("OUT").join("Alimentação");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("iFood pago.jpg"), b"antigo").unwrap();
        let origem = na_caixa(tmp.path(), "IMG-3.jpg", b"novo");
        mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        assert_eq!(std::fs::read(pasta.join("iFood pago.jpg")).unwrap(), b"antigo");
        assert_eq!(std::fs::read(pasta.join("iFood 2 pago.jpg")).unwrap(), b"novo");
    }

    #[test]
    fn recortar_recusa_alvo_existente() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("a.jpg"), tmp.path().join("b.jpg"));
        std::fs::write(&a, b"novo").unwrap();
        std::fs::write(&b, b"antigo").unwrap();
        assert!(recortar(&a, &b).is_err());
        assert_eq!(std::fs::read(&b).unwrap(), b"antigo");
        assert!(a.is_file());
    }

    /// O `rename` que o Windows devolve quando caixa e destino estão em discos diferentes.
    fn outra_unidade(_: &Path, _: &Path) -> std::io::Result<()> {
        Err(std::io::Error::from_raw_os_error(ERRO_OUTRA_UNIDADE))
    }

    fn par(tmp: &Path) -> (PathBuf, PathBuf) {
        let (origem, alvo) = (tmp.join("caixa.jpg"), tmp.join("destino").join("Ifood pago.jpg"));
        std::fs::write(&origem, b"comprovante").unwrap();
        std::fs::create_dir_all(alvo.parent().unwrap()).unwrap();
        (origem, alvo)
    }

    #[test]
    fn outra_unidade_copia_confere_e_so_entao_apaga() {
        let tmp = tempfile::tempdir().unwrap();
        let (origem, alvo) = par(tmp.path());
        let hash = hash_arquivo(&origem).unwrap();
        recortar_com(&origem, &alvo, outra_unidade).unwrap();
        assert!(!origem.exists(), "recortar, nunca copiar");
        assert_eq!(hash_arquivo(&alvo).unwrap(), hash);
    }

    #[test]
    fn outra_unidade_nunca_sobrescreve() {
        let tmp = tempfile::tempdir().unwrap();
        let (origem, alvo) = par(tmp.path());
        std::fs::write(&alvo, b"antigo").unwrap();
        assert!(recortar_com(&origem, &alvo, outra_unidade).is_err());
        assert_eq!(std::fs::read(&alvo).unwrap(), b"antigo");
        assert_eq!(std::fs::read(&origem).unwrap(), b"comprovante");
    }

    #[test]
    fn outra_unidade_com_copia_diferente_deixa_o_original() {
        let tmp = tempfile::tempdir().unwrap();
        let (origem, alvo) = par(tmp.path());
        // A cópia "sai" diferente: o hash da origem e o do alvo não batem.
        fn hash_que_diverge(p: &Path) -> std::io::Result<String> {
            Ok(p.to_string_lossy().into_owned())
        }
        let erro = copiar_conferir_apagar_com(&origem, &alvo, hash_que_diverge).unwrap_err();
        assert_eq!(erro, "a cópia ficou diferente do original");
        assert_eq!(std::fs::read(&origem).unwrap(), b"comprovante", "o original fica na caixa");
        assert!(!alvo.exists(), "a cópia ruim sai");
    }

    #[test]
    fn outra_unidade_so_mostra_o_nome_final_com_a_copia_inteira_e_conferida() {
        use std::sync::atomic::{AtomicBool, Ordering};
        static NOME_FINAL_VISIVEL: AtomicBool = AtomicBool::new(false);
        // A cópia em andamento fica numa pasta do mês que o vigia observa: ali não pode
        // aparecer "Ifood pago.jpg" pela metade.
        fn hash_que_espia(p: &Path) -> std::io::Result<String> {
            if p.file_name().is_some_and(|n| n != "caixa.jpg") && p.with_file_name("Ifood pago.jpg").exists() {
                NOME_FINAL_VISIVEL.store(true, Ordering::SeqCst);
            }
            Ok("igual".into())
        }
        let tmp = tempfile::tempdir().unwrap();
        let (origem, alvo) = par(tmp.path());
        copiar_conferir_apagar_com(&origem, &alvo, hash_que_espia).unwrap();
        assert!(!NOME_FINAL_VISIVEL.load(Ordering::SeqCst), "o nome final só aparece depois da conferência");
        assert_eq!(std::fs::read(&alvo).unwrap(), b"comprovante");
        assert!(!origem.exists());
        let sobras: Vec<_> = std::fs::read_dir(alvo.parent().unwrap()).unwrap().filter_map(Result::ok).collect();
        assert_eq!(sobras.len(), 1, "nenhum arquivo provisório fica para trás");
    }

    #[test]
    fn outra_unidade_sem_pasta_de_destino_deixa_o_original() {
        let tmp = tempfile::tempdir().unwrap();
        let (origem, _) = par(tmp.path());
        let alvo = tmp.path().join("nao-existe").join("x.jpg");
        assert!(recortar_com(&origem, &alvo, outra_unidade).is_err());
        assert_eq!(std::fs::read(&origem).unwrap(), b"comprovante");
    }

    #[cfg(windows)]
    #[test]
    fn outra_unidade_com_original_preso_desfaz_a_copia() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let (origem, alvo) = par(tmp.path());
        // Aberto sem FILE_SHARE_DELETE (só leitura compartilhada): dá para copiar, não para apagar.
        const FILE_SHARE_READ: u32 = 1;
        let _preso = std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(&origem).unwrap();
        assert!(recortar_com(&origem, &alvo, outra_unidade).is_err());
        assert!(origem.is_file(), "o original fica na caixa");
        assert!(!alvo.exists(), "nada de comprovante em dois lugares");
    }

    #[test]
    fn nome_livre_considera_subpastas_do_mes() {
        let tmp = tempfile::tempdir().unwrap();
        let mes = tmp.path().join("OUT");
        std::fs::create_dir_all(mes.join("Casa")).unwrap();
        std::fs::create_dir_all(mes.join("Alimentação")).unwrap();
        std::fs::write(mes.join("Casa").join("Mercado pago.jpg"), b"x").unwrap();
        let livre = nome_livre(&mes, &mes.join("Alimentação"), "Mercado pago", "jpg");
        assert_eq!(livre.file_name().unwrap(), "Mercado 2 pago.jpg");
        // Outra extensão, outra caixa alta ou sem acento: o scanner junta igual.
        std::fs::write(mes.join("mercado 2 pago.pdf"), b"x").unwrap();
        std::fs::write(mes.join("Alimentação").join("Mercado 3 PAGO.png"), b"x").unwrap();
        let livre = nome_livre(&mes, &mes.join("Alimentação"), "Mercado pago", "jpg");
        assert_eq!(livre.file_name().unwrap(), "Mercado 4 pago.jpg");
    }

    #[test]
    fn contador_vai_antes_do_pago_final() {
        assert_eq!(com_contador("Ifood pago", 1), "Ifood pago");
        assert_eq!(com_contador("Ifood pago", 2), "Ifood 2 pago");
        assert_eq!(com_contador("Pizza paga", 3), "Pizza 3 paga");
        assert_eq!(com_contador("Pago", 2), "2 Pago");
        assert_eq!(com_contador("Pago a mais", 2), "Pago a mais 2");
        assert_eq!(com_contador("IMG-5", 2), "IMG-5 2");
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("Sem sufixo.jpg"), b"x").unwrap();
        assert_eq!(nome_livre(tmp.path(), tmp.path(), "Sem sufixo", "jpg").file_name().unwrap(), "Sem sufixo 2.jpg");
    }

    #[tokio::test]
    async fn dois_pagamentos_ao_mesmo_destinatario_no_mes_viram_duas_contas() {
        use crate::scanner::analise_arquivo::analisar_arquivo_com_tamanho;
        use crate::scanner::consolidacao::agrupar;
        use crate::scanner::dicionario::Dicionario;
        use crate::scanner::normalizacao::remover_sufixo_copia;

        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let d = Destino::Gasto {
            ano: "2026".into(),
            mes: "OUT".into(),
            categoria: "Alimentação".into(),
            nome_base: "Padaria Fictícia pago".into(),
        };
        let a = mover(&p, tmp.path(), &na_caixa(tmp.path(), "IMG-7.jpg", b"um"), &d, novo()).await.unwrap();
        let b = mover(&p, tmp.path(), &na_caixa(tmp.path(), "IMG-8.jpg", b"dois"), &d, novo()).await.unwrap();
        assert_eq!(a.destino_relativo, "2026/Contas/OUT/Alimentação/Padaria Fictícia pago.jpg");
        assert_eq!(b.destino_relativo, "2026/Contas/OUT/Alimentação/Padaria Fictícia 2 pago.jpg");

        let caminhos: Vec<PathBuf> = [&a, &b].iter().map(|m| tmp.path().join(&m.destino_relativo)).collect();
        let stems: Vec<String> =
            caminhos.iter().map(|c| remover_sufixo_copia(&c.file_stem().unwrap().to_string_lossy())).collect();
        assert_ne!(stems[0], stems[1], "a normalização do scanner não pode juntar os dois nomes");
        let dic = Dicionario::exemplo();
        let arquivos = caminhos.iter().map(|c| analisar_arquivo_com_tamanho(c, 2, "2026", "OUT", &dic)).collect();
        assert_eq!(agrupar(arquivos, "2026-10-11").len(), 2, "dois pagamentos, duas contas");
    }

    #[tokio::test]
    async fn cache_do_ocr_muda_de_chave_junto() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-4.jpg", b"abc");
        cache(&p, "caixa de entrada/img-4.jpg", "IMG-4.jpg").await;
        mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        let linhas: Vec<(String, String, String)> =
            sqlx::query_as("SELECT chave_relativa, arquivo, confianca FROM valores_extraidos")
                .fetch_all(&p)
                .await
                .unwrap();
        assert_eq!(
            linhas,
            vec![("2026/contas/out/alimentação/ifood pago.jpg".into(), "iFood pago.jpg".into(), "baixa".into())],
            "triagem automática não muda a confiança"
        );
    }

    #[tokio::test]
    async fn recortar_e_desfazer_marcam_a_leitura_como_mudada() {
        // Uma varredura que começou antes não pode devolver a linha à chave velha.
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-14.jpg", b"abc");
        cache(&p, "caixa de entrada/img-14.jpg", "IMG-14.jpg").await;
        let velho = "2000-01-01T00:00:00.000Z";
        let envelhecer = || sqlx::query("UPDATE valores_extraidos SET atualizado_em = ?").bind(velho).execute(&p);
        let quando = || sqlx::query_scalar::<_, String>("SELECT atualizado_em FROM valores_extraidos").fetch_one(&p);
        envelhecer().await.unwrap();
        let m = mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        assert!(quando().await.unwrap().as_str() > velho, "recorte");
        envelhecer().await.unwrap();
        desfazer(&p, tmp.path(), m.id).await.unwrap();
        assert!(quando().await.unwrap().as_str() > velho, "desfazer");
    }

    #[tokio::test]
    async fn cache_fantasma_no_nome_novo_nao_trava_o_registro() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-9.jpg", b"abc");
        cache(&p, "caixa de entrada/img-9.jpg", "IMG-9.jpg").await;
        cache(&p, "2026/contas/out/alimentação/ifood pago.jpg", "iFood pago.jpg").await;
        mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        let chaves: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&p).await.unwrap();
        assert_eq!(chaves, vec!["2026/contas/out/alimentação/ifood pago.jpg".to_string()]);
    }

    #[tokio::test]
    async fn mover_confirmado_a_mao_vira_confianca_alta() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-10.jpg", b"abc");
        cache(&p, "caixa de entrada/img-10.jpg", "IMG-10.jpg").await;
        let manual = NovoMovimento { valor_centavos: Some(1234), automatico: false, ..novo() };
        mover(&p, tmp.path(), &origem, &gasto(), manual).await.unwrap();
        let (valor, confianca, data): (i64, String, String) =
            sqlx::query_as("SELECT valor_centavos, confianca, data_pagamento FROM valores_extraidos")
                .fetch_one(&p)
                .await
                .unwrap();
        assert_eq!((valor, confianca.as_str(), data.as_str()), (1234, "alta", "2026-10-10"));
        let automatico: i64 =
            sqlx::query_scalar("SELECT automatico FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        assert_eq!(automatico, 0);
    }

    #[tokio::test]
    async fn desfazer_devolve_a_caixa_e_registra() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-5.jpg", b"abc");
        cache(&p, "caixa de entrada/img-5.jpg", "IMG-5.jpg").await;
        let m = mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        assert_eq!(desfazer(&p, tmp.path(), m.id).await.unwrap(), "Caixa de entrada/IMG-5.jpg");
        assert!(origem.is_file());
        let ops: Vec<String> =
            sqlx::query_scalar("SELECT operacao FROM caixa_movimentos ORDER BY id").fetch_all(&p).await.unwrap();
        assert_eq!(ops, vec!["mover", "desfazer"]);
        let chave: String =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_one(&p).await.unwrap();
        assert_eq!(chave, "caixa de entrada/img-5.jpg", "o cache volta junto");
        assert!(desfazer(&p, tmp.path(), m.id).await.is_err(), "não desfaz duas vezes");
        let lista = organizados(&p, 30).await.unwrap();
        assert_eq!(lista.len(), 1);
        assert!(lista[0].desfeito);
        assert!(crate::caixa_entrada::regras::por_hash(&p, &hash_arquivo(&origem).unwrap()).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn desfazer_nao_sobrescreve_quem_chegou_na_caixa() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-11.jpg", b"abc");
        let m = mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        std::fs::write(&origem, b"outro").unwrap();
        assert_eq!(desfazer(&p, tmp.path(), m.id).await.unwrap(), "Caixa de entrada/IMG-11 2.jpg");
        assert_eq!(std::fs::read(&origem).unwrap(), b"outro");
    }

    #[tokio::test]
    async fn desfazer_recusa_arquivo_alterado_no_destino() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-12.jpg", b"abc");
        let m = mover(&p, tmp.path(), &origem, &gasto(), novo()).await.unwrap();
        let destino = tmp.path().join(&m.destino_relativo);
        std::fs::write(&destino, b"editado").unwrap();
        assert!(desfazer(&p, tmp.path(), m.id).await.is_err());
        assert!(destino.is_file() && !origem.exists());
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        assert_eq!(n, 1);
    }

    #[tokio::test]
    async fn falha_ao_mover_deixa_na_caixa_e_sem_registro() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-6.jpg", b"abc");
        // Um ARQUIVO no lugar da pasta "2026" faz o create_dir_all falhar.
        std::fs::write(tmp.path().join("2026"), b"bloqueio").unwrap();
        assert!(mover(&p, tmp.path(), &origem, &gasto(), novo()).await.is_err());
        assert!(origem.is_file());
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        assert_eq!(n, 0);
    }

    #[tokio::test]
    async fn dado_invalido_deixa_na_caixa_e_sem_registro() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "IMG-13.jpg", b"abc");
        let ruins = [
            NovoMovimento { valor_centavos: Some(-1), ..novo() },
            NovoMovimento { data_pagamento: Some("10/10/2026".into()), ..novo() },
            NovoMovimento { data_pagamento: Some("2026-10-1".into()), ..novo() },
            NovoMovimento { data_pagamento: Some("2026-13-40".into()), ..novo() },
        ];
        for ruim in ruins {
            let descricao = format!("{ruim:?}");
            assert!(mover(&p, tmp.path(), &origem, &gasto(), ruim).await.is_err(), "{descricao}");
            assert!(origem.is_file(), "{descricao}");
        }
        assert!(!tmp.path().join("2026").exists(), "nem a pasta do mês foi criada");
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM caixa_movimentos").fetch_one(&p).await.unwrap();
        assert_eq!(n, 0);
        let vazio = NovoMovimento { valor_centavos: None, data_pagamento: None, ..novo() };
        mover(&p, tmp.path(), &origem, &gasto(), vazio).await.unwrap();
    }

    /// Apaga de vez: só nos testes, para não encher a Lixeira de quem roda a suíte.
    fn apagar_no_teste(caminho: &Path) -> Result<(), String> {
        std::fs::remove_file(caminho).map_err(|e| e.to_string())
    }

    #[tokio::test]
    async fn lixeira_leva_junto_a_leitura_do_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "Mercado.jpg", b"abc");
        cache(&p, "caixa de entrada/mercado.jpg", "Mercado.jpg").await;
        cache(&p, "2026/contas/out/outro.jpg", "outro.jpg").await;
        mandar_para_lixeira_com(&p, tmp.path(), &origem, "duplicado", apagar_no_teste).await.unwrap();
        assert!(!origem.exists());
        let chaves: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&p).await.unwrap();
        assert_eq!(chaves, vec!["2026/contas/out/outro.jpg".to_string()], "o próximo Mercado.jpg lê do zero");
        let ops: Vec<String> = sqlx::query_scalar("SELECT operacao FROM caixa_movimentos").fetch_all(&p).await.unwrap();
        assert_eq!(ops, vec!["lixeira"]);
    }

    #[tokio::test]
    async fn origem_fora_da_caixa_e_recusada() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let fora = tmp.path().join("solto.jpg");
        std::fs::write(&fora, b"x").unwrap();
        assert!(mover(&p, tmp.path(), &fora, &gasto(), novo()).await.is_err());
        assert!(mandar_para_lixeira(&p, tmp.path(), &fora, "duplicado").await.is_err());
        assert!(fora.is_file());
    }

    #[test]
    fn destino_com_mes_ou_ano_invalido_nao_tem_pasta() {
        let raiz = Path::new("C:/Docs");
        let ruim =
            Destino::Gasto { ano: "..".into(), mes: "OUT".into(), categoria: "Casa".into(), nome_base: "x".into() };
        assert!(pasta_destino(raiz, &ruim).is_none());
        let ruim = Destino::NaoGasto { ano: "2026".into(), mes: "../x".into(), nome_base: "x".into() };
        assert!(pasta_destino(raiz, &ruim).is_none());
        assert!(pasta_destino(raiz, &Destino::Revisar { motivo: "m".into(), descartavel: false }).is_none());
        let (_, pasta, base) = pasta_destino(
            raiz,
            &Destino::Gasto {
                ano: "2026".into(),
                mes: "OUT".into(),
                categoria: r"..\..\x".into(),
                nome_base: "a/b".into(),
            },
        )
        .unwrap();
        assert_eq!(pasta, raiz.join("2026").join("Contas").join("OUT").join("x"));
        assert_eq!(base, "ab");
    }

    #[test]
    fn movido_no_contrato_em_camel_case() {
        crate::contrato_teste::assert_contrato(
            &Movido { id: 1, destino_relativo: "a".into() },
            &["id", "destinoRelativo"],
        );
    }

    #[test]
    fn hash_arquivo_cacheado_reutiliza_por_caminho_tamanho_e_mtime() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let cache = Mutex::new(HashMap::new());
        let chamadas = AtomicUsize::new(0);
        let calcular = |_: &Path| {
            let n = chamadas.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(format!("hash-{n}"))
        };
        let p = Path::new("C:/docs/Caixa de entrada/a.jpg");
        let t1 = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(100);
        let t2 = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(200);

        assert_eq!(hash_arquivo_cacheado_com(&cache, p, 10, Some(t1), calcular).unwrap(), "hash-1");
        assert_eq!(hash_arquivo_cacheado_com(&cache, p, 10, Some(t1), calcular).unwrap(), "hash-1");
        assert_eq!(chamadas.load(Ordering::SeqCst), 1, "mesmo (caminho, len, mtime) reaproveita cache");

        assert_eq!(hash_arquivo_cacheado_com(&cache, p, 11, Some(t1), calcular).unwrap(), "hash-2");
        assert_eq!(hash_arquivo_cacheado_com(&cache, p, 10, Some(t2), calcular).unwrap(), "hash-3");
        assert_eq!(hash_arquivo_cacheado_com(&cache, p, 10, None, calcular).unwrap(), "hash-4");
        assert_eq!(chamadas.load(Ordering::SeqCst), 4, "len/mtime diferente ou mtime ausente recalcula");
    }

    #[tokio::test]
    async fn mandar_para_lixeira_recusa_diretorio_na_caixa_pela_validacao_canonica() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = tmp.path().join(PASTA_CAIXA).join("pasta.jpg");
        std::fs::create_dir_all(&dir).unwrap();
        let err = mandar_para_lixeira_com(&p, tmp.path(), &dir, "duplicado", apagar_no_teste).await.unwrap_err();
        assert_eq!(err, "o arquivo não está na caixa de entrada");
        assert!(dir.is_dir());
    }

    #[tokio::test]
    async fn mandar_para_lixeira_descarta_e_invalida_caminho_canonico() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let origem = na_caixa(tmp.path(), "canon.jpg", b"abc");
        let meta = std::fs::metadata(&origem).unwrap();
        let origem_canon = origem.canonicalize().unwrap();
        let _ = hash_arquivo_cacheado(&origem_canon, meta.len(), meta.modified().ok()).unwrap();
        let _ = hash_arquivo_cacheado(&origem, meta.len(), meta.modified().ok()).unwrap();

        static RECEBEU_CANONICO: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        fn descartar_e_conferir(caminho: &Path) -> Result<(), String> {
            let bate = caminho.canonicalize().ok().as_deref() == Some(caminho);
            RECEBEU_CANONICO.store(bate, std::sync::atomic::Ordering::SeqCst);
            std::fs::remove_file(caminho).map_err(|e| e.to_string())
        }

        mandar_para_lixeira_com(&p, tmp.path(), &origem, "duplicado", descartar_e_conferir).await.unwrap();
        assert!(RECEBEU_CANONICO.load(std::sync::atomic::Ordering::SeqCst), "descartar deve receber caminho canônico");
        let mapa = mapa_hash();
        assert!(!mapa.keys().any(|(path, _, _)| path == &origem_canon || path == &origem));
    }
}
