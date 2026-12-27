//! Camada 7: exportar o banco para `.planbak` e testar a restauração (P10 §2). Tudo dentro de
//! `backups/cifrados`; o renderer manda a frase e, no teste, só o nome do arquivo (-R6).
//! Ordem R-C2: `OPERACAO_PESADA` (try_lock) ≺ `SNAPSHOT` ≺ vaga ≺ conexão. A frase só existe em `Senha`.

use std::fs::File;
use std::io::{BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;

use super::banco_cifrado::{com_chave, ChaveBanco};
use super::contrato::{BackupCifradoDto, ProtecaoStatusDto};
use super::erro::{Codigo, ProtecaoErro};
use super::planbak::{self, Conteudo, CustoKdf, BYTES_SAL};
use super::status::montar_status;
use super::{ProtecaoState, OPERACAO_PESADA};
use crate::concorrencia::bloqueante_com_vaga;
use crate::seguranca::Senha;

const EXTENSAO: &str = ".planbak";
const MAIOR_NOME: usize = 80;

const SQL_EXPORTADO: &str = "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
     VALUES ('backupCifrado', 'configurar', 'backup_cifrado_exportado', ?)";
const SQL_TESTADO: &str =
    "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) VALUES ('backupCifrado', 'testar', ?, ?)";

/// `<dados>/backups/cifrados`, ao lado dos backups do dia.
pub(crate) fn pasta_em(dados: &Path) -> PathBuf {
    crate::backup::destino_padrao_em(dados).join("cifrados")
}

fn carimbo(agora: DateTime<Utc>) -> String {
    agora.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Falha da vaga (semáforo fechado) ou do `fazer_snapshot`: o texto pode ter caminho, então só o tipo vai ao log.
fn interno(origem: &'static str) -> impl Fn(String) -> ProtecaoErro {
    move |_| {
        tracing::warn!(origem, "falha interna no backup cifrado");
        Codigo::ErroInterno.into()
    }
}

/// Apaga o arquivo e os satélites do SQLite; ausente é o normal.
fn apagar_com_satelites(caminho: &Path) {
    for sufixo in ["", "-wal", "-shm", "-journal"] {
        let mut nome = caminho.as_os_str().to_owned();
        nome.push(sufixo);
        let _ = std::fs::remove_file(PathBuf::from(nome));
    }
}

/// No Windows um arquivo recém-fechado pode seguir preso por instantes (conexão do SQLite ainda fechando, antivírus):
/// tenta de novo por até 2 s e diz se não sobrou nada. Roda dentro de uma vaga, então o `sleep` é permitido.
fn apagar_e_confirmar(caminho: &Path) -> bool {
    let sobrou = |c: &Path| {
        ["", "-wal", "-shm", "-journal"].iter().any(|sufixo| {
            let mut nome = c.as_os_str().to_owned();
            nome.push(sufixo);
            PathBuf::from(nome).exists()
        })
    };
    for _ in 0..20 {
        apagar_com_satelites(caminho);
        if !sobrou(caminho) {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    false
}

/// Sobras de uma exportação ou teste que não terminaram de limpar (queda, arquivo preso no Windows): o banco
/// decifrado não pode ficar em claro na pasta. Só mexe em nomes que este módulo cria, e só com `OPERACAO_PESADA` em mãos.
fn varrer_sobras(pasta: &Path) {
    let Ok(entradas) = std::fs::read_dir(pasta) else { return };
    for entrada in entradas.flatten() {
        let nome = entrada.file_name().to_string_lossy().into_owned();
        if nome.starts_with(".testando_") || nome.starts_with(".exportando_") {
            let _ = std::fs::remove_file(entrada.path());
        }
    }
}

/// Só um nome solto que termina em `.planbak` e mora na pasta (canonicalizada) dos backups cifrados.
fn resolver_nome(pasta: &Path, nome: &str) -> Result<PathBuf, ProtecaoErro> {
    let invalido = || ProtecaoErro::from(Codigo::ArgumentoInvalido);
    let solto = !nome.is_empty()
        && nome.len() <= MAIOR_NOME
        && nome.ends_with(EXTENSAO)
        && !nome.starts_with('.')
        && !nome.contains(['/', '\\', ':', '\0'])
        && !nome.contains("..");
    if !solto {
        return Err(invalido());
    }
    let raiz = pasta.canonicalize().map_err(|_| invalido())?;
    let alvo = pasta.join(nome).canonicalize().map_err(|_| invalido())?;
    if !alvo.starts_with(&raiz) || !alvo.is_file() {
        return Err(invalido());
    }
    Ok(alvo)
}

pub(crate) async fn listar(pasta: &Path) -> Result<Vec<BackupCifradoDto>, ProtecaoErro> {
    let pasta = pasta.to_path_buf();
    bloqueante_com_vaga(move || {
        let Ok(entradas) = std::fs::read_dir(&pasta) else {
            return Vec::new();
        };
        let mut itens: Vec<BackupCifradoDto> = entradas
            .flatten()
            .filter_map(|entrada| {
                let nome = entrada.file_name().into_string().ok()?;
                let metadados = entrada.metadata().ok()?;
                (metadados.is_file() && nome.ends_with(EXTENSAO) && !nome.starts_with('.'))
                    .then_some(BackupCifradoDto { nome, tamanho_bytes: metadados.len() })
            })
            .collect();
        // O nome leva a data (`planejador_AAAAMMDD_HHMMSS`): o mais novo primeiro.
        itens.sort_by(|a, b| b.nome.cmp(&a.nome));
        itens
    })
    .await
    .map_err(interno("vaga"))
}

/// Exporta o backup cifrado. O trabalho roda numa tarefa solta: se o comando for cancelado no meio, ela termina
/// sozinha, limpa o snapshot e o `.parcial` e só então solta `OPERACAO_PESADA`. Derrubar o futuro no meio
/// deixaria arquivo pela metade (a limpeza é um `await` que nunca rodaria) e a vaga presa por trabalho órfão.
pub(crate) async fn exportar(
    pool: &SqlitePool,
    pasta: &Path,
    frase: Senha,
    custo: CustoKdf,
    agora: DateTime<Utc>,
    chave_do_banco: Option<&ChaveBanco>,
) -> Result<BackupCifradoDto, ProtecaoErro> {
    let (pool, pasta, chave) = (pool.clone(), pasta.to_path_buf(), chave_do_banco.cloned());
    tokio::spawn(async move { exportar_ate_o_fim(&pool, &pasta, frase, custo, agora, chave.as_ref()).await }).await?
}

/// Snapshot do banco vivo (pega o WAL) → Argon2id → AES em blocos → `.parcial` → `sync_all` → `rename`.
///
/// Com o banco cifrado, o snapshot já sai cifrado com a chave dele (`VACUUM INTO`): o conteúdo do `.planbak` é essa
/// cópia e a chave vai embrulhada pela frase no cabeçalho, então restaurar não depende do Cofre do Windows e
/// nenhum banco aberto passa pelo disco.
async fn exportar_ate_o_fim(
    pool: &SqlitePool,
    pasta: &Path,
    frase: Senha,
    custo: CustoKdf,
    agora: DateTime<Utc>,
    chave_do_banco: Option<&ChaveBanco>,
) -> Result<BackupCifradoDto, ProtecaoErro> {
    frase.validar_frase()?;
    let _vez = OPERACAO_PESADA.try_lock().map_err(|_| ProtecaoErro::from(Codigo::OperacaoEmAndamento))?;

    let carimbo_do_nome = agora.format("%Y%m%d_%H%M%S");
    let nome = format!("planejador_{carimbo_do_nome}{EXTENSAO}");
    let (final_, parcial) = (pasta.join(&nome), pasta.join(format!("{nome}.parcial")));
    let snapshot = pasta.join(format!(".exportando_{carimbo_do_nome}.db"));

    let (p, s, f) = (pasta.to_path_buf(), snapshot.clone(), final_.clone());
    let ja_existe = bloqueante_com_vaga(move || {
        std::fs::create_dir_all(&p)?;
        varrer_sobras(&p);
        apagar_com_satelites(&s);
        Ok::<bool, std::io::Error>(f.exists())
    })
    .await
    .map_err(interno("vaga"))??;
    if ja_existe {
        // Dois exportar no mesmo segundo: o primeiro já gravou este nome.
        return Err(Codigo::OperacaoEmAndamento.into());
    }

    let resultado = async {
        crate::backup::fazer_snapshot(pool, &snapshot).await.map_err(interno("snapshot"))?;
        let mut sal = [0u8; BYTES_SAL];
        planbak::sortear_do_sistema(&mut sal)?;
        let chave =
            bloqueante_com_vaga(move || planbak::derivar(&frase, &sal, custo)).await.map_err(interno("vaga"))??;
        let (s, pa, f) = (snapshot.clone(), parcial.clone(), final_.clone());
        let chave_do_banco = chave_do_banco.cloned();
        bloqueante_com_vaga(move || -> Result<u64, ProtecaoErro> {
            let mut entrada = BufReader::new(File::open(&s)?);
            let arquivo = File::create(&pa)?;
            let mut saida = BufWriter::new(arquivo);
            let conteudo = chave_do_banco.as_ref().map_or(Conteudo::Sqlite, Conteudo::SqlCipher);
            planbak::cifrar(&mut entrada, &mut saida, &chave, &sal, custo, conteudo, &mut planbak::sortear_do_sistema)?;
            saida.flush()?;
            let arquivo = saida.into_inner().map_err(|erro| ProtecaoErro::from(erro.into_error()))?;
            arquivo.sync_all()?;
            drop(arquivo);
            std::fs::rename(&pa, &f)?;
            Ok(std::fs::metadata(&f)?.len())
        })
        .await
        .map_err(interno("vaga"))?
    }
    .await;

    let (s, pa, ok) = (snapshot, parcial, resultado.is_ok());
    let _ = bloqueante_com_vaga(move || {
        apagar_com_satelites(&s);
        if !ok {
            let _ = std::fs::remove_file(&pa);
        }
    })
    .await;
    let tamanho_bytes = resultado?;
    sqlx::query(SQL_EXPORTADO).bind(carimbo(agora)).execute(pool).await?;
    Ok(BackupCifradoDto { nome, tamanho_bytes })
}

/// Testa a restauração. Mesma regra de `exportar`: o trabalho roda numa tarefa solta, para o banco decifrado nunca
/// ficar em claro na pasta se o comando for cancelado no meio. O status é montado depois, fora dela.
pub(crate) async fn testar(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    pasta: &Path,
    nome: &str,
    frase: Senha,
    agora: DateTime<Utc>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let (p, pasta, nome) = (pool.clone(), pasta.to_path_buf(), nome.to_owned());
    tokio::spawn(async move { testar_ate_o_fim(&p, &pasta, &nome, frase, agora).await }).await??;
    montar_status(pool, estado, agora).await
}

/// Decifra num temporário da própria pasta, abre só leitura e roda `integrity_check`. O banco vivo não é
/// tocado; o temporário some em qualquer saída. Os dois resultados vão ao log (só o código).
async fn testar_ate_o_fim(
    pool: &SqlitePool,
    pasta: &Path,
    nome: &str,
    frase: Senha,
    agora: DateTime<Utc>,
) -> Result<(), ProtecaoErro> {
    frase.validar_frase()?;
    let arquivo = resolver_nome(pasta, nome)?;
    let _vez = OPERACAO_PESADA.try_lock().map_err(|_| ProtecaoErro::from(Codigo::OperacaoEmAndamento))?;
    let p = pasta.to_path_buf();
    let _ = bloqueante_com_vaga(move || varrer_sobras(&p)).await;
    let temporario = pasta.join(format!(".testando_{}.db", agora.format("%Y%m%d_%H%M%S%3f")));

    let resultado = decifrar_e_conferir(&arquivo, &temporario, frase).await;

    let t = temporario.clone();
    let limpo = bloqueante_com_vaga(move || apagar_e_confirmar(&t)).await.unwrap_or(false);
    if !limpo {
        // O próximo teste ou exportação varre a sobra; o log leva só o fato, nunca o caminho.
        tracing::warn!("teste de restauração: não consegui apagar o temporário");
    }
    let codigo = if resultado.is_ok() { "teste_restauracao_ok" } else { "teste_restauracao_falhou" };
    sqlx::query(SQL_TESTADO).bind(codigo).bind(carimbo(agora)).execute(pool).await?;
    resultado
}

async fn decifrar_e_conferir(arquivo: &Path, temporario: &Path, frase: Senha) -> Result<(), ProtecaoErro> {
    let a = arquivo.to_path_buf();
    let cabecalho = bloqueante_com_vaga(move || planbak::ler_cabecalho(&mut BufReader::new(File::open(&a)?)))
        .await
        .map_err(interno("vaga"))??;
    let (sal, custo) = (cabecalho.sal().to_vec(), cabecalho.custo);
    let chave = bloqueante_com_vaga(move || planbak::derivar(&frase, &sal, custo)).await.map_err(interno("vaga"))??;

    let (a, t) = (arquivo.to_path_buf(), temporario.to_path_buf());
    let chave_do_banco = bloqueante_com_vaga(move || -> Result<Option<ChaveBanco>, ProtecaoErro> {
        let mut entrada = BufReader::new(File::open(&a)?);
        let cabecalho = planbak::ler_cabecalho(&mut entrada)?;
        let mut saida = BufWriter::new(File::create(&t)?);
        let chave_do_banco = planbak::decifrar(&cabecalho, &mut entrada, &mut saida, &chave)?;
        saida.flush()?;
        Ok(chave_do_banco)
    })
    .await
    .map_err(interno("vaga"))??;

    // Mesmo molde do `validar_backup`: só leitura, sem criar, uma conexão. Banco cifrado abre com a chave que veio
    // embrulhada no próprio arquivo (nunca com a do Cofre: o teste prova que o `.planbak` se basta).
    let opcoes = com_chave(
        SqliteConnectOptions::new().filename(temporario).read_only(true).create_if_missing(false),
        chave_do_banco.as_ref(),
    );
    let integridade = async {
        let conferencia = SqlitePoolOptions::new().max_connections(1).connect_with(opcoes).await?;
        let linhas: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&conferencia).await?;
        conferencia.close().await;
        Ok::<bool, sqlx::Error>(linhas == ["ok"])
    }
    .await;
    match integridade {
        Ok(true) => Ok(()),
        // Decifrou (frase certa, arquivo íntegro), mas o SQLite de dentro tem erro ou nem é SQLite.
        Ok(false) | Err(_) => Err(Codigo::IntegridadeFalhou.into()),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use sqlx::Row;
    use tempfile::TempDir;

    use super::*;
    use crate::protecao::apoio_de_teste::UM_POR_VEZ;
    use crate::protecao::planbak::tests::{decifrar_tudo, CUSTO_DE_TESTE};
    use crate::protecao::MUDANCA_DE_CAMADA;

    const FRASE: &str = "frase de teste ficticia";

    fn agora() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-10-16T12:00:00Z").map(|d| d.with_timezone(&Utc)).unwrap()
    }

    /// Banco em arquivo e em WAL, com as opções de produção e todas as migrações, mais uma tabela sintética.
    async fn banco_vivo(dir: &TempDir) -> (SqlitePool, PathBuf) {
        let caminho = dir.path().join("planejador.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(crate::db::opcoes_conexao(&caminho))
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        sqlx::query("CREATE TABLE spike_lancamento (id INTEGER PRIMARY KEY, descricao TEXT, centavos INTEGER)")
            .execute(&pool)
            .await
            .unwrap();
        for i in 0..200 {
            sqlx::query("INSERT INTO spike_lancamento (descricao, centavos) VALUES (?, ?)")
                .bind(format!("Padaria {i}"))
                .bind(1250 + i)
                .execute(&pool)
                .await
                .unwrap();
        }
        (pool, caminho)
    }

    /// Esquema inteiro (`sqlite_master`) mais a contagem das tabelas que o teste preenche. SQL constante: o
    /// guardião `nenhum_format_monta_sql` vale também para teste.
    async fn contagens(pool: &SqlitePool) -> BTreeMap<String, i64> {
        let mut saida = BTreeMap::new();
        let esquema: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT name, sql FROM sqlite_master ORDER BY name").fetch_all(pool).await.unwrap();
        for (nome, sql) in esquema {
            saida.insert(format!("esquema {nome} {}", sql.unwrap_or_default()), 0);
        }
        let contar = |sql: sqlx::query::QueryScalar<'static, sqlx::Sqlite, i64, sqlx::sqlite::SqliteArguments>| async {
            sql.fetch_one(pool).await.unwrap()
        };
        saida.insert(
            "spike_lancamento".into(),
            contar(sqlx::query_scalar("SELECT COUNT(*) FROM spike_lancamento")).await,
        );
        saida.insert("protecao_log".into(), contar(sqlx::query_scalar("SELECT COUNT(*) FROM protecao_log")).await);
        saida
            .insert("protecao_config".into(), contar(sqlx::query_scalar("SELECT COUNT(*) FROM protecao_config")).await);
        saida.insert(
            "protecao_camadas".into(),
            contar(sqlx::query_scalar("SELECT COUNT(*) FROM protecao_camadas")).await,
        );
        saida.insert(
            "_sqlx_migrations".into(),
            contar(sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")).await,
        );
        saida
    }

    async fn ultimo_teste(pool: &SqlitePool) -> Option<String> {
        sqlx::query_scalar(
            "SELECT detalhes FROM protecao_log WHERE camada = 'backupCifrado' AND acao = 'testar' ORDER BY id DESC LIMIT 1",
        )
        .fetch_optional(pool)
        .await
        .unwrap()
    }

    fn arquivos_da(pasta: &Path) -> Vec<String> {
        let mut nomes: Vec<String> = std::fs::read_dir(pasta)
            .map(|e| e.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        nomes.sort();
        nomes
    }

    async fn exportar_de_teste(pool: &SqlitePool, pasta: &Path, frase: &str) -> Result<BackupCifradoDto, &'static str> {
        exportar(pool, pasta, Senha::de(frase), CUSTO_DE_TESTE, agora(), None).await.map_err(|e| e.codigo)
    }

    async fn testar_de_teste(
        pool: &SqlitePool,
        pasta: &Path,
        nome: &str,
        frase: &str,
    ) -> Result<ProtecaoStatusDto, &'static str> {
        testar(pool, &ProtecaoState::default(), pasta, nome, Senha::de(frase), agora()).await.map_err(|e| e.codigo)
    }

    // T-B1 e T-B2: a regra é de `Senha::validar_frase`, vista aqui pelo comando, antes de qualquer I/O.
    #[tokio::test]
    async fn frase_curta_vazia_ou_gigante_e_recusada_antes_de_criar_qualquer_arquivo() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");

        for (frase, esperado) in [
            ("", "FRASE_SENHA_CURTA"),
            (&" ".repeat(11) as &str, "FRASE_SENHA_CURTA"),
            (&"a".repeat(11), "FRASE_SENHA_CURTA"),
            (&"😀".repeat(11), "FRASE_SENHA_CURTA"),
            (&"a".repeat(1_000_000), "ARGUMENTO_INVALIDO"),
        ] {
            assert_eq!(
                exportar_de_teste(&pool, &pasta, frase).await.unwrap_err(),
                esperado,
                "{} caracteres",
                frase.chars().count()
            );
        }
        assert!(!pasta.exists(), "nada no disco antes da frase valer");

        let doze_acentos = "é".repeat(12);
        assert!(exportar_de_teste(&pool, &pasta, &doze_acentos).await.is_ok(), "12 caracteres de 2 bytes valem");
    }

    // T-B3 e T-B11
    #[tokio::test]
    async fn exportar_e_decifrar_devolve_o_mesmo_banco_com_o_que_ainda_esta_no_wal() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        sqlx::query("INSERT INTO spike_lancamento (descricao, centavos) VALUES ('Mercado recente', 990)")
            .execute(&pool)
            .await
            .unwrap();
        let esperado = contagens(&pool).await;
        let pasta = dir.path().join("cifrados");

        let feito = exportar_de_teste(&pool, &pasta, FRASE).await.unwrap();

        assert_eq!(feito.nome, "planejador_20261016_120000.planbak");
        assert_eq!(arquivos_da(&pasta), [feito.nome.as_str()], "sem .parcial nem snapshot sobrando");
        let arquivo = std::fs::read(pasta.join(&feito.nome)).unwrap();
        assert_eq!(arquivo.len() as u64, feito.tamanho_bytes);
        let decifrado = dir.path().join("decifrado.db");
        std::fs::write(&decifrado, decifrar_tudo(&arquivo, FRASE).unwrap()).unwrap();
        let copia = SqlitePoolOptions::new()
            .connect_with(SqliteConnectOptions::new().filename(&decifrado).read_only(true))
            .await
            .unwrap();
        assert_eq!(contagens(&copia).await, esperado);
        let recente: i64 = sqlx::query("SELECT COUNT(*) FROM spike_lancamento WHERE descricao = 'Mercado recente'")
            .fetch_one(&copia)
            .await
            .unwrap()
            .get(0);
        assert_eq!(recente, 1, "a linha do WAL foi junto: a exportação parte do VACUUM INTO");
        let detalhes: String = sqlx::query_scalar(
            "SELECT detalhes FROM protecao_log WHERE camada = 'backupCifrado' AND acao = 'configurar'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(detalhes, "backup_cifrado_exportado");
    }

    // T-B12 e T-B13
    #[tokio::test]
    async fn testar_nao_toca_no_banco_vivo_apaga_o_temporario_e_registra_so_o_codigo() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");
        let feito = exportar_de_teste(&pool, &pasta, FRASE).await.unwrap();
        let sem_log = |mut contagem: BTreeMap<String, i64>| {
            contagem.remove("protecao_log");
            contagem
        };
        let antes = sem_log(contagens(&pool).await);

        let status = testar_de_teste(&pool, &pasta, &feito.nome, FRASE).await.unwrap();
        assert!(status.backup_cifrado.ultimo_teste_em.is_some());
        assert!(status.backup_cifrado.valido_para_banco_cifrado);
        assert_eq!(ultimo_teste(&pool).await.as_deref(), Some("teste_restauracao_ok"));
        assert_eq!(arquivos_da(&pasta), [feito.nome.as_str()]);

        let erro = testar_de_teste(&pool, &pasta, &feito.nome, "outra frase ficticia").await.unwrap_err();
        assert_eq!(erro, "BACKUP_CORROMPIDO");
        assert_eq!(ultimo_teste(&pool).await.as_deref(), Some("teste_restauracao_falhou"));
        assert_eq!(arquivos_da(&pasta), [feito.nome.as_str()], "o temporário some também na falha");

        // O banco vivo só ganha as linhas de log: nenhuma outra tabela muda.
        assert_eq!(sem_log(contagens(&pool).await), antes);
        assert_eq!(
            arquivos_da(dir.path()).iter().filter(|n| n.starts_with("planejador.db")).count(),
            3,
            "db, -wal e -shm, nada novo"
        );
    }

    // T-B14
    #[tokio::test]
    async fn texto_cifrado_valido_de_banco_corrompido_devolve_integridade_falhou() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, vivo) = banco_vivo(&dir).await;
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&pool).await.unwrap();
        let mut banco = std::fs::read(&vivo).unwrap();
        // Página 2 em diante pisoteada: o cabeçalho do SQLite fica, o conteúdo não.
        for byte in &mut banco[4096..4096 * 3] {
            *byte = 0xA5;
        }
        let pasta = dir.path().join("cifrados");
        std::fs::create_dir_all(&pasta).unwrap();
        let arquivo = crate::protecao::planbak::tests::cifrar_tudo(
            &banco,
            FRASE,
            &mut crate::protecao::planbak::tests::sorteio_fixo(11),
        );
        std::fs::write(pasta.join("planejador_corrompido.planbak"), arquivo).unwrap();

        let erro = testar_de_teste(&pool, &pasta, "planejador_corrompido.planbak", FRASE).await.unwrap_err();

        assert_eq!(erro, "INTEGRIDADE_FALHOU");
        assert_eq!(ultimo_teste(&pool).await.as_deref(), Some("teste_restauracao_falhou"));
        assert_eq!(arquivos_da(&pasta), ["planejador_corrompido.planbak"]);
    }

    // T-B15 (debug e log; o arquivo está em planbak.rs)
    #[tokio::test]
    async fn frase_nao_aparece_no_debug_nem_no_log() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let frase = "frase ficticia que nao pode vazar";
        let json = format!(r#"{{"nome":"x.planbak","fraseSenha":"{frase}"}}"#);
        let pedido: crate::protecao::contrato::TestarBackupCifradoDto = serde_json::from_str(&json).unwrap();
        assert!(!format!("{pedido:?}").contains(frase));

        let pasta = dir.path().join("cifrados");
        let feito = exportar_de_teste(&pool, &pasta, frase).await.unwrap();
        testar_de_teste(&pool, &pasta, &feito.nome, frase).await.unwrap();

        let log: Vec<(String, String, Option<String>)> =
            sqlx::query_as("SELECT camada, acao, detalhes FROM protecao_log").fetch_all(&pool).await.unwrap();
        assert!(log.iter().all(|(_, _, d)| d.as_deref().is_none_or(|d| !d.contains("frase"))));
    }

    #[tokio::test]
    async fn nome_com_caminho_ou_fora_da_pasta_e_recusado() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");
        exportar_de_teste(&pool, &pasta, FRASE).await.unwrap();
        std::fs::write(dir.path().join("fora.planbak"), b"x").unwrap();
        std::fs::write(pasta.join("planejador.db"), b"x").unwrap();

        for nome in [
            "",
            "../fora.planbak",
            "..\\fora.planbak",
            "sub/planejador_20261016_120000.planbak",
            "C:\\Perfis\\Teste\\fora.planbak",
            "/tmp/fora.planbak",
            "planejador.db",
            "nao_existe.planbak",
            ".escondido.planbak",
            "planejador_20261016_120000.planbak.parcial",
        ] {
            assert_eq!(
                testar_de_teste(&pool, &pasta, nome, FRASE).await.unwrap_err(),
                "ARGUMENTO_INVALIDO",
                "{nome:?}"
            );
        }
        assert_eq!(ultimo_teste(&pool).await, None, "nome recusado não chega a testar");
    }

    #[tokio::test]
    async fn segundo_clique_devolve_operacao_em_andamento_e_mudanca_de_camada_nao_bloqueia() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");

        {
            let _pesada = OPERACAO_PESADA.lock().await;
            assert_eq!(exportar_de_teste(&pool, &pasta, FRASE).await.unwrap_err(), "OPERACAO_EM_ANDAMENTO");
            assert!(!pasta.exists());
        }
        // R-C2: as duas travas nunca se aninham.
        let _camada = MUDANCA_DE_CAMADA.lock().await;
        let feito = tokio::time::timeout(std::time::Duration::from_secs(30), exportar_de_teste(&pool, &pasta, FRASE))
            .await
            .expect("exportar não espera MUDANCA_DE_CAMADA");
        assert!(feito.is_ok());
    }

    /// O comando cancelado deixa a tarefa solta terminar: espera `OPERACAO_PESADA` voltar (até 30 s) e as duas vagas
    /// ficarem livres. Se a trava nunca voltar, o trabalho órfão está preso e o teste reprova.
    async fn esperar_o_trabalho_solto(ms: u64) {
        let limite = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            if OPERACAO_PESADA.try_lock().is_ok() {
                break;
            }
            assert!(std::time::Instant::now() < limite, "a trava de operação pesada ficou presa ({ms} ms)");
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        crate::concorrencia::ocupar_as_vagas(0).await.devolver().await;
    }

    /// P10 item 7: o KDF e o AES-GCM só rodam dentro de `bloqueante_com_vaga`. Com as vagas globais presas a
    /// exportação espera; e no código de produção nenhuma chamada a `planbak::derivar`/`cifrar`/`decifrar_…`
    /// aparece fora do fecho de uma vaga.
    #[tokio::test]
    async fn kdf_e_aes_passam_pela_vaga() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");

        let presas = crate::concorrencia::ocupar_as_vagas(400).await;
        let liberam_em = presas.liberam_em;
        exportar_de_teste(&pool, &pasta, FRASE).await.expect("exportar termina quando as vagas voltam");
        assert!(std::time::Instant::now() >= liberam_em, "a exportação passou por cima das vagas presas");
        presas.devolver().await;

        let producao = include_str!("backup_cifrado.rs").split("#[cfg(test)]").next().unwrap_or_default();
        let pesado = regex::Regex::new(r"planbak::(?:derivar|cifrar|decifrar\w*)\(").unwrap();
        let chamadas: Vec<_> = pesado.find_iter(producao).collect();
        assert!(chamadas.len() >= 3, "o teste não achou as chamadas de KDF e AES: {}", chamadas.len());
        for chamada in chamadas {
            let antes = &producao[..chamada.start()];
            let abertura = antes.rfind("bloqueante_com_vaga(").expect("chamada pesada fora de uma vaga");
            assert!(
                !antes[abertura..].contains(".await"),
                "`{}` roda fora do fecho de `bloqueante_com_vaga`",
                chamada.as_str()
            );
        }
    }

    /// P10 item 7: cancelar a exportação (o futuro some no meio) devolve as vagas e a trava, sem deixar `.parcial`
    /// nem o snapshot temporário. Cancela em vários instantes para pegar pontos diferentes do caminho.
    #[tokio::test]
    async fn cancelar_no_meio_deixa_a_tarefa_terminar_devolve_a_vaga_e_limpa_o_parcial() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;

        let mut cancelados = 0;
        for (rodada, ms) in [0u64, 1, 3, 8, 15, 30, 60, 120].into_iter().enumerate() {
            let pasta = dir.path().join(format!("cifrados{rodada}"));
            let feito = tokio::time::timeout(
                std::time::Duration::from_millis(ms),
                exportar(&pool, &pasta, Senha::de(FRASE), CUSTO_DE_TESTE, agora(), None),
            )
            .await;
            cancelados += usize::from(feito.is_err());

            esperar_o_trabalho_solto(ms).await;
            let sobras: Vec<String> = arquivos_da(&pasta)
                .into_iter()
                .filter(|nome| nome.ends_with(".parcial") || nome.starts_with(".exportando_"))
                .collect();
            assert!(sobras.is_empty(), "cancelar em {ms} ms deixou {sobras:?}");
        }
        assert!(cancelados > 0, "nenhuma rodada chegou a cancelar: o teste não provou nada");
    }

    /// No Windows um arquivo aberto não se apaga: se a conexão de conferência ficar aberta depois do erro, o banco
    /// decifrado (`.testando_*.db`) sobra em claro na pasta. No Linux o `remove_file` funcionaria mesmo assim, então o
    /// teste olha os descritores abertos do processo (só existe `/proc` no Linux; no Windows vale o teste da pasta).
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn conferencia_de_integridade_fecha_o_banco_decifrado_mesmo_quando_falha() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, vivo) = banco_vivo(&dir).await;
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&pool).await.unwrap();
        let mut banco = std::fs::read(&vivo).unwrap();
        for byte in &mut banco[4096..4096 * 3] {
            *byte = 0xA5;
        }
        let pasta = dir.path().join("cifrados");
        std::fs::create_dir_all(&pasta).unwrap();
        let arquivo = crate::protecao::planbak::tests::cifrar_tudo(
            &banco,
            FRASE,
            &mut crate::protecao::planbak::tests::sorteio_fixo(12),
        );
        std::fs::write(pasta.join("planejador_corrompido.planbak"), arquivo).unwrap();

        let erro = testar_de_teste(&pool, &pasta, "planejador_corrompido.planbak", FRASE).await.unwrap_err();
        assert_eq!(erro, "INTEGRIDADE_FALHOU");

        let abertos: Vec<String> = std::fs::read_dir("/proc/self/fd")
            .unwrap()
            .flatten()
            .filter_map(|e| std::fs::read_link(e.path()).ok())
            .map(|alvo| alvo.to_string_lossy().into_owned())
            .filter(|alvo| alvo.contains(".testando_"))
            .collect();
        assert!(abertos.is_empty(), "o banco decifrado continua aberto: {abertos:?}");
    }

    /// Sobra de uma queda ou de um arquivo preso no Windows: a próxima exportação ou teste varre os temporários.
    #[tokio::test]
    async fn sobras_de_temporarios_antigos_somem_na_proxima_operacao() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");
        std::fs::create_dir_all(&pasta).unwrap();
        let feito = exportar_de_teste(&pool, &pasta, FRASE).await.unwrap();
        for sobra in [
            ".testando_20250101_000000000.db",
            ".testando_20250101_000000000.db-wal",
            ".testando_20250101_000000000.db-shm",
            ".exportando_20250101_000000.db.parcial",
        ] {
            std::fs::write(pasta.join(sobra), b"restos").unwrap();
        }
        std::fs::write(pasta.join("anotacao-do-usuario.txt"), b"nao mexer").unwrap();

        testar_de_teste(&pool, &pasta, &feito.nome, FRASE).await.unwrap();

        assert_eq!(arquivos_da(&pasta), ["anotacao-do-usuario.txt", feito.nome.as_str()]);
    }

    #[test]
    fn apagar_e_confirmar_leva_o_arquivo_e_os_satelites() {
        let dir = tempfile::tempdir().unwrap();
        let banco = dir.path().join(".testando_x.db");
        for sufixo in ["", "-wal", "-shm"] {
            std::fs::write(dir.path().join(format!(".testando_x.db{sufixo}")), b"x").unwrap();
        }

        assert!(apagar_e_confirmar(&banco));
        assert!(arquivos_da(dir.path()).is_empty());
        assert!(apagar_e_confirmar(&banco), "ausente é o normal");
    }

    /// Cancelar o teste de restauração no meio não pode deixar o banco decifrado, em claro, na pasta.
    #[tokio::test]
    async fn cancelar_o_teste_de_restauracao_no_meio_nao_deixa_o_banco_decifrado() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let pasta = dir.path().join("cifrados");
        let feito = exportar_de_teste(&pool, &pasta, FRASE).await.unwrap();

        let mut cancelados = 0;
        for ms in [0u64, 1, 3, 8, 15, 30, 60, 120] {
            let resultado = tokio::time::timeout(
                std::time::Duration::from_millis(ms),
                testar(&pool, &ProtecaoState::default(), &pasta, &feito.nome, Senha::de(FRASE), agora()),
            )
            .await;
            cancelados += usize::from(resultado.is_err());
            esperar_o_trabalho_solto(ms).await;
            let sobras: Vec<String> =
                arquivos_da(&pasta).into_iter().filter(|nome| nome.starts_with(".testando_")).collect();
            assert!(sobras.is_empty(), "cancelar em {ms} ms deixou {sobras:?}");
        }
        assert!(cancelados > 0, "nenhuma rodada chegou a cancelar: o teste não provou nada");
    }

    #[tokio::test]
    async fn listar_mostra_so_os_planbak_do_mais_novo_ao_mais_velho() {
        let dir = tempfile::tempdir().unwrap();
        let pasta = dir.path().join("cifrados");
        assert!(listar(&pasta).await.unwrap().is_empty(), "pasta ausente = lista vazia");
        std::fs::create_dir_all(&pasta).unwrap();
        for nome in [
            "planejador_20261001_080000.planbak",
            "planejador_20261015_080000.planbak",
            "planejador_20261015_080000.planbak.parcial",
            ".exportando_20261015_080000.db",
            "leia-me.txt",
        ] {
            std::fs::write(pasta.join(nome), b"123").unwrap();
        }

        let nomes: Vec<String> = listar(&pasta).await.unwrap().into_iter().map(|i| i.nome).collect();

        assert_eq!(nomes, ["planejador_20261015_080000.planbak", "planejador_20261001_080000.planbak"]);
    }

    /// Imprime a duração (não é guardião de tempo, P10 §6). Debug sem otimização: o release é bem mais rápido.
    #[tokio::test]
    async fn exportar_e_testar_com_banco_sintetico_de_5_mb_imprime_a_duracao() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let (pool, _) = banco_vivo(&dir).await;
        let mut tx = pool.begin().await.unwrap();
        for i in 0..40_000 {
            sqlx::query("INSERT INTO spike_lancamento (descricao, centavos) VALUES (?, ?)")
                .bind(format!("Lançamento sintético número {i} com texto para ocupar espaço no arquivo"))
                .bind(i)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();
        let pasta = dir.path().join("cifrados");

        let inicio = std::time::Instant::now();
        let feito = exportar_de_teste(&pool, &pasta, FRASE).await.unwrap();
        let exportar = inicio.elapsed();
        let inicio = std::time::Instant::now();
        testar_de_teste(&pool, &pasta, &feito.nome, FRASE).await.unwrap();
        println!(
            "backup cifrado: {} bytes, exportar {exportar:?}, testar {:?} (custo de teste do Argon2id)",
            feito.tamanho_bytes,
            inicio.elapsed()
        );
    }
}
