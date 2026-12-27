//! backup — cópia datada e íntegra do banco SQLite para uma pasta escolhida
//! pelo usuário (ou para `~/.planejador/backups` quando nenhuma foi escolhida).
//!
//! ## Por que `VACUUM INTO` em vez de `std::fs::copy`
//!
//! O pool tem 5 conexões; uma delas pode estar no meio de um commit enquanto
//! a outra faz a cópia. Com `fs::copy` a cópia sairia "rasgada" — páginas de
//! instantes diferentes. `VACUUM INTO` lê o banco dentro de uma **única
//! transação de leitura**: o arquivo gerado é sempre consistente e compactado,
//! independente de atividade concorrente. Em WAL ( ) nem bloqueia
//! leitores nem escritores.
//!
//! O `PRAGMA wal_checkpoint(TRUNCATE)` anterior era um no-op (o banco ainda
//! era rollback journal) e foi removido.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures_util::stream::StreamExt;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

use crate::caminhos::{escolher_pasta, gravar_config, ler_config, remover_config};
use crate::db::Db;
use crate::protecao::banco_cifrado::{estado_do_arquivo, ChaveBanco, CofreBanco, CofreDoWindows, EstadoDoArquivo};

pub(crate) mod restauracao;
pub(crate) mod retencao;

const CHAVE_DESTINO: &str = "destino_versoes";
const CHAVE_ULTIMO: &str = "ultimo_backup";
pub(crate) const CHAVE_BACKUP_ERRO: &str = "backup_erro";
pub(crate) const CHAVE_BACKUP_EXTRA_ERRO: &str = "backup_extra_erro";

// ── Tipos públicos ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TipoBackup {
    Diario,
    PreMigracao,
    PreRestauracao,
}

impl std::fmt::Display for TipoBackup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Diario => write!(f, "diario"),
            Self::PreMigracao => write!(f, "pre-migracao"),
            Self::PreRestauracao => write!(f, "pre-restauracao"),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupItem {
    pub nome: String,
    pub data: String,
    pub tamanho: u64,
    pub tipo: TipoBackup,
    pub valido: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    pub configurado: bool,
    /// Destino efetivo: pode ser o configurado pelo usuário **ou** o padrão
    /// (`~/.planejador/backups`). Nunca é `None` depois da .
    pub destino: Option<String>,
    pub ultimo_backup: Option<String>,
    pub extra: Option<String>,
    pub extra_erro: Option<String>,
    pub backup_erro: Option<String>,
}

// ── Lógica interna ──────────────────────────────────────────────────────────

/// Nome do arquivo de backup: `planejador_backup_YYYYMMDD_HHMM.db`.
/// Ordenável lexicograficamente e sem dois pontos (inválidos no Windows).
/// Resolução de minuto: dentro do mesmo minuto, o `VACUUM INTO` devolveria
/// erro "arquivo já existe" — tratado em `fazer_snapshot` (ver 1.4).
fn nome_copia(agora: chrono::DateTime<chrono::Local>) -> String {
    format!("planejador_backup_{}.db", agora.format("%Y%m%d_%H%M"))
}

/// Pasta padrão quando o usuário não configurou destino. Só monta o caminho: criar a pasta é do
/// `backup_executar`, nunca de uma leitura (`backup_status` roda toda vez que a seção abre).
pub(crate) fn destino_padrao_em(dados: &Path) -> PathBuf {
    dados.join("backups")
}

fn destino_padrao(app: &AppHandle) -> Result<PathBuf, String> {
    let dados =
        app.path().app_data_dir().map_err(|e| format!("não foi possível resolver o diretório de dados do app: {e}"))?;
    Ok(destino_padrao_em(&dados))
}

/// Adota backups antigos gravados em `~/.planejador/backups`, movendo-os para `<dados>/backups`.
/// Idempotente: ignora se a pasta antiga não existe ou não contém backups.
pub(crate) fn adotar_backups_antigos(home: &Path, dados: &Path) -> std::io::Result<usize> {
    let antiga = home.join(".planejador").join("backups");
    if !antiga.exists() || !antiga.is_dir() {
        return Ok(0);
    }
    let nova = destino_padrao_em(dados);
    let mut movidos = 0;
    let entradas = std::fs::read_dir(&antiga)?;
    for entrada in entradas.flatten() {
        let caminho = entrada.path();
        if caminho.is_file() {
            if let Some(nome) = caminho.file_name().and_then(|n| n.to_str()) {
                if nome.starts_with("planejador_backup_") && nome.ends_with(".db") {
                    if !nova.exists() {
                        std::fs::create_dir_all(&nova)?;
                    }
                    let destino_arquivo = nova.join(nome);
                    if !destino_arquivo.exists() {
                        if std::fs::rename(&caminho, &destino_arquivo).is_err() {
                            std::fs::copy(&caminho, &destino_arquivo)?;
                            let _ = std::fs::remove_file(&caminho);
                        }
                        movidos += 1;
                    } else {
                        let _ = std::fs::remove_file(&caminho);
                    }
                }
            }
        }
    }
    Ok(movidos)
}

/// Um snapshot por vez: dois cliques no mesmo minuto veem `alvo` ausente ao mesmo tempo e o segundo
/// `VACUUM INTO` falharia com "output file already exists".
static SNAPSHOT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Nome do arquivo em construção: o snapshot só ganha o nome de backup por `rename`, depois de inteiro.
fn parcial_de(alvo: &Path) -> PathBuf {
    let mut nome = alvo.as_os_str().to_owned();
    nome.push(".parcial");
    PathBuf::from(nome)
}

/// Snapshot consistente do banco vivo. `VACUUM INTO` lê dentro de uma única transação de leitura (em WAL não
/// bloqueia leitores nem escritores). Escreve em `<alvo>.parcial` e só então renomeia: queda no meio nunca
/// deixa arquivo com nome de backup válido. Se `alvo` já existe (mesmo minuto), reaproveita sem refazer.
pub(crate) async fn fazer_snapshot(pool: &SqlitePool, alvo: &Path) -> Result<(), String> {
    let _vez = SNAPSHOT.lock().await;
    let (final_, parcial) = (alvo.to_path_buf(), parcial_de(alvo));
    let parcial_para_vaga = parcial.clone();
    let ja_existe = crate::concorrencia::bloqueante_com_vaga(move || {
        if final_.exists() {
            return true;
        }
        let _ = std::fs::remove_file(&parcial_para_vaga); // sobra de uma queda anterior; NotFound é o normal
        false
    })
    .await?;
    if ja_existe {
        return Ok(());
    }
    // O caminho vai por bind, nunca por format! no SQL (evita injeção via `destino_versoes`).
    let vacuo = sqlx::query("VACUUM INTO ?").bind(parcial.to_string_lossy().as_ref()).execute(pool).await;
    if let Err(e) = vacuo {
        // Disco cheio deixa o `.parcial` pela metade; o nome tem resolução de minuto e quase nunca se repete.
        let sobra = parcial.clone();
        let _ = crate::concorrencia::bloqueante_com_vaga(move || std::fs::remove_file(&sobra)).await;
        return Err(format!("falha ao gerar snapshot do banco em {alvo:?}: {e}"));
    }
    let (de, para) = (parcial, alvo.to_path_buf());
    crate::concorrencia::bloqueante_com_vaga(move || {
        std::fs::rename(&de, &para).map_err(|e| {
            let _ = std::fs::remove_file(&de);
            format!("não consegui concluir o backup em {para:?}: {e}")
        })
    })
    .await?
}

// ── Comandos Tauri ──────────────────────────────────────────────────────────

/// Lê o status para a tela de Configurações. O destino efetivo é exposto
/// mesmo quando não configurado — assim o frontend pode mostrar o caminho
/// padrão (`<dados>/backups`) em vez de "não configurado".
#[tauri::command]
pub async fn backup_status(app: AppHandle, db: tauri::State<'_, Db>) -> Result<BackupStatus, String> {
    let extra = ler_config(&db.0, CHAVE_DESTINO).await?;
    let ultimo = ler_config(&db.0, CHAVE_ULTIMO).await?;
    let extra_erro = ler_config(&db.0, CHAVE_BACKUP_EXTRA_ERRO).await?;
    let backup_erro = ler_config(&db.0, CHAVE_BACKUP_ERRO).await?;

    // `configurado` = usuário escolheu uma pasta extra explicitamente.
    let configurado = extra.is_some();

    // Destino padrão fixo em dados do app.
    let destino = destino_padrao(&app).ok().map(|p| p.display().to_string());

    Ok(BackupStatus { configurado, destino, ultimo_backup: ultimo, extra, extra_erro, backup_erro })
}

/// Persiste a pasta escolhida pelo usuário para cópias extras em `app_config`
/// e limpa eventual erro residual da pasta anterior.
pub(crate) async fn definir_destino_extra(pool: &SqlitePool, caminho: &Path) -> Result<(), String> {
    gravar_config(pool, CHAVE_DESTINO, &caminho.display().to_string()).await?;
    remover_config(pool, CHAVE_BACKUP_EXTRA_ERRO).await?;
    Ok(())
}

/// Abre um diálogo nativo para escolher/trocar a pasta de destino do backup
/// e grava em `app_config`. Escolha cancelada não é erro, só não muda nada.
#[tauri::command]
pub async fn backup_escolher_destino(app: AppHandle, db: tauri::State<'_, Db>) -> Result<BackupStatus, String> {
    crate::seguranca::exigir_app_destravado(&db.0).await.map_err(|falha| falha.mensagem())?;
    if let Some(caminho) = escolher_pasta(&app, "Selecionar pasta do backup", None).await? {
        definir_destino_extra(&db.0, &caminho).await?;
    }
    backup_status(app, db).await
}

/// Lógica de `backup_executar` sem `AppHandle`: cria a pasta (na vaga), gera o snapshot e anota a data.
/// Em caso de falha, anota o erro em `app_config.backup_erro`. No sucesso, limpa a chave de erro.
async fn executar_em(
    pool: &SqlitePool,
    destino: PathBuf,
    agora: chrono::DateTime<chrono::Local>,
) -> Result<PathBuf, String> {
    let alvo = destino.join(nome_copia(agora));
    let criacao = crate::concorrencia::bloqueante_com_vaga(move || {
        std::fs::create_dir_all(&destino)
            .map_err(|e| format!("não foi possível criar o destino de backup {destino:?}: {e}"))
    })
    .await?;
    if let Err(e) = criacao {
        let _ = gravar_config(pool, CHAVE_BACKUP_ERRO, &e).await;
        return Err(e);
    }
    if let Err(e) = fazer_snapshot(pool, &alvo).await {
        let _ = gravar_config(pool, CHAVE_BACKUP_ERRO, &e).await;
        return Err(e);
    }
    gravar_config(pool, CHAVE_ULTIMO, &agora.to_rfc3339()).await?;
    let _ = remover_config(pool, CHAVE_BACKUP_ERRO).await;
    Ok(alvo)
}

/// Backup automático diário: se não há backup com a data de hoje, faz o snapshot e roda a retenção.
/// Retorna `Ok(Some(caminho))` se o backup foi gerado, `Ok(None)` se já havia backup para hoje,
/// ou `Err(e)` se falhar (gravando o erro em `app_config.backup_erro` e `tracing::warn!`).
pub async fn backup_do_dia(
    pool: &SqlitePool,
    pasta: &Path,
    agora: chrono::DateTime<chrono::Local>,
) -> Result<Option<PathBuf>, String> {
    let pasta_buf = pasta.to_path_buf();
    let hoje = agora.date_naive();
    let ja_tem_hoje = crate::concorrencia::bloqueante_com_vaga(move || {
        if !pasta_buf.exists() || !pasta_buf.is_dir() {
            return false;
        }
        let Ok(entradas) = std::fs::read_dir(&pasta_buf) else {
            return false;
        };
        for entrada in entradas.flatten() {
            if let Some(nome) = entrada.file_name().to_str() {
                if let Some(dt) = retencao::extrair_data_hora(nome) {
                    if dt.date() == hoje {
                        return true;
                    }
                }
            }
        }
        false
    })
    .await?;

    if ja_tem_hoje {
        return Ok(None);
    }

    match executar_em(pool, pasta.to_path_buf(), agora).await {
        Ok(alvo) => {
            let pasta_retencao = pasta.to_path_buf();
            let hoje_retencao = agora.date_naive();
            let _ = crate::concorrencia::bloqueante_com_vaga(move || {
                retencao::aplicar_retencao_em(&pasta_retencao, hoje_retencao)
            })
            .await;
            let _ = copiar_para_extra(pool, &alvo).await;
            Ok(Some(alvo))
        }
        Err(e) => {
            tracing::warn!("falha no backup do dia: {e}");
            Err(e)
        }
    }
}

/// Nome do arquivo de backup pré-migração: `planejador_v<N>_para_v<M>_<AAAAMMDD_HHMM>.db`.
pub(crate) fn nome_backup_pre_migracao(
    versao_atual: i64,
    versao_nova: i64,
    agora: chrono::DateTime<chrono::Local>,
) -> String {
    format!("planejador_v{versao_atual}_para_v{versao_nova}_{}.db", agora.format("%Y%m%d_%H%M"))
}

/// Executa snapshot pré-migração consistente e aplica a retenção dos 5 mais recentes.
/// Se falhar, retorna `Err` e nenhuma alteração no banco deve ser aplicada.
pub(crate) async fn backup_pre_migracao(
    pool: &SqlitePool,
    pasta_pre_migracao: &Path,
    versao_atual: i64,
    versao_nova: i64,
    agora: chrono::DateTime<chrono::Local>,
) -> Result<PathBuf, String> {
    let pasta = pasta_pre_migracao.to_path_buf();
    let criacao = crate::concorrencia::bloqueante_com_vaga(move || {
        std::fs::create_dir_all(&pasta)
            .map_err(|e| format!("não foi possível criar pasta de backup pré-migração {pasta:?}: {e}"))
    })
    .await?;
    criacao?;

    let alvo = pasta_pre_migracao.join(nome_backup_pre_migracao(versao_atual, versao_nova, agora));
    fazer_snapshot(pool, &alvo).await.map_err(|e| format!("falha no backup pré-migração: {e}"))?;

    let pasta_ret = pasta_pre_migracao.to_path_buf();
    let _ = crate::concorrencia::bloqueante_com_vaga(move || retencao::aplicar_retencao_pre_migracao(&pasta_ret)).await;

    Ok(alvo)
}

/// Copia um snapshot gerado para a pasta de cópia extra (`destino_versoes`), se configurada.
/// A cópia usa `.parcial` seguido de `rename` para garantir integridade.
/// Pasta ausente (pendrive desconectado, caminho inexistente) grava `app_config.backup_extra_erro`
/// mas não é considerada falha do backup.
pub(crate) async fn copiar_para_extra(pool: &SqlitePool, alvo: &Path) -> Result<(), String> {
    let extra_config = ler_config(pool, CHAVE_DESTINO).await?;
    let Some(destino_str) = extra_config else {
        return Ok(());
    };
    let pasta_extra = PathBuf::from(destino_str);
    let nome_arquivo = match alvo.file_name() {
        Some(n) => n.to_os_string(),
        None => {
            let erro = "caminho de backup sem nome de arquivo".to_string();
            let _ = gravar_config(pool, CHAVE_BACKUP_EXTRA_ERRO, &erro).await;
            return Ok(());
        }
    };

    let alvo_origem = alvo.to_path_buf();
    let destino_final = pasta_extra.join(&nome_arquivo);
    let destino_parcial = parcial_de(&destino_final);

    let res_disco = crate::concorrencia::bloqueante_com_vaga(move || {
        if !pasta_extra.exists() || !pasta_extra.is_dir() {
            return Err(format!("pasta de cópia extra ausente: {}", pasta_extra.display()));
        }
        let _ = std::fs::remove_file(&destino_parcial);
        std::fs::copy(&alvo_origem, &destino_parcial).map_err(|e| {
            let _ = std::fs::remove_file(&destino_parcial);
            format!("falha ao copiar para {:?}: {e}", destino_parcial)
        })?;
        let renomeou = std::fs::rename(&destino_parcial, &destino_final);
        if renomeou.is_err() && destino_final.exists() {
            let _ = std::fs::remove_file(&destino_final);
            std::fs::rename(&destino_parcial, &destino_final).map_err(|e| {
                let _ = std::fs::remove_file(&destino_parcial);
                format!("falha ao renomear {:?} para {:?}: {e}", destino_parcial, destino_final)
            })?;
        } else {
            renomeou.map_err(|e| {
                let _ = std::fs::remove_file(&destino_parcial);
                format!("falha ao renomear {:?} para {:?}: {e}", destino_parcial, destino_final)
            })?;
        }
        Ok(())
    })
    .await
    .and_then(|r| r);

    match res_disco {
        Ok(()) => {
            let _ = remover_config(pool, CHAVE_BACKUP_EXTRA_ERRO).await;
        }
        Err(e) => {
            tracing::warn!("falha na cópia extra do backup: {e}");
            let _ = gravar_config(pool, CHAVE_BACKUP_EXTRA_ERRO, &e).await;
        }
    }

    Ok(())
}

/// Comando chamado pelo botão "Fazer backup agora" em Configurações.
/// Usa `VACUUM INTO` para garantir snapshot consistente e seguro. Toda falha
/// volta como `Err` com a mensagem para a tela; o sucesso já devolve o status
/// novo, então o front atualiza a data sem uma segunda chamada.
#[tauri::command]
pub async fn backup_executar(app: AppHandle, db: tauri::State<'_, Db>) -> Result<BackupStatus, String> {
    crate::seguranca::exigir_app_destravado(&db.0).await.map_err(|falha| falha.mensagem())?;
    let destino = destino_padrao(&app)?;
    let alvo = executar_em(&db.0, destino, chrono::Local::now()).await?;
    let _ = copiar_para_extra(&db.0, &alvo).await;
    backup_status(app, db).await
}

struct ItemComData {
    item: BackupItem,
    data_ordem: chrono::NaiveDateTime,
}

/// Arquivos `.db` de uma pasta (sem descer em subpastas), com o nome. Pasta ausente = lista vazia.
fn arquivos_db(pasta: &Path) -> Vec<(PathBuf, String)> {
    let Ok(entradas) = std::fs::read_dir(pasta) else {
        return Vec::new();
    };
    entradas
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter_map(|p| {
            let nome = p.file_name()?.to_str()?.to_string();
            nome.ends_with(".db").then_some((p, nome))
        })
        .collect()
}

struct Descoberto {
    caminho: PathBuf,
    nome: String,
    tipo: TipoBackup,
    data_do_nome: Option<chrono::NaiveDateTime>,
    tamanho: u64,
    modificado: Option<std::time::SystemTime>,
    estado: Option<EstadoDoArquivo>,
}

fn coletar_descoberto(
    caminho: PathBuf,
    nome: String,
    tipo: TipoBackup,
    data_do_nome: Option<chrono::NaiveDateTime>,
) -> Descoberto {
    let meta = std::fs::metadata(&caminho).ok();
    let tamanho = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let modificado = meta.and_then(|m| m.modified().ok());
    let assinatura = modificado.map(|m| (tamanho, m));
    let estado = estado_do_cache_ou_ler(&caminho, assinatura, |p| estado_do_arquivo(p).ok());
    Descoberto { caminho, nome, tipo, data_do_nome, tamanho, modificado, estado }
}

fn estado_do_cache_ou_ler<F>(
    caminho: &Path,
    assinatura: Option<Assinatura>,
    ler_cabecalho: F,
) -> Option<EstadoDoArquivo>
where
    F: FnOnce(&Path) -> Option<EstadoDoArquivo>,
{
    if let Some(ass) = assinatura {
        let estado_cache = cache_validacao()
            .as_ref()
            .and_then(|cache| cache.get(caminho))
            .filter(|entrada| entrada.assinatura == ass)
            .map(|entrada| if entrada.depende_da_chave { EstadoDoArquivo::Cifrado } else { EstadoDoArquivo::Aberto });
        if estado_cache.is_some() {
            return estado_cache;
        }
    }
    ler_cabecalho(caminho)
}

/// Descobre todos os backups em disco e lê seus metadados/cabeçalhos (bloqueante: rodar em `bloqueante_com_vaga`).
fn descobrir_backups(pasta_backups: &Path) -> Vec<Descoberto> {
    if !pasta_backups.is_dir() {
        return Vec::new();
    }

    let mut descobertos = Vec::new();

    // 1. Backups na raiz (diários / manuais e eventuais outros .db)
    for (caminho, nome) in arquivos_db(pasta_backups) {
        let data = retencao::extrair_data_hora(&nome);
        descobertos.push(coletar_descoberto(caminho, nome, TipoBackup::Diario, data));
    }

    // 2. Backups pré-migração em backups/pre-migracao
    for (caminho, nome) in arquivos_db(&pasta_backups.join("pre-migracao")) {
        let data = retencao::extrair_data_hora_pre_migracao(&nome);
        let relativo = format!("pre-migracao/{nome}");
        descobertos.push(coletar_descoberto(caminho, relativo, TipoBackup::PreMigracao, data));
    }

    // 3. Backups pré-restauração em backups/pre-restauracao/<timestamp>/ (a data vem do nome da subpasta)
    let subpastas = std::fs::read_dir(pasta_backups.join("pre-restauracao"))
        .map(|entradas| entradas.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect::<Vec<_>>())
        .unwrap_or_default();
    for subpasta in subpastas {
        let Some(nome_subpasta) = subpasta.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
            continue;
        };
        let data = retencao::extrair_data_hora_pre_restauracao_nome(&nome_subpasta);
        for (caminho, nome) in arquivos_db(&subpasta) {
            let relativo = format!("pre-restauracao/{nome_subpasta}/{nome}");
            descobertos.push(coletar_descoberto(caminho, relativo, TipoBackup::PreRestauracao, data));
        }
    }

    descobertos
}

/// Assinatura de um arquivo de backup: tamanho e data de modificação.
type Assinatura = (u64, std::time::SystemTime);

/// Validações já feitas pela lista. Backup não muda depois de gravado: a checagem completa
/// (`integrity_check` lê o arquivo inteiro) roda de novo só se a assinatura mudar. A restauração não usa
/// este cache e sempre valida de novo.
/// A validação depende da chave quando o arquivo é cifrado: o mesmo arquivo cifrado é inválido sem ela e
/// válido com ela, então `depende_da_chave` + `com_chave` entram na verificação do cache.
/// Erros transitórios (I/O, SQLITE_BUSY, falta de chave) nunca entram no cache.
struct EntradaCacheValidacao {
    assinatura: Assinatura,
    depende_da_chave: bool,
    com_chave: bool,
    info: Option<restauracao::InfoBackup>,
}
type CacheValidacao = HashMap<PathBuf, EntradaCacheValidacao>;
static VALIDADOS: std::sync::Mutex<Option<CacheValidacao>> = std::sync::Mutex::new(None);

fn cache_validacao() -> std::sync::MutexGuard<'static, Option<CacheValidacao>> {
    VALIDADOS.lock().unwrap_or_else(|e| e.into_inner())
}

fn erro_validacao_definitivo(erro: &str) -> bool {
    let lower = erro.to_lowercase();
    if lower.contains("busy")
        || lower.contains("locked")
        || lower.contains("i/o")
        || lower.contains("permission denied")
        || lower.contains("acesso negado")
        || lower.contains("sharing violation")
        || lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("não foi possível ler metadados")
        || lower.contains("falha ao inspecionar arquivo de backup")
        || lower.contains("backup cifrado: precisa da chave")
        || lower.contains("arquivo de backup não encontrado")
        || lower.contains("limite de trabalho pesado")
        || lower.contains("tarefa bloqueante falhou")
    {
        return false;
    }
    lower.contains("arquivo de backup está vazio (0 bytes)")
        || lower.contains("integridade do backup comprometida")
        || lower.contains("tabela app_config não encontrada no backup")
        || lower.contains("versão mais recente do aplicativo")
        || lower.contains("file is not a database")
        || lower.contains("not a database")
        || lower.contains("malformed")
        || lower.contains("corrupt")
}

fn registrar_resultado_validacao(
    caminho: &Path,
    assinatura: Option<Assinatura>,
    depende_da_chave: bool,
    com_chave: bool,
    resultado: &Result<restauracao::InfoBackup, String>,
) {
    let Some(ass) = assinatura else { return };
    let cacheavel = match resultado {
        Ok(info) => Some(Some(info.clone())),
        Err(erro) if erro_validacao_definitivo(erro) => Some(None),
        Err(_) => None,
    };
    if let Some(info) = cacheavel {
        cache_validacao().get_or_insert_with(HashMap::new).insert(
            caminho.to_path_buf(),
            EntradaCacheValidacao { assinatura: ass, depende_da_chave, com_chave, info },
        );
    }
}

async fn validar_para_lista(descoberto: &Descoberto, chave: Option<&ChaveBanco>) -> Option<restauracao::InfoBackup> {
    let depende_da_chave = matches!(descoberto.estado, Some(EstadoDoArquivo::Cifrado));
    let com_chave = chave.is_some();
    let assinatura = descoberto.modificado.map(|m| (descoberto.tamanho, m));
    let guardado = cache_validacao()
        .as_ref()
        .and_then(|cache| cache.get(&descoberto.caminho))
        .filter(|entrada| {
            Some(entrada.assinatura) == assinatura && (!entrada.depende_da_chave || entrada.com_chave == com_chave)
        })
        .map(|entrada| entrada.info.clone());
    if let Some(info) = guardado {
        return info;
    }
    let resultado = restauracao::validar_backup_com_chave(&descoberto.caminho, chave).await;
    registrar_resultado_validacao(&descoberto.caminho, assinatura, depende_da_chave, com_chave, &resultado);
    resultado.ok()
}

/// Um backup da lista: valida o arquivo e data pelo nome (`data_do_nome`), senão pelo conteúdo, senão pela
/// data de modificação.
async fn item_da_lista(descoberto: Descoberto, chave: Option<&ChaveBanco>) -> ItemComData {
    let info_validacao = validar_para_lista(&descoberto, chave).await;
    let valido = info_validacao.is_some();

    let data_opt = descoberto.data_do_nome.or_else(|| info_validacao.and_then(|i| i.data_hora)).or_else(|| {
        descoberto.modificado.map(|st| {
            let dt_loc: chrono::DateTime<chrono::Local> = st.into();
            dt_loc.naive_local()
        })
    });

    ItemComData {
        item: BackupItem {
            nome: descoberto.nome,
            data: data_opt.map(|d| d.format("%Y-%m-%dT%H:%M:%S").to_string()).unwrap_or_default(),
            tamanho: descoberto.tamanho,
            tipo: descoberto.tipo,
            valido,
        },
        data_ordem: data_opt.unwrap_or(chrono::NaiveDateTime::MIN),
    }
}

/// Coleta todos os backups existentes no diretório de backups do app
/// (diários na raiz, pré-migração em `pre-migracao/`, pré-restauração em `pre-restauracao/`),
/// valida cada um contra corrupção/versão de schema e ordena do mais recente ao mais antigo.
#[cfg(test)]
pub(crate) async fn listar_backups_em(dados: &Path) -> Result<Vec<BackupItem>, String> {
    listar_backups_em_com_chave(dados, None).await
}

/// Com o banco cifrado em uso, os backups do dia estão cifrados com a chave dele e só valem para a lista com ela.
#[cfg(test)]
pub(crate) async fn listar_backups_em_com_chave(
    dados: &Path,
    chave: Option<&ChaveBanco>,
) -> Result<Vec<BackupItem>, String> {
    listar_backups_em_com_cofre(dados, chave, None).await
}

/// Lista os backups em `dados`, consultando `cofre` sob demanda quando a sessão está sem chave e existe backup cifrado.
pub(crate) async fn listar_backups_em_com_cofre(
    dados: &Path,
    chave: Option<&ChaveBanco>,
    cofre: Option<&Arc<dyn CofreBanco>>,
) -> Result<Vec<BackupItem>, String> {
    let pasta_backups = destino_padrao_em(dados);
    let pasta_b = pasta_backups.clone();
    let descobertos = crate::concorrencia::bloqueante_com_vaga(move || descobrir_backups(&pasta_b)).await?;

    let vistos: HashSet<PathBuf> = descobertos.iter().map(|d| d.caminho.clone()).collect();
    if let Some(cache) = cache_validacao().as_mut() {
        cache.retain(|p, _| if p.starts_with(&pasta_backups) { vistos.contains(p) } else { p.exists() });
    }

    if descobertos.is_empty() {
        return Ok(Vec::new());
    }

    let chave_do_cofre = if chave.is_none() && descobertos.iter().any(|d| d.estado == Some(EstadoDoArquivo::Cifrado)) {
        if let Some(c) = cofre {
            let c = Arc::clone(c);
            match crate::concorrencia::bloqueante_com_vaga(move || c.ler()).await? {
                Ok(k) => k,
                Err(_) => {
                    tracing::warn!("não foi possível consultar o Cofre para listar backups cifrados");
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };
    let chave_efetiva = chave.or(chave_do_cofre.as_ref());

    let mut coletados: Vec<ItemComData> = futures_util::stream::iter(descobertos)
        .map(|d| async move { item_da_lista(d, chave_efetiva).await })
        .buffer_unordered(2)
        .collect()
        .await;

    // Ordena do mais recente para o mais antigo:
    coletados.sort_by(|a, b| b.data_ordem.cmp(&a.data_ordem).then_with(|| b.item.nome.cmp(&a.item.nome)));

    Ok(coletados.into_iter().map(|c| c.item).collect())
}

/// Lista todos os backups conhecidos no diretório de dados do aplicativo
/// (diários na raiz, pré-migração em `pre-migracao/`, pré-restauração em `pre-restauracao/`),
/// ordenados do mais recente ao mais antigo, validando a integridade de cada um.
#[tauri::command]
pub async fn backup_listar(
    app: AppHandle,
    protecao: tauri::State<'_, crate::protecao::ProtecaoState>,
) -> Result<Vec<BackupItem>, String> {
    let dados = app.path().app_data_dir().map_err(|e| {
        format!(
            "não foi possível acessar o diretório de dados do app: {e}. Verifique as permissões de pasta no Windows."
        )
    })?;
    let cofre: Arc<dyn CofreBanco> = Arc::new(CofreDoWindows);
    listar_backups_em_com_cofre(&dados, protecao.chave_do_banco(), Some(&cofre)).await
}

/// Prepara a restauração do backup indicado e reinicia o aplicativo para aplicar a troca no boot.
/// Retorna `Err` com mensagem clara e instruções de resolução em caso de falha.
#[tauri::command]
pub async fn backup_restaurar(
    app: AppHandle,
    db: tauri::State<'_, Db>,
    protecao: tauri::State<'_, crate::protecao::ProtecaoState>,
    nome: String,
    pin: Option<crate::seguranca::Senha>,
) -> Result<(), String> {
    crate::seguranca::exigir_para_restaurar(&db.0, pin).await.map_err(|falha| falha.mensagem())?;
    let dados = app.path().app_data_dir().map_err(|e| {
        format!(
            "não foi possível acessar a pasta de dados da aplicação: {e}. Verifique as permissões de acesso do usuário no Windows."
        )
    })?;

    let cofre: Arc<dyn CofreBanco> = Arc::new(CofreDoWindows);
    restauracao::preparar_restauracao_com_cofre(&dados, &nome, protecao.chave_do_banco(), Some(&cofre))
        .await
        .map_err(|e| {
            format!(
                "não foi possível preparar a restauração do backup '{nome}': {e}. Escolha outro arquivo íntegro na lista ou verifique se há espaço disponível em disco."
            )
        })?;

    crate::marcar_abrir_janela_apos_reinicio(&dados);
    crate::janela::instancia_unica::liberar();
    app.restart();
}

// ── Testes ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use chrono::TimeZone;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    async fn pool_em_arquivo(caminho: &Path) -> SqlitePool {
        let opts = SqliteConnectOptions::new().filename(caminho).create_if_missing(true);
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.expect("pool deve abrir");
        // Migration mínima: cria a tabela usada nos testes.
        sqlx::query("CREATE TABLE IF NOT EXISTS app_config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)")
            .execute(&pool)
            .await
            .expect("migration mínima deve funcionar");
        pool
    }

    // 1.1 ───────────────────────────────────────────────────────────────────
    #[test]
    fn destino_padrao_fica_em_dados_do_app() {
        let dados = tempfile::tempdir().unwrap();
        let destino = destino_padrao_em(dados.path());
        assert_eq!(destino, dados.path().join("backups"));
    }

    #[test]
    fn ler_destino_padrao_nao_cria_pasta() {
        let dados = tempfile::tempdir().unwrap();
        let destino = destino_padrao_em(dados.path());
        assert_eq!(destino, dados.path().join("backups"));
        assert!(!destino.exists(), "ler o destino padrão não pode criar pasta");
    }

    #[test]
    fn backups_antigos_do_home_sao_adotados() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let dados = tmp.path().join("dados");
        let antiga = home.join(".planejador").join("backups");
        std::fs::create_dir_all(&antiga).unwrap();
        let arquivo1 = antiga.join("planejador_backup_20261001_1000.db");
        let arquivo2 = antiga.join("planejador_backup_20261002_1000.db");
        let outro = antiga.join("outro_arquivo.txt");
        std::fs::write(&arquivo1, b"banco1").unwrap();
        std::fs::write(&arquivo2, b"banco2").unwrap();
        std::fs::write(&outro, b"ignorar").unwrap();

        let movidos = adotar_backups_antigos(&home, &dados).unwrap();
        assert_eq!(movidos, 2);

        let nova = destino_padrao_em(&dados);
        assert!(nova.join("planejador_backup_20261001_1000.db").exists());
        assert!(nova.join("planejador_backup_20261002_1000.db").exists());
        assert!(!arquivo1.exists());
        assert!(!arquivo2.exists());
        assert!(outro.exists());

        // Idempotente: segunda execução não move nada
        let movidos2 = adotar_backups_antigos(&home, &dados).unwrap();
        assert_eq!(movidos2, 0);

        // Se a pasta antiga não existir, ignora sem erro
        let home_inexistente = tmp.path().join("home_inexistente");
        let movidos3 = adotar_backups_antigos(&home_inexistente, &dados).unwrap();
        assert_eq!(movidos3, 0);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn executar_cria_a_pasta_e_o_backup_passando_pela_vaga() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let destino = tmp.path().join("ainda").join("nao").join("existe");
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 4, 9, 30, 0).unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let alvo = executar_em(&pool, destino, agora).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser tocado com uma vaga em mãos");
        presas.devolver().await;

        assert!(alvo.exists());
        assert_eq!(alvo.file_name().unwrap().to_string_lossy(), "planejador_backup_20261004_0930.db");
        let ultimo: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'ultimo_backup'")
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert_eq!(ultimo.as_deref(), Some(agora.to_rfc3339().as_str()));
    }

    #[tokio::test]
    async fn snapshot_gera_copia_integra_com_mesmas_linhas() {
        let tmp = tempfile::tempdir().unwrap();
        let origem = tmp.path().join("origem.db");
        let alvo = tmp.path().join("snapshot.db");

        let pool = pool_em_arquivo(&origem).await;

        // Insere algumas linhas na origem.
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('k1', 'v1'), ('k2', 'v2')")
            .execute(&pool)
            .await
            .unwrap();

        fazer_snapshot(&pool, &alvo).await.expect("snapshot deve funcionar");

        // Abre o snapshot num pool separado e confere integridade + linhas.
        let pool_snap = pool_em_arquivo(&alvo).await;
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool_snap).await.unwrap();
        assert_eq!(integrity, "ok", "integrity_check deve devolver ok");

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_config").fetch_one(&pool_snap).await.unwrap();
        assert_eq!(count, 2, "snapshot deve ter as mesmas 2 linhas da origem");
    }

    #[tokio::test]
    async fn dois_cliques_no_mesmo_minuto_geram_um_backup_integro() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let alvo = tmp.path().join("planejador_backup_20261004_0930.db");

        let (a, b) = tokio::join!(fazer_snapshot(&pool, &alvo), fazer_snapshot(&pool, &alvo));
        assert!(a.is_ok() && b.is_ok(), "os dois cliques têm de terminar sem erro: {a:?} / {b:?}");

        let snap = pool_em_arquivo(&alvo).await;
        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&snap).await.unwrap();
        assert_eq!(integridade, "ok");
    }

    #[tokio::test]
    async fn sobra_de_uma_queda_anterior_nao_vira_backup_valido() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let alvo = tmp.path().join("planejador_backup_20261004_0930.db");
        std::fs::write(parcial_de(&alvo), b"metade de um backup interrompido").unwrap();

        fazer_snapshot(&pool, &alvo).await.unwrap();

        assert!(!parcial_de(&alvo).exists(), "o arquivo parcial não pode sobrar");
        let snap = pool_em_arquivo(&alvo).await;
        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&snap).await.unwrap();
        assert_eq!(integridade, "ok");
    }

    // 1.3 ───────────────────────────────────────────────────────────────────
    #[test]
    fn nome_copia_e_ordenavel_e_sem_dois_pontos() {
        let quando = chrono::Local.with_ymd_and_hms(2026, 9, 15, 14, 5, 9).unwrap();
        assert_eq!(nome_copia(quando), "planejador_backup_20260915_1405.db");
    }

    // 1.4 ───────────────────────────────────────────────────────────────────
    #[tokio::test]
    async fn snapshot_no_mesmo_minuto_e_idempotente() {
        let tmp = tempfile::tempdir().unwrap();
        let origem = tmp.path().join("origem.db");
        let alvo = tmp.path().join("snap.db");

        let pool = pool_em_arquivo(&origem).await;

        // Primeira vez: cria o snapshot.
        fazer_snapshot(&pool, &alvo).await.expect("primeiro snapshot deve funcionar");
        assert!(alvo.exists(), "arquivo deve existir após primeiro snapshot");

        let tamanho_apos_primeiro = std::fs::metadata(&alvo).unwrap().len();

        // Insere mais dados: um segundo snapshot refaria o arquivo com mais linhas.
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('novo', 'dado')").execute(&pool).await.unwrap();

        // Segunda chamada no mesmo minuto (mesmo alvo): deve ser no-op.
        fazer_snapshot(&pool, &alvo).await.expect("segundo snapshot (idempotente) deve devolver Ok");

        let tamanho_apos_segundo = std::fs::metadata(&alvo).unwrap().len();
        assert_eq!(
            tamanho_apos_primeiro, tamanho_apos_segundo,
            "arquivo não deve ser refeito quando já existe (mesmo minuto)"
        );
    }

    // 1.6 (substituição) ────────────────────────────────────────────────────
    #[tokio::test]
    async fn snapshot_com_destino_invalido_devolve_erro_nunca_lanca() {
        let tmp = tempfile::tempdir().unwrap();
        let origem = tmp.path().join("origem.db");
        // Destino em pasta inexistente (VACUUM INTO não cria diretórios).
        let alvo = tmp.path().join("pasta_inexistente").join("snap.db");

        let pool = pool_em_arquivo(&origem).await;

        let resultado = fazer_snapshot(&pool, &alvo).await;
        assert!(resultado.is_err(), "destino inválido deve devolver Err, nunca lançar panic");
        assert!(
            resultado.unwrap_err().contains("falha ao gerar snapshot"),
            "mensagem de erro deve citar 'falha ao gerar snapshot'"
        );
    }

    // Item 5 — backup automático do dia ──────────────────────────────────────
    #[tokio::test]
    async fn abrir_duas_vezes_no_dia_gera_um_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta = tmp.path().join("backups");
        let agora1 = chrono::Local.with_ymd_and_hms(2026, 10, 9, 8, 0, 0).unwrap();
        let agora2 = chrono::Local.with_ymd_and_hms(2026, 10, 9, 14, 30, 0).unwrap();

        let primeiro = backup_do_dia(&pool, &pasta, agora1).await.expect("primeiro backup deve funcionar");
        assert!(primeiro.is_some(), "primeira abertura no dia deve gerar um backup");
        let primeiro_path = primeiro.unwrap();
        assert!(primeiro_path.exists());

        let segundo = backup_do_dia(&pool, &pasta, agora2).await.expect("segunda abertura não deve falhar");
        assert_eq!(segundo, None, "segunda abertura no mesmo dia não deve gerar outro backup");

        let backups: Vec<_> = std::fs::read_dir(&pasta)
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_file() && e.file_name().to_string_lossy().ends_with(".db"))
            .collect();
        assert_eq!(backups.len(), 1, "deve existir exatamente 1 backup na pasta");
    }

    #[tokio::test]
    async fn dia_novo_gera_outro() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta = tmp.path().join("backups");
        let dia1 = chrono::Local.with_ymd_and_hms(2026, 10, 9, 8, 0, 0).unwrap();
        let dia2 = chrono::Local.with_ymd_and_hms(2026, 10, 10, 9, 0, 0).unwrap();

        let b1 = backup_do_dia(&pool, &pasta, dia1).await.expect("backup do dia 1 deve funcionar");
        assert!(b1.is_some());

        let b2 = backup_do_dia(&pool, &pasta, dia2).await.expect("backup do dia 2 deve funcionar");
        assert!(b2.is_some());
        assert_ne!(b1, b2, "backups de dias diferentes devem ter caminhos diferentes");

        let backups: Vec<_> = std::fs::read_dir(&pasta)
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_file() && e.file_name().to_string_lossy().ends_with(".db"))
            .collect();
        assert_eq!(backups.len(), 2, "devem existir 2 backups na pasta");
    }

    #[tokio::test]
    async fn disco_sem_permissao_registra_erro_e_nao_falha() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        // Caminho apontando para um arquivo existente impede a criação do diretório de backup
        let pasta_arquivo = tmp.path().join("arquivo_bloqueio");
        std::fs::write(&pasta_arquivo, b"bloqueio").unwrap();
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 9, 10, 0, 0).unwrap();

        let res = backup_do_dia(&pool, &pasta_arquivo, agora).await;
        assert!(res.is_err(), "disco sem permissão deve devolver Err, nunca lançar panic");

        let erro: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'backup_erro'")
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(erro.is_some(), "erro deve estar gravado na chave backup_erro de app_config");
        assert!(
            erro.as_ref().unwrap().contains("não foi possível criar"),
            "mensagem de erro deve citar falha de criação: {:?}",
            erro
        );

        // Sucesso subsequente deve limpar a chave backup_erro
        let pasta_valida = tmp.path().join("pasta_valida");
        let res_ok = backup_do_dia(&pool, &pasta_valida, agora).await;
        assert!(res_ok.is_ok(), "pasta válida deve funcionar");
        let erro_limpo: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'backup_erro'")
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(erro_limpo.is_none(), "backup_erro deve ser limpo após backup bem-sucedido");
    }

    // P12 parte 2, item 3 — virada de ano, caminho com acento e chaves de erro ─
    fn arquivos_db(pasta: &Path) -> Vec<String> {
        let mut nomes: Vec<String> = std::fs::read_dir(pasta)
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_file())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".db"))
            .collect();
        nomes.sort();
        nomes
    }

    async fn ler_chave(pool: &SqlitePool, chave: &str) -> Option<String> {
        sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = ?")
            .bind(chave)
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn virada_de_ano_gera_dois_backups() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta = tmp.path().join("backups");
        let fim_do_ano = chrono::Local.with_ymd_and_hms(2026, 12, 31, 23, 59, 0).unwrap();
        let ano_novo = chrono::Local.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap();

        assert!(backup_do_dia(&pool, &pasta, fim_do_ano).await.unwrap().is_some());
        assert!(backup_do_dia(&pool, &pasta, ano_novo).await.unwrap().is_some(), "01/01 é outro dia");

        assert_eq!(
            arquivos_db(&pasta),
            vec!["planejador_backup_20261231_2359.db".to_string(), "planejador_backup_20270101_0000.db".to_string()]
        );
    }

    #[tokio::test]
    async fn pasta_com_acento_espaco_aspas_e_emoji_gera_backup_integro() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('k', 'v')").execute(&pool).await.unwrap();
        let pasta = tmp.path().join("Cópia d'água 😀").join("ação");
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 9, 8, 0, 0).unwrap();

        let alvo = backup_do_dia(&pool, &pasta, agora).await.unwrap().expect("deve gerar backup");
        assert!(alvo.starts_with(&pasta), "o backup fica dentro da pasta pedida: {alvo:?}");

        let snap = pool_em_arquivo(&alvo).await;
        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&snap).await.unwrap();
        assert_eq!(integridade, "ok");
        assert_eq!(ler_chave(&snap, "k").await.as_deref(), Some("v"));
    }

    #[tokio::test]
    async fn backup_manual_grava_erro_na_falha_e_limpa_no_sucesso() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let bloqueio = tmp.path().join("arquivo_no_lugar_da_pasta");
        std::fs::write(&bloqueio, b"x").unwrap();
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 9, 10, 0, 0).unwrap();

        assert!(executar_em(&pool, bloqueio, agora).await.is_err());
        assert!(ler_chave(&pool, CHAVE_BACKUP_ERRO).await.is_some(), "a falha fica gravada");
        assert_eq!(ler_chave(&pool, CHAVE_ULTIMO).await, None, "falha não conta como último backup");

        executar_em(&pool, tmp.path().join("ok"), agora).await.unwrap();
        assert_eq!(ler_chave(&pool, CHAVE_BACKUP_ERRO).await, None, "o sucesso seguinte limpa o erro");
    }

    #[tokio::test]
    async fn backup_manual_duas_vezes_no_mesmo_minuto_mantem_um_arquivo() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta = tmp.path().join("backups");
        let primeiro = chrono::Local.with_ymd_and_hms(2026, 10, 9, 14, 30, 5).unwrap();
        let segundo = chrono::Local.with_ymd_and_hms(2026, 10, 9, 14, 30, 50).unwrap();

        let a = executar_em(&pool, pasta.clone(), primeiro).await.unwrap();
        let b = executar_em(&pool, pasta.clone(), segundo).await.unwrap();

        assert_eq!(a, b);
        assert_eq!(arquivos_db(&pasta), vec!["planejador_backup_20261009_1430.db".to_string()]);
        let ultimo = ler_chave(&pool, CHAVE_ULTIMO).await.expect("ultimo_backup gravado");
        let lido = chrono::DateTime::parse_from_rfc3339(&ultimo).expect("ultimo_backup em RFC 3339");
        assert_eq!(lido, segundo, "guarda o clique mais recente, com fuso: {ultimo}");
        assert!(ultimo.ends_with(&segundo.format("%:z").to_string()), "o fuso vai no texto: {ultimo}");
    }

    #[tokio::test]
    async fn pasta_extra_apagada_depois_de_configurada_nao_derruba_o_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta_principal = tmp.path().join("backups");
        let pasta_extra = tmp.path().join("pendrive");
        std::fs::create_dir_all(&pasta_extra).unwrap();
        gravar_config(&pool, CHAVE_DESTINO, &pasta_extra.to_string_lossy()).await.unwrap();
        std::fs::remove_dir_all(&pasta_extra).unwrap();
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 9, 8, 0, 0).unwrap();

        let alvo = backup_do_dia(&pool, &pasta_principal, agora).await.unwrap().expect("backup principal segue");
        assert!(alvo.exists());
        let erro = ler_chave(&pool, CHAVE_BACKUP_EXTRA_ERRO).await.expect("backup_extra_erro gravado");
        assert!(erro.contains("ausente"), "{erro}");
        assert_eq!(ler_chave(&pool, CHAVE_BACKUP_ERRO).await, None, "o backup principal não falhou");
        assert!(ler_chave(&pool, CHAVE_DESTINO).await.is_some(), "a pasta configurada continua guardada");
    }

    #[test]
    fn contrato_backup_status_so_inteiros() {
        let status = BackupStatus {
            configurado: true,
            destino: Some("D:/backups".into()),
            ultimo_backup: Some("2026-09-25T10:00:00-03:00".into()),
            extra: Some("E:/extra".into()),
            extra_erro: None,
            backup_erro: None,
        };
        assert_contrato(&status, &["backupErro", "configurado", "destino", "extra", "extraErro", "ultimoBackup"]);
    }

    #[tokio::test]
    async fn copia_extra_identica_byte_a_byte() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta_principal = tmp.path().join("backups");
        let pasta_extra = tmp.path().join("extra");
        std::fs::create_dir_all(&pasta_extra).unwrap();

        // Simula erro residual anterior para garantir que o sucesso limpa a chave
        gravar_config(&pool, CHAVE_BACKUP_EXTRA_ERRO, "erro anterior").await.expect("deve gravar erro anterior");

        gravar_config(&pool, CHAVE_DESTINO, &pasta_extra.to_string_lossy()).await.expect("deve gravar destino extra");

        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 9, 8, 0, 0).unwrap();
        let gerado = backup_do_dia(&pool, &pasta_principal, agora)
            .await
            .expect("backup do dia com pasta extra válida deve ter sucesso");
        let alvo_principal = gerado.expect("deve gerar backup");
        assert!(alvo_principal.exists(), "backup principal deve existir");

        let nome_arquivo = alvo_principal.file_name().unwrap();
        let alvo_extra = pasta_extra.join(nome_arquivo);
        assert!(alvo_extra.exists(), "cópia extra deve existir na pasta extra");

        let bytes_principal = std::fs::read(&alvo_principal).unwrap();
        let bytes_extra = std::fs::read(&alvo_extra).unwrap();
        assert_eq!(bytes_principal, bytes_extra, "cópia extra deve ser idêntica byte a byte");

        // Confere que nenhum arquivo .parcial sobrou na pasta extra
        assert!(
            !pasta_extra.join(format!("{}.parcial", nome_arquivo.to_string_lossy())).exists(),
            "arquivo .parcial não pode sobrar na pasta extra"
        );

        let erro: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'backup_extra_erro'")
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(erro.is_none(), "backup_extra_erro deve ser limpo após cópia extra bem-sucedida");
    }

    #[tokio::test]
    async fn pasta_extra_ausente_nao_falha_o_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta_principal = tmp.path().join("backups");
        let pasta_extra_ausente = tmp.path().join("pasta_inexistente_pendrive_fora");

        gravar_config(&pool, CHAVE_DESTINO, &pasta_extra_ausente.to_string_lossy())
            .await
            .expect("deve gravar destino extra inexistente");

        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 9, 8, 0, 0).unwrap();
        let res = backup_do_dia(&pool, &pasta_principal, agora).await;
        assert!(res.is_ok(), "pasta extra ausente não pode falhar o backup do dia");

        let gerado = res.unwrap();
        let alvo_principal = gerado.expect("backup principal deve ter sido gerado normalmente");
        assert!(alvo_principal.exists(), "backup principal deve existir no disco");

        let erro: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'backup_extra_erro'")
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(erro.is_some(), "backup_extra_erro deve estar gravado em app_config");
        assert!(erro.unwrap().contains("ausente"), "mensagem de erro deve citar pasta ausente");
    }

    #[test]
    fn nome_backup_pre_migracao_formata_conforme_especificacao() {
        let quando = chrono::Local.with_ymd_and_hms(2026, 10, 9, 14, 30, 0).unwrap();
        assert_eq!(nome_backup_pre_migracao(24, 25, quando), "planejador_v24_para_v25_20261009_1430.db");
    }

    #[test]
    fn contrato_backup_item_so_campos_esperados() {
        let item = BackupItem {
            nome: "planejador_backup_20261009_1000.db".into(),
            data: "2026-10-09T10:00:00".into(),
            tamanho: 1024,
            tipo: TipoBackup::Diario,
            valido: true,
        };
        assert_contrato(&item, &["data", "nome", "tamanho", "tipo", "valido"]);
    }

    #[tokio::test]
    async fn listar_ordena_do_mais_recente_e_marca_invalidos() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = destino_padrao_em(&dados);
        let pre_mig = backups.join("pre-migracao");
        let pre_rest = backups.join("pre-restauracao");

        std::fs::create_dir_all(&backups).unwrap();
        std::fs::create_dir_all(&pre_mig).unwrap();
        std::fs::create_dir_all(&pre_rest).unwrap();

        let versao_migrator = crate::db::versao_maxima_migrator();

        // 1. Mais recente: Diário válido de 09/10/2026 12:00
        let bkp1 = backups.join("planejador_backup_20261009_1200.db");
        let pool1 = restauracao::tests::criar_banco_valido(&bkp1, versao_migrator).await;
        pool1.close().await;

        // 2. Pré-restauração válido de 08/10/2026 16:00
        let pasta_rest = pre_rest.join("20261008_1600");
        std::fs::create_dir_all(&pasta_rest).unwrap();
        let bkp2 = pasta_rest.join("planejador.db");
        let pool2 = restauracao::tests::criar_banco_valido(&bkp2, versao_migrator).await;
        pool2.close().await;

        // 3. Pré-migração inválido (versão de migração futura) de 07/10/2026 14:00
        let bkp3 =
            pre_mig.join(format!("planejador_v{}_para_v{}_20261007_1400.db", versao_migrator, versao_migrator + 10));
        let pool3 = restauracao::tests::criar_banco_valido(&bkp3, versao_migrator + 10).await;
        pool3.close().await;

        // 4. Diário inválido (bytes corrompidos no meio) de 05/10/2026 15:00
        let bkp4 = backups.join("planejador_backup_20261005_1500.db");
        let pool4 = restauracao::tests::criar_banco_valido(&bkp4, versao_migrator).await;
        pool4.close().await;
        let mut bytes = std::fs::read(&bkp4).unwrap();
        if bytes.len() > 4096 {
            for b in &mut bytes[4096..4096 + 50] {
                *b ^= 0xFF;
            }
        } else {
            bytes.truncate(bytes.len() / 2);
        }
        std::fs::write(&bkp4, bytes).unwrap();

        // 5. Pré-migração válido de 03/10/2026 11:00
        let bkp5 = pre_mig.join(format!("planejador_v1_para_v{}_20261003_1100.db", versao_migrator));
        let pool5 = restauracao::tests::criar_banco_valido(&bkp5, versao_migrator).await;
        pool5.close().await;

        // 6. Mais antigo: Diário válido de 01/10/2026 10:00
        let bkp6 = backups.join("planejador_backup_20261001_1000.db");
        let pool6 = restauracao::tests::criar_banco_valido(&bkp6, versao_migrator).await;
        pool6.close().await;

        let lista = listar_backups_em(&dados).await.expect("listar deve funcionar");
        assert_eq!(lista.len(), 6, "deve listar os 6 backups");

        // Confere ordenação decrescente:
        // 1º: 09/10 12:00
        assert_eq!(lista[0].nome, "planejador_backup_20261009_1200.db");
        assert_eq!(lista[0].tipo, TipoBackup::Diario);
        assert!(lista[0].valido, "bkp 1 deve ser válido");
        assert_eq!(lista[0].data, "2026-10-09T12:00:00");

        // 2º: 08/10 16:00
        assert_eq!(lista[1].nome, "pre-restauracao/20261008_1600/planejador.db");
        assert_eq!(lista[1].tipo, TipoBackup::PreRestauracao);
        assert!(lista[1].valido, "bkp 2 deve ser válido");
        assert_eq!(lista[1].data, "2026-10-08T16:00:00");

        // 3º: 07/10 14:00 (inválido por versão futura)
        assert!(lista[2].nome.starts_with("pre-migracao/"));
        assert_eq!(lista[2].tipo, TipoBackup::PreMigracao);
        assert!(!lista[2].valido, "bkp 3 de versão futura deve ser inválido");
        assert_eq!(lista[2].data, "2026-10-07T14:00:00");

        // 4º: 05/10 15:00 (inválido por corrupção)
        assert_eq!(lista[3].nome, "planejador_backup_20261005_1500.db");
        assert_eq!(lista[3].tipo, TipoBackup::Diario);
        assert!(!lista[3].valido, "bkp 4 corrompido deve ser inválido");
        assert_eq!(lista[3].data, "2026-10-05T15:00:00");

        // 5º: 03/10 11:00
        assert!(lista[4].nome.starts_with("pre-migracao/"));
        assert_eq!(lista[4].tipo, TipoBackup::PreMigracao);
        assert!(lista[4].valido, "bkp 5 deve ser válido");
        assert_eq!(lista[4].data, "2026-10-03T11:00:00");

        // 6º: 01/10 10:00
        assert_eq!(lista[5].nome, "planejador_backup_20261001_1000.db");
        assert_eq!(lista[5].tipo, TipoBackup::Diario);
        assert!(lista[5].valido, "bkp 6 deve ser válido");
        assert_eq!(lista[5].data, "2026-10-01T10:00:00");
    }

    #[tokio::test]
    async fn lista_so_revalida_backup_que_mudou_de_tamanho_ou_data() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let caminho = destino_padrao_em(&dados).join("planejador_backup_20261009_1200.db");
        restauracao::tests::criar_banco_valido(&caminho, 1).await.close().await;
        assert!(listar_backups_em(&dados).await.unwrap()[0].valido);

        // Mesmo tamanho e mesma data de modificação: a lista reaproveita a validação anterior
        // (só a restauração refaz a checagem completa).
        let original = std::fs::read(&caminho).unwrap();
        let modificado = std::fs::metadata(&caminho).unwrap().modified().unwrap();
        std::fs::write(&caminho, vec![b'x'; original.len()]).unwrap();
        std::fs::File::options().write(true).open(&caminho).unwrap().set_modified(modificado).unwrap();
        assert!(listar_backups_em(&dados).await.unwrap()[0].valido, "arquivo inalterado não é revalidado");

        // Tamanho diferente: valida de novo e vê o arquivo estragado.
        std::fs::write(&caminho, vec![b'x'; original.len() + 1]).unwrap();
        assert!(!listar_backups_em(&dados).await.unwrap()[0].valido, "arquivo alterado é revalidado");
    }

    #[tokio::test]
    async fn backup_cifrado_lista_com_chave_do_cofre_quando_sessao_esta_sem_chave() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let chave = ChaveBanco::de_bytes([0x66; 32]);
        let cifrado = destino_padrao_em(&dados).join("planejador_backup_20261009_1200.db");
        let claro = destino_padrao_em(&dados).join("planejador_backup_20261008_1200.db");
        restauracao::tests::criar_banco_com_chave(&cifrado, 1, Some(&chave)).await.close().await;
        restauracao::tests::criar_banco_valido(&claro, 1).await.close().await;

        let cofre: Arc<dyn CofreBanco> = Arc::new(restauracao::tests::CofreEmMemoria(chave.clone()));
        let lista_cofre = listar_backups_em_com_cofre(&dados, None, Some(&cofre)).await.unwrap();
        assert_eq!(lista_cofre.len(), 2);
        assert!(lista_cofre.iter().all(|b| b.valido), "backups cifrado e em claro devem ser válidos com cofre");

        let lista_chave = listar_backups_em_com_chave(&dados, Some(&chave)).await.unwrap();
        assert_eq!(lista_chave.len(), 2);
        assert!(lista_chave.iter().all(|b| b.valido), "backups em claro e cifrado devem ser válidos com chave");
    }

    #[tokio::test]
    async fn backup_removido_do_disco_e_podado_de_validados_na_listagem_seguinte() {
        let tmp = tempfile::tempdir().unwrap();
        let dados1 = tmp.path().join("dados1");
        let dados2 = tmp.path().join("dados2");
        let b1 = destino_padrao_em(&dados1).join("planejador_backup_20261009_1000.db");
        let b2 = destino_padrao_em(&dados1).join("planejador_backup_20261009_1100.db");
        let b_outro = destino_padrao_em(&dados2).join("planejador_backup_20261009_1200.db");

        restauracao::tests::criar_banco_valido(&b1, 1).await.close().await;
        restauracao::tests::criar_banco_valido(&b2, 1).await.close().await;
        restauracao::tests::criar_banco_valido(&b_outro, 1).await.close().await;

        assert_eq!(listar_backups_em(&dados1).await.unwrap().len(), 2);
        assert_eq!(listar_backups_em(&dados2).await.unwrap().len(), 1);

        {
            let guard = cache_validacao();
            let cache = guard.as_ref().unwrap();
            assert!(cache.contains_key(&b1));
            assert!(cache.contains_key(&b2));
            assert!(cache.contains_key(&b_outro));
        }

        std::fs::remove_file(&b2).unwrap();
        assert_eq!(listar_backups_em(&dados1).await.unwrap().len(), 1);

        let guard = cache_validacao();
        let cache = guard.as_ref().unwrap();
        assert!(cache.contains_key(&b1), "backup presente em dados1 permanece no cache");
        assert!(!cache.contains_key(&b2), "backup removido de dados1 deve ser podado de VALIDADOS");
        assert!(cache.contains_key(&b_outro), "entrada de outra pasta não pode ser removida");
    }

    #[tokio::test]
    async fn backup_fora_da_pasta_removido_do_disco_e_expurgado_de_validados() {
        let tmp = tempfile::tempdir().unwrap();
        let dados1 = tmp.path().join("dados1");
        let dados2 = tmp.path().join("dados2");
        let b1 = destino_padrao_em(&dados1).join("planejador_backup_20261009_1000.db");
        let b_outro = destino_padrao_em(&dados2).join("planejador_backup_20261009_1200.db");

        restauracao::tests::criar_banco_valido(&b1, 1).await.close().await;
        restauracao::tests::criar_banco_valido(&b_outro, 1).await.close().await;

        assert_eq!(listar_backups_em(&dados1).await.unwrap().len(), 1);
        assert_eq!(listar_backups_em(&dados2).await.unwrap().len(), 1);

        {
            let guard = cache_validacao();
            let cache = guard.as_ref().unwrap();
            assert!(cache.contains_key(&b1));
            assert!(cache.contains_key(&b_outro));
        }

        std::fs::remove_file(&b_outro).unwrap();
        assert_eq!(listar_backups_em(&dados1).await.unwrap().len(), 1);

        let guard = cache_validacao();
        let cache = guard.as_ref().unwrap();
        assert!(
            !cache.contains_key(&b_outro),
            "backup de dados2 removido do disco deve ser expurgado mesmo listando dados1"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn listar_backups_passa_pela_vaga_de_trabalho_pesado() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let b1 = destino_padrao_em(&dados).join("planejador_backup_20261009_1000.db");
        restauracao::tests::criar_banco_valido(&b1, 1).await.close().await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let lista = listar_backups_em(&dados).await.unwrap();
        assert!(
            std::time::Instant::now() >= presas.liberam_em,
            "listagem deve esperar vaga de trabalho pesado para tocar no disco"
        );
        presas.devolver().await;
        assert_eq!(lista.len(), 1);
    }

    #[tokio::test]
    async fn definir_destino_extra_limpa_erro_anterior_da_pasta_extra() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_em_arquivo(&tmp.path().join("origem.db")).await;
        let pasta_antiga = tmp.path().join("pendrive_sumiu");
        let pasta_nova = tmp.path().join("onedrive_backups");
        std::fs::create_dir_all(&pasta_nova).unwrap();

        gravar_config(&pool, CHAVE_DESTINO, &pasta_antiga.to_string_lossy()).await.unwrap();
        gravar_config(&pool, CHAVE_BACKUP_EXTRA_ERRO, "pasta de cópia extra ausente").await.unwrap();

        definir_destino_extra(&pool, &pasta_nova).await.unwrap();

        assert_eq!(
            ler_config(&pool, CHAVE_DESTINO).await.unwrap(),
            Some(pasta_nova.display().to_string()),
            "deve gravar a nova pasta extra"
        );
        assert_eq!(
            ler_config(&pool, CHAVE_BACKUP_EXTRA_ERRO).await.unwrap(),
            None,
            "trocar para uma nova pasta extra deve limpar o erro da pasta anterior"
        );
    }

    #[test]
    fn erro_validacao_definitivo_nao_cacheia_falha_transitoria_de_io_ou_sqlite_busy() {
        assert!(!erro_validacao_definitivo(
            "falha ao abrir banco de backup: error returned from database: (code: 5) database is locked"
        ));
        assert!(!erro_validacao_definitivo("SQLITE_BUSY"));
        assert!(!erro_validacao_definitivo("disk I/O error"));
        assert!(!erro_validacao_definitivo("permission denied"));
        assert!(!erro_validacao_definitivo("backup cifrado: precisa da chave do banco, que está no Cofre do Windows"));
        assert!(!erro_validacao_definitivo("não foi possível ler metadados do backup"));

        assert!(erro_validacao_definitivo("arquivo de backup está vazio (0 bytes)"));
        assert!(erro_validacao_definitivo("integridade do backup comprometida: page 2 is never used"));
        assert!(erro_validacao_definitivo("tabela app_config não encontrada no backup"));
        assert!(erro_validacao_definitivo(
            "backup foi gerado por uma versão mais recente do aplicativo (versão do banco: 99, versão suportada: 45)"
        ));
        assert!(erro_validacao_definitivo("falha ao verificar integridade do backup: file is not a database"));
        assert!(erro_validacao_definitivo("database disk image is malformed"));
    }

    #[test]
    fn validacao_transitoria_nao_entra_no_cache_e_definitiva_entra() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_busy = tmp.path().join("busy.db");
        let caminho_corrupto = tmp.path().join("corrupto.db");
        let ass = Some((1024u64, std::time::UNIX_EPOCH + std::time::Duration::from_secs(10)));

        registrar_resultado_validacao(
            &caminho_busy,
            ass,
            false,
            false,
            &Err("database is locked (SQLITE_BUSY)".into()),
        );
        assert!(
            cache_validacao().as_ref().is_none_or(|c| !c.contains_key(&caminho_busy)),
            "erro transitório nunca deve ser cacheado em VALIDADOS"
        );

        registrar_resultado_validacao(
            &caminho_corrupto,
            ass,
            false,
            false,
            &Err("integridade do backup comprometida: malformed".into()),
        );
        assert!(
            cache_validacao().as_ref().is_some_and(|c| c.contains_key(&caminho_corrupto)),
            "erro definitivo deve ser cacheado em VALIDADOS"
        );

        if let Some(cache) = cache_validacao().as_mut() {
            cache.remove(&caminho_corrupto);
        }
    }

    #[test]
    fn estado_do_cache_ou_ler_evita_leitura_de_cabecalho_no_cache_hit() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("cached.db");
        let ass = (2048u64, std::time::UNIX_EPOCH + std::time::Duration::from_secs(20));
        let info = restauracao::InfoBackup {
            caminho: caminho.clone(),
            tamanho_bytes: 2048,
            versao_schema: 1,
            data_hora: None,
        };
        registrar_resultado_validacao(&caminho, Some(ass), true, true, &Ok(info));

        let leituras = AtomicUsize::new(0);
        let estado = estado_do_cache_ou_ler(&caminho, Some(ass), |_| {
            leituras.fetch_add(1, Ordering::SeqCst);
            Some(EstadoDoArquivo::Aberto)
        });
        assert_eq!(estado, Some(EstadoDoArquivo::Cifrado));
        assert_eq!(leituras.load(Ordering::SeqCst), 0, "cache hit deve pular estado_do_arquivo");

        let outro_ass = (4096u64, std::time::UNIX_EPOCH + std::time::Duration::from_secs(30));
        let estado_miss = estado_do_cache_ou_ler(&caminho, Some(outro_ass), |_| {
            leituras.fetch_add(1, Ordering::SeqCst);
            Some(EstadoDoArquivo::Aberto)
        });
        assert_eq!(estado_miss, Some(EstadoDoArquivo::Aberto));
        assert_eq!(leituras.load(Ordering::SeqCst), 1, "assinatura nova deve reler o cabeçalho");

        if let Some(cache) = cache_validacao().as_mut() {
            cache.remove(&caminho);
        }
    }
}
