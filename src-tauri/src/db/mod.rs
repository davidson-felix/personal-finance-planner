use std::path::{Path, PathBuf};
use std::sync::Arc;

use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::protecao::banco_cifrado::{
    self, aplicar_troca_pendente, chave_do_arquivo, estado_do_arquivo, ChaveBanco, CofreBanco, CofreDoWindows,
    EstadoDoArquivo, ResultadoDaTroca,
};
use crate::protecao::erro::ProtecaoErro;

/// Migrador com tolerância a migrações aplicadas ausentes do código.
/// Bancos criados em versões mais novas podem ter migrações que esta build
/// ainda não tem; o merge único as trará sem necessidade de descartar dados.
static MIGRATOR: Migrator = Migrator { ignore_missing: true, ..sqlx::migrate!("./migrations") };

#[derive(Debug)]
pub struct Db(pub SqlitePool);

// ── Constantes de tuning ─────────────────────────────────────────────────────

/// Tamanho do page cache por conexão, em KiB negativo (convenção do SQLite:
/// negativo = KiB, positivo = páginas de 4 KiB). -64000 ≈ 64 MB.
/// É um **teto**, não uma alocação: o cache cresce apenas até o tamanho real
/// do banco. Com ~290 KB hoje o custo é praticamente zero; o ganho aparece
/// quando o histórico crescer.
const CACHE_KIB_NEGATIVO: &str = "-64000";

/// Endereço virtual de mmap (256 MB). O OS mapeia as páginas lidas sob
/// demanda — não reserva RAM. Leituras repetidas da mesma página evitam
/// chamadas de sistema e copias de buffer, o que ajuda especialmente nos
/// scans do extrato e do portfólio.
const MMAP_BYTES: &str = "268435456";

/// Número máximo de conexões no pool. Tauri/Tokio usa múltiplas tasks
/// concorrentes; 5 conexões evitam serialização excessiva sem desperdiçar
/// descritores de arquivo.
pub(crate) const MAX_CONEXOES: u32 = 5;

// ── Opções de conexão ────────────────────────────────────────────────────────

/// Constrói as `SqliteConnectOptions` com todos os PRAGMAs de desempenho.
///
/// ## Trade-off de `synchronous = NORMAL` em WAL
///
/// Com WAL + NORMAL, o SQLite **não** faz fsync após cada commit individual —
/// apenas no checkpoint periódico. Em WAL, o formato de arquivo já é
/// *à prova de corrupção*: uma queda de energia pode perder no máximo o
/// **último commit ainda não checkpointado**, nunca o banco inteiro (que
/// permanece consistente até o checkpoint anterior). Para um app pessoal com
/// backup `VACUUM INTO`, esse é o equilíbrio certo entre durabilidade e
/// desempenho.
///
/// ## Nota sobre `journal_mode = WAL`
///
/// O `journal_mode` fica gravado no arquivo `.db`. Para reverter manualmente:
/// `PRAGMA journal_mode = DELETE;` com o app **fechado**. Os arquivos
/// `-wal` e `-shm` que passam a existir ao lado do banco são normais e
/// esperados; ferramentas externas como DB Browser for SQLite e Power BI
/// leem corretamente bancos WAL.
/// `pub(crate)`: testes de concorrência abrem um banco em arquivo (WAL) com as
/// mesmas opções de produção — banco em memória não reproduz disputa de escrita.
pub(crate) fn opcoes_conexao(caminho: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(caminho)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        // NORMAL = sem fsync por commit individual em WAL (ver comentário acima).
        .synchronous(SqliteSynchronous::Normal)
        // cache_size: -KiB (negativo), temp_store e mmap via pragma literal porque
        // SqliteConnectOptions não expõe métodos dedicados para esses três.
        .pragma("cache_size", CACHE_KIB_NEGATIVO)
        .pragma("temp_store", "MEMORY")
        .pragma("mmap_size", MMAP_BYTES)
}

// ── API pública ───────────────────────────────────────────────────────────────

struct CandidatoBackup {
    caminho: PathBuf,
    data_ordem: chrono::NaiveDateTime,
    modificado: Option<std::time::SystemTime>,
    cifrado: bool,
}

fn candidato_backup(caminho: PathBuf, data_prefixo: Option<chrono::NaiveDateTime>) -> CandidatoBackup {
    let modificado = caminho.metadata().ok().and_then(|m| m.modified().ok());
    let data_opt = data_prefixo.or_else(|| {
        modificado.map(|st| {
            let dt_loc: chrono::DateTime<chrono::Local> = st.into();
            dt_loc.naive_local()
        })
    });
    let cifrado = matches!(estado_do_arquivo(&caminho), Ok(EstadoDoArquivo::Cifrado));
    CandidatoBackup { caminho, data_ordem: data_opt.unwrap_or(chrono::NaiveDateTime::MIN), modificado, cifrado }
}

fn coletar_candidatos_em(
    pasta: &Path,
    extrair: fn(&str) -> Option<chrono::NaiveDateTime>,
    out: &mut Vec<CandidatoBackup>,
) {
    let Ok(entradas) = std::fs::read_dir(pasta) else {
        return;
    };
    for entrada in entradas.flatten() {
        let p = entrada.path();
        if !p.is_file() {
            continue;
        }
        let Some(nome) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !nome.ends_with(".db") {
            continue;
        }
        let data_prefixo = extrair(nome);
        out.push(candidato_backup(p, data_prefixo));
    }
}

fn coletar_candidatos_backup(dados_ou_backups: &Path) -> Vec<CandidatoBackup> {
    let pasta_backups = if dados_ou_backups.join("backups").is_dir() {
        dados_ou_backups.join("backups")
    } else {
        dados_ou_backups.to_path_buf()
    };

    if !pasta_backups.exists() {
        return Vec::new();
    }

    let mut candidatos = Vec::new();

    // 1. Backups na raiz da pasta de backups
    coletar_candidatos_em(&pasta_backups, crate::backup::retencao::extrair_data_hora, &mut candidatos);

    // 2. Backups em pre-migracao
    let pasta_pre_migracao = pasta_backups.join("pre-migracao");
    if pasta_pre_migracao.is_dir() {
        coletar_candidatos_em(
            &pasta_pre_migracao,
            crate::backup::retencao::extrair_data_hora_pre_migracao,
            &mut candidatos,
        );
    }

    // 3. Backups em pre-restauracao/<timestamp>/
    let pasta_pre_restauracao = pasta_backups.join("pre-restauracao");
    if pasta_pre_restauracao.is_dir() {
        if let Ok(entradas_pre) = std::fs::read_dir(&pasta_pre_restauracao) {
            for entrada_pre in entradas_pre.flatten() {
                let subpasta = entrada_pre.path();
                if subpasta.is_dir() {
                    let nome_subpasta = subpasta.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    let dt_subpasta = crate::backup::retencao::extrair_data_hora_pre_restauracao_nome(nome_subpasta);
                    if let Ok(entradas_sub) = std::fs::read_dir(&subpasta) {
                        for entrada_sub in entradas_sub.flatten() {
                            let p = entrada_sub.path();
                            if !p.is_file() {
                                continue;
                            }
                            let Some(nome) = p.file_name().and_then(|n| n.to_str()) else {
                                continue;
                            };
                            if !nome.ends_with(".db") {
                                continue;
                            }
                            candidatos.push(candidato_backup(p, dt_subpasta));
                        }
                    }
                }
            }
        }
    }

    candidatos
}

/// Percorre os arquivos de backup das pastas de backup (raiz, pre-migracao, pre-restauracao)
/// do mais recente ao mais antigo até encontrar um backup que passe na validação de integridade.
/// Devolve `None` se não houver backups ou nenhum for válido.
#[cfg(test)]
pub(crate) async fn escolher_backup(dados_ou_backups: &Path) -> Option<crate::backup::restauracao::InfoBackup> {
    escolher_backup_com_chave(dados_ou_backups, None).await
}

/// Com o banco cifrado, os backups do dia estão cifrados com a chave dele e só passam na validação com ela.
#[cfg(test)]
pub(crate) async fn escolher_backup_com_chave(
    dados_ou_backups: &Path,
    chave: Option<&ChaveBanco>,
) -> Option<crate::backup::restauracao::InfoBackup> {
    escolher_backup_com_cofre(dados_ou_backups, chave, None).await
}

/// Igual a `escolher_backup_com_chave`, consultando `cofre` sob demanda se a sessão estiver sem chave e houver
/// candidato cifrado.
pub(crate) async fn escolher_backup_com_cofre(
    dados_ou_backups: &Path,
    chave: Option<&ChaveBanco>,
    cofre: Option<&Arc<dyn CofreBanco>>,
) -> Option<crate::backup::restauracao::InfoBackup> {
    let base = dados_ou_backups.to_path_buf();
    let mut candidatos =
        crate::concorrencia::bloqueante_com_vaga(move || coletar_candidatos_backup(&base)).await.unwrap_or_default();

    // Ordena do mais recente para o mais antigo; no empate do mesmo minuto, prefere o mesmo modo de cifra do
    // banco atual (evita que o snapshot pré-cifragem do mesmo minuto vença o backup cifrado criado logo depois)
    // e, em seguida, o arquivo modificado mais recentemente.
    let prefere_cifrado = chave.is_some();
    candidatos.sort_by(|a, b| {
        b.data_ordem
            .cmp(&a.data_ordem)
            .then_with(|| (b.cifrado == prefere_cifrado).cmp(&(a.cifrado == prefere_cifrado)))
            .then_with(|| b.modificado.cmp(&a.modificado))
            .then_with(|| b.caminho.cmp(&a.caminho))
    });

    let mut do_cofre: Option<ChaveBanco> = None;
    let mut consultou_cofre = false;

    // Percorre até o primeiro que passar na validação:
    for cand in candidatos {
        if chave.is_none() && cand.cifrado && !consultou_cofre {
            consultou_cofre = true;
            if let Some(c) = cofre {
                let c = Arc::clone(c);
                match crate::concorrencia::bloqueante_com_vaga(move || c.ler()).await {
                    Ok(Ok(lida)) => do_cofre = lida,
                    Ok(Err(_)) | Err(_) => {
                        tracing::warn!(origem = "boot", "não foi possível consultar o Cofre para validar backup");
                    }
                }
            }
        }
        let efetiva = chave.or(do_cofre.as_ref());
        match crate::backup::restauracao::validar_backup_com_chave(&cand.caminho, efetiva).await {
            Ok(info) => return Some(info),
            Err(_) => {
                tracing::warn!(origem = "boot", "candidato a backup ignorado por falha na validação");
            }
        }
    }

    None
}

/// Leitura mínima que força o SQLCipher a decifrar a página 1: é ela que diz se a chave serve.
const SQL_LER_ESQUEMA: &str = "SELECT COUNT(*) FROM sqlite_master";

/// O que o boot devolve: o banco, a chave dele (só quando o arquivo é cifrado) e o que houve com a troca pedida
/// pela tela (`planejador.cifrar`/`.decifrar`), para o `lib.rs` avisar quando ela falhou.
pub(crate) struct Aberto {
    pub db: Db,
    pub chave: Option<ChaveBanco>,
    pub troca: Option<Result<ResultadoDaTroca, ProtecaoErro>>,
}

/// As opções de produção mais a chave, quando o arquivo é cifrado. A chave é o primeiro pragma da conexão.
pub(crate) fn opcoes_conexao_com_chave(caminho: &Path, chave: Option<&ChaveBanco>) -> SqliteConnectOptions {
    banco_cifrado::com_chave(opcoes_conexao(caminho), chave)
}

/// Texto do diálogo «Erro no banco de dados» quando a chave não vem do Cofre. O arquivo não é tocado.
fn texto_chave_indisponivel() -> String {
    let erro = ProtecaoErro::from(crate::protecao::erro::Codigo::ChaveCofreFalhou);
    format!("{}\n\nO arquivo do banco não foi alterado.", erro.mensagem)
}

/// Só o arquivo cifrado precisa da chave. Ela vem do Cofre; sem ela o boot para aqui e **nunca** cai na
/// recuperação por backup, que trocaria o arquivo por uma cópia antiga (-R3).
async fn chave_do_boot(caminho: &Path, cofre: &Arc<dyn CofreBanco>) -> Result<Option<ChaveBanco>, String> {
    match estado_do_arquivo(caminho) {
        Ok(EstadoDoArquivo::Cifrado) => {
            chave_do_arquivo(cofre.clone()).await.map(Some).map_err(|_| texto_chave_indisponivel())
        }
        _ => Ok(None),
    }
}

async fn reabrir_apos_recuperar(dir: &Path, cofre: &Arc<dyn CofreBanco>) -> Result<(Db, Option<ChaveBanco>), String> {
    let caminho_db = dir.join("planejador.db");
    // O backup restaurado pode ser cifrado (backup do dia) ou aberto (anterior à camada 3): vale o cabeçalho dele.
    let chave = chave_do_boot(&caminho_db, cofre).await?;
    let pool = SqlitePoolOptions::new()
        .max_connections(MAX_CONEXOES)
        .connect_with(opcoes_conexao_com_chave(&caminho_db, chave.as_ref()))
        .await
        .map_err(|e| format!("não foi possível reabrir o banco SQLite em {caminho_db:?}: {e}"))?;

    quick_check(&pool).await?;

    let pasta_pre_migracao = crate::backup::destino_padrao_em(dir).join("pre-migracao");
    migrar_com_backup(&pool, &pasta_pre_migracao, true).await?;
    crate::scanner::dicionario::semear_se_vazio(&pool).await?;

    Ok((Db(pool), chave))
}

/// Tenta recuperar um banco corrompido escolhendo o backup válido mais recente e
/// aplicando a restauração se a escolha do usuário for afirmativa (`true`).
async fn recuperar_no_boot_com_cofre<F>(
    dir: &Path,
    cofre: &Arc<dyn CofreBanco>,
    chave: Option<&ChaveBanco>,
    escolha: F,
) -> Result<(Db, Option<ChaveBanco>), String>
where
    F: FnOnce(&crate::backup::restauracao::InfoBackup) -> bool,
{
    let Some(info) = escolher_backup_com_cofre(dir, chave, Some(cofre)).await else {
        let pasta_backups = crate::backup::destino_padrao_em(dir);
        return Err(format!(
            "O banco de dados está danificado e nenhum backup válido foi encontrado para recuperação.\n\nPasta de backups:\n{}",
            pasta_backups.display()
        ));
    };

    if !escolha(&info) {
        let pasta_backups = crate::backup::destino_padrao_em(dir);
        return Err(format!(
            "O banco de dados está danificado e a restauração foi cancelada.\n\nPasta de backups:\n{}",
            pasta_backups.display()
        ));
    }

    crate::backup::restauracao::preparar_restauracao_com_cofre(dir, &info.caminho, chave, Some(cofre)).await?;
    crate::backup::restauracao::aplicar_restauracao_pendente(dir)?;

    reabrir_apos_recuperar(dir, cofre).await
}

/// Ordem de abertura (P10 §5): restauração pendente → troca de cifra pendente → cabeçalho do arquivo → chave do
/// Cofre → conexão com a chave → `quick_check`. Só corrupção de um arquivo que abriu vai para a recuperação.
pub(crate) async fn conectar_com_cofre<F>(dir: &Path, cofre: Arc<dyn CofreBanco>, escolha: F) -> Result<Aberto, String>
where
    F: FnOnce(&crate::backup::restauracao::InfoBackup) -> bool,
{
    crate::backup::restauracao::aplicar_restauracao_pendente(dir)?;
    let troca = aplicar_troca_pendente(dir, &cofre, chrono::Local::now()).await;

    abrir_apos_troca(dir, cofre, escolha, troca).await
}

pub(crate) async fn abrir_apos_troca<F>(
    dir: &Path,
    cofre: Arc<dyn CofreBanco>,
    escolha: F,
    troca: Option<Result<ResultadoDaTroca, ProtecaoErro>>,
) -> Result<Aberto, String>
where
    F: FnOnce(&crate::backup::restauracao::InfoBackup) -> bool,
{
    let caminho_db = dir.join("planejador.db");
    let banco_ja_existia = caminho_db.exists();
    // Troca que falhou e deixou a pasta sem banco: abrir criaria um `planejador.db` vazio, o app começaria sem
    // dados e o boot seguinte já não tentaria devolver a cópia guardada em `pre-restauracao/`.
    if matches!(troca, Some(Err(_))) && !banco_ja_existia {
        tracing::warn!(origem = "troca", "troca falhou e não há banco na pasta; o boot para sem criar um banco vazio");
        return Err("O banco não está na pasta de dados depois da troca de cifra.\n\nNada foi apagado: a cópia \
                    anterior do banco está na pasta pre-restauracao dos backups."
            .to_string());
    }
    let chave = chave_do_boot(&caminho_db, &cofre).await?;

    let aberto = SqlitePoolOptions::new()
        .max_connections(MAX_CONEXOES)
        .connect_with(opcoes_conexao_com_chave(&caminho_db, chave.as_ref()))
        .await;
    // A conexão pode abrir sem ler a página 1; a primeira leitura é que acusa a chave recusada.
    let aberto = match (aberto, chave.is_some()) {
        (Ok(pool), true) => match sqlx::query_scalar::<_, i64>(SQL_LER_ESQUEMA).fetch_one(&pool).await {
            Ok(_) => Ok(pool),
            Err(e) => {
                pool.close().await;
                Err(e)
            }
        },
        (outro, _) => outro,
    };
    let pool = match aberto {
        Ok(pool) => Some(pool),
        // Com chave, falhar na conexão é chave recusada (ou página 1 danificada): indistinguível, e trocar o arquivo
        // por um backup antigo seria pior que parar.
        Err(e) if chave.is_some() => {
            tracing::warn!("banco cifrado não abriu com a chave do Cofre: {e}");
            return Err(texto_chave_indisponivel());
        }
        Err(e) => {
            tracing::warn!("falha na abertura do banco: {e}");
            None
        }
    };
    let pool = match pool {
        Some(pool) => match quick_check(&pool).await {
            Ok(()) => Some(pool),
            Err(e) => {
                tracing::warn!("falha na checagem de integridade do banco: {e}");
                pool.close().await;
                None
            }
        },
        None => None,
    };

    let (pool, chave) = match pool {
        Some(pool) => (pool, chave),
        None => {
            let (db, chave) = recuperar_no_boot_com_cofre(dir, &cofre, chave.as_ref(), escolha).await?;
            let troca = match troca {
                Some(resultado) => {
                    banco_cifrado::registrar_troca(&db.0, &resultado).await;
                    Some(resultado)
                }
                None => None,
            };
            return Ok(Aberto { db, chave, troca });
        }
    };

    let pasta_pre_migracao = crate::backup::destino_padrao_em(dir).join("pre-migracao");
    migrar_com_backup(&pool, &pasta_pre_migracao, banco_ja_existia).await?;
    crate::scanner::dicionario::semear_se_vazio(&pool).await?;
    if let Some(resultado) = &troca {
        banco_cifrado::registrar_troca(&pool, resultado).await;
    }

    Ok(Aberto { db: Db(pool), chave, troca })
}

/// Entrada dos testes: sem Cofre (nenhum banco dos testes antigos é cifrado).
#[cfg(test)]
pub(crate) async fn conectar_com_escolha<F>(dir: &Path, escolha: F) -> Result<Db, String>
where
    F: FnOnce(&crate::backup::restauracao::InfoBackup) -> bool,
{
    let cofre: Arc<dyn CofreBanco> = Arc::new(banco_cifrado::CofreSemChave);
    conectar_com_cofre(dir, cofre, escolha).await.map(|aberto| aberto.db)
}

pub(crate) async fn conectar(app: &AppHandle) -> Result<Aberto, String> {
    let dir =
        app.path().app_data_dir().map_err(|e| format!("não foi possível resolver o diretório de dados do app: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("não foi possível criar o diretório de dados ({dir:?}): {e}"))?;

    let aberto = conectar_com_cofre(&dir, Arc::new(CofreDoWindows), |info| {
        let data_formatada =
            info.data_hora.map(|dt| dt.format("%d/%m/%Y %H:%M").to_string()).unwrap_or_else(|| info.nome().to_string());
        let pergunta = format!("O banco de dados está danificado. Restaurar o backup de {data_formatada}?");
        app.dialog()
            .message(pergunta)
            .title("Recuperação do banco de dados")
            .kind(tauri_plugin_dialog::MessageDialogKind::Warning)
            .buttons(tauri_plugin_dialog::MessageDialogButtons::YesNo)
            .blocking_show()
    })
    .await?;

    if let Some(Err(erro)) = &aberto.troca {
        app.dialog()
            .message(format!("{}\n\nO banco continua como estava.", erro.mensagem))
            .title("Troca do banco cifrado")
            .kind(tauri_plugin_dialog::MessageDialogKind::Warning)
            .blocking_show();
    }
    Ok(aberto)
}

/// Retorna a versão máxima registrada no código pelo MIGRATOR.
pub(crate) fn versao_maxima_migrator() -> i64 {
    MIGRATOR.migrations.iter().map(|m| m.version).max().unwrap_or(0)
}

/// Consulta a versão mais recente registrada em `_sqlx_migrations` com sucesso.
/// Retorna `None` se a tabela ainda não existir (banco sem migrations aplicadas).
pub(crate) async fn versao_maxima_aplicada(pool: &SqlitePool) -> Result<Option<i64>, String> {
    let tabela_existe: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'")
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("falha ao verificar _sqlx_migrations: {e}"))?;

    if tabela_existe.is_none() {
        return Ok(None);
    }

    let versao: Option<i64> = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("falha ao consultar versão de _sqlx_migrations: {e}"))?;

    Ok(versao)
}

/// Roda as migrations aplicando antes um snapshot de segurança em `backups/pre-migracao`
/// se o banco já existia e houver novas migrations a aplicar.
pub(crate) async fn migrar_com_backup(
    pool: &SqlitePool,
    pasta_pre_migracao: &Path,
    banco_ja_existia: bool,
) -> Result<(), String> {
    migrar_com_backup_em(pool, pasta_pre_migracao, banco_ja_existia, chrono::Local::now()).await
}

/// Versão parametrizada com timestamp para testes determinísticos.
pub(crate) async fn migrar_com_backup_em(
    pool: &SqlitePool,
    pasta_pre_migracao: &Path,
    banco_ja_existia: bool,
    agora: chrono::DateTime<chrono::Local>,
) -> Result<(), String> {
    if banco_ja_existia {
        let versao_atual = versao_maxima_aplicada(pool).await?.unwrap_or(0);
        let versao_nova = versao_maxima_migrator();
        if versao_nova > versao_atual {
            crate::backup::backup_pre_migracao(pool, pasta_pre_migracao, versao_atual, versao_nova, agora).await?;
        }
    }

    migrar(pool).await
}

pub(crate) async fn migrar(pool: &SqlitePool) -> Result<(), String> {
    MIGRATOR.run(pool).await.map_err(|e| format!("falha ao rodar migrations: {e}"))
}

/// Abre no Explorador a pasta onde `planejador.db` vive — dá acesso nativo
/// ao SQLite completo (Power BI, DB Browser, etc.) sem expor um comando de
/// query arbitrária pela IPC. Mesmo padrão de `arquivos::pasta_abrir_mes`.
///
/// A partir do WAL ( ), existem também `planejador.db-wal` e
/// `planejador.db-shm` na mesma pasta — isso é normal e esperado.
#[tauri::command]
pub async fn db_abrir_pasta(app: AppHandle) -> Result<(), String> {
    let dir =
        app.path().app_data_dir().map_err(|e| format!("não foi possível resolver o diretório de dados do app: {e}"))?;
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<String>)
        .map_err(|e| format!("não foi possível abrir a pasta do banco: {e}"))
}

/// Verificação rápida de integridade pós-boot. Roda `PRAGMA quick_check`
/// (page-by-page, ~1 ms / MB; não verifica B-tree interna — para isso use
/// `integrity_check` fora de produção). Em WAL, lê em snapshot isolado: não
/// bloqueia o uso normal do app.
///
/// Chamada uma vez no `setup`, depois que `migrar` garante que o schema está
/// pronto. Falha é logada mas **nunca** derruba o boot: o usuário consegue
/// abrir o app mesmo com um banco levemente corrompido (podem acessar Backup
/// pra restaurar).
pub async fn quick_check(pool: &SqlitePool) -> Result<(), String> {
    let resultado: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("PRAGMA quick_check falhou: {e}"))?;
    if resultado == "ok" {
        Ok(())
    } else {
        Err(format!("integridade do banco comprometida: {resultado}"))
    }
}

/// Diz ao SQLite para atualizar suas estatísticas internas (`sqlite_stat*`)
/// e realizar manutenção leve. Deve ser chamado ao fechar o app
/// (`RunEvent::Exit`) para que o planner de queries tenha estatísticas
/// frescas na próxima abertura. Opera em O(mudanças desde o último
/// checkpoint) — costuma completar em < 1 ms para bancos pequenos.
pub async fn otimizar_ao_fechar(pool: &SqlitePool) {
    if let Err(e) = sqlx::query("PRAGMA optimize").execute(pool).await {
        tracing::warn!("PRAGMA optimize falhou (não é crítico): {e}");
    }
}

/// Desfaz a migração 0028 (painel de metas) para simular um banco na versão 27; só vale com a 0029 já desfeita.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0028(pool: &SqlitePool) {
    for view in ["vw_painel_posicoes_versoes", "vw_painel_viagens", "vw_painel_alvos_versoes"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP VIEW {view}"))).execute(pool).await.unwrap();
    }
    sqlx::query("DROP TRIGGER trg_painel_posicoes_limpa_ativo").execute(pool).await.unwrap();
    for tabela in [
        "painel_viagens_log",
        "painel_viagens",
        "painel_posicoes_log",
        "painel_posicoes",
        "painel_alvos_log",
        "painel_alvos",
        "painel_cdi_cobertura",
        "focus_ipca_12m",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP TABLE {tabela}"))).execute(pool).await.unwrap();
    }
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 28").execute(pool).await.unwrap();
}

#[cfg(test)]
/// Desfaz a migração 0029 (cotação por moeda) para simular um banco na versão 28.
pub(crate) async fn reverter_migracao_0029(pool: &SqlitePool) {
    sqlx::query("DROP VIEW IF EXISTS vw_carteira_posicao_atual").execute(pool).await.unwrap();
    sqlx::query(
        "CREATE TABLE portfolio_cotacao_atual_antiga (
            ticker TEXT PRIMARY KEY,
            preco_centavos INTEGER NOT NULL CHECK (typeof(preco_centavos) = 'integer' AND preco_centavos > 0),
            moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
            data_hora_consulta TEXT NOT NULL,
            fonte_nome TEXT NOT NULL,
            fonte_url TEXT NOT NULL
        )",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO portfolio_cotacao_atual_antiga SELECT * FROM portfolio_cotacao_atual")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("DROP TABLE portfolio_cotacao_atual").execute(pool).await.unwrap();
    sqlx::query("ALTER TABLE portfolio_cotacao_atual_antiga RENAME TO portfolio_cotacao_atual")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "CREATE VIEW vw_carteira_posicao_atual AS
        WITH ptax AS (
            SELECT taxa_micros, data_hora, fonte_nome, fonte_url FROM taxas_cambio
            WHERE moeda_origem = 'USD' AND moeda_destino = 'BRL'
            ORDER BY data_hora DESC, id DESC LIMIT 1
        ),
        base AS (
            SELECT
                a.id AS ativo_id, a.tipo, d.classe, a.ticker, a.ticker_global, a.moeda,
                a.quantidade_micros, a.preco_medio_centavos,
                a.preco_medio_centavos * a.quantidade_micros / 1000000 AS custo_centavos,
                c.preco_centavos AS preco_atual_centavos,
                c.preco_centavos * a.quantidade_micros / 1000000 AS valor_atual_centavos,
                c.data_hora_consulta AS cotacao_em, c.fonte_nome AS cotacao_fonte, c.fonte_url AS cotacao_url,
                CASE WHEN a.moeda = 'USD' THEN p.taxa_micros END AS cambio_micros,
                CASE WHEN a.moeda = 'USD' THEN p.data_hora END AS cambio_em,
                CASE WHEN a.moeda = 'USD' THEN p.fonte_nome END AS cambio_fonte,
                a.criado_em, a.atualizado_em
            FROM portfolio_ativos a
            LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = a.tipo
            LEFT JOIN portfolio_cotacao_atual c ON c.ticker = a.ticker AND c.moeda = a.moeda
            LEFT JOIN ptax p ON 1 = 1
        ),
        brl AS (
            SELECT base.*,
                CASE moeda WHEN 'BRL' THEN custo_centavos ELSE custo_centavos * cambio_micros / 1000000 END
                    AS custo_brl_centavos,
                CASE moeda WHEN 'BRL' THEN valor_atual_centavos ELSE valor_atual_centavos * cambio_micros / 1000000 END
                    AS valor_atual_brl_centavos
            FROM base
        )
        SELECT brl.*, valor_atual_brl_centavos - custo_brl_centavos AS resultado_brl_centavos,
               strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
        FROM brl",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 29").execute(pool).await.unwrap();
}

/// Desfaz a migração 0030 (Proteção) para simular um banco de antes dela; as outras ficam registradas e intactas.
/// Só no teste, nunca em `migrations/`: o repositório migra para frente e a volta é o backup pré-migração.
/// Views primeiro, depois as tabelas em ordem de dependência (gatilhos e índice caem junto).
#[cfg(test)]
pub(crate) async fn reverter_migracao_0030(pool: &SqlitePool) {
    sqlx::raw_sql(
        "DROP VIEW IF EXISTS vw_dim_protecao_camada;\
         DROP VIEW IF EXISTS vw_protecao_atual;\
         DROP VIEW IF EXISTS vw_protecao_camadas_versoes;\
         DROP VIEW IF EXISTS vw_protecao_eventos_mensal;\
         DROP TABLE IF EXISTS protecao_log;\
         DROP TABLE IF EXISTS protecao_config;\
         DROP TABLE IF EXISTS protecao_camadas;",
    )
    .execute(pool)
    .await
    .expect("rollback de teste deve rodar");
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 30")
        .execute(pool)
        .await
        .expect("registro da 0030 deve sair do controle do sqlx");
}

/// Desfaz a migração 0031 (view do saldo por destino do painel de metas) para simular o banco na versão anterior.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0031(pool: &SqlitePool) {
    sqlx::query("DROP VIEW vw_painel_saldo_por_destino").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 31").execute(pool).await.unwrap();
}

/// Desfaz a migração 0032 (tabela e view de vendas desfeitas) para simular o banco na versão anterior.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0032(pool: &SqlitePool) {
    sqlx::raw_sql(
        "DROP VIEW IF EXISTS vw_carteira_vendas;\
         CREATE VIEW vw_carteira_vendas AS \
         WITH brl AS ( \
             SELECT v.*, d.classe, \
                 CASE v.moeda WHEN 'BRL' THEN v.valor_venda_centavos \
                     ELSE v.valor_venda_centavos * v.cambio_micros / 1000000 END AS valor_venda_brl_centavos, \
                 CASE v.moeda WHEN 'BRL' THEN v.custo_baixado_centavos \
                     ELSE v.custo_baixado_centavos * v.cambio_micros / 1000000 END AS custo_baixado_brl_centavos \
             FROM portfolio_vendas v \
             LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = v.tipo \
         ) \
         SELECT \
             id AS venda_id, \
             substr(vendido_em, 1, 7) || '-01' AS competencia, \
             CAST(substr(vendido_em, 1, 4) AS INTEGER) AS ano, \
             CAST(substr(vendido_em, 6, 2) AS INTEGER) AS mes, \
             ativo_id, tipo, classe, ticker, moeda, \
             quantidade_micros, preco_venda_centavos, preco_medio_centavos, \
             valor_venda_centavos, custo_baixado_centavos, \
             valor_venda_centavos - custo_baixado_centavos AS resultado_realizado_centavos, \
             cambio_micros, cambio_em, \
             valor_venda_brl_centavos, custo_baixado_brl_centavos, \
             valor_venda_brl_centavos - custo_baixado_brl_centavos AS resultado_realizado_brl_centavos, \
             zerou_posicao, vendido_em \
         FROM brl;\
         DROP TRIGGER IF EXISTS trg_portfolio_ativos_log_ins;\
         DROP TRIGGER IF EXISTS trg_portfolio_ativos_log_upd;\
         DROP TRIGGER IF EXISTS trg_portfolio_ativos_log_del;\
         ALTER TABLE portfolio_ativos_log DROP COLUMN ticker_global;\
         CREATE TRIGGER trg_portfolio_ativos_log_ins AFTER INSERT ON portfolio_ativos BEGIN \
             INSERT INTO portfolio_ativos_log \
                 (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em) \
             VALUES (NEW.id, 'insert', NEW.tipo, NEW.ticker, NEW.moeda, NEW.quantidade_micros, \
                     NEW.preco_medio_centavos, NEW.criado_em); \
         END;\
         CREATE TRIGGER trg_portfolio_ativos_log_upd AFTER UPDATE ON portfolio_ativos \
         WHEN OLD.quantidade_micros IS NOT NEW.quantidade_micros \
           OR OLD.preco_medio_centavos IS NOT NEW.preco_medio_centavos \
           OR OLD.tipo IS NOT NEW.tipo OR OLD.ticker IS NOT NEW.ticker OR OLD.moeda IS NOT NEW.moeda BEGIN \
             INSERT INTO portfolio_ativos_log \
                 (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em) \
             VALUES (NEW.id, 'update', NEW.tipo, NEW.ticker, NEW.moeda, NEW.quantidade_micros, \
                     NEW.preco_medio_centavos, NEW.criado_em); \
         END;\
         CREATE TRIGGER trg_portfolio_ativos_log_del AFTER DELETE ON portfolio_ativos BEGIN \
             INSERT INTO portfolio_ativos_log \
                 (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em) \
             VALUES (OLD.id, 'delete', OLD.tipo, OLD.ticker, OLD.moeda, OLD.quantidade_micros, \
                     OLD.preco_medio_centavos, OLD.criado_em); \
         END;\
         DROP TABLE IF EXISTS portfolio_vendas_desfeitas;",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 32").execute(pool).await.unwrap();
}

/// Desfaz a 0033 (tentativas do PIN, interruptores e chave de recuperação): só tira as colunas novas de `seguranca`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0033(pool: &SqlitePool) {
    for coluna in [
        "recuperacao_iteracoes",
        "recuperacao_hash_hex",
        "recuperacao_salt_hex",
        "recuperacao_ativa",
        "exportar_pede_pin",
        "limite_ativo",
        "bloqueado_ate",
        "falhas",
    ] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("ALTER TABLE seguranca DROP COLUMN {coluna}")))
            .execute(pool)
            .await
            .unwrap();
    }
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 33").execute(pool).await.unwrap();
}

/// Desfaz a 0034 (histórico de proventos): só tira a tabela nova, sem dado de outro módulo.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0034(pool: &SqlitePool) {
    sqlx::query("DROP TABLE IF EXISTS proventos_historico").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 34").execute(pool).await.unwrap();
}

/// Desfaz a 0035 (holerite no cache do extrator): só tira as três colunas novas de `valores_extraidos`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0035(pool: &SqlitePool) {
    for coluna in ["ano_referencia", "mes_referencia", "liquido_centavos"] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("ALTER TABLE valores_extraidos DROP COLUMN {coluna}")))
            .execute(pool)
            .await
            .unwrap();
    }
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 35").execute(pool).await.unwrap();
}

/// Desfaz a 0036 (receitas extras): só tira a tabela nova, sem dado de outro módulo.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0036(pool: &SqlitePool) {
    sqlx::query("DROP TABLE IF EXISTS receitas_extras").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 36").execute(pool).await.unwrap();
}

/// Desfaz a 0037 (meses do informe anual no cache do extrator): só tira a coluna nova de `valores_extraidos`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0037(pool: &SqlitePool) {
    sqlx::query("ALTER TABLE valores_extraidos DROP COLUMN meses_informe").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 37").execute(pool).await.unwrap();
}

/// Desfaz a 0038 (sentido do comprovante no cache do extrator): só tira a coluna nova de `valores_extraidos`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0038(pool: &SqlitePool) {
    sqlx::query("ALTER TABLE valores_extraidos DROP COLUMN sentido").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 38").execute(pool).await.unwrap();
}

/// Desfaz a 0039 (log de segurança com as opções): volta os gatilhos `ins` e `upd` da 0018 e tira as 4 colunas novas de
/// `seguranca_log`. Os gatilhos saem primeiro: o SQLite não deixa apagar de `seguranca` (0033) coluna que um gatilho cita.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0039(pool: &SqlitePool) {
    for gatilho in ["trg_seguranca_log_ins", "trg_seguranca_log_upd"] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("DROP TRIGGER {gatilho}"))).execute(pool).await.unwrap();
    }
    sqlx::raw_sql(
        "CREATE TRIGGER trg_seguranca_log_ins
        AFTER INSERT ON seguranca
        BEGIN
            INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada)
            VALUES ('insert', NEW.ativo, NEW.iteracoes, NEW.minutos_auto_trava, 1);
        END;
        CREATE TRIGGER trg_seguranca_log_upd
        AFTER UPDATE ON seguranca
        WHEN OLD.ativo IS NOT NEW.ativo
          OR OLD.minutos_auto_trava IS NOT NEW.minutos_auto_trava
          OR OLD.iteracoes IS NOT NEW.iteracoes
          OR OLD.hash_hex IS NOT NEW.hash_hex
        BEGIN
            INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada)
            VALUES (
                'update', NEW.ativo, NEW.iteracoes, NEW.minutos_auto_trava,
                CASE WHEN OLD.hash_hex IS NOT NEW.hash_hex THEN 1 ELSE 0 END
            );
        END;",
    )
    .execute(pool)
    .await
    .unwrap();
    for coluna in ["recuperacao_trocada", "recuperacao_ativa", "exportar_pede_pin", "limite_ativo"] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("ALTER TABLE seguranca_log DROP COLUMN {coluna}")))
            .execute(pool)
            .await
            .unwrap();
    }
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 39").execute(pool).await.unwrap();
}

/// Desfaz a 0040 (decomposição do holerite no cache do extrator): só tira a coluna nova de `valores_extraidos`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0040(pool: &SqlitePool) {
    sqlx::query("ALTER TABLE valores_extraidos DROP COLUMN decomposicao_json").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 40").execute(pool).await.unwrap();
}

/// Desfaz a 0041 (contracheques tirados da Caixa de entrada): apaga a tabela `caixa_contracheques_tirados`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0041(pool: &SqlitePool) {
    sqlx::query("DROP TABLE IF EXISTS caixa_contracheques_tirados").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 41").execute(pool).await.unwrap();
}

/// Desfaz a 0042 (renda extra): apaga a tabela `renda_extra`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0042(pool: &SqlitePool) {
    sqlx::query("DROP TABLE IF EXISTS renda_extra").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 42").execute(pool).await.unwrap();
}

/// Desfaz a 0043 (candidatos a renda extra): apaga a tabela `renda_extra_candidatos`.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0043(pool: &SqlitePool) {
    sqlx::query("DROP TABLE IF EXISTS renda_extra_candidatos").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 43").execute(pool).await.unwrap();
}

/// Remove o registro da migração 0044 para permitir testar sua execução sobre fixtures pré-0044.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0044(pool: &SqlitePool) {
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 44").execute(pool).await.unwrap();
}

/// Desfaz a 0045 (índice de contas_historico por entidade_chave): restaura o índice por entidade_nome.
#[cfg(test)]
pub(crate) async fn reverter_migracao_0045(pool: &SqlitePool) {
    sqlx::query("DROP INDEX IF EXISTS idx_contas_historico_chave_entidade").execute(pool).await.unwrap();
    sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_contas_historico_chave_natural \
         ON contas_historico(entidade_nome, competencia_ano, competencia_mes, COALESCE(parcela, 0))",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 45").execute(pool).await.unwrap();
}

/// Desfaz a 0046 (índice parcial de valores_extraidos para contracheque_do_ano).
#[cfg(test)]
pub(crate) async fn reverter_migracao_0046(pool: &SqlitePool) {
    sqlx::query("DROP INDEX IF EXISTS idx_valores_extraidos_contracheque_ano").execute(pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 46").execute(pool).await.unwrap();
}

/// Desfaz a última migração do código (0046): o banco volta à versão anterior (`versao_anterior_do_migrator`).
#[cfg(test)]
pub(crate) async fn reverter_ultima_migracao(pool: &SqlitePool) {
    reverter_migracao_0046(pool).await;
}

/// Maior versão do `MIGRATOR` abaixo da última; os testes de snapshot não fixam número de migração.
#[cfg(test)]
pub(crate) fn versao_anterior_do_migrator() -> i64 {
    let ultima = versao_maxima_migrator();
    MIGRATOR.migrations.iter().map(|m| m.version).filter(|v| *v < ultima).max().unwrap_or(0)
}

/// Rotina executada na saída do app (`RunEvent::Exit`).
/// Se houver migração de banco pendente (`migracao_pendente = true`), o pool
/// está com as conexões retidas para proteger o retrato durante a reinicialização;
/// nesse caso o `PRAGMA optimize` é pulado para evitar timeout de 30s na saída.
pub async fn ao_fechar(pool: &SqlitePool, migracao_pendente: bool) {
    if migracao_pendente {
        return;
    }
    otimizar_ao_fechar(pool).await;
}

// ── Testes ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::caminhos;
    use tokio::task::JoinSet;

    // 2.1 ────────────────────────────────────────────────────────────────────
    /// Verifica os PRAGMAs de desempenho em múltiplas conexões do pool:
    /// `cache_size`, `temp_store`, `mmap_size` e `synchronous` valem por
    /// conexão — então o teste adquire 3 conexões em paralelo para garantir
    /// que `opcoes_conexao` configurou cada uma delas corretamente.
    #[tokio::test]
    async fn conexao_aplica_pragmas_de_desempenho() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("t.db");

        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(opcoes_conexao(&caminho))
            .await
            .expect("pool de teste deve abrir");

        // Verifica uma única conexão para PRAGMAs que valem a nível de banco.
        macro_rules! pragma_str {
            ($pool:expr, $nome:literal) => {{
                let v: String = sqlx::query_scalar(concat!("PRAGMA ", $nome)).fetch_one($pool).await.expect(concat!(
                    "PRAGMA ",
                    $nome,
                    " deve devolver valor"
                ));
                v
            }};
        }
        macro_rules! pragma_i64 {
            ($pool:expr, $nome:literal) => {{
                let v: i64 = sqlx::query_scalar(concat!("PRAGMA ", $nome)).fetch_one($pool).await.expect(concat!(
                    "PRAGMA ",
                    $nome,
                    " deve devolver valor"
                ));
                v
            }};
        }

        assert_eq!(pragma_str!(&pool, "journal_mode"), "wal", "journal_mode deve ser WAL");
        assert_eq!(pragma_i64!(&pool, "synchronous"), 1, "synchronous deve ser NORMAL (1)");
        assert_eq!(pragma_i64!(&pool, "foreign_keys"), 1, "foreign_keys não pode regredir");

        // Para os PRAGMAs por-conexão, adquire 3 conexões em paralelo e
        // lê em cada uma — garante que `opcoes_conexao` configurou todas.
        // Usamos JoinSet (tokio, já dependência) em vez de futures::join_all
        // para não adicionar crate nova.
        let mut set = JoinSet::new();
        for i in 0..3usize {
            let p = pool.clone();
            set.spawn(async move {
                let mut c = p.acquire().await.unwrap_or_else(|_| panic!("conexão {i} deve estar disponível"));

                let cache: i64 = sqlx::query_scalar("PRAGMA cache_size").fetch_one(&mut *c).await.unwrap();
                assert_eq!(cache, -64000, "cache_size deve ser -64000 na conexão {i}");

                let temp: i64 = sqlx::query_scalar("PRAGMA temp_store").fetch_one(&mut *c).await.unwrap();
                assert_eq!(temp, 2, "temp_store deve ser MEMORY (2) na conexão {i}");

                let mmap: i64 = sqlx::query_scalar("PRAGMA mmap_size").fetch_one(&mut *c).await.unwrap();
                assert_eq!(mmap, 268_435_456, "mmap_size deve ser 256 MB na conexão {i}");
            });
        }
        while let Some(r) = set.join_next().await {
            r.expect("task de pragma não deve entrar em pânico");
        }
    }

    #[tokio::test]
    async fn migration_cria_todas_as_tabelas_do_schema() {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");

        migrar(&pool).await.expect("migration deve rodar sem erro");

        let tabelas: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('_sqlx_migrations', 'sqlite_sequence') ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .expect("deve conseguir listar tabelas");

        assert_eq!(
            tabelas,
            vec![
                "app_config",
                "app_config_log",
                "caixa_contracheques_tirados",
                "caixa_movimentos",
                "caixa_regras",
                "calculadora_simulacoes",
                "conta_overrides",
                "conta_overrides_log",
                "contas_historico",
                "contas_historico_log",
                "conversor_cotacoes",
                "dic_aliases",
                "dic_entidades",
                "dic_listas",
                "focus_ipca_12m",
                "lancamentos_avulsos",
                "lancamentos_avulsos_log",
                "orcamento_metas",
                "orcamento_metas_log",
                "orcamento_receita",
                "orcamento_receita_log",
                "painel_alvos",
                "painel_alvos_log",
                "painel_cdi_cobertura",
                "painel_posicoes",
                "painel_posicoes_log",
                "painel_viagens",
                "painel_viagens_log",
                "portfolio_ativos",
                "portfolio_ativos_log",
                "portfolio_cotacao_atual",
                "portfolio_cotacoes",
                "portfolio_importacoes_b3",
                "portfolio_metas",
                "portfolio_metas_log",
                "portfolio_movimentacoes",
                "portfolio_movimentacoes_vendas",
                "portfolio_vendas",
                "portfolio_vendas_desfeitas",
                "portfolio_vinculos",
                "portfolio_vinculos_log",
                "protecao_camadas",
                "protecao_config",
                "protecao_log",
                "proventos_historico",
                "receitas_extras",
                "renda_extra",
                "renda_extra_candidatos",
                "seguranca",
                "seguranca_log",
                "taxas_cambio",
                "taxas_referencia",
                "valores_extraidos",
            ]
        );
    }

    #[tokio::test]
    async fn db_ping_responde_pong_apos_migration() {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        migrar(&pool).await.expect("migration deve rodar sem erro");

        let resultado = sqlx::query("SELECT 1").execute(&pool).await;

        assert!(resultado.is_ok());
    }

    // 3.1 ────────────────────────────────────────────────────────────────────
    /// `quick_check` deve devolver `Ok(())` num banco recém-criado e íntegro.
    /// Usa arquivo temporário (WAL não suporta banco em memória).
    #[tokio::test]
    async fn quick_check_em_banco_valido_retorna_ok() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("valido.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho))
            .await
            .expect("pool deve abrir");
        // Garante que há pelo menos uma tabela (quick_check em banco vazio
        // ainda devolve "ok", mas o teste fica mais representativo).
        sqlx::query("CREATE TABLE t (id INTEGER PRIMARY KEY)").execute(&pool).await.unwrap();

        let resultado = quick_check(&pool).await;
        assert!(resultado.is_ok(), "quick_check em banco íntegro deve devolver Ok");
    }

    // 3.2 ────────────────────────────────────────────────────────────────────
    /// `otimizar_ao_fechar` não deve entrar em pânico, mesmo em banco vazio.
    #[tokio::test]
    async fn otimizar_ao_fechar_nao_entra_em_panico() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("optim.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho))
            .await
            .expect("pool deve abrir");
        // Não deve lançar; falha interna vira eprintln (testável por inspeção manual).
        otimizar_ao_fechar(&pool).await;
    }

    #[tokio::test]
    async fn ao_fechar_com_migracao_pendente_nao_trava_esperando_pool() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("saida_pendente.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(opcoes_conexao(&caminho))
            .await
            .expect("pool deve abrir");

        let mut conexoes = Vec::with_capacity(5);
        for i in 0..5 {
            conexoes.push(pool.acquire().await.unwrap_or_else(|e| panic!("conexão {i} deve estar disponível: {e}")));
        }

        let resultado = tokio::time::timeout(std::time::Duration::from_secs(1), ao_fechar(&pool, true)).await;

        assert!(
            resultado.is_ok(),
            "ao_fechar com migracao_pendente=true deve voltar antes do timeout mesmo com pool retido"
        );
        drop(conexoes);
    }

    #[tokio::test]
    async fn ao_fechar_sem_migracao_pendente_otimiza_sem_panico() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho = tmp.path().join("saida_livre.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(opcoes_conexao(&caminho))
            .await
            .expect("pool deve abrir");

        let resultado = tokio::time::timeout(std::time::Duration::from_secs(1), ao_fechar(&pool, false)).await;

        assert!(resultado.is_ok(), "ao_fechar sem migração pendente deve concluir antes do timeout");
    }

    #[tokio::test]
    async fn consultas_da_visao_geral_usam_indice_e_nao_ordenam_em_disco_temporario() {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        migrar(&pool).await.expect("migration deve rodar sem erro");

        fn conferir(linhas: Vec<(i64, i64, i64, String)>, esperado: &str) {
            let p = linhas.into_iter().map(|l| l.3).collect::<Vec<_>>().join(" | ");
            assert!(p.contains(esperado), "plano sem {esperado}: {p}");
            assert!(
                !p.contains("TEMP B-TREE FOR ORDER BY") && !p.contains("LAST TERM OF ORDER BY"),
                "ordena em disco temporário: {p}"
            );
        }

        let explain_avulsos_mes = format!("EXPLAIN QUERY PLAN {}", crate::avulsos::SQL_AVULSOS_MES);
        let l1: Vec<(i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(explain_avulsos_mes))
            .bind("2026")
            .bind("OUT")
            .fetch_all(&pool)
            .await
            .expect("explain deve rodar");
        conferir(l1, "idx_lancamentos_avulsos_competencia");

        let explain_avulsos_ano = format!("EXPLAIN QUERY PLAN {}", crate::avulsos::SQL_AVULSOS_ANO);
        let l1_ano: Vec<(i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(explain_avulsos_ano))
            .bind("2026")
            .fetch_all(&pool)
            .await
            .expect("explain deve rodar");
        conferir(l1_ano, "idx_lancamentos_avulsos_competencia");

        // Sempre o SQL de produção: se a consulta mudar, o guardião vê.
        let explicar = |sql: &str| format!("EXPLAIN QUERY PLAN {sql}");

        let l2: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::migracao::SQL_GASTOS_MENSAIS)))
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(l2, "COVERING INDEX idx_contas_historico_competencia");

        let l3: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::portfolio::evolucao::SQL_COTACOES_CRONOLOGICAS)))
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(l3, "COVERING INDEX idx_portfolio_cotacoes_cronologico");

        let l4: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::portfolio::evolucao::SQL_TAXAS_USD_BRL)))
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(l4, "COVERING INDEX idx_taxas_cambio_par_data");

        let l5: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::portfolio::SQL_TAXA_MAIS_RECENTE)))
                .bind("USD")
                .bind("BRL")
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(l5, "COVERING INDEX idx_taxas_cambio_par_data");

        let l5b: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::portfolio::vendas::SQL_TAXA_DA_VENDA)))
                .bind("2026-01-01T00:00:00.000Z")
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(l5b, "COVERING INDEX idx_taxas_cambio_par_data");

        // Gráfico do Conversor: MAX e âncora por índice coberto; a janela da
        // view só lê o intervalo (`moeda=? AND data>?`), nunca a história
        // inteira. O `TEMP B-TREE` do ORDER BY externo é das funções de janela
        // e agora é limitado ao intervalo.
        let plano_conversor: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::conversor::periodo::SQL_ULTIMA_DATA)))
                .bind("USD")
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(plano_conversor, "COVERING INDEX idx_conversor_cotacoes_moeda_data (moeda=?)");

        let plano_conversor: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::conversor::periodo::SQL_DATA_ANCORA)))
                .bind("USD")
                .bind("2026-01-01")
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(plano_conversor, "COVERING INDEX idx_conversor_cotacoes_moeda_data (moeda=? AND data<?)");

        let plano_conversor: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::conversor::periodo::SQL_COTACAO_DIARIA_DESDE)))
                .bind("USD")
                .bind("2026-01-01")
                .bind(20_000_i64)
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        let plano_conversor = plano_conversor.into_iter().map(|l| l.3).collect::<Vec<_>>().join(" | ");
        assert!(
            plano_conversor.contains("SEARCH c USING INDEX idx_conversor_cotacoes_moeda_data (moeda=? AND data>?)"),
            "a view do gráfico não empurrou o corte de data: {plano_conversor}"
        );

        // Histórico das calculadoras: a retenção roda a cada gravação e o teto
        // também; a tabela chega a 5 × (20 + 30) linhas, então nada de SCAN.
        let plano_retencao: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::calculadoras::historico::SQL_RETENCAO)))
                .bind("2026-01-01T00:00:00.000Z")
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(plano_retencao, "USING INDEX idx_calculadora_simulacoes_expira (simulado_em<?)");

        let plano_teto: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(explicar(crate::calculadoras::historico::SQL_TETO)))
                .bind("juros_compostos")
                .bind(20_i64)
                .fetch_all(&pool)
                .await
                .expect("explain deve rodar");
        conferir(plano_teto, "USING INDEX idx_calculadora_simulacoes_recentes (calculadora=?)");

        for (sql, ano) in [(crate::avulsos::SQL_ANOS_AVULSOS, None), (crate::avulsos::SQL_MESES_AVULSOS, Some("2026"))]
        {
            let consulta = sqlx::query_as(sqlx::AssertSqlSafe(explicar(sql)));
            let consulta = match ano {
                Some(a) => consulta.bind(a),
                None => consulta,
            };
            let l6: Vec<(i64, i64, i64, String)> = consulta.fetch_all(&pool).await.expect("explain deve rodar");
            let plano = l6.iter().map(|l| l.3.as_str()).collect::<Vec<_>>().join(" | ");
            assert!(!plano.contains("TEMP B-TREE FOR DISTINCT"), "DISTINCT ordena em disco temporário: {plano}");
            conferir(l6, "COVERING INDEX idx_lancamentos_avulsos_competencia");
        }

        // Extrato: poda da extração, extensões aceitas e configuração.
        let extrato: [(&str, Option<&str>, &str); 7] = [
            (crate::extracao::SQL_CHAVES_EXTRAIDAS, None, "COVERING INDEX sqlite_autoindex_valores_extraidos_1"),
            (
                crate::extracao::SQL_REMOVER_EXTRAIDO,
                Some("2026/contas/jan/x.pdf"),
                "sqlite_autoindex_valores_extraidos_1 (chave_relativa=?)",
            ),
            (crate::scanner::dicionario::SQL_EXTENSOES_ACEITAS, None, "sqlite_autoindex_dic_listas_1 (lista=?)"),
            (crate::caminhos::SQL_LER_CONFIG, Some("raiz_documentos"), "sqlite_autoindex_app_config_1 (chave=?)"),
            (
                crate::migracao::extracao_historica::SQL_JA_EXTRAIDOS,
                None,
                "COVERING INDEX idx_valores_extraidos_positivos",
            ),
            (
                crate::migracao::extracao_historica::SQL_TOTAL_HISTORICO,
                None,
                "COVERING INDEX idx_contas_historico_competencia",
            ),
            (
                crate::migracao::extracao_historica::SQL_HISTORICO_PENDENTE,
                None,
                "COVERING INDEX idx_contas_historico_pendentes",
            ),
        ];
        for (sql, parametro, esperado) in extrato {
            let consulta = sqlx::query_as(sqlx::AssertSqlSafe(explicar(sql)));
            let consulta = match parametro {
                Some(p) => consulta.bind(p),
                None => consulta,
            };
            let l7: Vec<(i64, i64, i64, String)> = consulta.fetch_all(&pool).await.expect("explain deve rodar");
            conferir(l7, esperado);
        }
    }

    // Item 6 — backup pré-migração ───────────────────────────────────────────
    #[tokio::test]
    async fn banco_em_versao_anterior_gera_snapshot_pre_migracao_integro() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_db = tmp.path().join("planejador.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho_db))
            .await
            .expect("pool deve abrir");

        let anterior = versao_anterior_do_migrator();
        let ultima = versao_maxima_migrator();

        // Roda todas as migrations primeiro
        migrar(&pool).await.expect("migrações iniciais devem rodar");

        // Reverte o estado para a versão anterior
        reverter_ultima_migracao(&pool).await;

        assert_eq!(
            versao_maxima_aplicada(&pool).await.unwrap(),
            Some(anterior),
            "banco deve estar simulando a versão anterior ({anterior})"
        );

        let pasta_pre_migracao = tmp.path().join("backups").join("pre-migracao");
        let agora = chrono::Local::now();

        // Executa a migração com backup indicando que o banco já existia
        migrar_com_backup_em(&pool, &pasta_pre_migracao, true, agora).await.expect("migração com backup deve suceder");

        // Confere que o snapshot existe em backups/pre-migracao
        let nome_esperado = crate::backup::nome_backup_pre_migracao(anterior, ultima, agora);
        let caminho_snapshot = pasta_pre_migracao.join(&nome_esperado);
        assert!(caminho_snapshot.exists(), "snapshot {nome_esperado} deve existir");

        // Abre o snapshot em um pool isolado e valida integridade e versão = anterior
        let pool_snap = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho_snapshot))
            .await
            .expect("pool do snapshot deve abrir");

        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&pool_snap)
            .await
            .expect("integrity_check deve executar");
        assert_eq!(integridade, "ok", "snapshot deve estar íntegro");

        let versao_snap = versao_maxima_aplicada(&pool_snap).await.unwrap();
        assert_eq!(versao_snap, Some(anterior), "snapshot deve conter exatamente a versão anterior ({anterior})");

        // No banco principal, a versão agora deve ser a versão máxima
        let versao_principal = versao_maxima_aplicada(&pool).await.unwrap();
        assert_eq!(versao_principal, Some(ultima), "banco principal deve ter migrado para a versão {ultima}");

        // Segunda execução sem migrations novas não deve gerar outro snapshot
        let contagem_arquivos_antes = std::fs::read_dir(&pasta_pre_migracao).unwrap().count();
        migrar_com_backup_em(&pool, &pasta_pre_migracao, true, agora + chrono::Duration::hours(1))
            .await
            .expect("segunda execução deve suceder");
        let contagem_arquivos_depois = std::fs::read_dir(&pasta_pre_migracao).unwrap().count();
        assert_eq!(
            contagem_arquivos_antes, contagem_arquivos_depois,
            "não deve gerar backup pré-migração se não há migrações novas"
        );
    }

    #[tokio::test]
    async fn banco_com_migracao_aplicada_por_outro_build_ainda_migra() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_db = tmp.path().join("planejador.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho_db))
            .await
            .expect("pool deve abrir");

        let ultima = versao_maxima_migrator();

        // Roda todas as migrations primeiro
        migrar(&pool).await.expect("migrações iniciais devem rodar");

        // Reverte o estado para simular a ausência da última migração
        reverter_ultima_migracao(&pool).await;

        // O "outro build" é um build mais novo, que aplicou uma versão ausente das migrations deste código.
        // 99 fica longe de qualquer migração real (a 0030 da Proteção e as futuras).
        sqlx::query(
            "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (99, 'build futuro', 1, ?, 0)",
        )
        .bind(&[0u8; 48][..])
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(
            versao_maxima_aplicada(&pool).await.unwrap(),
            Some(99),
            "banco deve estar simulando versão 99 aplicada por outro build"
        );

        let pasta_pre_migracao = tmp.path().join("backups").join("pre-migracao");
        let agora = chrono::Local::now();

        // Executa a migração com backup indicando que o banco já existia
        migrar_com_backup_em(&pool, &pasta_pre_migracao, true, agora)
            .await
            .expect("migração com backup deve tolerar migração 99 aplicada por outro build");

        // A última migração do código volta a constar como aplicada no banco principal
        let tem_ultima: bool = sqlx::query_scalar("SELECT COUNT(*) > 0 FROM _sqlx_migrations WHERE version = ?")
            .bind(ultima)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(tem_ultima, "a migração {ultima} deve voltar a constar como aplicada");

        // A linha 99 continua lá intacta
        let tem_99: bool = sqlx::query_scalar("SELECT COUNT(*) > 0 FROM _sqlx_migrations WHERE version = 99")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(tem_99, "migração 99 aplicada por outro build deve continuar intacta");

        // Banco já na frente do código: nenhum snapshot pré-migração (nada a proteger de uma versão antiga)
        assert!(
            !pasta_pre_migracao.exists() || std::fs::read_dir(&pasta_pre_migracao).unwrap().next().is_none(),
            "banco com versão aplicada acima do código não gera snapshot"
        );
    }

    #[tokio::test]
    async fn migracao_adulterada_continua_recusada() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_db = tmp.path().join("planejador.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho_db))
            .await
            .expect("pool deve abrir");

        // Roda todas as migrations primeiro
        migrar(&pool).await.expect("migrações iniciais devem rodar");

        // Adultera o checksum de uma migração existente no código (ex.: versão 26)
        sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = 26")
            .bind(&[0xAAu8; 48][..])
            .execute(&pool)
            .await
            .unwrap();

        // A tolerância do migrador é apenas para versões ausentes, nunca para migrações adulteradas
        let res = migrar(&pool).await;
        assert!(res.is_err(), "migração com checksum adulterado deve ser recusada: {res:?}");
        let erro = res.unwrap_err();
        assert!(erro.contains("26"), "erro deve citar a migração 26 adulterada: {erro}");
    }

    #[tokio::test]
    async fn banco_novo_nao_gera_backup_pre_migracao() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_db = tmp.path().join("novo.db");
        assert!(!caminho_db.exists(), "banco novo: arquivo inexistente");

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho_db))
            .await
            .expect("pool deve abrir");

        let pasta_pre_migracao = tmp.path().join("backups").join("pre-migracao");
        migrar_com_backup(&pool, &pasta_pre_migracao, false).await.expect("migração do banco novo deve funcionar");

        // Pasta não foi criada ou está vazia
        let sem_backups = if pasta_pre_migracao.exists() {
            std::fs::read_dir(&pasta_pre_migracao).unwrap().next().is_none()
        } else {
            true
        };
        assert!(sem_backups, "banco novo não pode gerar backup pré-migração");

        assert_eq!(
            versao_maxima_aplicada(&pool).await.unwrap(),
            Some(versao_maxima_migrator()),
            "banco novo deve estar na versão mais recente"
        );
    }

    #[tokio::test]
    async fn falha_forcada_do_snapshot_impede_migracao() {
        let tmp = tempfile::tempdir().unwrap();
        let caminho_db = tmp.path().join("planejador.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&caminho_db))
            .await
            .expect("pool deve abrir");

        migrar(&pool).await.unwrap();

        // Simula a versão anterior
        let anterior = versao_anterior_do_migrator();
        reverter_ultima_migracao(&pool).await;

        // Pasta inválida forçada: cria um arquivo regular onde deveria ser um diretório
        let arquivo_bloqueio = tmp.path().join("bloqueio");
        std::fs::write(&arquivo_bloqueio, b"bloqueio").unwrap();
        let pasta_invalida = arquivo_bloqueio.join("pre-migracao");

        let res = migrar_com_backup(&pool, &pasta_invalida, true).await;
        assert!(res.is_err(), "backup em pasta inválida deve retornar Err");
        let erro = res.unwrap_err();
        assert!(
            erro.contains("falha no backup pré-migração") || erro.contains("não foi possível criar"),
            "mensagem de erro deve ser clara: {erro}"
        );

        // O banco NÃO pode ter sido migrado: continua na versão anterior
        let versao_permanecida = versao_maxima_aplicada(&pool).await.unwrap();
        assert_eq!(
            versao_permanecida,
            Some(anterior),
            "falha no snapshot deve impedir a migração (versão continua {anterior})"
        );
    }

    // Item 11 — recuperação no boot ──────────────────────────────────────────

    #[tokio::test]
    async fn escolher_backup_pula_corrompido_e_devolve_o_mais_recente_valido() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        let pasta_backups = dados.join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();

        // Backup mais antigo mas íntegro e válido (10:00)
        let caminho_valido = pasta_backups.join("planejador_backup_20261009_1000.db");
        let pool = crate::backup::restauracao::tests::criar_banco_valido(&caminho_valido, 1).await;
        pool.close().await;

        // Backup mais recente mas corrompido (12:00)
        let caminho_corrompido = pasta_backups.join("planejador_backup_20261009_1200.db");
        std::fs::write(&caminho_corrompido, b"lixo_corrompido_nao_e_sqlite").unwrap();

        let escolhido = escolher_backup(dados).await;
        assert!(escolhido.is_some(), "deve encontrar o backup válido");
        let info = escolhido.unwrap();
        assert_eq!(info.caminho, caminho_valido, "deve ter pulado o corrompido mais recente e devolvido o válido");
    }

    #[tokio::test]
    async fn escolher_backup_sem_arquivos_devolve_none() {
        let tmp = tempfile::tempdir().unwrap();
        let escolhido = escolher_backup(tmp.path()).await;
        assert_eq!(escolhido, None, "sem arquivos deve devolver None");
    }

    #[tokio::test]
    async fn banco_corrompido_no_boot_e_recuperado() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        // 1. Cria banco inicial íntegro
        let db_inicial = conectar_com_escolha(dir, |_| true).await.expect("banco inicial deve criar");
        caminhos::gravar_config(&db_inicial.0, "teste_boot_recuperacao", "valor_ok")
            .await
            .expect("gravação de config deve suceder");
        db_inicial.0.close().await;

        // 2. Cria snapshot válido em backups/
        let pasta_backups = dir.join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        let backup_valido = pasta_backups.join("planejador_backup_20261009_1000.db");
        std::fs::copy(dir.join("planejador.db"), &backup_valido).unwrap();

        // 3. Corrompe o banco atual (conteúdo não SQLite)
        std::fs::write(dir.join("planejador.db"), b"conteudo_corrompido_nao_sqlite").unwrap();

        // 4. Executa boot informando Sim (true) para restaurar
        let db_recuperado =
            conectar_com_escolha(dir, |_| true).await.expect("banco corrompido deve ser recuperado com sucesso");

        // 5. Confere recuperação dos dados e integridade
        let valor = caminhos::ler_config(&db_recuperado.0, "teste_boot_recuperacao")
            .await
            .expect("deve ler config do banco recuperado");
        assert_eq!(valor, Some("valor_ok".to_string()));
        assert!(quick_check(&db_recuperado.0).await.is_ok());

        // 6. Confere que o estado danificado anterior foi movido para pre-restauracao
        let pasta_pre = pasta_backups.join("pre-restauracao");
        assert!(pasta_pre.exists());
        let tem_pastas = std::fs::read_dir(&pasta_pre).unwrap().any(|e| e.unwrap().path().is_dir());
        assert!(tem_pastas, "estado corrompido deve estar preservado em pre-restauracao");

        db_recuperado.0.close().await;
    }

    #[tokio::test]
    async fn banco_com_quick_check_falho_no_boot_e_recuperado() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        let db_inicial = conectar_com_escolha(dir, |_| true).await.expect("banco inicial deve criar");
        caminhos::gravar_config(&db_inicial.0, "teste_quick_check", "valor_salvo")
            .await
            .expect("gravação de config deve suceder");
        db_inicial.0.close().await;

        let pasta_backups = dir.join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        let backup_valido = pasta_backups.join("planejador_backup_20261009_1000.db");
        std::fs::copy(dir.join("planejador.db"), &backup_valido).unwrap();

        // Corrompe bytes no meio do arquivo (mantendo o cabeçalho SQLite de 100 bytes)
        let mut bytes = std::fs::read(dir.join("planejador.db")).unwrap();
        let fim = 300.min(bytes.len());
        for b in &mut bytes[100..fim] {
            *b = 0xFF;
        }
        std::fs::write(dir.join("planejador.db"), bytes).unwrap();

        let db_recuperado =
            conectar_com_escolha(dir, |_| true).await.expect("banco com integridade corrompida deve ser recuperado");

        let valor = caminhos::ler_config(&db_recuperado.0, "teste_quick_check").await.unwrap();
        assert_eq!(valor, Some("valor_salvo".to_string()));
        assert!(quick_check(&db_recuperado.0).await.is_ok());

        db_recuperado.0.close().await;
    }

    #[tokio::test]
    async fn recuperacao_por_backup_mantem_a_troca_que_deu_certo() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        let db_inicial = conectar_com_escolha(dir, |_| true).await.expect("banco inicial deve criar");
        db_inicial.0.close().await;

        let pasta_backups = dir.join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        let backup_valido = pasta_backups.join("planejador_backup_20261009_1000.db");
        std::fs::copy(dir.join("planejador.db"), &backup_valido).unwrap();

        // Corrompe bytes no meio do arquivo (mantendo o cabeçalho SQLite de 100 bytes)
        let mut bytes = std::fs::read(dir.join("planejador.db")).unwrap();
        let fim = 300.min(bytes.len());
        for b in &mut bytes[100..fim] {
            *b = 0xFF;
        }
        std::fs::write(dir.join("planejador.db"), bytes).unwrap();

        let cofre: Arc<dyn CofreBanco> = Arc::new(banco_cifrado::CofreSemChave);
        let aberto = abrir_apos_troca(dir, cofre, |_| true, Some(Ok(ResultadoDaTroca::Cifrado)))
            .await
            .expect("banco com integridade corrompida deve ser recuperado");

        assert_eq!(aberto.troca, Some(Ok(ResultadoDaTroca::Cifrado)));

        aberto.db.0.close().await;
    }

    #[tokio::test]
    async fn troca_que_falhou_sem_banco_na_pasta_nao_cria_banco_vazio() {
        // Troca falhou e o banco guardado também não voltou: abrir criaria um `planejador.db` vazio e o app
        // começaria sem dados, com a cópia real só em `pre-restauracao/`. O boot tem de parar sem criar nada.
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        let cofre: Arc<dyn CofreBanco> = Arc::new(banco_cifrado::CofreSemChave);
        let falha = ProtecaoErro::from(crate::protecao::erro::Codigo::MigracaoBancoFalhou);
        let resultado = abrir_apos_troca(dir, cofre, |_| true, Some(Err(falha))).await;

        assert!(resultado.is_err(), "o boot deve parar quando a troca falhou e não há banco na pasta");
        assert!(!dir.join("planejador.db").exists(), "nenhum banco vazio pode ser criado");
    }

    #[tokio::test]
    async fn banco_corrompido_recusa_restauracao_devolve_erro_com_pasta_backups() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();

        let db_inicial = conectar_com_escolha(dir, |_| true).await.unwrap();
        db_inicial.0.close().await;

        let pasta_backups = dir.join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        let backup_valido = pasta_backups.join("planejador_backup_20261009_1000.db");
        std::fs::copy(dir.join("planejador.db"), &backup_valido).unwrap();

        std::fs::write(dir.join("planejador.db"), b"corrompido").unwrap();

        let err = conectar_com_escolha(dir, |_| false).await.unwrap_err();
        assert!(err.contains("cancelada") || err.contains("recusada"));
        assert!(err.contains("backups"));
    }

    // Caixa de entrada (0027) ───────────────────────────────────────────────
    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        migrar(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn caixa_movimentos_e_append_only() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, motivo, automatico)              VALUES ('mover', 'Caixa de entrada/a.jpg', '2026/Contas/OUT/Alimentação/a pago.jpg', ?, 'teste', 1)",
        )
        .bind("a".repeat(64))
        .execute(&pool)
        .await
        .unwrap();
        let upd = sqlx::query("UPDATE caixa_movimentos SET motivo = 'x'").execute(&pool).await;
        assert!(upd.unwrap_err().to_string().contains("append-only"));
        let del = sqlx::query("DELETE FROM caixa_movimentos").execute(&pool).await;
        assert!(del.unwrap_err().to_string().contains("append-only"));
    }

    #[tokio::test]
    async fn caixa_movimentos_recusa_centavo_fracionario_e_negativo() {
        let pool = pool_migrado().await;
        for valor in [12.5_f64, -1.0] {
            let r = sqlx::query(
                "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, motivo, automatico, valor_centavos)                  VALUES ('mover', 'o', 'd', ?, 'm', 1, ?)",
            )
            .bind("b".repeat(64))
            .bind(valor)
            .execute(&pool)
            .await;
            assert!(r.is_err(), "valor {valor} deveria ser recusado");
        }
    }

    #[tokio::test]
    async fn caixa_movimentos_desfazer_exige_o_id_desfeito() {
        let pool = pool_migrado().await;
        let r = sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, motivo, automatico)              VALUES ('desfazer', 'd', 'o', ?, 'm', 0)",
        )
        .bind("c".repeat(64))
        .execute(&pool)
        .await;
        assert!(r.is_err());
    }

    #[tokio::test]
    async fn caixa_regras_recusa_categoria_suja_e_gasto_sem_categoria() {
        let pool = pool_migrado().await;
        for (tipo, categoria) in [
            ("gasto", Some("Ali/mentação")),
            ("gasto", Some("..")),
            ("gasto", Some("a:b")),
            ("gasto", None),
            ("nao_gasto", Some("X")),
        ] {
            let r = sqlx::query(
                "INSERT INTO caixa_regras (destinatario_chave, destinatario_nome, tipo, categoria) VALUES ('k', 'K', ?, ?)",
            )
            .bind(tipo)
            .bind(categoria)
            .execute(&pool)
            .await;
            assert!(r.is_err(), "{tipo}/{categoria:?} deveria ser recusado");
        }
    }

    #[tokio::test]
    async fn caixa_regras_vem_com_as_sementes_nao_gasto() {
        let pool = pool_migrado().await;
        let chaves: Vec<String> =
            sqlx::query_scalar("SELECT destinatario_chave FROM caixa_regras WHERE tipo = 'nao_gasto' ORDER BY 1")
                .fetch_all(&pool)
                .await
                .unwrap();
        for k in ["corretora exemplo distribuidora", "corretora exemplo dtvm", "credito imobiliario exemplo", "financiamento imobiliario exemplo", "poupanca programada exemplo", "titular"]
        {
            assert!(chaves.contains(&k.to_string()), "falta a semente {k}");
        }
    }

    #[tokio::test]
    async fn migracao_0041_cria_a_tabela_e_reverter_volta_a_0040() {
        let pool = pool_migrado().await;
        reverter_migracao_0046(&pool).await;
        reverter_migracao_0045(&pool).await;
        reverter_migracao_0044(&pool).await;
        reverter_migracao_0043(&pool).await;
        reverter_migracao_0042(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(41));

        let tem_tabela: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'caixa_contracheques_tirados'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_tabela, 1, "tabela caixa_contracheques_tirados deve existir na 0041");

        reverter_migracao_0041(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(40));

        let tem_tabela_pos_reverter: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'caixa_contracheques_tirados'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_tabela_pos_reverter, 0, "tabela caixa_contracheques_tirados deve ser removida após reversão");

        migrar(&pool).await.unwrap();
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(versao_maxima_migrator()));
    }

    #[tokio::test]
    async fn migracao_0042_cria_a_tabela_e_reverter_volta_a_0041() {
        let pool = pool_migrado().await;
        reverter_migracao_0046(&pool).await;
        reverter_migracao_0045(&pool).await;
        reverter_migracao_0044(&pool).await;
        reverter_migracao_0043(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(42));

        let tem_tabela: i64 =
            sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'renda_extra'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(tem_tabela, 1, "tabela renda_extra deve existir na 0042");

        reverter_migracao_0042(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(41));

        let tem_tabela_pos_reverter: i64 =
            sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'renda_extra'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(tem_tabela_pos_reverter, 0, "tabela renda_extra deve ser removida após reversão");

        migrar(&pool).await.unwrap();
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(versao_maxima_migrator()));
    }

    #[tokio::test]
    async fn migracao_0043_cria_a_tabela_e_reverter_volta_a_0042() {
        let pool = pool_migrado().await;
        reverter_migracao_0046(&pool).await;
        reverter_migracao_0045(&pool).await;
        reverter_migracao_0044(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(43));

        let tem_tabela: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'renda_extra_candidatos'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_tabela, 1, "tabela renda_extra_candidatos deve existir na 0043");

        reverter_migracao_0043(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(42));

        let tem_tabela_pos_reverter: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'renda_extra_candidatos'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_tabela_pos_reverter, 0, "tabela renda_extra_candidatos deve ser removida após reversão");

        migrar(&pool).await.unwrap();
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(versao_maxima_migrator()));
    }

    #[tokio::test]
    async fn migracao_0045_troca_o_indice_e_reverter_volta_a_0044() {
        let pool = pool_migrado().await;
        reverter_migracao_0046(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(45));

        let tem_novo: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_contas_historico_chave_entidade'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_novo, 1, "índice novo deve existir na 0045");

        reverter_migracao_0045(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(44));

        let tem_antigo: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_contas_historico_chave_natural'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_antigo, 1, "índice antigo deve voltar após reversão da 0045");

        migrar(&pool).await.unwrap();
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(versao_maxima_migrator()));
    }

    #[tokio::test]
    async fn migracao_0045_deduplica_historico_com_mesma_entidade_chave() {
        let pool = pool_migrado().await;
        reverter_migracao_0046(&pool).await;
        reverter_migracao_0045(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(44));

        // Duplicata vinda de renomeação no dicionário: mesma entidade_chave, nomes diferentes.
        sqlx::query(
            "INSERT INTO contas_historico (entidade_chave, entidade_nome, categoria, competencia_ano, competencia_mes, parcela) \
             VALUES ('luz', 'Luz', 'Moradia', '2026', 'MAI', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO contas_historico (entidade_chave, entidade_nome, categoria, competencia_ano, competencia_mes, parcela) \
             VALUES ('luz', 'Energia', 'Moradia', '2026', 'MAI', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Duas linhas com entidade_chave NULL e nomes distintos não podem ser deduplicadas.
        sqlx::query(
            "INSERT INTO contas_historico (entidade_chave, entidade_nome, categoria, competencia_ano, competencia_mes, parcela) \
             VALUES (NULL, 'Avulso A', 'Outros', '2026', 'MAI', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO contas_historico (entidade_chave, entidade_nome, categoria, competencia_ano, competencia_mes, parcela) \
             VALUES (NULL, 'Avulso B', 'Outros', '2026', 'MAI', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        migrar(&pool).await.expect("migração 0045 deve deduplicar duplicatas pré-existentes sem falhar");
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(versao_maxima_migrator()));

        let nomes_luz: Vec<String> =
            sqlx::query_scalar("SELECT entidade_nome FROM contas_historico WHERE entidade_chave = 'luz'")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(nomes_luz, vec!["Energia".to_string()], "deve manter apenas o registro mais recente (MAX(id))");

        let qtd_nulos: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM contas_historico WHERE entidade_chave IS NULL AND competencia_ano = '2026' AND competencia_mes = 'MAI'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(qtd_nulos, 2, "registros sem entidade_chave continuam preservados");
    }

    #[tokio::test]
    async fn migracao_0046_cria_indice_parcial_e_reverter_volta_a_0045() {
        let pool = pool_migrado().await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(46));

        let tem_indice: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_valores_extraidos_contracheque_ano'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_indice, 1, "índice parcial deve existir na 0046");

        let plano_contracheque: Vec<(i64, i64, i64, String)> = sqlx::query_as(
            "EXPLAIN QUERY PLAN SELECT mes_referencia, liquido_centavos, decomposicao_json FROM valores_extraidos \
             WHERE ano_referencia = '2026' AND mes_referencia IS NOT NULL AND liquido_centavos IS NOT NULL \
             AND decomposicao_json IS NOT NULL ORDER BY chave_relativa",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(
            plano_contracheque.iter().any(|(_, _, _, detalhe)| detalhe.contains("idx_valores_extraidos_contracheque_ano")),
            "contracheque_do_ano deve usar idx_valores_extraidos_contracheque_ano: {plano_contracheque:?}"
        );

        let plano_extras: Vec<(i64, i64, i64, String)> = sqlx::query_as(
            "EXPLAIN QUERY PLAN SELECT substr(data_recebimento, 6, 2), COALESCE(SUM(valor_centavos), 0) \
             FROM receitas_extras WHERE desfeito_em IS NULL AND data_recebimento >= '2026-01-01' \
             AND data_recebimento < '2027-01-01' GROUP BY substr(data_recebimento, 6, 2)",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(
            plano_extras.iter().any(|(_, _, _, detalhe)| detalhe.contains("idx_receitas_extras_data_ativas")),
            "range sargável de receitas_extras deve usar idx_receitas_extras_data_ativas: {plano_extras:?}"
        );

        reverter_migracao_0046(&pool).await;
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(45));

        let tem_indice_pos: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_valores_extraidos_contracheque_ano'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tem_indice_pos, 0, "índice parcial deve sair após reversão da 0046");

        migrar(&pool).await.unwrap();
        assert_eq!(versao_maxima_aplicada(&pool).await.unwrap(), Some(versao_maxima_migrator()));
    }

    #[test]
    fn migracoes_no_disco_estao_em_lf() {
        // O sqlx guarda o checksum do texto: com CRLF
        // o banco real, criado com LF, não abre ("migration 1 was previously applied but has been modified").
        let pasta = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        for e in std::fs::read_dir(pasta).unwrap().flatten() {
            let bytes = std::fs::read(e.path()).unwrap();
            assert!(
                !bytes.contains(&b'\r'),
                "{:?} está com CRLF; rode: sed -i 's/\\r$//' src-tauri/migrations/*.sql",
                e.file_name()
            );
        }
    }

    #[tokio::test]
    async fn recuperar_no_boot_com_banco_aberto_corrompido_usa_backup_cifrado_do_cofre() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let chave = ChaveBanco::de_bytes([0x77; 32]);
        let cofre: Arc<dyn CofreBanco> = Arc::new(crate::backup::restauracao::tests::CofreEmMemoria(chave.clone()));

        let aberto = conectar_com_cofre(dir, Arc::clone(&cofre), |_| true).await.unwrap();
        aberto.db.0.close().await;

        let backup_cifrado = dir.join("backups").join("planejador_backup_20261009_1200.db");
        std::fs::create_dir_all(backup_cifrado.parent().unwrap()).unwrap();
        let opts_bkp = banco_cifrado::com_chave(
            SqliteConnectOptions::new().filename(&backup_cifrado).create_if_missing(true),
            Some(&chave),
        );
        let pool_bkp = SqlitePoolOptions::new().max_connections(1).connect_with(opts_bkp).await.unwrap();
        migrar(&pool_bkp).await.unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('recuperado_cofre', 'sim')")
            .execute(&pool_bkp)
            .await
            .unwrap();
        pool_bkp.close().await;

        // Banco atual em claro (como após `decifrar`), mas corrompido após o cabeçalho SQLite.
        let mut bytes = std::fs::read(dir.join("planejador.db")).unwrap();
        let fim = 300.min(bytes.len());
        for b in &mut bytes[100..fim] {
            *b = 0xFF;
        }
        std::fs::write(dir.join("planejador.db"), bytes).unwrap();
        let _ = std::fs::remove_file(dir.join("planejador.db-wal"));
        let _ = std::fs::remove_file(dir.join("planejador.db-shm"));

        let recuperado = conectar_com_cofre(dir, Arc::clone(&cofre), |_| true)
            .await
            .expect("boot com banco aberto corrompido deve recuperar backup cifrado usando o cofre");
        assert!(recuperado.chave.is_some(), "o backup restaurado era cifrado e reabriu com a chave");
        let val = caminhos::ler_config(&recuperado.db.0, "recuperado_cofre").await.unwrap();
        assert_eq!(val.as_deref(), Some("sim"));
        recuperado.db.0.close().await;
    }
}
