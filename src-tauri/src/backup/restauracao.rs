//! Validação e preparação de restauração de backups.
//!
//! Restauração segura em duas fases:
//! 1. Validação estrita e cópia segura (`preparar_restauracao`) para `planejador.restaurar`.
//! 2. Aplicação no próximo boot antes de abrir o pool SQLite (`db::conectar`).

use std::path::{Path, PathBuf};

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use crate::backup::retencao::aplicar_retencao_pre_restauracao;
use crate::protecao::banco_cifrado::{com_chave, estado_do_arquivo, ChaveBanco, EstadoDoArquivo};

/// Informações do backup após validação bem-sucedida.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InfoBackup {
    pub caminho: PathBuf,
    pub tamanho_bytes: u64,
    pub versao_schema: i64,
    pub data_hora: Option<chrono::NaiveDateTime>,
}

impl InfoBackup {
    pub fn nome(&self) -> &str {
        self.caminho.file_name().and_then(|n| n.to_str()).unwrap_or("")
    }
}

/// Valida um arquivo de backup conforme as regras de segurança e integridade:
/// 1. Abre em modo somente leitura (sem criar arquivo inexistente).
/// 2. Executa `PRAGMA integrity_check` completo (deve devolver exatamente "ok").
/// 3. Confere a presença da tabela fundamental `app_config`.
/// 4. Confere se a versão máxima de schema em `_sqlx_migrations` é menor ou igual
///    à versão suportada pelo binário atual (recusa backups de versão futura).
#[cfg(test)]
pub async fn validar_backup(caminho: &Path) -> Result<InfoBackup, String> {
    validar_backup_com_chave(caminho, None).await
}

fn chave_efetiva_para_estado(
    estado: EstadoDoArquivo,
    chave: Option<&ChaveBanco>,
) -> Result<Option<&ChaveBanco>, String> {
    match estado {
        // Backup em texto claro nunca deve receber `PRAGMA key`, mesmo quando a sessão atual está cifrada.
        EstadoDoArquivo::Aberto | EstadoDoArquivo::Ausente => Ok(None),
        EstadoDoArquivo::Cifrado => {
            if chave.is_none() {
                Err("backup cifrado: precisa da chave do banco, que está no Cofre do Windows".into())
            } else {
                Ok(chave)
            }
        }
    }
}

/// Mesma validação, abrindo com a chave do banco cifrado. Backup do dia de um banco cifrado sai cifrado com a
/// mesma chave (`VACUUM INTO` no SQLCipher), então sem ela o `integrity_check` falha com «file is not a database».
pub async fn validar_backup_com_chave(caminho: &Path, chave: Option<&ChaveBanco>) -> Result<InfoBackup, String> {
    let caminho_buf = caminho.to_path_buf();
    let (tamanho_bytes, estado) =
        crate::concorrencia::bloqueante_com_vaga(move || -> Result<(u64, EstadoDoArquivo), String> {
            if !caminho_buf.exists() || !caminho_buf.is_file() {
                return Err(format!("arquivo de backup não encontrado: {caminho_buf:?}"));
            }
            let meta = std::fs::metadata(&caminho_buf)
                .map_err(|e| format!("não foi possível ler metadados do backup {caminho_buf:?}: {e}"))?;
            let tamanho_bytes = meta.len();
            if tamanho_bytes == 0 {
                return Err("arquivo de backup está vazio (0 bytes)".into());
            }
            let estado = estado_do_arquivo(&caminho_buf)
                .map_err(|e| format!("falha ao inspecionar arquivo de backup {caminho_buf:?}: {e}"))?;
            Ok((tamanho_bytes, estado))
        })
        .await??;

    // Sem a chave o SQLCipher abre a conexão e só falha na primeira leitura: dizer «cifrado» antes, para a lista
    // não chamar de corrompido um backup que só está cifrado. E em backup em texto claro, nunca aplicar `PRAGMA key`.
    let chave_efetiva = chave_efetiva_para_estado(estado, chave)?;
    let opts = com_chave(
        SqliteConnectOptions::new().filename(caminho).read_only(true).create_if_missing(false),
        chave_efetiva,
    );

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .map_err(|e| format!("falha ao abrir banco de backup: {e}"))?;

    // 1. Checagem de integridade completa (PRAGMA integrity_check)
    let checagem: Result<Vec<String>, _> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&pool).await;

    match checagem {
        Ok(linhas) => {
            if linhas.is_empty() {
                pool.close().await;
                return Err("integridade do backup comprometida: sem retorno de integrity_check".into());
            }
            if linhas.len() != 1 || linhas[0] != "ok" {
                let detalhe = linhas.join("; ");
                pool.close().await;
                return Err(format!("integridade do backup comprometida: {detalhe}"));
            }
        }
        Err(e) => {
            pool.close().await;
            return Err(format!("falha ao verificar integridade do backup: {e}"));
        }
    }

    // 2. Tabela app_config presente
    let app_config_existe: Option<i64> =
        match sqlx::query_scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_config'")
            .fetch_optional(&pool)
            .await
        {
            Ok(res) => res,
            Err(e) => {
                pool.close().await;
                return Err(format!("falha ao verificar tabela app_config: {e}"));
            }
        };

    if app_config_existe.is_none() {
        pool.close().await;
        return Err("tabela app_config não encontrada no backup".into());
    }

    // 3. Versão máxima em _sqlx_migrations <= versão suportada pelo binário
    let versao_banco = match crate::db::versao_maxima_aplicada(&pool).await {
        Ok(v) => v.unwrap_or(0),
        Err(e) => {
            pool.close().await;
            return Err(format!("falha ao consultar versão de _sqlx_migrations: {e}"));
        }
    };

    let versao_binario = crate::db::versao_maxima_migrator();
    if versao_banco > versao_binario {
        pool.close().await;
        return Err(format!(
            "backup foi gerado por uma versão mais recente do aplicativo (versão do banco: {versao_banco}, versão suportada: {versao_binario})"
        ));
    }

    pool.close().await;

    let nome = caminho.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let data_hora = crate::backup::retencao::extrair_data_hora(nome)
        .or_else(|| crate::backup::retencao::extrair_data_hora_pre_migracao(nome))
        .or_else(|| extrair_data_hora_pre_restauracao(caminho));

    Ok(InfoBackup { caminho: caminho.to_path_buf(), tamanho_bytes, versao_schema: versao_banco, data_hora })
}

/// Extrai a data/hora de backup pré-restauração a partir do nome do diretório pai.
pub(crate) fn extrair_data_hora_pre_restauracao(caminho: &Path) -> Option<chrono::NaiveDateTime> {
    let pai = caminho.parent()?.file_name()?.to_str()?;
    crate::backup::retencao::extrair_data_hora_pre_restauracao_nome(pai)
}

/// Varre subpastas da pasta de backups procurando um arquivo com o nome indicado.
fn buscar_arquivo_em_arvore(pasta: &Path, nome_alvo: &std::ffi::OsStr) -> Result<PathBuf, String> {
    let mut encontrados = Vec::new();
    let mut a_visitar = vec![pasta.to_path_buf()];

    while let Some(dir) = a_visitar.pop() {
        let Ok(entradas) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entrada in entradas.flatten() {
            let p = entrada.path();
            if p.is_dir() {
                a_visitar.push(p);
            } else if p.is_file() && p.file_name() == Some(nome_alvo) {
                encontrados.push(p);
            }
        }
    }

    if encontrados.is_empty() {
        Err(format!("arquivo de backup {nome_alvo:?} não encontrado na pasta de backups"))
    } else if encontrados.len() == 1 {
        Ok(encontrados.into_iter().next().unwrap())
    } else {
        encontrados.sort_by(|a, b| {
            let m_a = a.metadata().and_then(|m| m.modified()).ok();
            let m_b = b.metadata().and_then(|m| m.modified()).ok();
            m_b.cmp(&m_a)
        });
        Ok(encontrados.into_iter().next().unwrap())
    }
}

/// Valida e resolve com segurança o caminho do arquivo de backup solicitado:
/// - Rejeita `..` no caminho.
/// - Aceita nome de arquivo relativo ou absoluto contanto que pertença à pasta de backups permitida.
/// - Canonicaliza e exige prefixo da pasta raiz permitida (perfil).
fn resolver_caminho_backup(pasta_backups: &Path, backup: &Path) -> Result<PathBuf, String> {
    let backup_str = backup.to_string_lossy();
    if backup_str.contains("..") {
        return Err("caminho de backup não pode conter '..' ".into());
    }

    if !pasta_backups.exists() || !pasta_backups.is_dir() {
        return Err(format!("pasta de backups não existe: {pasta_backups:?}"));
    }

    let raiz_canon =
        pasta_backups.canonicalize().map_err(|e| format!("não foi possível resolver pasta de backups: {e}"))?;

    let candidato = if backup.is_absolute() {
        backup.to_path_buf()
    } else {
        let direto = pasta_backups.join(backup);
        // Nome com pasta (`pre-restauracao/<ts>/planejador.db`) aponta um arquivo só: se sumiu, buscar
        // pelo nome solto restauraria outra pasta com o mesmo `planejador.db`.
        if direto.exists() || backup.components().count() > 1 {
            direto
        } else {
            let nome_procurado = backup.file_name().ok_or_else(|| "nome de backup inválido".to_string())?;
            buscar_arquivo_em_arvore(pasta_backups, nome_procurado)?
        }
    };

    if !candidato.exists() {
        return Err(format!("arquivo de backup não encontrado: {candidato:?}"));
    }

    let candidato_canon =
        candidato.canonicalize().map_err(|e| format!("não foi possível canonicalizar arquivo de backup: {e}"))?;

    if !candidato_canon.starts_with(&raiz_canon) {
        return Err(format!("arquivo de backup está fora da pasta de backups permitida: {candidato_canon:?}"));
    }

    if !candidato_canon.is_file() {
        return Err(format!("caminho indicado não é um arquivo: {candidato_canon:?}"));
    }

    if candidato_canon.to_string_lossy().ends_with(".parcial") {
        return Err("arquivos temporários .parcial não podem ser restaurados".into());
    }

    Ok(candidato_canon)
}

/// Prepara a restauração do banco:
/// 1. Resolve com segurança o arquivo dentro da pasta de backups.
/// 2. Valida o backup (integridade, app_config, versão de schema).
/// 3. Copia para `planejador.restaurar.parcial` e renomeia para `planejador.restaurar`.
#[cfg(test)]
pub async fn preparar_restauracao(dados: &Path, backup: impl AsRef<Path>) -> Result<PathBuf, String> {
    preparar_restauracao_com_chave(dados, backup, None).await
}

/// Com o banco cifrado em uso, os backups do dia estão cifrados com a chave dele: validar e copiar precisam dela.
#[cfg(test)]
pub async fn preparar_restauracao_com_chave(
    dados: &Path,
    backup: impl AsRef<Path>,
    chave: Option<&ChaveBanco>,
) -> Result<PathBuf, String> {
    preparar_restauracao_com_cofre(dados, backup, chave, None).await
}

/// Mesma preparação de restauração, consultando o `cofre` sob demanda se a sessão estiver sem chave e o backup
/// estiver cifrado.
pub async fn preparar_restauracao_com_cofre(
    dados: &Path,
    backup: impl AsRef<Path>,
    chave: Option<&ChaveBanco>,
    cofre: Option<&std::sync::Arc<dyn crate::protecao::banco_cifrado::CofreBanco>>,
) -> Result<PathBuf, String> {
    let pasta_backups = crate::backup::destino_padrao_em(dados);
    let backup_buf = backup.as_ref().to_path_buf();
    let (caminho_backup, estado) =
        crate::concorrencia::bloqueante_com_vaga(move || -> Result<(PathBuf, EstadoDoArquivo), String> {
            let caminho = resolver_caminho_backup(&pasta_backups, &backup_buf)?;
            let estado = estado_do_arquivo(&caminho)
                .map_err(|e| format!("falha ao inspecionar arquivo de backup {caminho:?}: {e}"))?;
            Ok((caminho, estado))
        })
        .await??;

    let chave_do_cofre = if chave.is_none() && estado == EstadoDoArquivo::Cifrado {
        if let Some(c) = cofre {
            let c = std::sync::Arc::clone(c);
            match crate::concorrencia::bloqueante_com_vaga(move || c.ler()).await? {
                Ok(k) => k,
                Err(_) => {
                    tracing::warn!("não foi possível consultar o Cofre para restaurar backup cifrado");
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

    validar_backup_com_chave(&caminho_backup, chave_efetiva).await?;

    let pendente_parcial = dados.join("planejador.restaurar.parcial");
    let pendente_final = dados.join("planejador.restaurar");

    copiar_com_wal(&caminho_backup, &pendente_parcial, chave_efetiva).await?;

    let para_parcial = pendente_parcial.clone();
    let para_final = pendente_final.clone();

    crate::concorrencia::bloqueante_com_vaga(move || -> Result<(), String> {
        let _ = std::fs::remove_file(&para_final);
        std::fs::rename(&para_parcial, &para_final).map_err(|e| {
            let _ = std::fs::remove_file(&para_parcial);
            format!("falha ao renomear {:?} para {:?}: {e}", para_parcial, para_final)
        })?;
        Ok(())
    })
    .await??;

    Ok(pendente_final)
}

/// Copia o backup para `para` num arquivo só. A pasta de pré-restauração guarda o `-wal` do app que saiu
/// sem checkpoint (`app.restart()`): copiar só o `.db` perderia o que estava nele, então com `-wal` ao lado
/// o arquivo sai de um `VACUUM INTO`; sem ele, cópia byte a byte.
async fn copiar_com_wal(de: &Path, para: &Path, chave: Option<&ChaveBanco>) -> Result<(), String> {
    let de_check = de.to_path_buf();
    let (tem_wal, estado) =
        crate::concorrencia::bloqueante_com_vaga(move || -> Result<(bool, EstadoDoArquivo), String> {
            let mut wal = de_check.as_os_str().to_owned();
            wal.push("-wal");
            let tem_wal = std::fs::metadata(PathBuf::from(wal)).is_ok_and(|m| m.len() > 0);
            let estado = estado_do_arquivo(&de_check)
                .map_err(|e| format!("falha ao inspecionar arquivo de backup {de_check:?}: {e}"))?;
            Ok((tem_wal, estado))
        })
        .await??;

    let chave_efetiva = chave_efetiva_para_estado(estado, chave)?;

    let (de_copia, para_copia) = (de.to_path_buf(), para.to_path_buf());
    if !tem_wal {
        return crate::concorrencia::bloqueante_com_vaga(move || {
            let _ = std::fs::remove_file(&para_copia);
            std::fs::copy(&de_copia, &para_copia).map(|_| ()).map_err(|e| {
                let _ = std::fs::remove_file(&para_copia);
                format!("falha ao copiar backup para {para_copia:?}: {e}")
            })
        })
        .await?;
    }

    // `VACUUM INTO` recusa destino que já existe (sobra de uma tentativa anterior).
    crate::concorrencia::bloqueante_com_vaga(move || {
        let _ = std::fs::remove_file(&para_copia);
    })
    .await?;
    let opts =
        com_chave(SqliteConnectOptions::new().filename(de).read_only(true).create_if_missing(false), chave_efetiva);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .map_err(|e| format!("falha ao abrir banco de backup: {e}"))?;
    let vacuo = sqlx::query("VACUUM INTO ?").bind(para.to_string_lossy().as_ref()).execute(&pool).await;
    pool.close().await;
    vacuo.map(|_| ()).map_err(|e| {
        let _ = std::fs::remove_file(para);
        format!("falha ao copiar backup para {para:?}: {e}")
    })
}

/// Aplica a restauração pendente se `planejador.restaurar` existir no diretório de dados:
/// - Move o estado atual (`planejador.db`, `-wal`, `-shm`) para `backups/pre-restauracao/<AAAAMMDD_HHMM>/`
/// - Aplica a política de retenção em `pre-restauracao` (mantém as 3 pastas mais recentes)
/// - Renomeia `planejador.restaurar` para `planejador.db`
/// - Garante que nenhum `-wal` ou `-shm` residual permaneça no diretório de dados
///
/// Retorna `Ok(true)` se restaurou, `Ok(false)` se não havia restauração pendente.
pub fn aplicar_restauracao_pendente(dados: &Path) -> Result<bool, String> {
    aplicar_restauracao_pendente_em(dados, chrono::Local::now())
}

/// Versão parametrizada com timestamp para testes determinísticos.
pub fn aplicar_restauracao_pendente_em(dados: &Path, agora: chrono::DateTime<chrono::Local>) -> Result<bool, String> {
    aplicar_restauracao_pendente_com(dados, agora, &instalar_pendente)
}

fn instalar_pendente(pendente: &Path, caminho_db: &Path) -> Result<(), String> {
    let _ = std::fs::remove_file(caminho_db);
    if std::fs::rename(pendente, caminho_db).is_err() {
        std::fs::copy(pendente, caminho_db)
            .map_err(|e| format!("falha ao copiar arquivo pendente {pendente:?} para {caminho_db:?}: {e}"))?;
        let _ = std::fs::remove_file(pendente);
    }
    Ok(())
}

/// Igual a `aplicar_restauracao_pendente_em`, com `instalar` injetável para testar falha na substituição.
pub(crate) fn aplicar_restauracao_pendente_com(
    dados: &Path,
    agora: chrono::DateTime<chrono::Local>,
    instalar: &dyn Fn(&Path, &Path) -> Result<(), String>,
) -> Result<bool, String> {
    let pendente = dados.join("planejador.restaurar");
    if !pendente.exists() {
        return Ok(false);
    }

    let caminho_db = dados.join("planejador.db");
    let caminho_wal = dados.join("planejador.db-wal");
    let caminho_shm = dados.join("planejador.db-shm");
    let caminho_alt_wal = dados.join("planejador-wal");
    let caminho_alt_shm = dados.join("planejador-shm");

    let pasta_pre = crate::backup::destino_padrao_em(dados).join("pre-restauracao");
    let pasta_guardada = guardar_banco_atual(dados, agora)?;

    // Garante que nenhum -wal ou -shm residual permaneça no diretório de dados
    let _ = std::fs::remove_file(&caminho_wal);
    let _ = std::fs::remove_file(&caminho_shm);
    let _ = std::fs::remove_file(&caminho_alt_wal);
    let _ = std::fs::remove_file(&caminho_alt_shm);

    // Renomeia o arquivo pendente para planejador.db; se falhar, devolve o banco guardado.
    if let Err(erro) = instalar(&pendente, &caminho_db) {
        let _ = std::fs::remove_file(&caminho_db);
        if let Some(pasta) = pasta_guardada {
            if let Err(erro_rollback) = devolver_banco_guardado(dados, &pasta) {
                return Err(format!("{erro}; falha também ao restaurar banco anterior: {erro_rollback}"));
            }
        }
        return Err(erro);
    }

    // Limpa eventual .parcial residual
    let _ = std::fs::remove_file(dados.join("planejador.restaurar.parcial"));

    // Aplica política de retenção em pre-restauracao (mantém os 3 mais recentes)
    if pasta_pre.exists() {
        let _ = aplicar_retencao_pre_restauracao(&pasta_pre);
    }

    Ok(true)
}

/// Move o estado atual (`planejador.db`, `-wal`, `-shm`) para `backups/pre-restauracao/<AAAAMMDD_HHMM>/` e devolve
/// a pasta; `None` se não havia nada para guardar. É o que a restauração e a troca do banco cifrado fazem antes de
/// colocar outro arquivo no lugar: o `-wal` vai junto, porque `app.restart()` sai sem checkpoint.
pub(crate) fn guardar_banco_atual(
    dados: &Path,
    agora: chrono::DateTime<chrono::Local>,
) -> Result<Option<PathBuf>, String> {
    guardar_banco_atual_com(dados, agora, &mover_se_existir)
}

/// Igual a `guardar_banco_atual`, com o `mover` injetável para os testes provarem a falha no meio.
pub(crate) fn guardar_banco_atual_com(
    dados: &Path,
    agora: chrono::DateTime<chrono::Local>,
    mover: &dyn Fn(&Path, &Path) -> Result<(), String>,
) -> Result<Option<PathBuf>, String> {
    let arquivos = ["planejador.db", "planejador.db-wal", "planejador.db-shm", "planejador-wal", "planejador-shm"];
    if !arquivos.iter().any(|nome| dados.join(nome).exists()) {
        return Ok(None);
    }
    let pasta_pre = crate::backup::destino_padrao_em(dados).join("pre-restauracao");
    let ts = agora.format("%Y%m%d_%H%M").to_string();
    let mut destino_pasta = pasta_pre.join(&ts);
    let mut i = 1;
    while destino_pasta.exists() {
        destino_pasta = pasta_pre.join(format!("{ts}_{i}"));
        i += 1;
    }
    std::fs::create_dir_all(&destino_pasta)
        .map_err(|e| format!("não foi possível criar pasta de pré-restauração {destino_pasta:?}: {e}"))?;
    for nome in arquivos {
        if let Err(erro) = mover(&dados.join(nome), &destino_pasta.join(nome)) {
            // O que já saiu volta: sem o `.db` no lugar, o próximo boot abriria um banco vazio.
            let _ = devolver_banco_guardado(dados, &destino_pasta);
            return Err(erro);
        }
    }
    Ok(Some(destino_pasta))
}

/// Desfaz `guardar_banco_atual` quando o arquivo novo não entrou no lugar.
pub(crate) fn devolver_banco_guardado(dados: &Path, pasta: &Path) -> Result<(), String> {
    for nome in ["planejador.db", "planejador.db-wal", "planejador.db-shm", "planejador-wal", "planejador-shm"] {
        mover_se_existir(&pasta.join(nome), &dados.join(nome))?;
    }
    let _ = std::fs::remove_dir(pasta);
    Ok(())
}

fn mover_se_existir(origem: &Path, destino: &Path) -> Result<(), String> {
    if !origem.exists() {
        return Ok(());
    }
    if std::fs::rename(origem, destino).is_err() {
        std::fs::copy(origem, destino).map_err(|e| format!("falha ao copiar {origem:?} para {destino:?}: {e}"))?;
        std::fs::remove_file(origem)
            .map_err(|e| format!("falha ao remover arquivo de origem após cópia {origem:?}: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    #[test]
    fn guardar_banco_atual_que_falha_no_meio_devolve_o_que_ja_moveu() {
        use chrono::TimeZone;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("planejador.db"), b"banco").unwrap();
        std::fs::write(dir.path().join("planejador.db-wal"), b"wal").unwrap();
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 17, 12, 0, 0).unwrap();
        // O `-wal` fica preso (antivírus): o `.db` já saiu e tem de voltar, senão o próximo boot abre um banco vazio.
        let preso = |de: &Path, para: &Path| -> Result<(), String> {
            if de.file_name().is_some_and(|n| n == "planejador.db-wal") {
                return Err("preso".into());
            }
            mover_se_existir(de, para)
        };

        let resultado = guardar_banco_atual_com(dir.path(), agora, &preso);

        assert!(resultado.is_err());
        assert_eq!(std::fs::read(dir.path().join("planejador.db")).unwrap(), b"banco");
        assert_eq!(std::fs::read(dir.path().join("planejador.db-wal")).unwrap(), b"wal");
        let pre = crate::backup::destino_padrao_em(dir.path()).join("pre-restauracao");
        assert!(
            std::fs::read_dir(&pre).map_or(true, |mut e| e.next().is_none()),
            "nenhuma pasta de pré-restauração sobra"
        );
    }

    #[test]
    fn aplicar_restauracao_que_falha_ao_instalar_devolve_banco_guardado() {
        use chrono::TimeZone;
        let dir = tempfile::tempdir().unwrap();
        let dados = dir.path();
        std::fs::write(dados.join("planejador.db"), b"banco_original").unwrap();
        std::fs::write(dados.join("planejador.db-wal"), b"wal_original").unwrap();
        std::fs::write(dados.join("planejador.restaurar"), b"novo_backup").unwrap();
        let agora = chrono::Local.with_ymd_and_hms(2026, 10, 17, 12, 0, 0).unwrap();

        let falha_disco = |_pendente: &Path, destino: &Path| -> Result<(), String> {
            let _ = std::fs::write(destino, b"parcial_truncado");
            Err("disco cheio".into())
        };

        let resultado = aplicar_restauracao_pendente_com(dados, agora, &falha_disco);

        assert!(resultado.is_err());
        assert_eq!(std::fs::read(dados.join("planejador.db")).unwrap(), b"banco_original");
        assert_eq!(std::fs::read(dados.join("planejador.db-wal")).unwrap(), b"wal_original");
        let pre = crate::backup::destino_padrao_em(dados).join("pre-restauracao");
        assert!(
            std::fs::read_dir(&pre).map_or(true, |mut e| e.next().is_none()),
            "pasta pre-restauracao vazia deve ser removida após rollback"
        );
    }

    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};

    pub(crate) async fn criar_banco_valido(caminho: &Path, versao_migration: i64) -> SqlitePool {
        criar_banco_com_chave(caminho, versao_migration, None).await
    }

    pub(crate) async fn criar_banco_com_chave(
        caminho: &Path,
        versao_migration: i64,
        chave: Option<&ChaveBanco>,
    ) -> SqlitePool {
        if let Some(pai) = caminho.parent() {
            std::fs::create_dir_all(pai).unwrap();
        }
        let opts = com_chave(SqliteConnectOptions::new().filename(caminho).create_if_missing(true), chave);
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();

        sqlx::query("CREATE TABLE IF NOT EXISTS app_config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('k1', 'v1')").execute(&pool).await.unwrap();

        sqlx::query(
            "CREATE TABLE IF NOT EXISTS _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (?, 'init', 1, X'00', 10)",
        )
        .bind(versao_migration)
        .execute(&pool)
        .await
        .unwrap();

        pool
    }

    pub(crate) struct CofreEmMemoria(pub ChaveBanco);

    impl crate::protecao::banco_cifrado::CofreBanco for CofreEmMemoria {
        fn ler(&self) -> Result<Option<ChaveBanco>, crate::protecao::banco_cifrado::CofreFalhou> {
            Ok(Some(self.0.clone()))
        }

        fn gravar(&self, _chave: &ChaveBanco) -> Result<(), crate::protecao::banco_cifrado::CofreFalhou> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn backup_corrompido_e_recusado() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = dados.join("backups");
        std::fs::create_dir_all(&backups).unwrap();

        let nome = "planejador_backup_20261009_1000.db";
        let caminho = backups.join(nome);

        // Cria banco válido
        let pool = criar_banco_valido(&caminho, 1).await;
        // Fecha para liberar todos os locks e descarregar páginas
        pool.close().await;

        // Valida que inicialmente o banco era válido
        let antes = validar_backup(&caminho).await;
        assert!(antes.is_ok(), "banco recém-criado deve ser válido: {:?}", antes);

        // Altera bytes no meio do arquivo para corromper a estrutura
        let mut bytes = std::fs::read(&caminho).unwrap();
        let len = bytes.len();
        assert!(len > 4096, "o banco deve ter mais de uma página: {len}");
        let offset = 4096;
        for b in &mut bytes[offset..offset + 100] {
            *b ^= 0xAA;
        }
        std::fs::write(&caminho, bytes).unwrap();

        // validar_backup deve recusar
        let res_validar = validar_backup(&caminho).await;
        assert!(res_validar.is_err(), "backup com bytes corrompidos deve ser recusado");

        // preparar_restauracao deve recusar e não criar arquivos pendentes
        let res_preparar = preparar_restauracao(&dados, nome).await;
        assert!(res_preparar.is_err(), "preparar_restauracao deve falhar com backup corrompido");

        assert!(
            !dados.join("planejador.restaurar").exists(),
            "planejador.restaurar não pode ser criado em caso de corrupção"
        );
        assert!(
            !dados.join("planejador.restaurar.parcial").exists(),
            "planejador.restaurar.parcial não pode sobrar no disco"
        );
    }

    #[tokio::test]
    async fn backup_de_versao_futura_e_recusado() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = dados.join("backups");
        std::fs::create_dir_all(&backups).unwrap();

        let nome = "planejador_backup_20261009_1000.db";
        let caminho = backups.join(nome);

        let versao_binario = crate::db::versao_maxima_migrator();
        let versao_futura = versao_binario + 100;

        let pool = criar_banco_valido(&caminho, versao_futura).await;
        pool.close().await;

        let res_validar = validar_backup(&caminho).await;
        assert!(res_validar.is_err(), "backup de versão futura deve ser recusado");
        let erro = res_validar.unwrap_err();
        assert!(erro.contains("versão"), "mensagem de erro deve citar versão futura: {erro}");

        let res_preparar = preparar_restauracao(&dados, nome).await;
        assert!(res_preparar.is_err(), "preparar_restauracao deve falhar para versão futura");
        assert!(
            !dados.join("planejador.restaurar").exists(),
            "planejador.restaurar não deve ser gerado para backup de versão futura"
        );
    }

    #[tokio::test]
    async fn nome_fora_da_pasta_e_recusado() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = dados.join("backups");
        std::fs::create_dir_all(&backups).unwrap();

        // 1. Arquivo fora da pasta de backups (em outro diretório)
        let pasta_externa = tmp.path().join("externa");
        std::fs::create_dir_all(&pasta_externa).unwrap();
        let caminho_externo = pasta_externa.join("planejador_backup_20261009_1000.db");
        let pool = criar_banco_valido(&caminho_externo, 1).await;
        pool.close().await;

        let res_externo = preparar_restauracao(&dados, &caminho_externo).await;
        assert!(res_externo.is_err(), "arquivo fora da pasta de backups deve ser recusado");

        // 2. Caminho contendo ..
        let res_pontos = preparar_restauracao(&dados, "../externa/planejador_backup_20261009_1000.db").await;
        assert!(res_pontos.is_err(), "caminho contendo '..' deve ser recusado");

        // 3. Nome de arquivo inexistente
        let res_inexistente = preparar_restauracao(&dados, "planejador_backup_inexistente.db").await;
        assert!(res_inexistente.is_err(), "arquivo inexistente deve ser recusado");

        assert!(
            !dados.join("planejador.restaurar").exists(),
            "nenhum arquivo de restauração deve ser criado em caso de recusa de caminho"
        );
    }

    #[tokio::test]
    async fn backup_valido_vira_arquivo_pendente() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = dados.join("backups");
        std::fs::create_dir_all(&backups).unwrap();

        let nome = "planejador_backup_20261009_1000.db";
        let caminho = backups.join(nome);

        let versao_binario = crate::db::versao_maxima_migrator();
        let pool = criar_banco_valido(&caminho, versao_binario).await;
        pool.close().await;

        let bytes_origem = std::fs::read(&caminho).unwrap();

        let res = preparar_restauracao(&dados, nome).await;
        assert!(res.is_ok(), "preparo de restauração de backup válido deve ter sucesso: {:?}", res);

        let pendente = res.unwrap();
        assert_eq!(pendente, dados.join("planejador.restaurar"));
        assert!(pendente.exists(), "planejador.restaurar deve existir");
        assert!(!dados.join("planejador.restaurar.parcial").exists(), "planejador.restaurar.parcial não pode sobrar");

        let bytes_pendente = std::fs::read(&pendente).unwrap();
        assert_eq!(bytes_pendente, bytes_origem, "conteúdo deve ser idêntico ao do backup de origem");
    }

    // P12 parte 2, item 4 — arquivos ruins nunca viram restauração pendente ─────
    async fn recusa_sem_pendente(dados: &Path, nome: &str, trecho: &str) {
        let erro = preparar_restauracao(dados, nome).await.expect_err(nome);
        assert!(erro.contains(trecho), "{nome}: a mensagem devia citar '{trecho}': {erro}");
        assert!(!dados.join("planejador.restaurar").exists(), "{nome}: não pode deixar pendente");
        assert!(!dados.join("planejador.restaurar.parcial").exists(), "{nome}: não pode deixar .parcial");
    }

    #[tokio::test]
    async fn arquivos_ruins_sao_recusados_sem_deixar_pendente() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = dados.join("backups");
        std::fs::create_dir_all(&backups).unwrap();

        std::fs::write(backups.join("planejador_backup_20261001_1000.db"), b"").unwrap();
        recusa_sem_pendente(&dados, "planejador_backup_20261001_1000.db", "vazio").await;

        std::fs::write(backups.join("planejador_backup_20261002_1000.db"), "isto não é um banco\n".repeat(50)).unwrap();
        recusa_sem_pendente(&dados, "planejador_backup_20261002_1000.db", "falha ao").await;

        // SQLite real, gerado pelo mesmo snapshot do backup, cortado pela metade.
        let origem = tmp.path().join("origem.db");
        let pool = criar_banco_valido(&origem, 1).await;
        for i in 0..200 {
            sqlx::query("INSERT INTO app_config (chave, valor) VALUES (?, ?)")
                .bind(format!("chave_{i:03}"))
                .bind("x".repeat(100))
                .execute(&pool)
                .await
                .unwrap();
        }
        let cortado = backups.join("planejador_backup_20261003_1000.db");
        crate::backup::fazer_snapshot(&pool, &cortado).await.unwrap();
        pool.close().await;
        let bytes = std::fs::read(&cortado).unwrap();
        assert!(bytes.len() > 8192, "o snapshot precisa ter várias páginas: {}", bytes.len());
        std::fs::write(&cortado, &bytes[..bytes.len() / 2]).unwrap();
        recusa_sem_pendente(&dados, "planejador_backup_20261003_1000.db", "integridade").await;

        recusa_sem_pendente(&dados, "../planejador.db", "'..'").await;
        recusa_sem_pendente(&dados, "pre-restauracao/../../planejador.db", "'..'").await;

        let valido = backups.join("planejador_backup_20261004_1000.db");
        criar_banco_valido(&valido, 1).await.close().await;
        std::fs::copy(&valido, backups.join("planejador_backup_20261005_1000.db.parcial")).unwrap();
        recusa_sem_pendente(&dados, "planejador_backup_20261005_1000.db.parcial", ".parcial").await;

        std::fs::create_dir_all(backups.join("planejador_backup_20261006_1000.db")).unwrap();
        recusa_sem_pendente(&dados, "planejador_backup_20261006_1000.db", "não é um arquivo").await;

        recusa_sem_pendente(&dados, "planejador_backup_20991231_2359.db", "não encontrado").await;
    }

    #[tokio::test]
    async fn pre_restauracao_que_sumiu_nao_restaura_outra_com_o_mesmo_nome() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let outra = dados.join("backups").join("pre-restauracao").join("20261009_0900").join("planejador.db");
        criar_banco_valido(&outra, 1).await.close().await;

        // A lista mostrava esta pasta; a retenção a apagou antes do clique.
        recusa_sem_pendente(&dados, "pre-restauracao/20261008_1600/planejador.db", "não encontrado").await;
    }

    #[tokio::test]
    async fn pre_restauracao_com_wal_restaura_o_que_estava_so_no_wal() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let vivo = tmp.path().join("vivo").join("planejador.db");
        let pool = criar_banco_valido(&vivo, 1).await;
        sqlx::query("PRAGMA journal_mode = WAL").execute(&pool).await.unwrap();
        sqlx::query("PRAGMA wal_autocheckpoint = 0").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('so_no_wal', 'x')").execute(&pool).await.unwrap();

        // O boot move db + wal + shm do app que saiu sem checkpoint (`app.restart()`), com o banco ainda aberto.
        let pasta = dados.join("backups").join("pre-restauracao").join("20261009_0900");
        std::fs::create_dir_all(&pasta).unwrap();
        for sufixo in ["", "-wal", "-shm"] {
            let de = vivo.with_file_name(format!("planejador.db{sufixo}"));
            std::fs::copy(&de, pasta.join(format!("planejador.db{sufixo}"))).unwrap();
        }
        pool.close().await;

        let pendente = preparar_restauracao(&dados, "pre-restauracao/20261009_0900/planejador.db").await.unwrap();

        // O pendente vira `planejador.db` sozinho, sem o wal ao lado: a linha tem de estar dentro dele.
        let opts = SqliteConnectOptions::new().filename(&pendente).read_only(true);
        let lido = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();
        let achou: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'so_no_wal'")
            .fetch_optional(&lido)
            .await
            .unwrap();
        lido.close().await;
        assert_eq!(achou.as_deref(), Some("x"), "a escrita que estava só no -wal se perdeu na restauração");
    }

    // P12 parte 2, item 5 — backup de schema antigo é migrado no boot ──────────
    #[tokio::test]
    async fn restaurar_backup_de_schema_antigo_migra_no_boot() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let backups = dados.join("backups");
        std::fs::create_dir_all(&backups).unwrap();

        // Banco real com as migrações de hoje menos as 5 últimas.
        let completo = sqlx::migrate!("./migrations");
        let total = completo.migrations.len();
        assert!(total > 5, "o teste precisa de mais de 5 migrações: {total}");
        let antigo = sqlx::migrate::Migrator {
            migrations: std::borrow::Cow::Owned(completo.migrations[..total - 5].to_vec()),
            ..sqlx::migrate::Migrator::DEFAULT
        };
        let versao_antiga = completo.migrations[total - 6].version;
        let versao_nova = crate::db::versao_maxima_migrator();

        let nome = "planejador_backup_20261001_1000.db";
        let caminho = backups.join(nome);
        let opts = SqliteConnectOptions::new().filename(&caminho).create_if_missing(true);
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();
        antigo.run(&pool).await.expect("as migrações antigas rodam");
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('do_backup', 'antigo')")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let info = validar_backup(&caminho).await.expect("backup de schema antigo é aceito");
        assert_eq!(info.versao_schema, versao_antiga);
        preparar_restauracao(&dados, nome).await.unwrap();

        // Mesma abertura do boot: aplica o pendente, faz o backup pré-migração e migra.
        let db = crate::db::conectar_com_escolha(&dados, |_| panic!("banco íntegro não pede recuperação"))
            .await
            .expect("o boot abre e migra o banco restaurado");

        assert_eq!(crate::db::versao_maxima_aplicada(&db.0).await.unwrap(), Some(versao_nova));
        let aplicadas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations WHERE success = 1")
            .fetch_one(&db.0)
            .await
            .unwrap();
        assert_eq!(aplicadas as usize, total, "as 5 migrações restantes rodaram");
        let valor: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'do_backup'")
            .fetch_optional(&db.0)
            .await
            .unwrap();
        assert_eq!(valor.as_deref(), Some("antigo"), "o app_config do backup continua lá");
        db.0.close().await;

        let pre_migracao: Vec<PathBuf> =
            std::fs::read_dir(backups.join("pre-migracao")).unwrap().flatten().map(|e| e.path()).collect();
        assert_eq!(pre_migracao.len(), 1, "{pre_migracao:?}");
        let nome_pre = pre_migracao[0].file_name().unwrap().to_string_lossy().into_owned();
        assert!(nome_pre.starts_with(&format!("planejador_v{versao_antiga}_para_v{versao_nova}_")), "{nome_pre}");
        let info_pre = validar_backup(&pre_migracao[0]).await.unwrap();
        assert_eq!(info_pre.versao_schema, versao_antiga, "o backup pré-migração guarda a versão antiga");
    }

    // P12 parte 2, item 6 — aplicar a restauração pendente ─────────────────────
    fn pastas_pre_restauracao(dados: &Path) -> Vec<String> {
        let pasta = crate::backup::destino_padrao_em(dados).join("pre-restauracao");
        let Ok(entradas) = std::fs::read_dir(pasta) else {
            return Vec::new();
        };
        let mut nomes: Vec<String> = entradas
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        nomes.sort();
        nomes
    }

    fn em(h: u32, m: u32) -> chrono::DateTime<chrono::Local> {
        use chrono::TimeZone;
        chrono::Local.with_ymd_and_hms(2026, 10, 9, h, m, 0).unwrap()
    }

    #[test]
    fn duas_restauracoes_no_mesmo_minuto_ganham_sufixo() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        std::fs::write(dados.join("planejador.db"), b"atual").unwrap();

        std::fs::write(dados.join("planejador.restaurar"), b"primeiro").unwrap();
        assert!(aplicar_restauracao_pendente_em(dados, em(14, 30)).unwrap());
        std::fs::write(dados.join("planejador.restaurar"), b"segundo").unwrap();
        assert!(aplicar_restauracao_pendente_em(dados, em(14, 30)).unwrap());

        assert_eq!(pastas_pre_restauracao(dados), vec!["20261009_1430", "20261009_1430_1"]);
        let pre = crate::backup::destino_padrao_em(dados).join("pre-restauracao");
        assert_eq!(std::fs::read(pre.join("20261009_1430").join("planejador.db")).unwrap(), b"atual");
        assert_eq!(std::fs::read(pre.join("20261009_1430_1").join("planejador.db")).unwrap(), b"primeiro");
        assert_eq!(std::fs::read(dados.join("planejador.db")).unwrap(), b"segundo");
    }

    #[test]
    fn sem_banco_atual_nao_cria_pre_restauracao() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        std::fs::write(dados.join("planejador.restaurar"), b"restaurado").unwrap();

        assert!(aplicar_restauracao_pendente_em(dados, em(9, 0)).unwrap());

        assert!(!crate::backup::destino_padrao_em(dados).join("pre-restauracao").exists());
        assert_eq!(std::fs::read(dados.join("planejador.db")).unwrap(), b"restaurado");
        assert!(!dados.join("planejador.restaurar").exists());
    }

    #[test]
    fn wal_e_shm_residuais_saem_do_diretorio_de_dados() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        for nome in ["planejador.db", "planejador.db-wal", "planejador.db-shm", "planejador-wal", "planejador-shm"] {
            std::fs::write(dados.join(nome), nome.as_bytes()).unwrap();
        }
        std::fs::write(dados.join("planejador.restaurar"), b"restaurado").unwrap();
        std::fs::write(dados.join("planejador.restaurar.parcial"), b"sobra").unwrap();

        assert!(aplicar_restauracao_pendente_em(dados, em(9, 0)).unwrap());

        for nome in [
            "planejador.db-wal",
            "planejador.db-shm",
            "planejador-wal",
            "planejador-shm",
            "planejador.restaurar.parcial",
        ] {
            assert!(!dados.join(nome).exists(), "{nome} não pode sobrar");
        }
        let guardado = crate::backup::destino_padrao_em(dados).join("pre-restauracao").join("20261009_0900");
        assert_eq!(std::fs::read(guardado.join("planejador.db-wal")).unwrap(), b"planejador.db-wal", "o WAL vai junto");
    }

    #[test]
    fn quarta_restauracao_apaga_a_pasta_mais_antiga() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        std::fs::write(dados.join("planejador.db"), b"original").unwrap();

        for (i, minuto) in [0, 1, 2, 3].into_iter().enumerate() {
            std::fs::write(dados.join("planejador.restaurar"), format!("restauro {i}")).unwrap();
            assert!(aplicar_restauracao_pendente_em(dados, em(10, minuto)).unwrap());
        }

        assert_eq!(pastas_pre_restauracao(dados), vec!["20261009_1001", "20261009_1002", "20261009_1003"]);
        assert_eq!(std::fs::read(dados.join("planejador.db")).unwrap(), b"restauro 3", "o ativo é o último restaurado");
    }

    #[test]
    fn aplicar_restauracao_sem_arquivo_pendente_retorna_false() {
        let tmp = tempfile::tempdir().unwrap();
        let res = aplicar_restauracao_pendente(tmp.path()).unwrap();
        assert!(!res);
    }

    #[tokio::test]
    async fn backup_e_restauracao_preservam_o_dado_byte_a_byte() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        std::fs::create_dir_all(&dados).unwrap();

        let caminho_db = dados.join("planejador.db");

        // 1. Banco em arquivo com as opções de produção e dados de várias tabelas
        let pool = SqlitePoolOptions::new()
            .max_connections(crate::db::MAX_CONEXOES)
            .connect_with(crate::db::opcoes_conexao(&caminho_db))
            .await
            .expect("pool com opções de produção deve abrir");

        crate::db::migrar(&pool).await.expect("migração deve rodar");

        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('k1', 'v1'), ('k2', 'v2')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Alimentação', 150000), ('Transporte', 80000)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) VALUES ('avulso:1', 'Alimentação', 5000, '2026', 'OUT', 'Supermercado', '2026-10-09T10:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 2. fazer_snapshot
        let pasta_backups = crate::backup::destino_padrao_em(&dados);
        std::fs::create_dir_all(&pasta_backups).unwrap();
        let nome_backup = "planejador_backup_20261009_1000.db";
        let caminho_snapshot = pasta_backups.join(nome_backup);

        crate::backup::fazer_snapshot(&pool, &caminho_snapshot).await.expect("snapshot deve ser gerado");

        // 3. fecha o pool
        pool.close().await;

        // 4. altera e apaga dados
        let pool_altera = SqlitePoolOptions::new()
            .max_connections(crate::db::MAX_CONEXOES)
            .connect_with(crate::db::opcoes_conexao(&caminho_db))
            .await
            .expect("pool de alteração deve abrir");

        sqlx::query("UPDATE app_config SET valor = 'modificado' WHERE chave = 'k1'")
            .execute(&pool_altera)
            .await
            .unwrap();
        sqlx::query("DELETE FROM orcamento_metas WHERE categoria = 'Transporte'").execute(&pool_altera).await.unwrap();
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Lazer', 30000)")
            .execute(&pool_altera)
            .await
            .unwrap();
        sqlx::query("DELETE FROM lancamentos_avulsos WHERE id = 'avulso:1'").execute(&pool_altera).await.unwrap();

        pool_altera.close().await;

        // 5. preparar_restauracao
        let pendente = preparar_restauracao(&dados, nome_backup).await.expect("restauração deve ser preparada");
        assert!(pendente.exists(), "planejador.restaurar deve existir");

        // 6. aplicar_restauracao_pendente
        let restaurou = aplicar_restauracao_pendente(&dados).expect("aplicar restauração pendente deve ter sucesso");
        assert!(restaurou, "deve retornar true indicando que restaurou");

        // Prova (a): bytes de planejador.db iguais aos do snapshot, comparados ANTES de abrir o pool
        // (abrir em WAL reescreve o cabeçalho)
        let bytes_db = std::fs::read(&caminho_db).expect("planejador.db deve ser legível");
        let bytes_snapshot = std::fs::read(&caminho_snapshot).expect("snapshot deve ser legível");
        assert_eq!(
            bytes_db, bytes_snapshot,
            "bytes de planejador.db devem ser idênticos aos do snapshot antes de abrir o pool"
        );

        // Prova (d) antes de reabrir: sem -wal nem -shm sobrando
        assert!(!dados.join("planejador.db-wal").exists(), "planejador.db-wal não deve sobrar");
        assert!(!dados.join("planejador.db-shm").exists(), "planejador.db-shm não deve sobrar");
        assert!(!dados.join("planejador-wal").exists(), "planejador-wal não deve sobrar");
        assert!(!dados.join("planejador-shm").exists(), "planejador-shm não deve sobrar");
        assert!(!dados.join("planejador.restaurar").exists(), "planejador.restaurar não deve sobrar");

        // Prova (b): o estado alterado está inteiro em pre-restauracao/
        let pasta_pre = pasta_backups.join("pre-restauracao");
        assert!(pasta_pre.exists(), "pasta pre-restauracao deve existir");
        let subpastas: Vec<_> =
            std::fs::read_dir(&pasta_pre).unwrap().flatten().filter(|e| e.path().is_dir()).collect();
        assert_eq!(subpastas.len(), 1, "deve haver exatamente 1 pasta em pre-restauracao");
        let dir_estado_anterior = subpastas[0].path();
        let db_anterior = dir_estado_anterior.join("planejador.db");
        assert!(db_anterior.exists(), "planejador.db alterado deve estar salvo na pasta pre-restauracao");

        // Confere que o banco salvo em pre-restauracao contém o estado alterado
        let pool_pre = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(crate::db::opcoes_conexao(&db_anterior))
            .await
            .expect("banco anterior salvo deve abrir");

        let val_k1_alt: String =
            sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'k1'").fetch_one(&pool_pre).await.unwrap();
        assert_eq!(val_k1_alt, "modificado", "estado anterior deve conter a alteração feita");

        let transporte_apagado: Option<i64> =
            sqlx::query_scalar("SELECT valor_centavos FROM orcamento_metas WHERE categoria = 'Transporte'")
                .fetch_optional(&pool_pre)
                .await
                .unwrap();
        assert_eq!(transporte_apagado, None, "Transporte deve ter sido apagado no estado anterior");

        let lazer_inserido: i64 =
            sqlx::query_scalar("SELECT valor_centavos FROM orcamento_metas WHERE categoria = 'Lazer'")
                .fetch_one(&pool_pre)
                .await
                .unwrap();
        assert_eq!(lazer_inserido, 30000, "Lazer deve constar no estado anterior");

        let avulso_apagado: Option<String> =
            sqlx::query_scalar("SELECT id FROM lancamentos_avulsos WHERE id = 'avulso:1'")
                .fetch_optional(&pool_pre)
                .await
                .unwrap();
        assert_eq!(avulso_apagado, None, "avulso:1 deve ter sido apagado no estado anterior");
        pool_pre.close().await;

        // Prova (c): reabrindo, o SELECT * ordenado de cada tabela é igual ao do momento do snapshot
        let pool_reaberto = SqlitePoolOptions::new()
            .max_connections(crate::db::MAX_CONEXOES)
            .connect_with(crate::db::opcoes_conexao(&caminho_db))
            .await
            .expect("pool reaberto deve abrir");

        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool_reaberto).await.unwrap();
        assert_eq!(integridade, "ok", "banco restaurado deve passar no integrity_check");

        let configs: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT chave, valor FROM app_config ORDER BY chave")
                .fetch_all(&pool_reaberto)
                .await
                .unwrap();
        assert_eq!(
            configs,
            vec![("k1".to_string(), Some("v1".to_string())), ("k2".to_string(), Some("v2".to_string()))]
        );

        let metas: Vec<(String, i64)> =
            sqlx::query_as("SELECT categoria, valor_centavos FROM orcamento_metas ORDER BY categoria")
                .fetch_all(&pool_reaberto)
                .await
                .unwrap();
        assert_eq!(metas, vec![("Alimentação".to_string(), 150000), ("Transporte".to_string(), 80000)]);

        let avulsos: Vec<(String, String, i64, String, String, Option<String>)> = sqlx::query_as(
            "SELECT id, categoria, valor_centavos, ano, mes, descricao FROM lancamentos_avulsos ORDER BY id",
        )
        .fetch_all(&pool_reaberto)
        .await
        .unwrap();
        assert_eq!(
            avulsos,
            vec![(
                "avulso:1".to_string(),
                "Alimentação".to_string(),
                5000,
                "2026".to_string(),
                "OUT".to_string(),
                Some("Supermercado".to_string())
            )]
        );

        pool_reaberto.close().await;

        // Prova (d) após fechar o pool também: sem -wal nem -shm residuais
        assert!(!dados.join("planejador.db-wal").exists());
        assert!(!dados.join("planejador.db-shm").exists());
    }

    #[tokio::test]
    async fn backup_em_claro_valida_e_copia_com_chave_de_sessao_presente() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let chave = ChaveBanco::de_bytes([0x33; 32]);

        let diario = dados.join("backups").join("planejador_backup_20261009_1000.db");
        criar_banco_valido(&diario, 1).await.close().await;
        let info = validar_backup_com_chave(&diario, Some(&chave))
            .await
            .expect("backup em claro deve validar mesmo quando a sessão atual está cifrada");
        assert_eq!(info.versao_schema, 1);

        let vivo = tmp.path().join("vivo").join("planejador.db");
        let pool = criar_banco_valido(&vivo, 1).await;
        sqlx::query("PRAGMA journal_mode = WAL").execute(&pool).await.unwrap();
        sqlx::query("PRAGMA wal_autocheckpoint = 0").execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('so_no_wal_claro', 'ok')")
            .execute(&pool)
            .await
            .unwrap();
        let pasta_pre = dados.join("backups").join("pre-restauracao").join("20261009_0900");
        std::fs::create_dir_all(&pasta_pre).unwrap();
        for sufixo in ["", "-wal", "-shm"] {
            let de = vivo.with_file_name(format!("planejador.db{sufixo}"));
            std::fs::copy(&de, pasta_pre.join(format!("planejador.db{sufixo}"))).unwrap();
        }
        pool.close().await;

        let pendente =
            preparar_restauracao_com_chave(&dados, "pre-restauracao/20261009_0900/planejador.db", Some(&chave))
                .await
                .expect("backup em claro com WAL deve validar e copiar mesmo com chave de sessão presente");

        let opts = SqliteConnectOptions::new().filename(&pendente).read_only(true);
        let lido = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();
        let achou: Option<String> = sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'so_no_wal_claro'")
            .fetch_optional(&lido)
            .await
            .unwrap();
        lido.close().await;
        assert_eq!(achou.as_deref(), Some("ok"));
    }

    #[tokio::test]
    async fn backup_cifrado_prepara_restauracao_com_cofre_quando_sessao_esta_sem_chave() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let chave = ChaveBanco::de_bytes([0x55; 32]);
        let caminho = dados.join("backups").join("planejador_backup_20261009_1200.db");
        criar_banco_com_chave(&caminho, 1, Some(&chave)).await.close().await;
        assert_eq!(estado_do_arquivo(&caminho).unwrap(), EstadoDoArquivo::Cifrado);

        let cofre: std::sync::Arc<dyn crate::protecao::banco_cifrado::CofreBanco> =
            std::sync::Arc::new(CofreEmMemoria(chave.clone()));
        let pendente = preparar_restauracao_com_cofre(&dados, "planejador_backup_20261009_1200.db", None, Some(&cofre))
            .await
            .expect("backup cifrado deve restaurar consultando o cofre sob demanda");
        assert!(pendente.exists());
    }
}
