//! T-CC1…T-CC13 do plano das cópias em claro. Disco temporário de verdade; o único dublê é o `remover` injetado
//! nos testes de apagamento parcial (no Linux como root nenhum `remove_file` falha por permissão).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use sqlx::SqlitePool;

use super::banco_cifrado::ChaveBanco;
use super::contrato::GrupoCopiasDto;
use super::copias_claras::{apagar, apagar_com, copias_em, listar, resumir, TipoCopia};
use super::status::ProtecaoState;
use super::{
    apoio_de_teste::{parametros, pool_migrado, UM_POR_VEZ},
    OPERACAO_PESADA,
};
use crate::seguranca::{definir_seguranca, SegurancaDefinir, Senha};

const CABECALHO: &[u8; 16] = b"SQLite format 3\0";
const PIN: &str = "4321";
const DIARIO_A: &str = "planejador_backup_20261010_0900.db";
const DIARIO_B: &str = "planejador_backup_20261011_0900.db";
const PRE_MIGRACAO: &str = "planejador_v28_para_v30_20261009_1000.db";
const PASTA_PRE_RESTAURACAO: &str = "20261008_1600";

/// Banco aberto sintético: cabeçalho do SQLite e `resto` bytes de enchimento.
fn escrever_aberto(caminho: &Path, resto: usize) {
    let mut bytes = CABECALHO.to_vec();
    bytes.extend(std::iter::repeat_n(0u8, resto));
    std::fs::create_dir_all(caminho.parent().unwrap()).unwrap();
    std::fs::write(caminho, bytes).unwrap();
}

/// Sem o cabeçalho e com tamanho de página do SQLCipher: é o que `estado_do_arquivo` chama de cifrado.
fn escrever_cifrado(caminho: &Path) {
    std::fs::create_dir_all(caminho.parent().unwrap()).unwrap();
    std::fs::write(caminho, vec![0xABu8; 4096]).unwrap();
}

fn backups(dados: &Path) -> PathBuf {
    dados.join("backups")
}

fn grupo(quantidade: u64, tamanho_bytes: u64) -> GrupoCopiasDto {
    GrupoCopiasDto { quantidade, tamanho_bytes }
}

#[test]
fn t_cc1_lista_so_os_abertos_dos_tres_lugares_com_contagem_e_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    escrever_aberto(&pasta.join(DIARIO_A), 100);
    escrever_aberto(&pasta.join(DIARIO_B), 200);
    escrever_aberto(&pasta.join("pre-migracao").join(PRE_MIGRACAO), 50);
    escrever_aberto(&pasta.join("pre-restauracao").join(PASTA_PRE_RESTAURACAO).join("planejador.db"), 300);

    let resumo = resumir(&copias_em(dir.path()));

    assert_eq!(resumo.diarios, grupo(2, 116 + 216));
    assert_eq!(resumo.pre_migracao, grupo(1, 66));
    assert_eq!(resumo.pre_restauracao, grupo(1, 316));
    assert_eq!(resumo.total_arquivos, 4);
    assert_eq!(resumo.total_bytes, 116 + 216 + 66 + 316);
}

#[test]
fn t_cc2_ignora_cifrado_planbak_nome_desconhecido_e_pastas_que_o_app_nao_varre() {
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    escrever_aberto(&pasta.join(DIARIO_A), 10); // o único legítimo
    escrever_cifrado(&pasta.join(DIARIO_B));
    escrever_cifrado(&pasta.join("pre-migracao").join(PRE_MIGRACAO));
    std::fs::write(pasta.join("planejador_20261010_090000.planbak"), CABECALHO).unwrap();
    escrever_aberto(&pasta.join("notas.db"), 10);
    // Parece pré-migração pela data, mas o app só grava `planejador_v<N>_para_v<M>_<data>.db`.
    escrever_aberto(&pasta.join("pre-migracao").join("planejador_meu_20261009_1000.db"), 10);
    escrever_aberto(&pasta.join("planejador_backup_20261010_0900.db.bak"), 10);
    escrever_aberto(&pasta.join("cifrados").join(DIARIO_A), 10);
    escrever_aberto(&pasta.join("pre-restauracao").join("qualquer").join("planejador.db"), 10);
    escrever_aberto(&pasta.join("pre-restauracao").join(PASTA_PRE_RESTAURACAO).join("outro.db"), 10);

    let copias = copias_em(dir.path());

    assert_eq!(copias.len(), 1, "só o diário aberto e com nome do app: {copias:?}");
    assert_eq!(copias[0].caminho, pasta.join(DIARIO_A));
}

#[test]
fn t_cc3_conta_wal_e_shm_do_pre_restauracao_nos_bytes_e_guarda_os_caminhos() {
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path()).join("pre-restauracao").join(PASTA_PRE_RESTAURACAO);
    escrever_aberto(&pasta.join("planejador.db"), 84);
    std::fs::write(pasta.join("planejador.db-wal"), vec![1u8; 10]).unwrap();
    std::fs::write(pasta.join("planejador.db-shm"), vec![2u8; 20]).unwrap();

    let copias = copias_em(dir.path());

    assert_eq!(copias.len(), 1);
    assert_eq!(copias[0].bytes, 100 + 10 + 20);
    assert_eq!(copias[0].satelites.len(), 2);
    assert_eq!(resumir(&copias).pre_restauracao, grupo(1, 130));
}

#[test]
fn t_cc3b_journal_do_pre_restauracao_tambem_e_satelite_e_sai_junto() {
    // `-journal` guarda páginas legíveis do banco; fora da lista, sobrava na pasta depois de «Apagar cópias em claro».
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path()).join("pre-restauracao").join(PASTA_PRE_RESTAURACAO);
    escrever_aberto(&pasta.join("planejador.db"), 84);
    std::fs::write(pasta.join("planejador.db-journal"), vec![3u8; 30]).unwrap();

    let copias = copias_em(dir.path());

    assert_eq!(copias.len(), 1);
    assert_eq!(copias[0].satelites.len(), 1, "o -journal tem de ser reconhecido como satélite");
    assert_eq!(copias[0].bytes, 100 + 30);
}

#[cfg(unix)]
#[test]
fn t_cc4_link_simbolico_nao_entra_nem_o_arquivo_para_onde_ele_aponta() {
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    escrever_aberto(&pasta.join(DIARIO_A), 10); // o único legítimo
    escrever_aberto(&dir.path().join("fora").join("alvo.db"), 10);
    std::os::unix::fs::symlink(dir.path().join("fora").join("alvo.db"), pasta.join(DIARIO_B)).unwrap();
    std::fs::create_dir_all(pasta.join("pre-restauracao")).unwrap();
    std::os::unix::fs::symlink(dir.path().join("fora"), pasta.join("pre-restauracao").join(PASTA_PRE_RESTAURACAO))
        .unwrap();
    escrever_aberto(&dir.path().join("fora").join("planejador.db"), 10);

    let copias = copias_em(dir.path());

    assert_eq!(copias.len(), 1, "só o arquivo comum: {copias:?}");
    assert_eq!(copias[0].caminho, pasta.join(DIARIO_A));
}

#[tokio::test]
async fn t_cc5_sem_pasta_de_backups_a_lista_e_vazia_e_nada_fora_de_backups_entra() {
    let dir = tempfile::tempdir().unwrap();
    escrever_aberto(&dir.path().join("planejador.db"), 10); // o banco ativo
    escrever_aberto(&dir.path().join("outra").join(DIARIO_A), 10);

    let vazio = listar(dir.path()).await.unwrap();
    assert_eq!(vazio.total_arquivos, 0);
    assert_eq!(vazio.total_bytes, 0);

    escrever_aberto(&backups(dir.path()).join(DIARIO_A), 10);
    let um = listar(dir.path()).await.unwrap();
    assert_eq!(um.total_arquivos, 1, "agora só o de dentro de backups/");
}

#[test]
fn t_cc6_arquivo_curto_ou_sem_cabecalho_nao_e_cobrado_como_copia_em_claro() {
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    escrever_aberto(&pasta.join(DIARIO_A), 10); // o único legítimo
    std::fs::write(pasta.join(DIARIO_B), b"curto").unwrap(); // truncado: pode ser cifrado pela metade
    std::fs::write(pasta.join("planejador_backup_20261012_0900.db"), vec![0xCDu8; 5000]).unwrap(); // sem cabeçalho nem página inteira

    let copias = copias_em(dir.path());

    assert_eq!(copias.len(), 1, "sem certeza de que é claro, não entra: {copias:?}");
    assert_eq!(copias[0].caminho, pasta.join(DIARIO_A));
}

#[test]
fn sobra_decifrada_de_exportacao_ou_teste_em_backups_cifrados_aparece_na_lista() {
    let dir = tempfile::tempdir().unwrap();
    let pasta_cifrados = backups(dir.path()).join("cifrados");
    let exportando = pasta_cifrados.join(".exportando_20261015_080000.db");
    let testando = pasta_cifrados.join(".testando_20261015_080000000.db");
    let exportando_wal = pasta_cifrados.join(".exportando_20261015_080000.db-wal");

    escrever_aberto(&exportando, 100);
    escrever_aberto(&testando, 200);
    std::fs::write(&exportando_wal, vec![1u8; 25]).unwrap();

    // Dois que não devem aparecer:
    // .testando_x.db sem o cabeçalho (cifrado pela metade)
    escrever_cifrado(&pasta_cifrados.join(".testando_x.db"));
    // outro.db com cabeçalho mas nome que o app não reconhece
    escrever_aberto(&pasta_cifrados.join("outro.db"), 100);

    let copias = copias_em(dir.path());
    assert_eq!(copias.len(), 2, "devolve exatamente 2 cópias: {copias:?}");
    assert!(copias.iter().all(|c| c.tipo == TipoCopia::Diario), "todas com tipo Diario");

    let copia_exportando = copias.iter().find(|c| c.caminho == exportando).expect("exportando está na lista");
    assert_eq!(copia_exportando.satelites, vec![exportando_wal]);
    assert_eq!(copia_exportando.bytes, 16 + 100 + 25);

    let copia_testando = copias.iter().find(|c| c.caminho == testando).expect("testando está na lista");
    assert!(copia_testando.satelites.is_empty());
    assert_eq!(copia_testando.bytes, 16 + 200);

    let resumo = resumir(&copias);
    assert_eq!(resumo.total_arquivos, 2);
    assert_eq!(resumo.diarios.quantidade, 2);
}

// ── Apagar (item 2 do plano) ────────────────────────────────────────────────────────────────────────────────

fn agora() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 10, 15, 12, 0, 0).single().unwrap()
}

const TESTE_EM_DIA: &str = "2026-10-14T12:00:00.000Z";
const TESTE_VENCIDO: &str = "2026-10-07T11:59:59.000Z";

/// PIN definido e, se pedido, um teste de restauração bem-sucedido nessa data.
async fn pool_com_pin(teste_em: Option<&str>) -> SqlitePool {
    let pool = pool_migrado(2).await;
    let dados = SegurancaDefinir { senha_nova: Senha::de(PIN), senha_atual: None };
    definir_seguranca(&pool, dados, &parametros(Duration::ZERO)).await.unwrap();
    if let Some(quando) = teste_em {
        sqlx::query(
            "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
             VALUES ('backupCifrado', 'testar', 'teste_restauracao_ok', ?)",
        )
        .bind(quando)
        .execute(&pool)
        .await
        .unwrap();
    }
    pool
}

/// Banco ativo cifrado, como `conectar_com_cofre` deixa o estado depois do boot.
fn estado_cifrado() -> ProtecaoState {
    ProtecaoState::com_chave(Some(ChaveBanco::de_bytes([7u8; 32])))
}

/// Data de modificação do arquivo, para provar a regra «o `.planbak` já existia quando o teste rodou».
fn datar(caminho: &Path, quando: &str) {
    let instante: std::time::SystemTime = DateTime::parse_from_rfc3339(quando).unwrap().into();
    std::fs::File::options().write(true).open(caminho).unwrap().set_modified(instante).unwrap();
}

/// Um `.planbak` fictício anterior ao teste de restauração (`TESTE_EM_DIA`): o backup que o teste cobriu.
fn planbak_testado(dados: &Path) {
    let arquivo = backups(dados).join("cifrados").join("planejador_20261010_090000.planbak");
    escrever_aberto(&arquivo, 10);
    datar(&arquivo, "2026-10-13T12:00:00Z");
}

/// Quatro bancos em claro nos três lugares (um deles com `-wal` e `-shm`), mais tudo o que nunca pode sair.
fn montar_cenario(dados: &Path) {
    let pasta = backups(dados);
    escrever_aberto(&pasta.join(DIARIO_A), 100);
    escrever_aberto(&pasta.join(DIARIO_B), 200);
    std::fs::write(pasta.join(format!("{DIARIO_B}-wal")), vec![3u8; 5]).unwrap();
    escrever_aberto(&pasta.join("pre-migracao").join(PRE_MIGRACAO), 50);
    let pre = pasta.join("pre-restauracao").join(PASTA_PRE_RESTAURACAO);
    escrever_aberto(&pre.join("planejador.db"), 300);
    std::fs::write(pre.join("planejador.db-wal"), vec![1u8; 10]).unwrap();
    std::fs::write(pre.join("planejador.db-shm"), vec![2u8; 20]).unwrap();
    // O que fica: diário já cifrado, `.planbak` na raiz e em `cifrados/`, nome desconhecido e o banco ativo.
    escrever_cifrado(&pasta.join("planejador_backup_20261012_0900.db"));
    std::fs::write(pasta.join("planejador_20261010_090000.planbak"), CABECALHO).unwrap();
    planbak_testado(dados);
    escrever_aberto(&pasta.join("notas.db"), 10);
    escrever_aberto(&dados.join("planejador.db"), 10);
}

/// Caminhos relativos (pastas com `/` no fim), ordenados: o retrato do que há no disco.
fn arvore(dados: &Path) -> Vec<String> {
    fn descer(raiz: &Path, pasta: &Path, saida: &mut Vec<String>) {
        for entrada in std::fs::read_dir(pasta).unwrap().flatten() {
            let relativo = entrada.path().strip_prefix(raiz).unwrap().to_string_lossy().replace('\\', "/");
            if entrada.path().is_dir() {
                saida.push(format!("{relativo}/"));
                descer(raiz, &entrada.path(), saida);
            } else {
                saida.push(relativo);
            }
        }
    }
    let mut saida = Vec::new();
    descer(dados, dados, &mut saida);
    saida.sort();
    saida
}

fn depois_de_apagar_tudo() -> Vec<String> {
    let mut esperado: Vec<String> = [
        "backups/",
        "backups/cifrados/",
        "backups/cifrados/planejador_20261010_090000.planbak",
        "backups/notas.db",
        "backups/planejador_20261010_090000.planbak",
        "backups/planejador_backup_20261012_0900.db",
        "backups/pre-migracao/",
        "backups/pre-restauracao/",
        "planejador.db",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    esperado.sort();
    esperado
}

async fn tentar(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    dados: &Path,
    pin: Option<&str>,
) -> Result<super::contrato::ApagarCopiasClarasResultadoDto, super::erro::ProtecaoErro> {
    apagar(pool, estado, dados, pin.map(Senha::de), &parametros(Duration::ZERO), agora()).await
}

async fn linhas_do_log(pool: &SqlitePool) -> Vec<(String, String, Option<String>)> {
    sqlx::query_as("SELECT camada, acao, detalhes FROM protecao_log WHERE detalhes = 'copias_claras_apagadas'")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn t_cc7_sem_pin_ou_com_pin_errado_nao_apaga_nada() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let antes = arvore(dir.path());

    assert_eq!(tentar(&pool, &estado, dir.path(), None).await.unwrap_err().codigo, "PIN_OBRIGATORIO");
    assert_eq!(tentar(&pool, &estado, dir.path(), Some("0000")).await.unwrap_err().codigo, "PIN_INCORRETO");

    assert_eq!(arvore(dir.path()), antes, "sem PIN certo nenhum arquivo sai");
    assert!(linhas_do_log(&pool).await.is_empty());
}

#[tokio::test]
async fn t_cc8_com_o_banco_aberto_nao_apaga_nada() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let antes = arvore(dir.path());

    let erro = tentar(&pool, &ProtecaoState::default(), dir.path(), Some(PIN)).await.unwrap_err();

    assert_eq!(erro.codigo, "ARGUMENTO_INVALIDO", "sem banco cifrado as cópias em claro são o único backup");
    assert_eq!(arvore(dir.path()), antes);
}

#[tokio::test]
async fn t_cc9_sem_backup_cifrado_recente_nao_apaga_nada_nem_com_o_pin_certo() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let estado = estado_cifrado();
    let antes = arvore(dir.path());

    let nunca_testou = pool_com_pin(None).await;
    assert_eq!(tentar(&nunca_testou, &estado, dir.path(), Some(PIN)).await.unwrap_err().codigo, "SEM_BACKUP_RECENTE");
    let vencido = pool_com_pin(Some(TESTE_VENCIDO)).await;
    assert_eq!(tentar(&vencido, &estado, dir.path(), Some(PIN)).await.unwrap_err().codigo, "SEM_BACKUP_RECENTE");

    assert_eq!(arvore(dir.path()), antes, "sem cópia cifrada válida a pessoa ficaria sem backup nenhum");
}

#[tokio::test]
async fn t_cc10_com_a_operacao_pesada_presa_recusa_e_depois_apaga() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let antes = arvore(dir.path());

    let presa = OPERACAO_PESADA.lock().await;
    assert_eq!(tentar(&pool, &estado, dir.path(), Some(PIN)).await.unwrap_err().codigo, "OPERACAO_EM_ANDAMENTO");
    assert_eq!(arvore(dir.path()), antes);
    drop(presa);

    assert!(tentar(&pool, &estado, dir.path(), Some(PIN)).await.is_ok(), "livre a vaga, o mesmo pedido passa");
    assert_ne!(arvore(dir.path()), antes);
}

#[tokio::test]
async fn t_cc11_apaga_so_as_copias_em_claro_com_satelites_e_registra_so_o_codigo() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let total = listar(dir.path()).await.unwrap();
    assert_eq!(total.total_arquivos, 4);
    let conteudo_do_ativo = std::fs::read(dir.path().join("planejador.db")).unwrap();

    let resultado = tentar(&pool, &estado, dir.path(), Some(PIN)).await.unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (4, 0));
    assert_eq!(resultado.bytes_liberados, total.total_bytes);
    assert_eq!(arvore(dir.path()), depois_de_apagar_tudo(), "nem a pasta vazia de pre-restauracao fica");
    assert_eq!(std::fs::read(dir.path().join("planejador.db")).unwrap(), conteudo_do_ativo);
    assert_eq!(listar(dir.path()).await.unwrap().total_arquivos, 0);
    assert_eq!(
        linhas_do_log(&pool).await,
        vec![("bancoCifrado".into(), "configurar".into(), Some("copias_claras_apagadas".into()))]
    );

    // Segunda vez: nada a apagar não é erro e não enche o log.
    let de_novo = tentar(&pool, &estado, dir.path(), Some(PIN)).await.unwrap();
    assert_eq!((de_novo.apagados, de_novo.falhas, de_novo.bytes_liberados), (0, 0, 0));
    assert_eq!(linhas_do_log(&pool).await.len(), 1);
}

/// Remove de verdade, menos os caminhos que terminam em um dos nomes em `recusa`, que falham como num arquivo preso.
fn remover_menos(
    recusa: &'static [&'static str],
    pedidos: Arc<Mutex<Vec<PathBuf>>>,
) -> impl Fn(&Path) -> std::io::Result<()> + Send + 'static {
    move |alvo| {
        pedidos.lock().unwrap().push(alvo.to_path_buf());
        let nome = alvo.file_name().unwrap().to_string_lossy().into_owned();
        if recusa.contains(&nome.as_str()) {
            return Err(std::io::Error::other("preso"));
        }
        std::fs::remove_file(alvo)
    }
}

#[tokio::test]
async fn t_cc12_falha_em_um_arquivo_nao_para_os_outros_e_conta_as_falhas() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let pedidos = Arc::new(Mutex::new(Vec::new()));
    let preso: &'static [&'static str] = &[DIARIO_B, "planejador.db-shm"];

    let resultado = apagar_com(
        &pool,
        &estado,
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        remover_menos(preso, pedidos),
    )
    .await
    .unwrap();

    // Satélites antes do banco: o que falha deixa o `.db` no disco e na lista, para a próxima tentativa achá-lo.
    // Saíram A (116), a pré-migração (66) e os dois `-wal` (5 + 10); B e a pré-restauração ficaram por inteiro.
    assert_eq!((resultado.apagados, resultado.falhas), (2, 2));
    assert_eq!(resultado.bytes_liberados, 116 + 66 + 5 + 10);
    let pasta = backups(dir.path());
    assert!(pasta.join(DIARIO_B).exists(), "banco preso continua inteiro e listável");
    assert!(!pasta.join(format!("{DIARIO_B}-wal")).exists(), "o satélite que saiu não volta");
    assert!(!pasta.join(DIARIO_A).exists());
    let pre = pasta.join("pre-restauracao").join(PASTA_PRE_RESTAURACAO);
    assert!(pre.join("planejador.db").exists(), "`-shm` preso: o banco não é apagado antes dele");
    assert!(pre.join("planejador.db-shm").exists() && pre.exists());
    assert_eq!(listar(dir.path()).await.unwrap().total_arquivos, 2, "as duas que falharam seguem na lista");
    assert_eq!(linhas_do_log(&pool).await.len(), 1, "saiu algo, então o log registra");
}

#[tokio::test]
async fn t_cc13_so_pede_para_remover_o_que_estava_na_lista_e_os_satelites_antes_do_banco() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let pedidos = Arc::new(Mutex::new(Vec::new()));
    let pasta = backups(dir.path());
    let pre = pasta.join("pre-restauracao").join(PASTA_PRE_RESTAURACAO);
    let mut esperados: Vec<PathBuf> = vec![
        pasta.join(DIARIO_A),
        pasta.join(DIARIO_B),
        pasta.join(format!("{DIARIO_B}-wal")),
        pasta.join("pre-migracao").join(PRE_MIGRACAO),
        pre.join("planejador.db"),
        pre.join("planejador.db-wal"),
        pre.join("planejador.db-shm"),
    ];
    esperados.sort();

    apagar_com(
        &pool,
        &estado,
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        remover_menos(&[], pedidos.clone()),
    )
    .await
    .unwrap();

    let pedidos = pedidos.lock().unwrap().clone();
    let mut ordenados = pedidos.clone();
    ordenados.sort();
    assert_eq!(ordenados, esperados, "nada fora da lista, nada repetido");
    let posicao = |p: &Path| pedidos.iter().position(|x| x == p).unwrap();
    assert!(posicao(&pre.join("planejador.db-wal")) < posicao(&pre.join("planejador.db")));
    assert!(posicao(&pre.join("planejador.db-shm")) < posicao(&pre.join("planejador.db")));
    assert!(posicao(&pasta.join(format!("{DIARIO_B}-wal"))) < posicao(&pasta.join(DIARIO_B)));
}

#[tokio::test]
async fn t_cc14_apaga_tambem_o_pre_restauracao_mais_recente_e_nenhum_fica_para_tras() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let pre = backups(dir.path()).join("pre-restauracao");
    // A retenção do app guarda 3 pastas datadas; a mais recente é a rede de segurança logo depois de cifrar.
    for pasta in ["20261006_1000", "20261007_1000", "20261008_1000"] {
        escrever_aberto(&pre.join(pasta).join("planejador.db"), 40);
    }
    planbak_testado(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;

    let resultado = tentar(&pool, &estado_cifrado(), dir.path(), Some(PIN)).await.unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (3, 0));
    assert!(
        !pre.join("20261008_1000").exists() && std::fs::read_dir(&pre).unwrap().next().is_none(),
        "decisão de produto em 17/10: a mais recente também sai, depois do PIN"
    );
}

#[tokio::test]
async fn t_cc15_arquivo_que_sumiu_entre_a_lista_e_a_remocao_conta_como_ja_apagado() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let sumiu = |alvo: &Path| {
        if alvo.file_name().is_some_and(|n| n == DIARIO_B) {
            return Err(std::io::Error::from(std::io::ErrorKind::NotFound));
        }
        std::fs::remove_file(alvo)
    };

    let resultado = apagar_com(
        &pool,
        &estado_cifrado(),
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        sumiu,
    )
    .await
    .unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (4, 0), "a retenção apagou o arquivo na frente: não é falha");
}

#[tokio::test]
async fn t_cc16_cancelar_o_comando_no_meio_nao_solta_a_trava_e_o_log_sai_no_fim() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let primeira = Arc::new(std::sync::atomic::AtomicBool::new(true));
    // O sinal marca o instante em que a tarefa solta já está dentro da remoção; cancelar antes disso (por tempo
    // fixo) falhava sob carga, porque a conferência do PIN ainda estava rodando e a trava nem tinha passado à tarefa.
    let (comecou, mut comeco) = tokio::sync::mpsc::unbounded_channel::<()>();
    let devagar = move |alvo: &Path| {
        if primeira.swap(false, std::sync::atomic::Ordering::SeqCst) {
            let _ = comecou.send(());
            std::thread::sleep(Duration::from_millis(300));
        }
        std::fs::remove_file(alvo)
    };

    let (estado, parametros) = (estado_cifrado(), parametros(Duration::ZERO));
    let mut pedido =
        Box::pin(apagar_com(&pool, &estado, dir.path(), Some(Senha::de(PIN)), &parametros, agora(), devagar));
    tokio::select! {
        _ = &mut pedido => panic!("o pedido terminou antes de a remoção começar"),
        _ = comeco.recv() => {}
    }
    drop(pedido);

    assert!(OPERACAO_PESADA.try_lock().is_err(), "a tarefa solta segue dona da trava depois do cancelamento");
    let limite = std::time::Instant::now() + Duration::from_secs(30);
    while OPERACAO_PESADA.try_lock().is_err() {
        assert!(std::time::Instant::now() < limite, "a trava ficou presa");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(arvore(dir.path()), depois_de_apagar_tudo(), "a tarefa solta terminou o trabalho");
    assert_eq!(linhas_do_log(&pool).await.len(), 1, "e registrou o apagamento mesmo sem ninguém esperando");
}

#[test]
fn t_cc17_pasta_com_acento_no_nome_nao_derruba_a_lista() {
    let dir = tempfile::tempdir().unwrap();
    let pre = backups(dir.path()).join("pre-restauracao");
    escrever_aberto(&pre.join(PASTA_PRE_RESTAURACAO).join("planejador.db"), 10);
    // O byte 13 cai no meio do `é`: cortar o nome por byte entra em pânico.
    escrever_aberto(&pre.join("20261005_100é").join("planejador.db"), 10);

    let copias = copias_em(dir.path());

    assert_eq!(copias.len(), 1, "só a pasta com nome do app: {copias:?}");
}

#[tokio::test]
async fn t_cc18_teste_recente_sem_o_planbak_que_ele_cobriu_nao_libera_o_apagamento() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    montar_cenario(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let planbak = backups(dir.path()).join("cifrados").join("planejador_20261010_090000.planbak");

    // O backup testado foi apagado à mão: o log ainda diz «teste ok», mas não há o que restaurar.
    std::fs::remove_file(&planbak).unwrap();
    let antes = arvore(dir.path());
    assert_eq!(tentar(&pool, &estado, dir.path(), Some(PIN)).await.unwrap_err().codigo, "SEM_BACKUP_RECENTE");
    assert_eq!(arvore(dir.path()), antes);

    // Só existe um backup criado depois do teste: ele nunca foi testado.
    let novo = backups(dir.path()).join("cifrados").join("planejador_20261014_130000.planbak");
    escrever_aberto(&novo, 10);
    datar(&novo, "2026-10-14T13:00:00Z");
    let com_o_novo = arvore(dir.path());
    assert_eq!(tentar(&pool, &estado, dir.path(), Some(PIN)).await.unwrap_err().codigo, "SEM_BACKUP_RECENTE");
    assert_eq!(arvore(dir.path()), com_o_novo);

    // Com um backup que já existia quando o teste rodou, volta a valer.
    escrever_aberto(&planbak, 10);
    datar(&planbak, "2026-10-13T12:00:00Z");
    assert!(tentar(&pool, &estado, dir.path(), Some(PIN)).await.is_ok());
}

#[tokio::test]
async fn apagar_remove_a_sobra_decifrada_e_seus_satelites() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let pasta_cifrados = backups(dir.path()).join("cifrados");
    let sobra = pasta_cifrados.join(".testando_20261015_080000000.db");
    let sobra_wal = pasta_cifrados.join(".testando_20261015_080000000.db-wal");

    escrever_aberto(&sobra, 100);
    std::fs::write(&sobra_wal, vec![1u8; 25]).unwrap();
    planbak_testado(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();

    let pedidos = Arc::new(Mutex::new(Vec::new()));
    let resultado = apagar_com(
        &pool,
        &estado,
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        remover_menos(&[], pedidos.clone()),
    )
    .await
    .unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (1, 0));
    assert_eq!(resultado.bytes_liberados, 16 + 100 + 25);
    assert!(!sobra.exists(), "a sobra decifrada foi removida");
    assert!(!sobra_wal.exists(), "o -wal da sobra decifrada foi removido");
}

#[cfg(windows)]
fn criar_juncao(juncao: &Path, alvo: &Path) {
    let saida = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(juncao)
        .arg(alvo)
        .output()
        .expect("executar cmd /C mklink /J");
    assert!(
        saida.status.success(),
        "falha ao criar junção de {:?} para {:?}: {}",
        juncao,
        alvo,
        String::from_utf8_lossy(&saida.stderr)
    );
}

#[cfg(windows)]
#[tokio::test]
async fn pasta_pre_migracao_que_e_juncao_para_fora_de_backups_nao_lista_nada() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    std::fs::create_dir_all(&pasta).unwrap();
    let fora = dir.path().join("fora");
    std::fs::create_dir_all(&fora).unwrap();
    let arquivo_fora = fora.join("planejador_v1_para_v2_20261015_0800.db");
    escrever_aberto(&arquivo_fora, 100);

    let juncao = pasta.join("pre-migracao");
    criar_juncao(&juncao, &fora);

    let copias = copias_em(dir.path());
    assert_eq!(copias.len(), 0, "não deve listar cópias de junção: {copias:?}");

    planbak_testado(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let pedidos = Arc::new(Mutex::new(Vec::new()));
    let resultado = apagar_com(
        &pool,
        &estado,
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        remover_menos(&[], pedidos.clone()),
    )
    .await
    .unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (0, 0));
    assert!(arquivo_fora.exists(), "o arquivo fora de backups continua existindo");
}

#[cfg(windows)]
#[tokio::test]
async fn pasta_cifrados_que_e_juncao_para_fora_de_backups_nao_lista_nada() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    std::fs::create_dir_all(&pasta).unwrap();
    let fora = dir.path().join("fora");
    std::fs::create_dir_all(&fora).unwrap();
    let arquivo_fora = fora.join(".exportando_20261015_080000.db");
    escrever_aberto(&arquivo_fora, 100);

    let juncao = pasta.join("cifrados");
    criar_juncao(&juncao, &fora);

    let copias = copias_em(dir.path());
    assert_eq!(copias.len(), 0, "não deve listar cópias de junção: {copias:?}");

    planbak_testado(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let pedidos = Arc::new(Mutex::new(Vec::new()));
    let resultado = apagar_com(
        &pool,
        &estado,
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        remover_menos(&[], pedidos.clone()),
    )
    .await
    .unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (0, 0));
    assert!(arquivo_fora.exists(), "o arquivo fora de backups continua existindo");
}

#[cfg(windows)]
#[tokio::test]
async fn pasta_pre_restauracao_que_e_juncao_para_fora_de_backups_nao_lista_nada() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let pasta = backups(dir.path());
    std::fs::create_dir_all(&pasta).unwrap();
    let fora = dir.path().join("fora");
    let subpasta_fora = fora.join("20261015_0800");
    std::fs::create_dir_all(&subpasta_fora).unwrap();
    let arquivo_fora = subpasta_fora.join("planejador.db");
    escrever_aberto(&arquivo_fora, 100);

    let juncao = pasta.join("pre-restauracao");
    criar_juncao(&juncao, &fora);

    let copias = copias_em(dir.path());
    assert_eq!(copias.len(), 0, "não deve listar cópias de junção: {copias:?}");

    planbak_testado(dir.path());
    let pool = pool_com_pin(Some(TESTE_EM_DIA)).await;
    let estado = estado_cifrado();
    let pedidos = Arc::new(Mutex::new(Vec::new()));
    let resultado = apagar_com(
        &pool,
        &estado,
        dir.path(),
        Some(Senha::de(PIN)),
        &parametros(Duration::ZERO),
        agora(),
        remover_menos(&[], pedidos.clone()),
    )
    .await
    .unwrap();

    assert_eq!((resultado.apagados, resultado.falhas), (0, 0));
    assert!(arquivo_fora.exists(), "o arquivo fora de backups continua existindo");
}

#[cfg(windows)]
#[tokio::test]
async fn pasta_backups_que_e_juncao_para_fora_nao_lista_nada() {
    let _vez = UM_POR_VEZ.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let fora = dir.path().join("fora");
    std::fs::create_dir_all(&fora).unwrap();
    let arquivo_fora = fora.join(DIARIO_A);
    escrever_aberto(&arquivo_fora, 100);

    let juncao = backups(dir.path());
    criar_juncao(&juncao, &fora);

    let copias = copias_em(dir.path());
    assert_eq!(copias.len(), 0, "não deve listar cópias quando backups é junção: {copias:?}");
}
