//! Camada 3: banco cifrado em repouso (SQLCipher), chave bruta no Cofre do Windows (P6 item 9, P10 item 8).
//!
//! A troca do arquivo só acontece **no boot**: o pool é imutável durante a execução. O comando (`cifrar`/`decifrar`)
//! prepara e confere `planejador.cifrar` (ou `.decifrar`) com todas as conexões do pool seguradas, para nada ser
//! gravado depois do retrato, e reinicia o app. No boot, `aplicar_troca_pendente` confere de novo, guarda o banco
//! antigo em `backups/pre-restauracao/` e põe o novo no lugar. Falhou em qualquer passo: o antigo fica como estava.
//! A chave (32 bytes aleatórios) nunca sai do Cofre para log, DTO ou disco; o app nunca a apaga.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Local, Utc};
use sqlx::pool::PoolConnection;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{ConnectOptions, Sqlite, SqliteConnection, SqlitePool};
use zeroize::Zeroizing;

use super::contrato::MigracaoBancoResultadoDto;
use super::erro::{Codigo, ProtecaoErro};
use super::status::{backup_cifrado_em_dia, ProtecaoState};
use super::{autorizacao, planbak, OPERACAO_PESADA};
use crate::concorrencia::bloqueante_com_vaga;
use crate::seguranca::{Parametros, Senha};

const BYTES_CHAVE: usize = 32;
const PENDENTE_CIFRAR: &str = "planejador.cifrar";
const PENDENTE_DECIFRAR: &str = "planejador.decifrar";
const SERVICO_COFRE: &str = "planejador-contas.banco";
const USUARIO_COFRE: &str = "chave";
pub(crate) const CABECALHO_SQLITE: &[u8; 16] = b"SQLite format 3\0";
/// Página padrão do SQLCipher 4: o arquivo cifrado é sempre um múltiplo dela.
const TAMANHO_DA_PAGINA: u64 = 4096;
/// Quanto esperar por todas as conexões do pool antes de desistir (alguma tarefa de fundo segurando uma).
const ESPERA_PELO_POOL: Duration = Duration::from_secs(10);

const SQL_ANEXAR: &str = "ATTACH DATABASE ? AS destino_exportado KEY ?";
const SQL_EXPORTAR: &str = "SELECT sqlcipher_export('destino_exportado')";
const SQL_VERSAO_DO_USUARIO: &str = "PRAGMA main.user_version";
const SQL_SOLTAR: &str = "DETACH DATABASE destino_exportado";
const SQL_INTEGRIDADE: &str = "PRAGMA integrity_check";
const SQL_ESQUEMA: &str =
    "SELECT type, name FROM sqlite_master WHERE substr(name, 1, 7) <> 'sqlite_' ORDER BY type, name";
const SQL_TABELAS: &str =
    "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name";
const SQL_LIGADO_EM: &str =
    "SELECT MAX(registrado_em) FROM protecao_log WHERE camada = 'bancoCifrado' AND acao = 'ligar'";
const SQL_REGISTRAR: &str = "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('bancoCifrado', ?, ?)";

// ── Chave e Cofre ────────────────────────────────────────────────────────────────────────────────────────────

/// 256 bits aleatórios. Entra no SQLCipher como chave bruta (`x'<64 hex>'`): sem PBKDF2 por conexão (~0,8 s cada
/// com frase, medido no spike); zerada ao sair de escopo; nunca aparece em `Debug`.
pub struct ChaveBanco(Zeroizing<[u8; BYTES_CHAVE]>);

impl ChaveBanco {
    pub(crate) fn de_bytes(bytes: [u8; BYTES_CHAVE]) -> Self {
        ChaveBanco(Zeroizing::new(bytes))
    }

    pub(crate) fn sortear(sorteio: planbak::Sorteio<'_>) -> Result<Self, ProtecaoErro> {
        let mut bytes = Zeroizing::new([0u8; BYTES_CHAVE]);
        sorteio(bytes.as_mut_slice())?;
        Ok(ChaveBanco(bytes))
    }

    pub(crate) fn bytes(&self) -> &[u8; BYTES_CHAVE] {
        &self.0
    }

    /// 64 dígitos hexadecimais: o que o Cofre guarda.
    pub(crate) fn texto_hex(&self) -> Zeroizing<String> {
        // Capacidade exata e dígitos de uma tabela: nenhuma `String` temporária com pedaços da chave fica no heap.
        const DIGITOS: &[u8; 16] = b"0123456789abcdef";
        let mut texto = Zeroizing::new(String::with_capacity(BYTES_CHAVE * 2));
        for byte in self.0.iter() {
            texto.push(char::from(DIGITOS[usize::from(byte >> 4)]));
            texto.push(char::from(DIGITOS[usize::from(byte & 0x0f)]));
        }
        texto
    }

    pub(crate) fn de_texto_hex(texto: &str) -> Option<Self> {
        let bytes = texto.as_bytes();
        if bytes.len() != BYTES_CHAVE * 2 {
            return None;
        }
        let mut chave = Zeroizing::new([0u8; BYTES_CHAVE]);
        let (pares, _) = bytes.as_chunks::<2>();
        for (destino, par) in chave.iter_mut().zip(pares) {
            let par = std::str::from_utf8(par).ok()?;
            *destino = u8::from_str_radix(par, 16).ok()?;
        }
        Some(ChaveBanco(chave))
    }

    /// `x'<hex>'`: a forma que o SQLCipher reconhece como chave bruta, também dentro de um `bind`.
    pub(crate) fn literal(&self) -> Zeroizing<String> {
        let hex = self.texto_hex();
        let mut texto = Zeroizing::new(String::with_capacity(hex.len() + 3));
        texto.push_str("x'");
        texto.push_str(hex.as_str());
        texto.push('\'');
        texto
    }

    /// Valor para `SqliteConnectOptions::pragma("key", …)`: o sqlx escreve `PRAGMA key = <valor>`, então o literal vai
    /// entre aspas duplas.
    fn valor_do_pragma(&self) -> Zeroizing<String> {
        let literal = self.literal();
        let mut valor = Zeroizing::new(String::with_capacity(literal.len() + 2));
        valor.push('"');
        valor.push_str(literal.as_str());
        valor.push('"');
        valor
    }
}

impl Clone for ChaveBanco {
    fn clone(&self) -> Self {
        ChaveBanco(Zeroizing::new(*self.0))
    }
}

impl std::fmt::Debug for ChaveBanco {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ChaveBanco(***)")
    }
}

/// A chave é o primeiro pragma da conexão. Sem chave, as opções passam intactas. Com chave, o sqlx para de
/// registrar o texto dos comandos: o `PRAGMA key` leva a chave escrita e, se passasse de 1 s, iria como WARN
/// para o `perf.log`.
pub(crate) fn com_chave(opcoes: SqliteConnectOptions, chave: Option<&ChaveBanco>) -> SqliteConnectOptions {
    match chave {
        Some(chave) => {
            // O sqlx guarda uma cópia do valor dentro das opções; isso não dá para zerar daqui.
            let valor = chave.valor_do_pragma();
            opcoes.pragma("key", valor.as_str().to_owned()).disable_statement_logging()
        }
        None => opcoes,
    }
}

/// O Cofre não respondeu. O motivo (texto do `keyring`) não sobe: podia carregar nome de credencial.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CofreFalhou;

/// Onde a chave do banco mora. Trait para os testes usarem memória em vez do Cofre do Windows. Chamadas são
/// bloqueantes (syscalls do Credential Manager): quem usa passa por `bloqueante_com_vaga`.
pub trait CofreBanco: Send + Sync {
    fn ler(&self) -> Result<Option<ChaveBanco>, CofreFalhou>;
    fn gravar(&self, chave: &ChaveBanco) -> Result<(), CofreFalhou>;
}

/// Gerenciador de Credenciais do Windows via `keyring`.
pub struct CofreDoWindows;

impl CofreDoWindows {
    fn entrada() -> Result<keyring::Entry, CofreFalhou> {
        keyring::Entry::new(SERVICO_COFRE, USUARIO_COFRE).map_err(|_| CofreFalhou)
    }
}

impl CofreBanco for CofreDoWindows {
    fn ler(&self) -> Result<Option<ChaveBanco>, CofreFalhou> {
        match Self::entrada()?.get_password().map(Zeroizing::new) {
            // Texto que não é uma chave de 32 bytes: o Cofre foi mexido por fora; nunca usar nem sobrescrever.
            Ok(texto) => ChaveBanco::de_texto_hex(&texto).map(Some).ok_or(CofreFalhou),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(CofreFalhou),
        }
    }

    fn gravar(&self, chave: &ChaveBanco) -> Result<(), CofreFalhou> {
        Self::entrada()?.set_password(chave.texto_hex().as_str()).map_err(|_| CofreFalhou)
    }
}

/// A chave que o Cofre tem; ausente ou Cofre fora do ar = `CHAVE_COFRE_FALHOU`.
pub(crate) async fn chave_do_arquivo(cofre: Arc<dyn CofreBanco>) -> Result<ChaveBanco, ProtecaoErro> {
    let lida = bloqueante_com_vaga(move || cofre.ler()).await.map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    match lida {
        Ok(Some(chave)) => Ok(chave),
        Ok(None) | Err(CofreFalhou) => {
            tracing::warn!(origem = "cofre", "chave do banco indisponível");
            Err(Codigo::ChaveCofreFalhou.into())
        }
    }
}

/// Reaproveita a chave que já está no Cofre (backups do dia feitos com ela continuam abrindo) ou grava uma nova.
async fn chave_para_cifrar(cofre: Arc<dyn CofreBanco>) -> Result<ChaveBanco, ProtecaoErro> {
    let resultado = bloqueante_com_vaga(move || -> Result<ChaveBanco, ProtecaoErro> {
        if let Some(existente) = cofre.ler().map_err(|_| ProtecaoErro::from(Codigo::ChaveCofreFalhou))? {
            return Ok(existente);
        }
        let nova = ChaveBanco::sortear(&mut planbak::sortear_do_sistema)?;
        cofre.gravar(&nova).map_err(|_| ProtecaoErro::from(Codigo::ChaveCofreFalhou))?;
        Ok(nova)
    })
    .await
    .map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    if let Err(erro) = &resultado {
        tracing::warn!(origem = "cofre", codigo = erro.codigo, "não consegui obter a chave do banco");
    }
    resultado
}

// ── Cabeçalho do arquivo ───────────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EstadoDoArquivo {
    /// Não existe ou está vazio: o SQLite cria um banco aberto.
    Ausente,
    /// Começa com `SQLite format 3\0`, ou é menor que uma página (lixo: vai para a recuperação).
    Aberto,
    /// Não começa com o cabeçalho do SQLite e tem pelo menos uma página (>= 4096 bytes): banco cifrado (inclusive
    /// se danificado com bytes a mais ou truncado; nunca cai na recuperação por backup em claro).
    Cifrado,
}

/// Lê só os 16 primeiros bytes e o tamanho. Arquivo com cabeçalho que não é SQLite e com pelo menos uma página
/// (>= `TAMANHO_DA_PAGINA` bytes) é tratado como `Cifrado` (múltiplo de página ou não). Menor que uma página ou com
/// cabeçalho SQLite é tratado como `Aberto`. Assim, banco cifrado danificado para o boot e não é trocado por backup em claro.
pub fn estado_do_arquivo(caminho: &Path) -> std::io::Result<EstadoDoArquivo> {
    use std::io::Read;
    let tamanho = match std::fs::metadata(caminho) {
        Ok(meta) => meta.len(),
        Err(erro) if erro.kind() == std::io::ErrorKind::NotFound => return Ok(EstadoDoArquivo::Ausente),
        Err(erro) => return Err(erro),
    };
    if tamanho == 0 {
        return Ok(EstadoDoArquivo::Ausente);
    }
    let mut inicio = [0u8; 16];
    let lidos = std::fs::File::open(caminho)?.read(&mut inicio)?;
    if lidos < inicio.len() || &inicio == CABECALHO_SQLITE {
        return Ok(EstadoDoArquivo::Aberto);
    }
    Ok(if tamanho >= TAMANHO_DA_PAGINA { EstadoDoArquivo::Cifrado } else { EstadoDoArquivo::Aberto })
}

// ── SQL dinâmico: o único lugar do app que pode ter `AssertSqlSafe` ─────────────────────────────────────────

/// Nome de tabela que o app mesmo criou: letras, dígitos e `_`. Qualquer outra coisa não vira SQL.
fn identificador_seguro(nome: &str) -> bool {
    !nome.is_empty() && nome.len() <= 64 && nome.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// `PRAGMA` não aceita `bind`; o valor é um inteiro, então não há texto de ninguém na frase (gate de SQL, P6 item 9).
fn sql_versao_do_usuario(versao: i64) -> String {
    format!("PRAGMA destino_exportado.user_version = {versao}")
}

/// `COUNT(*)` por tabela: o nome vem de `sqlite_master` e só passa se for um identificador simples.
fn sql_contagem(tabela: &str) -> Option<String> {
    identificador_seguro(tabela).then(|| format!("SELECT COUNT(*) FROM \"{tabela}\""))
}

// ── Cópia, conferência e troca ─────────────────────────────────────────────────────────────────────────────────

fn falha(origem: &'static str) -> impl Fn(sqlx::Error) -> ProtecaoErro {
    move |_| {
        tracing::warn!(origem, "falha na migração do banco");
        Codigo::MigracaoBancoFalhou.into()
    }
}

fn como_texto(caminho: &Path) -> Result<&str, ProtecaoErro> {
    caminho.to_str().ok_or_else(|| Codigo::MigracaoBancoFalhou.into())
}

/// Grava em `destino` uma cópia de `main` com `sqlcipher_export`: cifrada com `chave_destino`, ou aberta (`None`).
/// `VACUUM INTO` não serve: a cópia sai com a cifra do banco de origem. Tudo numa conexão só; o caminho e a chave
/// vão por `bind`.
async fn exportar_para(
    conexao: &mut SqliteConnection,
    destino: &Path,
    chave_destino: Option<&ChaveBanco>,
) -> Result<(), ProtecaoErro> {
    let literal = chave_destino.map(ChaveBanco::literal).unwrap_or_default();
    sqlx::query(SQL_ANEXAR)
        .bind(como_texto(destino)?)
        // O sqlx guarda uma cópia do literal em String comum no bind; isso não dá para zerar daqui.
        .bind(literal.as_str())
        .execute(&mut *conexao)
        .await
        .map_err(falha("anexar"))?;
    let exportado = async {
        sqlx::query(SQL_EXPORTAR).fetch_all(&mut *conexao).await?;
        let versao: i64 = sqlx::query_scalar(SQL_VERSAO_DO_USUARIO).fetch_one(&mut *conexao).await?;
        sqlx::query(sqlx::AssertSqlSafe(sql_versao_do_usuario(versao))).execute(&mut *conexao).await?;
        Ok::<(), sqlx::Error>(())
    }
    .await;
    let solto = sqlx::query(SQL_SOLTAR).execute(&mut *conexao).await;
    exportado.map_err(falha("exportar"))?;
    solto.map_err(falha("soltar"))?;
    Ok(())
}

/// O que identifica um banco para a conferência: tabelas, índices, gatilhos e views, linhas por tabela e a versão.
#[derive(Debug, PartialEq, Eq)]
struct Retrato {
    esquema: Vec<(String, String)>,
    linhas: BTreeMap<String, i64>,
    versao: i64,
}

async fn retratar(conexao: &mut SqliteConnection) -> Result<Retrato, ProtecaoErro> {
    let esquema: Vec<(String, String)> =
        sqlx::query_as(SQL_ESQUEMA).fetch_all(&mut *conexao).await.map_err(falha("esquema"))?;
    let tabelas: Vec<String> =
        sqlx::query_scalar(SQL_TABELAS).fetch_all(&mut *conexao).await.map_err(falha("tabelas"))?;
    let mut linhas = BTreeMap::new();
    for tabela in tabelas {
        let sql_de_contagem = sql_contagem(&tabela).ok_or(ProtecaoErro::from(Codigo::MigracaoBancoFalhou))?;
        let total: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql_de_contagem))
            .fetch_one(&mut *conexao)
            .await
            .map_err(falha("contagem"))?;
        linhas.insert(tabela, total);
    }
    let versao: i64 =
        sqlx::query_scalar(SQL_VERSAO_DO_USUARIO).fetch_one(&mut *conexao).await.map_err(falha("versao"))?;
    Ok(Retrato { esquema, linhas, versao })
}

/// Abre um arquivo com uma conexão só, sem criar e sem mudar o modo de diário (nada de WAL novo na cópia).
async fn abrir_para_conferir(caminho: &Path, chave: Option<&ChaveBanco>) -> Result<SqlitePool, ProtecaoErro> {
    let opcoes = com_chave(SqliteConnectOptions::new().filename(caminho).create_if_missing(false), chave);
    SqlitePoolOptions::new().max_connections(1).connect_with(opcoes).await.map_err(falha("abrir_copia"))
}

/// `integrity_check` precisa devolver exatamente `ok`.
async fn integro(conexao: &mut SqliteConnection) -> Result<bool, ProtecaoErro> {
    let linhas: Vec<String> =
        sqlx::query_scalar(SQL_INTEGRIDADE).fetch_all(&mut *conexao).await.map_err(falha("integridade"))?;
    Ok(linhas == ["ok"])
}

/// A cópia só vale se abrir com a chave dela, passar no `integrity_check` e tiver o mesmo esquema, a mesma
/// contagem de linhas em toda tabela e a mesma versão da origem.
async fn conferir_copia(
    origem: &mut SqliteConnection,
    copia: &Path,
    chave_da_copia: Option<&ChaveBanco>,
) -> Result<(), ProtecaoErro> {
    let esperado = retratar(origem).await?;
    let pool = abrir_para_conferir(copia, chave_da_copia).await?;
    let resultado = async {
        let mut conexao = pool.acquire().await.map_err(falha("conferir"))?;
        if !integro(&mut conexao).await? {
            return Err(ProtecaoErro::from(Codigo::IntegridadeFalhou));
        }
        if retratar(&mut conexao).await? != esperado {
            tracing::warn!(origem = "conferencia", "a cópia não tem o mesmo conteúdo da origem");
            return Err(ProtecaoErro::from(Codigo::MigracaoBancoFalhou));
        }
        Ok(())
    }
    .await;
    pool.close().await;
    resultado
}

/// `.parcial` → `sync_all` → `rename`: o arquivo pendente só aparece inteiro.
fn publicar(parcial: &Path, pendente: &Path) -> Result<(), ProtecaoErro> {
    // Com escrita: no Windows o `sync_all` (FlushFileBuffers) recusa um arquivo aberto só para leitura.
    let arquivo = std::fs::OpenOptions::new()
        .write(true)
        .open(parcial)
        .map_err(|_| ProtecaoErro::from(Codigo::MigracaoBancoFalhou))?;
    arquivo.sync_all().map_err(|_| ProtecaoErro::from(Codigo::MigracaoBancoFalhou))?;
    drop(arquivo);
    std::fs::rename(parcial, pendente).map_err(|_| ProtecaoErro::from(Codigo::MigracaoBancoFalhou))
}

fn apagar_com_satelites(caminho: &Path) {
    for sufixo in ["", "-wal", "-shm", "-journal"] {
        let mut nome = caminho.as_os_str().to_owned();
        nome.push(sufixo);
        let _ = std::fs::remove_file(PathBuf::from(nome));
    }
}

fn parcial_de(pendente: &Path) -> PathBuf {
    let mut nome = pendente.as_os_str().to_owned();
    nome.push(".parcial");
    PathBuf::from(nome)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sentido {
    Cifrar,
    Decifrar,
}

impl Sentido {
    fn arquivo(self) -> &'static str {
        match self {
            Sentido::Cifrar => PENDENTE_CIFRAR,
            Sentido::Decifrar => PENDENTE_DECIFRAR,
        }
    }
}

/// O que o boot aplicou.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResultadoDaTroca {
    Cifrado,
    Decifrado,
}

/// Segura **todas** as conexões do pool: enquanto durarem, ninguém grava, e o retrato exportado é o banco inteiro.
/// O app reinicia logo depois, então elas só se soltam se a preparação falhar.
async fn segurar_o_pool(pool: &SqlitePool) -> Result<Vec<PoolConnection<Sqlite>>, ProtecaoErro> {
    let total = pool.options().get_max_connections();
    let mut conexoes = Vec::with_capacity(total as usize);
    for _ in 0..total {
        match tokio::time::timeout(ESPERA_PELO_POOL, pool.acquire()).await {
            Ok(Ok(conexao)) => conexoes.push(conexao),
            _ => {
                tracing::warn!(origem = "pool", "não consegui segurar todas as conexões do banco");
                return Err(Codigo::OperacaoEmAndamento.into());
            }
        }
    }
    Ok(conexoes)
}

/// Tudo o que um comando de troca precisa. `reiniciar` é o `app.restart()` em produção.
pub(crate) struct Ambiente<'a> {
    pub pool: &'a SqlitePool,
    pub dados: &'a Path,
    pub cofre: &'a Arc<dyn CofreBanco>,
    pub estado: &'a ProtecaoState,
    pub parametros: &'a Parametros,
}

/// Prepara `planejador.cifrar`/`.decifrar` com o pool inteiro seguro, confere a cópia e, só então, reinicia.
async fn preparar_troca(
    ambiente: &Ambiente<'_>,
    sentido: Sentido,
    chave_da_copia: Option<&ChaveBanco>,
    reiniciar: impl FnOnce(),
) -> Result<MigracaoBancoResultadoDto, ProtecaoErro> {
    let pendente = ambiente.dados.join(sentido.arquivo());
    let parcial = parcial_de(&pendente);
    let (a_apagar, p) = (parcial.clone(), pendente.clone());
    let outro = ambiente.dados.join(match sentido {
        Sentido::Cifrar => PENDENTE_DECIFRAR,
        Sentido::Decifrar => PENDENTE_CIFRAR,
    });
    bloqueante_com_vaga(move || {
        // Uma troca por vez: sobra de uma tentativa anterior (de qualquer sentido) sai antes da nova.
        apagar_com_satelites(&a_apagar);
        apagar_com_satelites(&p);
        apagar_com_satelites(&parcial_de(&outro));
        apagar_com_satelites(&outro);
    })
    .await
    .map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;

    let mut conexoes = segurar_o_pool(ambiente.pool).await?;
    let preparado = async {
        let origem: &mut SqliteConnection = &mut conexoes[0];
        if !integro(origem).await? {
            return Err(ProtecaoErro::from(Codigo::IntegridadeFalhou));
        }
        exportar_para(origem, &parcial, chave_da_copia).await?;
        conferir_copia(origem, &parcial, chave_da_copia).await?;
        let (de, para) = (parcial.clone(), pendente.clone());
        bloqueante_com_vaga(move || publicar(&de, &para)).await.map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?
    }
    .await;
    if let Err(erro) = preparado {
        let p = parcial.clone();
        let _ = bloqueante_com_vaga(move || apagar_com_satelites(&p)).await;
        return Err(erro);
    }

    ambiente.estado.migracao_pendente.store(1, std::sync::atomic::Ordering::Release);
    reiniciar();
    // Só chega aqui sem reiniciar de verdade (testes): soltar o pool devolve a escrita ao app.
    drop(conexoes);
    Ok(MigracaoBancoResultadoDto { reiniciando: true })
}

/// «Cifrar e reiniciar». Ordem: uma operação pesada por vez → já cifrado? → backup cifrado testado há ≤ 7 dias → PIN
/// → chave no Cofre → cópia cifrada conferida → reinício. Qualquer falha antes do reinício deixa o banco como estava.
pub(crate) async fn cifrar(
    ambiente: &Ambiente<'_>,
    pin: Option<Senha>,
    agora: DateTime<Utc>,
    reiniciar: impl FnOnce(),
) -> Result<MigracaoBancoResultadoDto, ProtecaoErro> {
    let _vez = OPERACAO_PESADA.try_lock().map_err(|_| ProtecaoErro::from(Codigo::OperacaoEmAndamento))?;
    if ambiente.estado.banco_cifrado.load(std::sync::atomic::Ordering::Acquire) {
        return Err(Codigo::ArgumentoInvalido.into());
    }
    if !backup_cifrado_em_dia(ambiente.pool, agora).await? {
        return Err(Codigo::SemBackupRecente.into());
    }
    autorizacao::exigir_pin(ambiente.pool, pin, ambiente.parametros).await?;
    let chave = chave_para_cifrar(ambiente.cofre.clone()).await?;
    preparar_troca(ambiente, Sentido::Cifrar, Some(&chave), reiniciar).await
}

/// «Desligar»: PIN sempre. A chave continua no Cofre, porque os backups do dia feitos enquanto o banco estava
/// cifrado só abrem com ela.
pub(crate) async fn decifrar(
    ambiente: &Ambiente<'_>,
    pin: Option<Senha>,
    reiniciar: impl FnOnce(),
) -> Result<MigracaoBancoResultadoDto, ProtecaoErro> {
    let _vez = OPERACAO_PESADA.try_lock().map_err(|_| ProtecaoErro::from(Codigo::OperacaoEmAndamento))?;
    if !ambiente.estado.banco_cifrado.load(std::sync::atomic::Ordering::Acquire) {
        return Err(Codigo::ArgumentoInvalido.into());
    }
    autorizacao::exigir_pin(ambiente.pool, pin, ambiente.parametros).await?;
    preparar_troca(ambiente, Sentido::Decifrar, None, reiniciar).await
}

// ── Boot ──────────────────────────────────────────────────────────────────────────────────────────────────────

/// Aplica `planejador.cifrar`/`.decifrar`, se houver. `None` = nada pendente. Em falha o banco antigo fica onde
/// estava e o pendente é apagado (não tenta de novo a cada boot); quem chamou registra e avisa.
pub(crate) async fn aplicar_troca_pendente(
    dados: &Path,
    cofre: &Arc<dyn CofreBanco>,
    agora: DateTime<Local>,
) -> Option<Result<ResultadoDaTroca, ProtecaoErro>> {
    aplicar_troca_pendente_com(dados, cofre, agora, &|de, para| std::fs::rename(de, para)).await
}

type Renomear<'a> = &'a (dyn Fn(&Path, &Path) -> std::io::Result<()> + Sync);

async fn aplicar_troca_pendente_com(
    dados: &Path,
    cofre: &Arc<dyn CofreBanco>,
    agora: DateTime<Local>,
    renomear: Renomear<'_>,
) -> Option<Result<ResultadoDaTroca, ProtecaoErro>> {
    let (cifrar, decifrar) = (dados.join(PENDENTE_CIFRAR), dados.join(PENDENTE_DECIFRAR));
    for sobra in [parcial_de(&cifrar), parcial_de(&decifrar)] {
        apagar_com_satelites(&sobra);
    }
    let sentido = match (cifrar.exists(), decifrar.exists()) {
        (false, false) => return None,
        (true, false) => Sentido::Cifrar,
        (false, true) => Sentido::Decifrar,
        (true, true) => {
            // Nunca devia acontecer (cada comando apaga o outro pedido): não adivinhar qual o usuário quis.
            tracing::warn!(origem = "troca", "cifrar e decifrar pendentes ao mesmo tempo");
            apagar_com_satelites(&cifrar);
            apagar_com_satelites(&decifrar);
            return Some(Err(Codigo::MigracaoBancoFalhou.into()));
        }
    };
    let pendente = dados.join(sentido.arquivo());
    let resultado = trocar(dados, cofre, sentido, &pendente, agora, renomear).await;
    if resultado.is_err() && dados.join("planejador.db").exists() {
        apagar_com_satelites(&pendente);
    }
    Some(resultado)
}

fn pasta_pre_restauracao_mais_recente(pre: &Path) -> Option<PathBuf> {
    let entradas = std::fs::read_dir(pre).ok()?;
    let mut pastas = Vec::new();
    for entrada in entradas.flatten() {
        let caminho = entrada.path();
        if caminho.is_dir() && caminho.join("planejador.db").is_file() {
            let Some(nome) = caminho.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
                continue;
            };
            let data_hora = crate::backup::retencao::extrair_data_hora_pre_restauracao_nome(&nome);
            let mod_time = caminho.metadata().ok().and_then(|m| m.modified().ok());
            pastas.push((caminho, data_hora, mod_time, nome));
        }
    }
    pastas.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.2.cmp(&b.2)).then_with(|| a.3.cmp(&b.3)));
    pastas.pop().map(|(caminho, _, _, _)| caminho)
}

/// Tira de `dados/` o que sobrou sem o `planejador.db` e põe na pasta do banco guardado. Se a pasta já tem o arquivo,
/// ele é o verdadeiro (o `-wal` guardado carrega as últimas gravações) e a sobra é descartada, nunca o substitui.
fn guardar_sobras_na_pasta(dados: &Path, pasta: &Path, satelites: &[&str]) {
    for nome in satelites {
        let sobra = dados.join(nome);
        if !sobra.exists() {
            continue;
        }
        if pasta.join(nome).exists() {
            let _ = std::fs::remove_file(&sobra);
        } else {
            let _ = std::fs::rename(&sobra, pasta.join(nome));
        }
    }
}

async fn trocar(
    dados: &Path,
    cofre: &Arc<dyn CofreBanco>,
    sentido: Sentido,
    pendente: &Path,
    agora: DateTime<Local>,
    renomear: Renomear<'_>,
) -> Result<ResultadoDaTroca, ProtecaoErro> {
    let atual = dados.join("planejador.db");
    let satelites = [
        "planejador.db",
        "planejador.db-wal",
        "planejador.db-shm",
        "planejador.db-journal",
        "planejador-wal",
        "planejador-shm",
    ];
    if !dados.join("planejador.db").exists() {
        let pre = crate::backup::destino_padrao_em(dados).join("pre-restauracao");
        if let Some(pasta) = pasta_pre_restauracao_mais_recente(&pre) {
            guardar_sobras_na_pasta(dados, &pasta, &satelites);
            if crate::backup::restauracao::devolver_banco_guardado(dados, &pasta).is_err() {
                tracing::warn!(origem = "troca", "não consegui devolver o banco guardado");
                guardar_sobras_na_pasta(dados, &pasta, &satelites);
                return Err(Codigo::MigracaoBancoFalhou.into());
            }
        }
    }
    let chave = chave_do_arquivo(cofre.clone()).await?;
    let (esperado, chave_do_atual, chave_do_novo) = match sentido {
        Sentido::Cifrar => (EstadoDoArquivo::Aberto, None, Some(&chave)),
        Sentido::Decifrar => (EstadoDoArquivo::Cifrado, Some(&chave), None),
    };
    if estado_do_arquivo(&atual).ok() != Some(esperado) {
        tracing::warn!(origem = "troca", "o banco atual não está como o pedido esperava");
        return Err(Codigo::MigracaoBancoFalhou.into());
    }

    // O banco atual abre sozinho (recupera o `-wal` de quem saiu sem checkpoint) e fecha antes de sair do lugar.
    let origem = abrir_para_conferir(&atual, chave_do_atual).await?;
    let conferido = async {
        let mut conexao = origem.acquire().await.map_err(falha("abrir_atual"))?;
        conferir_copia(&mut conexao, pendente, chave_do_novo).await
    }
    .await;
    origem.close().await;
    conferido?;

    let pasta_guardada = crate::backup::restauracao::guardar_banco_atual(dados, agora).map_err(|_| {
        tracing::warn!(origem = "troca", "não consegui guardar o banco antigo");
        ProtecaoErro::from(Codigo::MigracaoBancoFalhou)
    })?;
    if renomear(pendente, &atual).is_err() {
        tracing::warn!(origem = "troca", "o rename do banco novo falhou; devolvendo o antigo");
        if let Some(pasta) = pasta_guardada {
            let _ = crate::backup::restauracao::devolver_banco_guardado(dados, &pasta);
        }
        return Err(Codigo::MigracaoBancoFalhou.into());
    }
    if let Some(pasta) = pasta_guardada.as_deref().and_then(Path::parent) {
        let _ = crate::backup::retencao::aplicar_retencao_pre_restauracao(pasta);
    }
    Ok(match sentido {
        Sentido::Cifrar => ResultadoDaTroca::Cifrado,
        Sentido::Decifrar => ResultadoDaTroca::Decifrado,
    })
}

/// Grava no log o que o boot fez com a troca pedida. Só o código do evento: nada de caminho nem chave.
pub(crate) async fn registrar_troca(pool: &SqlitePool, resultado: &Result<ResultadoDaTroca, ProtecaoErro>) {
    let (acao, detalhes) = match resultado {
        Ok(ResultadoDaTroca::Cifrado) => ("ligar", "banco_cifrado_ligado"),
        Ok(ResultadoDaTroca::Decifrado) => ("desligar", "banco_cifrado_desligado"),
        Err(_) => ("configurar", "migracao_falhou"),
    };
    if sqlx::query(SQL_REGISTRAR).bind(acao).bind(detalhes).execute(pool).await.is_err() {
        tracing::warn!(origem = "log", "não consegui registrar a troca do banco no log");
    }
}

/// Quando a camada foi ligada, para a tela dizer «Ligada desde …». `None` se nunca houve o evento.
pub(crate) async fn ligado_em(pool: &SqlitePool) -> Result<Option<String>, ProtecaoErro> {
    Ok(sqlx::query_scalar(SQL_LIGADO_EM).fetch_one(pool).await?)
}

/// Cofre dos testes antigos do `db`: nenhum banco deles é cifrado.
#[cfg(test)]
pub(crate) struct CofreSemChave;

#[cfg(test)]
impl CofreBanco for CofreSemChave {
    fn ler(&self) -> Result<Option<ChaveBanco>, CofreFalhou> {
        Ok(None)
    }

    fn gravar(&self, _chave: &ChaveBanco) -> Result<(), CofreFalhou> {
        Err(CofreFalhou)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::sync::Mutex;

    use chrono::TimeZone;
    use sha2::{Digest, Sha256};

    use super::*;
    use crate::db::{conectar_com_cofre, Aberto};
    use crate::protecao::apoio_de_teste::{parametros, UM_POR_VEZ};
    use crate::seguranca::{definir_seguranca, SegurancaDefinir};

    const PIN: &str = "4321";
    /// Texto que não pode aparecer em claro no arquivo cifrado.
    const MARCA: &str = "Padaria 12.50 ficticia";

    /// Cofre em memória que também sabe falhar.
    struct CofreFalso {
        chave: Mutex<Option<ChaveBanco>>,
        falha_ao_ler: bool,
        falha_ao_gravar: bool,
    }

    impl CofreFalso {
        fn novo() -> Arc<Self> {
            Arc::new(CofreFalso { chave: Mutex::new(None), falha_ao_ler: false, falha_ao_gravar: false })
        }

        fn com_chave(chave: ChaveBanco) -> Arc<Self> {
            Arc::new(CofreFalso { chave: Mutex::new(Some(chave)), falha_ao_ler: false, falha_ao_gravar: false })
        }

        fn quebrado() -> Arc<Self> {
            Arc::new(CofreFalso { chave: Mutex::new(None), falha_ao_ler: true, falha_ao_gravar: true })
        }

        fn guardada(&self) -> Option<ChaveBanco> {
            self.chave.lock().unwrap().clone()
        }
    }

    impl CofreBanco for CofreFalso {
        fn ler(&self) -> Result<Option<ChaveBanco>, CofreFalhou> {
            if self.falha_ao_ler {
                return Err(CofreFalhou);
            }
            Ok(self.chave.lock().unwrap().clone())
        }

        fn gravar(&self, chave: &ChaveBanco) -> Result<(), CofreFalhou> {
            if self.falha_ao_gravar {
                return Err(CofreFalhou);
            }
            *self.chave.lock().unwrap() = Some(chave.clone());
            Ok(())
        }
    }

    fn agora() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 10, 15, 12, 0, 0).single().unwrap_or_default()
    }

    fn como_cofre(cofre: &Arc<CofreFalso>) -> Arc<dyn CofreBanco> {
        cofre.clone()
    }

    async fn abrir(dir: &Path, cofre: &Arc<CofreFalso>) -> Aberto {
        conectar_com_cofre(dir, como_cofre(cofre), |_| panic!("boot sem corrupção não pede recuperação"))
            .await
            .expect("boot deve abrir")
    }

    async fn gravar_marca(pool: &SqlitePool) {
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('teste_cifra', ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor")
            .bind(MARCA)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn ler_marca(pool: &SqlitePool) -> Option<String> {
        sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'teste_cifra'")
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    async fn definir_pin(pool: &SqlitePool) {
        let dados = SegurancaDefinir { senha_nova: Senha::de(PIN), senha_atual: None };
        definir_seguranca(pool, dados, &parametros(Duration::ZERO)).await.expect("PIN de teste deve gravar");
    }

    async fn registrar_teste_de_restauracao(pool: &SqlitePool, quando: &str, detalhes: &str) {
        sqlx::query(
            "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) VALUES ('backupCifrado', 'testar', ?, ?)",
        )
        .bind(detalhes)
        .bind(quando)
        .execute(pool)
        .await
        .unwrap();
    }

    /// Banco aberto, com a marca, um PIN e um backup cifrado testado dois dias antes de `agora()`.
    async fn banco_pronto(dir: &Path, cofre: &Arc<CofreFalso>) -> Aberto {
        let aberto = abrir(dir, cofre).await;
        gravar_marca(&aberto.db.0).await;
        definir_pin(&aberto.db.0).await;
        registrar_teste_de_restauracao(&aberto.db.0, "2026-10-13T12:00:00.000Z", "teste_restauracao_ok").await;
        aberto
    }

    fn ambiente<'a>(
        aberto: &'a Aberto,
        dir: &'a Path,
        cofre: &'a Arc<dyn CofreBanco>,
        estado: &'a ProtecaoState,
        parametros: &'a Parametros,
    ) -> Ambiente<'a> {
        Ambiente { pool: &aberto.db.0, dados: dir, cofre, estado, parametros }
    }

    /// Quantas pastas há em `backups/pre-restauracao`: a cifragem guarda uma; a recuperação por backup guardaria outra.
    fn pastas_de_pre_restauracao(dados: &Path) -> usize {
        std::fs::read_dir(dados.join("backups").join("pre-restauracao")).map(|e| e.flatten().count()).unwrap_or(0)
    }

    fn hash_do_arquivo(caminho: &Path) -> String {
        let bytes = std::fs::read(caminho).unwrap_or_default();
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    /// Cifra pelo comando e reabre o app, como o reinício faria. Devolve o novo `Aberto`.
    async fn cifrar_e_reabrir(dir: &Path, cofre: &Arc<CofreFalso>, aberto: Aberto) -> Aberto {
        let estado = ProtecaoState::com_chave(aberto.chave.clone());
        let p = parametros(Duration::ZERO);
        let cofre_dyn = como_cofre(cofre);
        let reiniciou = Cell::new(false);
        let resultado = cifrar(&ambiente(&aberto, dir, &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {
            reiniciou.set(true)
        })
        .await
        .expect("cifrar deve preparar a troca");
        assert!(resultado.reiniciando && reiniciou.get());
        aberto.db.0.close().await;
        abrir(dir, cofre).await
    }

    // T-C7
    #[test]
    fn cabecalho_do_arquivo_diz_se_o_banco_esta_cifrado() {
        let dir = tempfile::tempdir().unwrap();
        let caso = |nome: &str, bytes: &[u8]| {
            let caminho = dir.path().join(nome);
            std::fs::write(&caminho, bytes).unwrap();
            estado_do_arquivo(&caminho).unwrap()
        };
        let mut aberto = CABECALHO_SQLITE.to_vec();
        aberto.resize(4096, 0);

        assert_eq!(estado_do_arquivo(&dir.path().join("nao_existe.db")).unwrap(), EstadoDoArquivo::Ausente);
        assert_eq!(caso("vazio.db", b""), EstadoDoArquivo::Ausente, "arquivo vazio: o SQLite cria um banco novo");
        assert_eq!(caso("curto.db", b"abcde"), EstadoDoArquivo::Aberto, "5 bytes: sem pânico, vai para a recuperação");
        assert_eq!(caso("aberto.db", &aberto), EstadoDoArquivo::Aberto);
        assert_eq!(caso("cifrado.db", &vec![7u8; 8192]), EstadoDoArquivo::Cifrado, "salt no lugar do cabeçalho");
        assert_eq!(
            caso("lixo.db", b"conteudo_corrompido_nao_sqlite"),
            EstadoDoArquivo::Aberto,
            "texto solto sem tamanho de página não é cifrado: a recuperação por backup ainda vale"
        );
        assert_eq!(
            caso("danificado.db", &vec![7u8; 4097]),
            EstadoDoArquivo::Cifrado,
            "não múltiplo mas com pelo menos uma página é cifrado"
        );
    }

    #[test]
    fn chave_nunca_aparece_em_debug_e_volta_do_hex() {
        let chave = ChaveBanco::de_bytes([0xAB; 32]);
        assert_eq!(format!("{chave:?}"), "ChaveBanco(***)");
        assert_eq!(chave.texto_hex().len(), 64);
        let de_volta = ChaveBanco::de_texto_hex(chave.texto_hex().as_str()).unwrap();
        assert_eq!(de_volta.bytes(), chave.bytes());
        assert!(ChaveBanco::de_texto_hex("curto").is_none());
        assert!(ChaveBanco::de_texto_hex(&"zz".repeat(32)).is_none());
        assert!(chave.valor_do_pragma().starts_with("\"x'abab") && chave.valor_do_pragma().ends_with("'\""));
    }

    /// Junta tudo o que o `tracing` emite, para o teste ler depois.
    #[derive(Clone, Default)]
    struct LogCapturado(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for LogCapturado {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl LogCapturado {
        fn texto(&self) -> String {
            String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
        }
    }

    /// O sqlx grava o texto de todo comando lento (WARN, que o filtro do
    /// `perf.log` deixa passar) e o `PRAGMA key = "x'…'"` da conexão é um desses comandos. A chave não pode
    /// aparecer no que o sqlx registra, em nível nenhum.
    #[tokio::test]
    async fn log_de_comandos_do_sqlx_nunca_leva_a_chave_do_banco() {
        let dir = tempfile::tempdir().unwrap();
        let chave = ChaveBanco::de_bytes([0xAB; 32]);
        let log = LogCapturado::default();
        let escritor = log.clone();
        let assinante = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::DEBUG)
            .with_ansi(false)
            .with_writer(move || escritor.clone())
            .finish();
        // Global de propósito: o sqlx loga na thread própria de cada conexão SQLite, fora da thread do teste.
        tracing::subscriber::set_global_default(assinante).expect("nenhum outro teste instala assinante global");

        // Premissa: sem chave o sqlx registra o comando; se isto falhar, a captura não enxerga o sqlx.
        let sem_chave = crate::db::opcoes_conexao(&dir.path().join("aberto.db"));
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(sem_chave).await.unwrap();
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master WHERE 'marca_premissa_log_sqlx' <> ''")
            .fetch_one(&pool)
            .await
            .unwrap();
        pool.close().await;
        assert!(log.texto().contains("marca_premissa_log_sqlx"), "premissa: a captura vê os comandos do sqlx");

        let com = com_chave(crate::db::opcoes_conexao(&dir.path().join("cifrado.db")), Some(&chave));
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(com).await.unwrap();
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master").fetch_one(&pool).await.unwrap();
        pool.close().await;

        let registrado = log.texto();
        assert!(
            !registrado.contains(chave.texto_hex().as_str()),
            "a chave do banco apareceu no log do sqlx:\n{registrado}"
        );
    }

    // T-C1
    #[tokio::test]
    async fn backup_testado_ha_7_dias_exatos_vale_e_com_1_segundo_a_mais_nao_vale() {
        let pool = crate::protecao::apoio_de_teste::pool_migrado(2).await;
        registrar_teste_de_restauracao(&pool, "2026-10-08T12:00:00.000Z", "teste_restauracao_ok").await;

        assert!(backup_cifrado_em_dia(&pool, agora()).await.unwrap(), "7 dias exatos ainda vale");
        let um_segundo_depois = agora() + chrono::Duration::seconds(1);
        assert!(!backup_cifrado_em_dia(&pool, um_segundo_depois).await.unwrap());
    }

    // T-C2
    #[tokio::test]
    async fn sem_teste_de_restauracao_devolve_sem_backup_recente() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = abrir(dir.path(), &cofre).await;
        definir_pin(&aberto.db.0).await;
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        let tentar = || async {
            cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {
                panic!("não devia reiniciar")
            })
            .await
            .unwrap_err()
            .codigo
        };

        assert_eq!(tentar().await, "SEM_BACKUP_RECENTE", "nada no log");

        // Exportar sem testar não vale; teste que falhou também não.
        sqlx::query("INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('backupCifrado', 'configurar', 'backup_cifrado_exportado')")
            .execute(&aberto.db.0)
            .await
            .unwrap();
        registrar_teste_de_restauracao(&aberto.db.0, "2026-10-14T12:00:00.000Z", "teste_restauracao_falhou").await;
        assert_eq!(tentar().await, "SEM_BACKUP_RECENTE", "só exportou e um teste falhou");

        assert!(!dir.path().join(PENDENTE_CIFRAR).exists());
        assert!(cofre.guardada().is_none(), "sem pré-requisito nem chave se cria");
    }

    // T-C3
    #[tokio::test]
    async fn teste_com_data_no_futuro_nao_conta() {
        let pool = crate::protecao::apoio_de_teste::pool_migrado(2).await;
        registrar_teste_de_restauracao(&pool, "2026-10-16T12:00:00.000Z", "teste_restauracao_ok").await;

        assert!(!backup_cifrado_em_dia(&pool, agora()).await.unwrap(), "o relógio do Windows voltou");
    }

    // T-C4 e o ciclo inteiro ligar → desligar
    #[tokio::test]
    async fn cifrar_e_decifrar_preserva_a_contagem_de_linhas_de_toda_tabela() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let antes = retratar_pool(&aberto.db.0).await;
        assert!(antes.linhas.len() > 30, "o app tem dezenas de tabelas; a conferência não é uma lista fixa");
        assert!(antes.linhas.values().any(|n| *n > 0));

        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        assert_eq!(cifrado.troca.as_ref().map(|t| t.as_ref().ok().copied()), Some(Some(ResultadoDaTroca::Cifrado)));
        assert_eq!(estado_do_arquivo(&dir.path().join("planejador.db")).unwrap(), EstadoDoArquivo::Cifrado);
        let depois_de_cifrar = retratar_pool(&cifrado.db.0).await;
        // O boot grava o evento da troca no log: é a única diferença esperada.
        assert_eq!(sem_o_log(&depois_de_cifrar), sem_o_log(&antes));
        assert_eq!(depois_de_cifrar.linhas["protecao_log"], antes.linhas["protecao_log"] + 1);
        assert_eq!(depois_de_cifrar.esquema, antes.esquema);

        let estado = ProtecaoState::com_chave(cifrado.chave.clone());
        let (p, cofre_dyn) = (parametros(Duration::ZERO), como_cofre(&cofre));
        decifrar(&ambiente(&cifrado, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), || {})
            .await
            .expect("decifrar deve preparar a troca");
        cifrado.db.0.close().await;
        let aberto_de_novo = abrir(dir.path(), &cofre).await;

        assert_eq!(
            aberto_de_novo.troca.as_ref().map(|t| t.as_ref().ok().copied()),
            Some(Some(ResultadoDaTroca::Decifrado))
        );
        assert!(aberto_de_novo.chave.is_none());
        assert_eq!(estado_do_arquivo(&dir.path().join("planejador.db")).unwrap(), EstadoDoArquivo::Aberto);
        let volta = retratar_pool(&aberto_de_novo.db.0).await;
        assert_eq!(volta.esquema, antes.esquema);
        assert_eq!(sem_o_log(&volta), sem_o_log(&antes));
        assert_eq!(volta.linhas["protecao_log"], antes.linhas["protecao_log"] + 2, "ligar e desligar");
        assert_eq!(ler_marca(&aberto_de_novo.db.0).await.as_deref(), Some(MARCA));
    }

    fn sem_o_log(retrato: &Retrato) -> BTreeMap<String, i64> {
        retrato.linhas.iter().filter(|(tabela, _)| *tabela != "protecao_log").map(|(t, n)| (t.clone(), *n)).collect()
    }

    async fn retratar_pool(pool: &SqlitePool) -> Retrato {
        let mut conexao = pool.acquire().await.unwrap();
        retratar(&mut conexao).await.unwrap()
    }

    #[tokio::test]
    async fn arquivo_cifrado_nao_tem_o_texto_dos_dados_e_so_abre_com_a_chave() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let em_claro = std::fs::read(dir.path().join("planejador.db")).unwrap();
        // WAL ainda pode ter o texto; o checkpoint no fechamento leva tudo ao arquivo principal.
        aberto.db.0.close().await;
        let em_claro = [em_claro, std::fs::read(dir.path().join("planejador.db")).unwrap()].concat();
        assert!(
            em_claro.windows(MARCA.len()).any(|janela| janela == MARCA.as_bytes()),
            "premissa: aberto mostra o texto"
        );
        let aberto = abrir(dir.path(), &cofre).await;

        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        cifrado.db.0.close().await;

        let bytes = std::fs::read(dir.path().join("planejador.db")).unwrap();
        assert!(
            !bytes.windows(MARCA.len()).any(|janela| janela == MARCA.as_bytes()),
            "o texto não pode estar em claro"
        );
        let errada = ChaveBanco::de_bytes([9; 32]);
        for (rotulo, chave) in [("sem a chave", None), ("com chave errada", Some(&errada))] {
            let opcoes = com_chave(SqliteConnectOptions::new().filename(dir.path().join("planejador.db")), chave);
            let lido = match SqlitePoolOptions::new().max_connections(1).connect_with(opcoes).await {
                Ok(pool) => {
                    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master").fetch_one(&pool).await.is_ok()
                }
                Err(_) => false,
            };
            assert!(!lido, "{rotulo} não lê nada (código 26)");
        }
        let certa = cofre.guardada().expect("a chave ficou no Cofre");
        let com_certa = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(com_chave(
                SqliteConnectOptions::new().filename(dir.path().join("planejador.db")),
                Some(&certa),
            ))
            .await
            .expect("a chave do Cofre abre");
        assert_eq!(ler_marca(&com_certa).await.as_deref(), Some(MARCA));
    }

    // T-C5
    #[tokio::test]
    async fn falha_no_meio_da_migracao_deixa_o_banco_original_byte_a_byte() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let caminho = dir.path().join("planejador.db");
        let antes = hash_do_arquivo(&caminho);

        // Falha no comando: a pasta de destino da cópia não existe.
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        let sem_pasta = dir.path().join("nao_existe");
        let erro =
            cifrar(&ambiente(&aberto, &sem_pasta, &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {
                panic!("não devia reiniciar")
            })
            .await
            .unwrap_err();

        assert_eq!(erro.codigo, "MIGRACAO_BANCO_FALHOU");
        assert_eq!(hash_do_arquivo(&caminho), antes, "o arquivo do banco não mudou um byte");
        assert_eq!(estado.migracao_pendente.load(std::sync::atomic::Ordering::Acquire), 0);
        assert_eq!(ler_marca(&aberto.db.0).await.as_deref(), Some(MARCA), "o banco vivo segue servindo");
        aberto.db.0.close().await;

        // Falha no boot: pendente que não é um banco. O antigo fica no lugar, aberto, e o pendente some.
        std::fs::write(dir.path().join(PENDENTE_CIFRAR), vec![1u8; 8192]).unwrap();
        let reaberto = abrir(dir.path(), &cofre).await;
        assert_eq!(
            reaberto.troca.as_ref().and_then(|t| t.as_ref().err()).map(|e| e.codigo),
            Some("MIGRACAO_BANCO_FALHOU")
        );
        assert!(!dir.path().join(PENDENTE_CIFRAR).exists(), "pendente ruim não fica para tentar de novo");
        assert!(reaberto.chave.is_none());
        assert_eq!(ler_marca(&reaberto.db.0).await.as_deref(), Some(MARCA));
        reaberto.db.0.close().await;
        assert_eq!(estado_do_arquivo(&caminho).unwrap(), EstadoDoArquivo::Aberto);
        assert!(!dir.path().join("backups").join("pre-restauracao").exists(), "nada saiu do lugar");
    }

    // T-C6
    #[tokio::test]
    async fn chave_ausente_no_cofre_devolve_chave_cofre_falhou_sem_tocar_no_banco() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre_bom = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre_bom).await;
        let cofre = CofreFalso::quebrado();
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));

        let erro =
            cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {
                panic!("não devia reiniciar")
            })
            .await
            .unwrap_err();

        assert_eq!(erro.codigo, "CHAVE_COFRE_FALHOU");
        assert!(!dir.path().join(PENDENTE_CIFRAR).exists());
        assert_eq!(ler_marca(&aberto.db.0).await.as_deref(), Some(MARCA));
        aberto.db.0.close().await;
        assert_eq!(estado_do_arquivo(&dir.path().join("planejador.db")).unwrap(), EstadoDoArquivo::Aberto);
    }

    // T-C8
    #[tokio::test]
    async fn decifrar_exige_pin_certo_e_volta_a_abrir_sem_chave() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        let estado = ProtecaoState::com_chave(cifrado.chave.clone());
        let (p, cofre_dyn) = (parametros(Duration::ZERO), como_cofre(&cofre));
        let tentar = |pin: Option<&str>| {
            let ambiente = ambiente(&cifrado, dir.path(), &cofre_dyn, &estado, &p);
            let pin = pin.map(Senha::de);
            async move { decifrar(&ambiente, pin, || {}).await.map(|_| ()).map_err(|e| e.codigo) }
        };

        assert_eq!(tentar(None).await, Err("PIN_OBRIGATORIO"));
        assert_eq!(tentar(Some("9999")).await, Err("PIN_INCORRETO"));
        assert!(!dir.path().join(PENDENTE_DECIFRAR).exists(), "PIN errado não prepara nada");

        assert_eq!(tentar(Some(PIN)).await, Ok(()));
        assert!(dir.path().join(PENDENTE_DECIFRAR).exists());
        cifrado.db.0.close().await;
        let aberto = abrir(dir.path(), &cofre).await;
        assert!(aberto.chave.is_none(), "volta a abrir sem chave");
        assert_eq!(ler_marca(&aberto.db.0).await.as_deref(), Some(MARCA));
        assert!(cofre.guardada().is_some(), "a chave segue no Cofre: backups do dia cifrados ainda dependem dela");
    }

    #[tokio::test]
    async fn cifrar_confere_o_pin_e_nao_cria_nada_com_pin_errado_ou_ausente() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        for (pin, esperado) in [(None, "PIN_OBRIGATORIO"), (Some("0000"), "PIN_INCORRETO")] {
            let erro =
                cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), pin.map(Senha::de), agora(), || {
                    panic!("não devia reiniciar")
                })
                .await
                .unwrap_err();
            assert_eq!(erro.codigo, esperado);
        }
        assert!(!dir.path().join(PENDENTE_CIFRAR).exists());
        assert!(cofre.guardada().is_none(), "PIN errado não gera chave");
    }

    #[tokio::test]
    async fn ninguem_grava_enquanto_o_banco_e_preparado_e_o_segundo_clique_e_recusado() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        let ambiente = ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p);

        let livres_na_hora_de_reiniciar = Cell::new(usize::MAX);
        let segundo_clique = Cell::new("");
        cifrar(&ambiente, Some(Senha::de(PIN)), agora(), || {
            livres_na_hora_de_reiniciar.set(usize::from(aberto.db.0.try_acquire().is_some()));
            // `OPERACAO_PESADA` está presa por quem prepara a troca.
            segundo_clique.set(if OPERACAO_PESADA.try_lock().is_err() { "preso" } else { "livre" });
        })
        .await
        .unwrap();

        assert_eq!(livres_na_hora_de_reiniciar.get(), 0, "todas as conexões do pool estavam seguras no reinício");
        assert_eq!(segundo_clique.get(), "preso");
        let devolvida = tokio::time::timeout(Duration::from_secs(2), aberto.db.0.acquire()).await;
        assert!(devolvida.is_ok(), "as conexões voltam ao pool se o reinício não acontecer");
    }

    #[tokio::test]
    async fn pool_seguro_faz_todo_outro_acesso_esperar() {
        let pool = crate::protecao::apoio_de_teste::pool_migrado(3).await;

        let seguras = segurar_o_pool(&pool).await.unwrap();

        assert_eq!(seguras.len(), 3, "uma por conexão do pool, inclusive as que ainda não estavam abertas");
        let outro_acesso = tokio::time::timeout(Duration::from_millis(150), pool.acquire()).await;
        assert!(outro_acesso.is_err(), "ninguém grava enquanto o retrato é feito");
        drop(seguras);
        assert!(tokio::time::timeout(Duration::from_secs(2), pool.acquire()).await.is_ok());
    }

    #[tokio::test]
    async fn banco_ja_cifrado_recusa_cifrar_de_novo() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        let estado = ProtecaoState::com_chave(cifrado.chave.clone());
        let (p, cofre_dyn) = (parametros(Duration::ZERO), como_cofre(&cofre));

        let erro =
            cifrar(&ambiente(&cifrado, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {})
                .await
                .unwrap_err();

        assert_eq!(erro.codigo, "ARGUMENTO_INVALIDO");
    }

    // P10 item 8
    #[tokio::test]
    async fn cofre_indisponivel_nao_aciona_recuperar_no_boot() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        // Um backup aberto e válido, que a recuperação restauraria se fosse acionada.
        let pasta_backups = dir.path().join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        crate::backup::backup_do_dia(&aberto.db.0, &pasta_backups, chrono::Local::now()).await.unwrap();
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        cifrado.db.0.close().await;
        let antes = hash_do_arquivo(&dir.path().join("planejador.db"));
        let pastas_antes = pastas_de_pre_restauracao(dir.path());

        for quebrado in [CofreFalso::quebrado(), CofreFalso::novo()] {
            let erro = conectar_com_cofre(dir.path(), como_cofre(&quebrado), |_| {
                panic!("a recuperação por backup não pode ser oferecida quando o problema é a chave")
            })
            .await
            .map(|_| ())
            .unwrap_err();
            assert!(erro.contains("Windows não liberou a chave"), "{erro}");
        }

        assert_eq!(hash_do_arquivo(&dir.path().join("planejador.db")), antes, "o arquivo não foi tocado");
        assert!(!dir.path().join("planejador.restaurar").exists());
        assert_eq!(pastas_de_pre_restauracao(dir.path()), pastas_antes, "nada foi guardado nem trocado");
    }

    #[tokio::test]
    async fn chave_errada_nao_substitui_o_arquivo() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let pasta_backups = dir.path().join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        crate::backup::backup_do_dia(&aberto.db.0, &pasta_backups, chrono::Local::now()).await.unwrap();
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        cifrado.db.0.close().await;
        let antes = hash_do_arquivo(&dir.path().join("planejador.db"));
        let pastas_antes = pastas_de_pre_restauracao(dir.path());

        let outro_cofre = CofreFalso::com_chave(ChaveBanco::de_bytes([5; 32]));
        let erro =
            conectar_com_cofre(dir.path(), como_cofre(&outro_cofre), |_| panic!("chave errada não é banco corrompido"))
                .await
                .map(|_| ())
                .unwrap_err();

        assert!(erro.contains("Windows não liberou a chave"), "{erro}");
        assert_eq!(hash_do_arquivo(&dir.path().join("planejador.db")), antes);
        assert_eq!(pastas_de_pre_restauracao(dir.path()), pastas_antes);
    }

    #[tokio::test]
    async fn banco_cifrado_com_um_byte_a_mais_nao_e_trocado_por_backup_em_claro_antigo() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let pasta_backups = dir.path().join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        crate::backup::backup_do_dia(&aberto.db.0, &pasta_backups, chrono::Local::now()).await.unwrap();
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        cifrado.db.0.close().await;

        let caminho = dir.path().join("planejador.db");
        let mut bytes = std::fs::read(&caminho).unwrap();
        bytes.insert(0, 0x5A);
        std::fs::write(&caminho, &bytes).unwrap();
        std::fs::remove_file(dir.path().join("planejador.db-wal")).ok();
        std::fs::remove_file(dir.path().join("planejador.db-shm")).ok();

        let antes = hash_do_arquivo(&caminho);
        let pastas_antes = pastas_de_pre_restauracao(dir.path());

        let resultado =
            conectar_com_cofre(dir.path(), como_cofre(&cofre), |_| panic!("não pode oferecer recuperação")).await;

        assert!(resultado.is_err(), "retorna erro");
        assert_eq!(hash_do_arquivo(&caminho), antes, "o hash do planejador.db é o mesmo de antes da chamada");
        assert_eq!(pastas_de_pre_restauracao(dir.path()), pastas_antes, "nenhuma pasta nova em pre-restauracao");
        assert!(!dir.path().join("planejador.restaurar").exists(), "não existe planejador.restaurar");
    }

    #[tokio::test]
    async fn banco_cifrado_corrompido_depois_da_pagina_1_ainda_vai_para_a_recuperacao() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let pasta_backups = dir.path().join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        // Backup do dia do banco cifrado: sai cifrado com a mesma chave (VACUUM INTO).
        crate::backup::backup_do_dia(&cifrado.db.0, &pasta_backups, chrono::Local::now()).await.unwrap();
        cifrado.db.0.close().await;
        // Estraga uma página do meio: a página 1 (com o salt) segue intacta, então a chave abre.
        let caminho = dir.path().join("planejador.db");
        let mut bytes = std::fs::read(&caminho).unwrap();
        for byte in bytes.iter_mut().skip(4096 * 3).take(4096 * 2) {
            *byte = 0xA5;
        }
        std::fs::write(&caminho, bytes).unwrap();
        std::fs::remove_file(dir.path().join("planejador.db-wal")).ok();
        std::fs::remove_file(dir.path().join("planejador.db-shm")).ok();

        let recuperado = conectar_com_cofre(dir.path(), como_cofre(&cofre), |_| true)
            .await
            .expect("com a chave certa, corrupção real recupera do backup cifrado");

        assert!(recuperado.chave.is_some(), "o backup restaurado é cifrado com a mesma chave");
        assert_eq!(ler_marca(&recuperado.db.0).await.as_deref(), Some(MARCA));
    }

    #[tokio::test]
    async fn troca_que_falha_e_banco_corrompido_ainda_avisa_e_registra_a_falha() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let pasta_backups = dir.path().join("backups");
        std::fs::create_dir_all(&pasta_backups).unwrap();
        crate::backup::backup_do_dia(&aberto.db.0, &pasta_backups, chrono::Local::now()).await.unwrap();

        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {})
            .await
            .unwrap();
        aberto.db.0.close().await;

        std::fs::write(dir.path().join(PENDENTE_CIFRAR), b"lixo nao sqlite").unwrap();

        let caminho = dir.path().join("planejador.db");
        let mut bytes = std::fs::read(&caminho).unwrap();
        for byte in bytes.iter_mut().skip(4096 * 3).take(4096 * 2) {
            *byte = 0xA5;
        }
        std::fs::write(&caminho, bytes).unwrap();
        std::fs::remove_file(dir.path().join("planejador.db-wal")).ok();
        std::fs::remove_file(dir.path().join("planejador.db-shm")).ok();

        let aberto = conectar_com_cofre(dir.path(), como_cofre(&cofre), |_| true)
            .await
            .expect("banco deve ser recuperado com sucesso pelo backup");

        let erro_troca = aberto
            .troca
            .as_ref()
            .expect("troca que falhou não pode ser None após recuperação")
            .as_ref()
            .expect_err("troca deve ser Err");
        assert_eq!(erro_troca.codigo, "MIGRACAO_BANCO_FALHOU");

        let detalhes: Vec<String> = sqlx::query_scalar(
            "SELECT detalhes FROM protecao_log WHERE camada = 'bancoCifrado' AND detalhes = 'migracao_falhou'",
        )
        .fetch_all(&aberto.db.0)
        .await
        .unwrap();
        assert_eq!(detalhes.len(), 1, "deve registrar migracao_falhou no log");
    }

    #[tokio::test]
    async fn troca_no_boot_mantem_o_antigo_em_pre_restauracao() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;

        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        cifrado.db.0.close().await;

        let pre = dir.path().join("backups").join("pre-restauracao");
        let pastas: Vec<PathBuf> = std::fs::read_dir(&pre).unwrap().flatten().map(|e| e.path()).collect();
        assert_eq!(pastas.len(), 1, "uma pasta por troca");
        let guardado = pastas[0].join("planejador.db");
        assert_eq!(estado_do_arquivo(&guardado).unwrap(), EstadoDoArquivo::Aberto, "o antigo segue aberto e inteiro");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(&guardado).read_only(true))
            .await
            .unwrap();
        assert_eq!(ler_marca(&pool).await.as_deref(), Some(MARCA));
        assert!(!dir.path().join(PENDENTE_CIFRAR).exists(), "o pendente virou o banco");
        assert!(
            !dir.path().join("planejador.db-wal").exists()
                || estado_do_arquivo(&dir.path().join("planejador.db")).unwrap() == EstadoDoArquivo::Cifrado
        );
    }

    #[tokio::test]
    async fn rename_que_falha_restaura_o_antigo() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {})
            .await
            .unwrap();
        aberto.db.0.close().await;

        let resultado = aplicar_troca_pendente_com(dir.path(), &cofre_dyn, Local::now(), &|_, _| {
            Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "negado"))
        })
        .await;

        assert_eq!(resultado.and_then(|r| r.err()).map(|e| e.codigo), Some("MIGRACAO_BANCO_FALHOU"));
        assert_eq!(estado_do_arquivo(&dir.path().join("planejador.db")).unwrap(), EstadoDoArquivo::Aberto);
        let reaberto = abrir(dir.path(), &cofre).await;
        assert!(reaberto.chave.is_none());
        assert_eq!(ler_marca(&reaberto.db.0).await.as_deref(), Some(MARCA), "o antigo voltou ao lugar com os dados");
    }

    #[tokio::test]
    async fn troca_interrompida_depois_de_guardar_o_antigo_nao_abre_banco_vazio() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {})
            .await
            .unwrap();
        aberto.db.0.close().await;

        crate::backup::restauracao::guardar_banco_atual(dir.path(), Local::now()).unwrap();

        let reaberto = abrir(dir.path(), &cofre).await;
        assert_eq!(ler_marca(&reaberto.db.0).await.as_deref(), Some(MARCA), "dados preservados");
        assert!(reaberto.chave.is_some(), "o banco aberto deve estar cifrado");
    }

    #[tokio::test]
    async fn troca_interrompida_com_so_o_wal_solto_ainda_devolve_o_banco_guardado() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let (estado, p, cofre_dyn) = (ProtecaoState::default(), parametros(Duration::ZERO), como_cofre(&cofre));
        cifrar(&ambiente(&aberto, dir.path(), &cofre_dyn, &estado, &p), Some(Senha::de(PIN)), agora(), || {})
            .await
            .unwrap();
        aberto.db.0.close().await;

        crate::backup::restauracao::guardar_banco_atual(dir.path(), Local::now()).unwrap();
        std::fs::write(dir.path().join("planejador.db-wal"), b"wal solto").unwrap();

        let _resultado = aplicar_troca_pendente_com(dir.path(), &cofre_dyn, Local::now(), &|_, _| {
            Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "negado"))
        })
        .await;

        assert!(dir.path().join("planejador.db").exists(), "planejador.db deve existir em dados/");
        let reaberto = abrir(dir.path(), &cofre).await;
        assert_eq!(ler_marca(&reaberto.db.0).await.as_deref(), Some(MARCA), "dados preservados com a marca");
    }

    #[tokio::test]
    async fn troca_interrompida_nao_apaga_o_wal_do_banco_guardado_com_um_wal_solto() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let cofre_dyn = como_cofre(&cofre);
        aberto.db.0.close().await;

        // Troca interrompida: o banco (com o `-wal` de quem saiu sem checkpoint) já está guardado e um pedido pende.
        let guardada = crate::backup::restauracao::guardar_banco_atual(dir.path(), Local::now()).unwrap().unwrap();
        std::fs::write(guardada.join("planejador.db-wal"), b"wal verdadeiro do banco guardado").unwrap();
        std::fs::write(dir.path().join("planejador.db-wal"), b"wal solto").unwrap();
        // Banco aberto pedindo para decifrar: a troca recusa antes de abrir qualquer arquivo, só a devolução roda.
        std::fs::write(dir.path().join(PENDENTE_DECIFRAR), b"pedido").unwrap();

        let resultado = aplicar_troca_pendente_com(dir.path(), &cofre_dyn, Local::now(), &|_, _| Ok(())).await;

        assert!(resultado.is_some_and(|r| r.is_err()));
        assert_eq!(
            std::fs::read(dir.path().join("planejador.db-wal")).unwrap(),
            b"wal verdadeiro do banco guardado",
            "o -wal guardado é o que tem as últimas gravações; o solto não pode tomar o lugar dele"
        );
    }

    #[tokio::test]
    async fn contagem_de_linhas_igual_tabela_por_tabela() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let mut origem = aberto.db.0.acquire().await.unwrap();
        let chave = ChaveBanco::de_bytes([3; 32]);
        let copia = dir.path().join("copia.db");
        exportar_para(&mut origem, &copia, Some(&chave)).await.unwrap();

        conferir_copia(&mut origem, &copia, Some(&chave)).await.expect("cópia fiel passa");

        // Uma linha a mais só na origem: a conferência tem de ver.
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('so_na_origem', 'x')")
            .execute(&mut *origem)
            .await
            .unwrap();
        let erro = conferir_copia(&mut origem, &copia, Some(&chave)).await.unwrap_err();
        assert_eq!(erro.codigo, "MIGRACAO_BANCO_FALHOU");
        // Chave errada na conferência: nem abre.
        let outra = ChaveBanco::de_bytes([4; 32]);
        assert!(conferir_copia(&mut origem, &copia, Some(&outra)).await.is_err());
    }

    #[tokio::test]
    async fn backups_do_dia_de_banco_cifrado_saem_cifrados_e_a_lista_os_mostra_validos() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        let pasta = dir.path().join("backups");
        std::fs::create_dir_all(&pasta).unwrap();

        let gerado = crate::backup::backup_do_dia(&cifrado.db.0, &pasta, chrono::Local::now())
            .await
            .unwrap()
            .expect("backup do dia");

        assert_eq!(estado_do_arquivo(&gerado).unwrap(), EstadoDoArquivo::Cifrado, "VACUUM INTO mantém a cifra");
        let chave = cifrado.chave.as_ref();
        let com_chave = crate::backup::listar_backups_em_com_chave(dir.path(), chave).await.unwrap();
        let diario = com_chave.iter().find(|b| gerado.ends_with(&b.nome)).expect("o backup do dia está na lista");
        assert!(diario.valido, "cifrado + chave do Cofre = backup válido, não corrompido");
        assert!(
            crate::backup::restauracao::validar_backup(&gerado).await.unwrap_err().contains("cifrado"),
            "sem a chave o motivo é «cifrado», não «corrompido»"
        );
        // Restaurar um backup cifrado: valida e copia com a chave.
        crate::backup::restauracao::preparar_restauracao_com_chave(dir.path(), &gerado, chave).await.unwrap();
        assert!(dir.path().join("planejador.restaurar").exists());
    }

    #[tokio::test]
    async fn boot_registra_so_o_codigo_da_troca_no_log_e_o_status_mostra_desde_quando() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;

        let eventos: Vec<(String, String, Option<String>)> =
            sqlx::query_as("SELECT camada, acao, detalhes FROM protecao_log WHERE camada = 'bancoCifrado' ORDER BY id")
                .fetch_all(&cifrado.db.0)
                .await
                .unwrap();
        assert_eq!(eventos, vec![("bancoCifrado".into(), "ligar".into(), Some("banco_cifrado_ligado".into()))]);

        let estado = ProtecaoState::com_chave(cifrado.chave.clone());
        let status = crate::protecao::status::montar_status(&cifrado.db.0, &estado, Utc::now()).await.unwrap();
        assert!(status.banco_cifrado.ativo);
        assert!(status.banco_cifrado.ativado_em.is_some());
        assert!(status.camadas_ligadas >= 2, "pastas seguras e banco cifrado");
    }

    #[tokio::test]
    async fn cofre_reaproveita_a_chave_que_ja_existe() {
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let existente = ChaveBanco::de_bytes([0x42; 32]);
        let cofre = CofreFalso::com_chave(existente.clone());
        let aberto = banco_pronto(dir.path(), &cofre).await;

        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;

        assert_eq!(
            cifrado.chave.as_ref().map(ChaveBanco::bytes),
            Some(existente.bytes()),
            "backups do dia seguem abrindo"
        );
    }

    #[tokio::test]
    async fn backup_cifrado_de_banco_cifrado_leva_a_chave_embrulhada_e_o_teste_nao_usa_o_cofre() {
        use crate::protecao::backup_cifrado::{exportar, pasta_em, testar};
        use crate::protecao::planbak::tests::{decifrar_tudo, CUSTO_DE_TESTE};
        const FRASE: &str = "frase de teste ficticia";
        let _vez = UM_POR_VEZ.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let cofre = CofreFalso::novo();
        let aberto = banco_pronto(dir.path(), &cofre).await;
        let cifrado = cifrar_e_reabrir(dir.path(), &cofre, aberto).await;
        let pasta = pasta_em(dir.path());

        let exportado =
            exportar(&cifrado.db.0, &pasta, Senha::de(FRASE), CUSTO_DE_TESTE, agora(), cifrado.chave.as_ref())
                .await
                .expect("exportar de um banco cifrado");

        let arquivo = std::fs::read(pasta.join(&exportado.nome)).unwrap();
        assert_eq!(arquivo[9], 1, "conteúdo SQLCipher no cabeçalho");
        let dentro = decifrar_tudo(&arquivo, FRASE).unwrap();
        assert!(!dentro.starts_with(CABECALHO_SQLITE), "o banco que viaja dentro continua cifrado");
        assert!(!dentro.windows(MARCA.len()).any(|janela| janela == MARCA.as_bytes()));
        // O teste só tem a frase: nada do Cofre (que aqui é outro, vazio).
        let sem_cofre = ProtecaoState::default();
        let status = testar(&cifrado.db.0, &sem_cofre, &pasta, &exportado.nome, Senha::de(FRASE), agora())
            .await
            .expect("o .planbak se basta: frase certa abre o banco cifrado de dentro");
        assert!(status.backup_cifrado.valido_para_banco_cifrado);
        let erro =
            testar(&cifrado.db.0, &sem_cofre, &pasta, &exportado.nome, Senha::de("outra frase ficticia"), agora())
                .await
                .unwrap_err();
        assert_eq!(erro.codigo, "BACKUP_CORROMPIDO");
    }
}
