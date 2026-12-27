//! Cópias em claro: backups `.db` abertos (com o cabeçalho do SQLite) que continuam em `backups/` depois de
//! cifrar o banco: a lista, por tipo, e o apagar com PIN. Olha os três lugares onde o app mesmo grava banco
//! (raiz, `pre-migracao/` e `pre-restauracao/<AAAAMMDD_HHMM>/planejador.db`) e `cifrados/` (apenas para sobras
//! temporárias decifradas de exportação e teste), só arquivo comum com nome que o app reconhece, e só quando
//! os 16 primeiros bytes são o cabeçalho do SQLite.

use std::io::Read;
use std::path::{Path, PathBuf};

use super::banco_cifrado::CABECALHO_SQLITE;
use std::sync::atomic::Ordering;

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;

use super::autorizacao;
use super::backup_cifrado;
use super::contrato::{ApagarCopiasClarasResultadoDto, CopiasClarasDto, GrupoCopiasDto};
use super::erro::{Codigo, ProtecaoErro};
use super::status::{backup_cifrado_em_dia, ultimo_teste_ok, ProtecaoState};
use super::OPERACAO_PESADA;
use crate::backup::{destino_padrao_em, retencao};
use crate::concorrencia::bloqueante_com_vaga;
use crate::seguranca::{Parametros, Senha};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TipoCopia {
    Diario,
    PreMigracao,
    PreRestauracao,
}

/// Um banco aberto de `backups/` com os satélites do SQLite que existirem ao lado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CopiaClara {
    pub caminho: PathBuf,
    pub tipo: TipoCopia,
    pub satelites: Vec<PathBuf>,
    pub bytes: u64,
}

/// Arquivo comum, não link: o `symlink_metadata` não segue o link, então um atalho para fora de `backups/` não conta.
fn e_arquivo_comum(caminho: &Path) -> bool {
    std::fs::symlink_metadata(caminho).map(|m| m.file_type().is_file()).unwrap_or(false)
}

fn e_pasta_comum(caminho: &Path) -> bool {
    std::fs::symlink_metadata(caminho).map(|m| m.file_type().is_dir()).unwrap_or(false)
}

/// Só é «em claro» com certeza quem começa com o cabeçalho do SQLite. Arquivo curto, ilegível ou sem cabeçalho
/// pode ser um cifrado pela metade: fica de fora em vez de ser tratado como cópia legível.
fn tem_cabecalho_sqlite(caminho: &Path) -> bool {
    let mut inicio = [0u8; 16];
    std::fs::File::open(caminho).and_then(|mut f| f.read_exact(&mut inicio)).is_ok() && &inicio == CABECALHO_SQLITE
}

fn com_sufixo(caminho: &Path, sufixo: &str) -> PathBuf {
    let mut nome = caminho.as_os_str().to_owned();
    nome.push(sufixo);
    PathBuf::from(nome)
}

fn tamanho(caminho: &Path) -> u64 {
    std::fs::symlink_metadata(caminho).map(|m| m.len()).unwrap_or(0)
}

fn copia_de(caminho: PathBuf, tipo: TipoCopia) -> Option<CopiaClara> {
    if !e_arquivo_comum(&caminho) || !tem_cabecalho_sqlite(&caminho) {
        return None;
    }
    let satelites: Vec<PathBuf> =
        ["-wal", "-shm", "-journal"].iter().map(|s| com_sufixo(&caminho, s)).filter(|p| e_arquivo_comum(p)).collect();
    let bytes = tamanho(&caminho) + satelites.iter().map(|p| tamanho(p)).sum::<u64>();
    Some(CopiaClara { caminho, tipo, satelites, bytes })
}

/// Nomes de arquivo `.db` de uma pasta que passam em `reconhece`.
fn bancos_da_pasta(pasta: &Path, reconhece: fn(&str) -> bool) -> Vec<PathBuf> {
    if !e_pasta_comum(pasta) {
        return Vec::new();
    }
    let Ok(entradas) = std::fs::read_dir(pasta) else {
        return Vec::new();
    };
    entradas
        .flatten()
        .filter_map(|e| {
            let nome = e.file_name().into_string().ok()?;
            (nome.ends_with(".db") && reconhece(&nome)).then(|| e.path())
        })
        .collect()
}

fn nome_de_diario(nome: &str) -> bool {
    retencao::extrair_data_hora(nome).is_some()
}

/// O app grava `planejador_v<N>_para_v<M>_<data>.db`; a extração da retenção aceita qualquer `planejador_*_<data>.db`.
fn nome_de_pre_migracao(nome: &str) -> bool {
    nome.starts_with("planejador_v") && retencao::extrair_data_hora_pre_migracao(nome).is_some()
}

/// Sobras temporárias em claro de exportação (`.exportando_<carimbo>.db`) ou teste de restauração
/// (`.testando_<carimbo>.db`) deixadas em `backups/cifrados/`.
fn nome_de_sobra_decifrada(nome: &str) -> bool {
    nome.starts_with(".testando_") || nome.starts_with(".exportando_")
}

/// Varre `<dados>/backups`. Pasta ausente ou ilegível = nenhuma cópia.
pub(crate) fn copias_em(dados: &Path) -> Vec<CopiaClara> {
    let raiz = destino_padrao_em(dados);
    if !e_pasta_comum(&raiz) {
        return Vec::new();
    }
    let mut copias: Vec<CopiaClara> = Vec::new();
    copias.extend(bancos_da_pasta(&raiz, nome_de_diario).into_iter().filter_map(|p| copia_de(p, TipoCopia::Diario)));
    copias.extend(
        bancos_da_pasta(&raiz.join("pre-migracao"), nome_de_pre_migracao)
            .into_iter()
            .filter_map(|p| copia_de(p, TipoCopia::PreMigracao)),
    );
    // Sobras temporárias decifradas em `cifrados/` entram como `TipoCopia::Diario` para contar no resumo
    // (`diarios`, `total_arquivos` e `total_bytes`) e saírem pelo mesmo `apagar`, sem alterar o contrato Rust↔TS nem o front.
    copias.extend(
        bancos_da_pasta(&raiz.join("cifrados"), nome_de_sobra_decifrada)
            .into_iter()
            .filter_map(|p| copia_de(p, TipoCopia::Diario)),
    );
    // `pre-restauracao/<AAAAMMDD_HHMM>/planejador.db`: a pasta e a subpasta têm de ser pastas de verdade.
    let pre_restauracao = raiz.join("pre-restauracao");
    if e_pasta_comum(&pre_restauracao) {
        if let Ok(subpastas) = std::fs::read_dir(&pre_restauracao) {
            for subpasta in subpastas.flatten() {
                let reconhecida = subpasta
                    .file_name()
                    .to_str()
                    .is_some_and(|n| retencao::extrair_data_hora_pre_restauracao_nome(n).is_some());
                if reconhecida && e_pasta_comum(&subpasta.path()) {
                    copias.extend(copia_de(subpasta.path().join("planejador.db"), TipoCopia::PreRestauracao));
                }
            }
        }
    }
    copias
}

fn grupo(copias: &[CopiaClara], tipo: TipoCopia) -> GrupoCopiasDto {
    let do_tipo = copias.iter().filter(|c| c.tipo == tipo);
    GrupoCopiasDto { quantidade: do_tipo.clone().count() as u64, tamanho_bytes: do_tipo.map(|c| c.bytes).sum() }
}

/// Só contagens e tamanhos: o front não recebe caminho nenhum.
pub(crate) fn resumir(copias: &[CopiaClara]) -> CopiasClarasDto {
    CopiasClarasDto {
        diarios: grupo(copias, TipoCopia::Diario),
        pre_migracao: grupo(copias, TipoCopia::PreMigracao),
        pre_restauracao: grupo(copias, TipoCopia::PreRestauracao),
        total_arquivos: copias.len() as u64,
        total_bytes: copias.iter().map(|c| c.bytes).sum(),
    }
}

pub(crate) async fn listar(dados: &Path) -> Result<CopiasClarasDto, ProtecaoErro> {
    let dados = dados.to_path_buf();
    let copias = bloqueante_com_vaga(move || copias_em(&dados)).await.map_err(|_| {
        tracing::warn!(origem = "vaga", "falha interna ao listar as cópias em claro");
        ProtecaoErro::from(Codigo::ErroInterno)
    })?;
    Ok(resumir(&copias))
}

const SQL_REGISTRAR: &str = "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
     VALUES ('bancoCifrado', 'configurar', 'copias_claras_apagadas', ?)";

/// O único `remove_file` do módulo: o guardião de `protecao/guardioes.rs` confere que só `apagar_copias` o chama.
fn remover_arquivo(alvo: &Path) -> std::io::Result<()> {
    std::fs::remove_file(alvo)
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Apagadas {
    apagados: u64,
    falhas: u64,
    bytes_liberados: u64,
}

/// Arquivo que já não existe (a retenção do app passou na frente) conta como apagado, não como falha.
fn saiu(resultado: std::io::Result<()>) -> bool {
    match resultado {
        Ok(()) => true,
        Err(erro) => erro.kind() == std::io::ErrorKind::NotFound,
    }
}

/// Remove cada cópia da lista: os satélites primeiro, o banco por último. Se um satélite não sai, o banco fica onde
/// está e continua na lista (só o `.db` com cabeçalho é reconhecido; um `-wal` sozinho, com dados legíveis, nunca
/// mais apareceria). Falha em uma cópia não para as outras.
fn apagar_copias(copias: &[CopiaClara], remover: &impl Fn(&Path) -> std::io::Result<()>) -> Apagadas {
    let mut total = Apagadas::default();
    for copia in copias {
        let mut completa = true;
        for satelite in &copia.satelites {
            let do_satelite = tamanho(satelite);
            if saiu(remover(satelite)) {
                total.bytes_liberados += do_satelite;
            } else {
                completa = false;
            }
        }
        let do_banco = tamanho(&copia.caminho);
        if completa && saiu(remover(&copia.caminho)) {
            total.bytes_liberados += do_banco;
            total.apagados += 1;
            if copia.tipo == TipoCopia::PreRestauracao {
                // A pasta datada só existia para guardar este banco; `remove_dir` recusa pasta com sobra.
                if let Some(pasta) = copia.caminho.parent() {
                    let _ = std::fs::remove_dir(pasta);
                }
            }
        } else {
            total.falhas += 1;
        }
    }
    total
}

/// Existe um `.planbak` de arquivo comum que já estava na pasta quando o último teste de restauração deu certo. O log
/// só guarda o código do evento (sem dígito, sem nome), então esta é a ligação possível entre o teste e um arquivo:
/// se o testado foi apagado, ou só há backup criado depois do teste, o teste não cobre nada que ainda exista.
fn ha_planbak_ate(pasta: &Path, limite: DateTime<Utc>) -> bool {
    let limite = std::time::SystemTime::from(limite);
    let Ok(entradas) = std::fs::read_dir(pasta) else {
        return false;
    };
    entradas.flatten().any(|entrada| {
        let e_planbak = entrada.file_name().to_str().is_some_and(|nome| nome.ends_with(".planbak"));
        let metadados = std::fs::symlink_metadata(entrada.path()).ok();
        e_planbak
            && metadados.is_some_and(|m| m.file_type().is_file() && m.modified().is_ok_and(|quando| quando <= limite))
    })
}

async fn backup_testado_ainda_existe(pool: &SqlitePool, dados: &Path) -> Result<bool, ProtecaoErro> {
    let Some(testado_em) = ultimo_teste_ok(pool).await? else {
        return Ok(false);
    };
    let pasta = backup_cifrado::pasta_em(dados);
    bloqueante_com_vaga(move || ha_planbak_ate(&pasta, testado_em)).await.map_err(|_| {
        tracing::warn!(origem = "vaga", "falha interna ao conferir o backup cifrado");
        ProtecaoErro::from(Codigo::ErroInterno)
    })
}

/// «Apagar cópias em claro». Ordem: uma operação pesada por vez → banco ativo cifrado → backup cifrado testado há
/// ≤ 7 dias → PIN → lista recalculada na hora → remoção (satélites antes do banco). Qualquer recusa antes da remoção deixa o disco como estava.
pub(crate) async fn apagar(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    dados: &Path,
    pin: Option<Senha>,
    parametros: &Parametros,
    agora: DateTime<Utc>,
) -> Result<ApagarCopiasClarasResultadoDto, ProtecaoErro> {
    apagar_com(pool, estado, dados, pin, parametros, agora, remover_arquivo).await
}

/// Igual a `apagar`, com o `remover` injetável para os testes provarem o apagamento parcial.
pub(crate) async fn apagar_com(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    dados: &Path,
    pin: Option<Senha>,
    parametros: &Parametros,
    agora: DateTime<Utc>,
    remover: impl Fn(&Path) -> std::io::Result<()> + Send + 'static,
) -> Result<ApagarCopiasClarasResultadoDto, ProtecaoErro> {
    let vez = OPERACAO_PESADA.try_lock().map_err(|_| ProtecaoErro::from(Codigo::OperacaoEmAndamento))?;
    if !estado.banco_cifrado.load(Ordering::Acquire) {
        return Err(Codigo::ArgumentoInvalido.into());
    }
    if !backup_cifrado_em_dia(pool, agora).await? || !backup_testado_ainda_existe(pool, dados).await? {
        return Err(Codigo::SemBackupRecente.into());
    }
    autorizacao::exigir_pin(pool, pin, parametros).await?;

    // Daqui em diante há arquivo saindo do disco: a tarefa solta termina, registra no log e só então solta a trava,
    // mesmo que o comando seja cancelado (a webview recarregar, a janela fechar).
    let (pool, dados) = (pool.clone(), dados.to_path_buf());
    let feito = tokio::spawn(async move {
        let _vez = vez;
        let feito = bloqueante_com_vaga(move || apagar_copias(&copias_em(&dados), &remover)).await.map_err(|_| {
            tracing::warn!(origem = "vaga", "falha interna ao apagar as cópias em claro");
            ProtecaoErro::from(Codigo::ErroInterno)
        })?;
        if feito.bytes_liberados > 0 {
            let carimbo = agora.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
            if sqlx::query(SQL_REGISTRAR).bind(carimbo).execute(&pool).await.is_err() {
                // Os arquivos já saíram: falhar aqui faria a tela dizer que nada foi apagado.
                tracing::warn!(origem = "log", "não consegui registrar o apagamento das cópias em claro");
            }
        }
        Ok::<Apagadas, ProtecaoErro>(feito)
    })
    .await??;
    Ok(ApagarCopiasClarasResultadoDto {
        apagados: feito.apagados,
        falhas: feito.falhas,
        bytes_liberados: feito.bytes_liberados,
    })
}
