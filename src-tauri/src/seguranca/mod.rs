//! Bloqueio por senha. O renderer manda a senha em texto puro e recebe só
//! `ativo`/`minutos_auto_trava` — salt e hash nunca saem daqui (até a v2.3.0
//! iam para o WebCrypto, o que permitia força bruta offline de PIN curto a
//! partir do renderer). Trocar ou desligar o bloqueio exige a senha atual.
//!
//! O bloqueio é tela de privacidade para quem senta na frente do PC, não
//! cifra os dados do banco —.

mod cofre;
#[cfg(test)]
pub(crate) mod guardioes;
mod recuperacao;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use chrono::{DateTime, Duration as Intervalo, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use tokio::sync::Mutex;

pub use cofre::Senha;
pub use recuperacao::{OpcoesDados, RecuperarDados};

use crate::db::Db;

const MINUTOS_AUTO_TRAVA_PADRAO: i64 = 15;
const SENHA_ATUAL_OBRIGATORIA: &str = "Confirme a senha atual.";
const SENHA_ATUAL_INCORRETA: &str = "Senha atual incorreta.";

pub(crate) const APP_TRAVADO: &str = "O app está travado. Digite o PIN para continuar.";
pub(crate) const FALHA_INTERNA: &str = "Não foi possível concluir agora. Tente de novo.";

pub(crate) fn erro_interno(_e: sqlx::Error) -> String {
    tracing::warn!(origem = "seguranca", "falha ao acessar o banco");
    FALHA_INTERNA.to_string()
}

/// O Rust também sabe se o app está travado: começa travado a cada boot, `seguranca_travar` trava de novo
/// («Travar agora» e trava por inatividade) e só o PIN certo (`seguranca_verificar`, `seguranca_definir`) destrava.
/// Sem isso a trava existiria só na tela, e um comando de exportação responderia com o bloqueio aberto.
static TRAVADO: AtomicBool = AtomicBool::new(true);

pub(crate) fn travar() {
    TRAVADO.store(true, Ordering::SeqCst);
}

pub(crate) fn destravar() {
    TRAVADO.store(false, Ordering::SeqCst);
}

/// Erros seguidos que travam a conferência; a espera começa em 30 s, dobra a cada erro novo e para em 15 min.
const ERROS_ANTES_DO_BLOQUEIO: i64 = 5;
const ESPERA_INICIAL_S: i64 = 30;
const ESPERA_MAXIMA_S: i64 = 900;

/// Segundos de bloqueio depois de `falhas` erros seguidos; `None` abaixo do limite. As dobras param em 10 só para
/// a potência não estourar: o teto de 15 min já vale a partir da 6ª dobra.
fn espera_do_bloqueio(falhas: i64) -> Option<i64> {
    if falhas < ERROS_ANTES_DO_BLOQUEIO {
        return None;
    }
    let dobras = (falhas - ERROS_ANTES_DO_BLOQUEIO).min(10);
    Some((ESPERA_INICIAL_S << dobras).min(ESPERA_MAXIMA_S))
}

/// Texto do tempo que falta, em segundos até 59 e em minutos (arredondados para cima) daí em diante.
fn texto_da_espera(segundos: i64) -> String {
    if segundos < 60 {
        format!("{} s", segundos.max(1))
    } else {
        format!("{} min", (segundos + 59) / 60)
    }
}

pub(crate) fn mensagem_de_bloqueio(segundos: i64) -> String {
    format!("Muitas tentativas. Tente de novo em {}.", texto_da_espera(segundos))
}

/// Resultado de conferir um PIN: `Bloqueada` guarda os segundos que faltam e nem avalia o PIN.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Conferencia {
    Certa,
    Errada,
    Bloqueada(i64),
}

/// Só há o que recusar com PIN ativo e o app travado: sem PIN o bloqueio nem existe.
fn recusa_exportar(pin_ativo: bool, travado: bool) -> bool {
    pin_ativo && travado
}

/// Por que uma exportação foi recusada. Cada família de comando traduz do seu jeito (texto ou erro tipado).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FalhaAoExportar {
    Travado,
    PinObrigatorio,
    PinObrigatorioAoRestaurar,
    PinIncorreto,
    Bloqueado(i64),
    Interno(String),
}

impl FalhaAoExportar {
    pub(crate) fn mensagem(&self) -> String {
        match self {
            Self::Travado => APP_TRAVADO.to_string(),
            Self::PinObrigatorio => "Digite o PIN para exportar.".to_string(),
            Self::PinObrigatorioAoRestaurar => "Digite o PIN para restaurar.".to_string(),
            Self::PinIncorreto => "PIN incorreto. Digite de novo.".to_string(),
            Self::Bloqueado(segundos) => mensagem_de_bloqueio(*segundos),
            Self::Interno(_) => "Não foi possível exportar agora. Tente de novo.".to_string(),
        }
    }
}

impl From<String> for FalhaAoExportar {
    fn from(detalhe: String) -> Self {
        // O detalhe pode trazer texto do sqlx: só o fato vai para o log, e nada disso para a tela.
        tracing::warn!(origem = "exportar", "falha interna ao conferir a exportação");
        Self::Interno(detalhe)
    }
}

async fn exigir_destravado(pool: &SqlitePool) -> Result<(), FalhaAoExportar> {
    let pin_ativo = ler_registro(pool).await?.is_some_and(|r| r.ativo);
    if recusa_exportar(pin_ativo, TRAVADO.load(Ordering::SeqCst)) {
        return Err(FalhaAoExportar::Travado);
    }
    Ok(())
}

/// Para comandos que mexem em cópias do banco sem pedir PIN no Rust (backup, destino do backup, restaurar): só
/// recusam com PIN ativo e o app travado (guardião: `COMANDOS_SO_COM_APP_DESTRAVADO`).
pub(crate) async fn exigir_app_destravado(pool: &SqlitePool) -> Result<(), FalhaAoExportar> {
    exigir_destravado(pool).await
}

/// Com PIN ativo e o interruptor `exportar_pede_pin` ligado (padrão), exportar pede o PIN de novo. Entra na contagem
/// de erros seguidos como qualquer outra conferência. Desligar o interruptor exige o PIN (`seguranca_opcoes_definir`).
pub(crate) async fn exigir_pin_ao_exportar(
    pool: &SqlitePool,
    pin: Option<Senha>,
    p: &Parametros,
) -> Result<(), FalhaAoExportar> {
    if !ler_registro(pool).await?.is_some_and(|r| r.ativo) {
        return Ok(());
    }
    let pede: i64 = sqlx::query_scalar("SELECT exportar_pede_pin FROM seguranca WHERE id = 1")
        .fetch_one(pool)
        .await
        .map_err(erro_interno)?;
    if pede == 0 {
        return Ok(());
    }
    let pin = pin.ok_or(FalhaAoExportar::PinObrigatorio)?;
    match conferir_registro(pool, pin, p).await? {
        Conferencia::Certa => Ok(()),
        Conferencia::Errada => Err(FalhaAoExportar::PinIncorreto),
        Conferencia::Bloqueada(s) => Err(FalhaAoExportar::Bloqueado(s)),
    }
}

/// Restaurar troca o banco inteiro: com PIN ativo sempre pede o PIN, mesmo com o interruptor de exportar desligado
///. Sem PIN ativo nada muda. Erro de PIN entra na contagem de tentativas.
pub(crate) async fn exigir_pin_ao_restaurar(
    pool: &SqlitePool,
    pin: Option<Senha>,
    p: &Parametros,
) -> Result<(), FalhaAoExportar> {
    if !ler_registro(pool).await?.is_some_and(|r| r.ativo) {
        return Ok(());
    }
    let pin = pin.ok_or(FalhaAoExportar::PinObrigatorioAoRestaurar)?;
    match conferir_registro(pool, pin, p).await? {
        Conferencia::Certa => Ok(()),
        Conferencia::Errada => Err(FalhaAoExportar::PinIncorreto),
        Conferencia::Bloqueada(s) => Err(FalhaAoExportar::Bloqueado(s)),
    }
}

/// Comando de restaurar backup: app destravado e, com PIN ativo, o PIN conferido.
pub(crate) async fn exigir_para_restaurar(pool: &SqlitePool, pin: Option<Senha>) -> Result<(), FalhaAoExportar> {
    exigir_destravado(pool).await?;
    exigir_pin_ao_restaurar(pool, pin, &PRODUCAO).await
}

/// Chamada no começo de todo comando que leva dado para fora do banco (guardião: `COMANDOS_DE_EXPORTACAO`): o app
/// não pode estar travado e, com o interruptor ligado, o PIN vem junto.
pub(crate) async fn exigir_para_exportar(pool: &SqlitePool, pin: Option<Senha>) -> Result<(), FalhaAoExportar> {
    exigir_destravado(pool).await?;
    exigir_pin_ao_exportar(pool, pin, &PRODUCAO).await
}

#[tauri::command]
pub fn seguranca_travar() {
    travar();
}

/// Uma tentativa por vez: com a espera após erro, força bruta fica presa a
/// menos de uma tentativa por segundo, mesmo com `invoke` em paralelo.
static TENTATIVAS: Mutex<()> = Mutex::const_new(());

/// Custo do PBKDF2 e freio após senha errada. Testes usam valores baixos —
/// 600 000 iterações em build de debug levam segundos.
pub(crate) struct Parametros {
    pub(crate) iteracoes: u32,
    pub(crate) espera_senha_errada: Duration,
}

pub(crate) const PRODUCAO: Parametros =
    Parametros { iteracoes: cofre::ITERACOES, espera_senha_errada: Duration::from_secs(1) };

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SegurancaLeitura {
    pub ativo: bool,
    pub minutos_auto_trava: i64,
    /// Limite de tentativas do PIN (5 erros bloqueiam por 30 s, dobrando até 15 min).
    pub limite_ativo: bool,
    /// Exportar dados pede o PIN de novo.
    pub exportar_pede_pin: bool,
    /// Há chave de recuperação valendo (ligada e com hash gravado).
    pub recuperacao_ativa: bool,
    /// Segundos que faltam do bloqueio por erros seguidos; `None` fora do bloqueio.
    pub bloqueado_segundos: Option<i64>,
}

pub(crate) struct RegistroGravado {
    pub(crate) ativo: bool,
    // Só os testes leem o hash daqui: a conferência lê do banco, dentro da trava de tentativas (um hash lido antes
    // podia ser de um PIN que a recuperação acabou de trocar).
    #[cfg_attr(not(test), allow(dead_code))]
    salt_hex: String,
    #[cfg_attr(not(test), allow(dead_code))]
    hash_hex: String,
    #[cfg_attr(not(test), allow(dead_code))]
    iteracoes: i64,
    minutos_auto_trava: i64,
}

/// Mesma leitura, com o erro do sqlx intacto, para quem devolve erro tipado (`protecao::autorizacao`).
pub(crate) async fn consultar_registro(pool: &SqlitePool) -> Result<Option<RegistroGravado>, sqlx::Error> {
    let linha: Option<(i64, String, String, i64, i64)> =
        sqlx::query_as("SELECT ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava FROM seguranca WHERE id = 1")
            .fetch_optional(pool)
            .await?;
    Ok(linha.map(|(ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava)| RegistroGravado {
        ativo: ativo != 0,
        salt_hex,
        hash_hex,
        iteracoes,
        minutos_auto_trava,
    }))
}

async fn ler_registro(pool: &SqlitePool) -> Result<Option<RegistroGravado>, String> {
    consultar_registro(pool).await.map_err(erro_interno)
}

/// limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_hash_hex, bloqueado_ate.
type ExtrasDaLeitura = (i64, i64, i64, Option<String>, Option<String>);

/// Calcula os segundos restantes do bloqueio; timestamp ilegível falha fechado em `ESPERA_MAXIMA_S`.
fn segundos_restantes_bloqueio(ate: Option<&str>, agora: DateTime<Utc>) -> Option<i64> {
    match ate.map(DateTime::parse_from_rfc3339) {
        None => None,
        Some(Ok(t)) => {
            let s = (t.with_timezone(&Utc) - agora).num_seconds();
            (s > 0).then(|| s.min(ESPERA_MAXIMA_S))
        }
        Some(Err(_)) => Some(ESPERA_MAXIMA_S),
    }
}

async fn ler_seguranca(pool: &SqlitePool) -> Result<SegurancaLeitura, String> {
    let registro = ler_registro(pool).await?;
    let extras: Option<ExtrasDaLeitura> = sqlx::query_as(
        "SELECT limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_hash_hex, bloqueado_ate 
         FROM seguranca WHERE id = 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(erro_interno)?;
    let (limite_ativo, exportar_pede_pin, recuperacao_ativa, bloqueado_segundos) = match extras {
        Some((limite, exportar, recuperacao, hash, ate)) => {
            let faltam = segundos_restantes_bloqueio(ate.as_deref(), Utc::now());
            (limite != 0, exportar != 0, recuperacao != 0 && hash.is_some(), if limite != 0 { faltam } else { None })
        }
        None => (true, true, false, None),
    };
    Ok(SegurancaLeitura {
        ativo: registro.as_ref().is_some_and(|r| r.ativo),
        minutos_auto_trava: registro.map_or(MINUTOS_AUTO_TRAVA_PADRAO, |r| r.minutos_auto_trava),
        limite_ativo,
        exportar_pede_pin,
        recuperacao_ativa,
        bloqueado_segundos,
    })
}

#[tauri::command]
pub async fn seguranca_read(db: State<'_, Db>) -> Result<SegurancaLeitura, String> {
    ler_seguranca(&db.0).await
}

/// PBKDF2 fora da thread do tokio; senha errada espera antes de responder e entra na contagem de erros seguidos.
/// Senha fora do formato (payload gigante vindo de `invoke`) nem chega ao PBKDF2 — conta como errada, com a mesma
/// espera. A contagem é lida e gravada **dentro** da trava de tentativas e incrementada em SQL: chamadas em paralelo
/// não furam o limite lendo todas o mesmo valor velho.
pub(crate) async fn conferir_registro(pool: &SqlitePool, senha: Senha, p: &Parametros) -> Result<Conferencia, String> {
    let _vez = TENTATIVAS.lock().await;
    conferir_sem_trava(pool, senha, p).await
}

async fn conferir_sem_trava(pool: &SqlitePool, senha: Senha, p: &Parametros) -> Result<Conferencia, String> {
    // Tudo é lido DEPOIS de pegar a trava: um hash lido antes (por quem esperava na fila) podia ser o de um PIN que a
    // recuperação acabou de trocar, e o PIN antigo passaria.
    let (falhas, bloqueado_ate, limite_ativo, salt_hex, hash_hex, iteracoes): (
        i64,
        Option<String>,
        i64,
        String,
        String,
        i64,
    ) = sqlx::query_as(
        "SELECT falhas, bloqueado_ate, limite_ativo, salt_hex, hash_hex, iteracoes FROM seguranca WHERE id = 1",
    )
    .fetch_one(pool)
    .await
    .map_err(erro_interno)?;
    let limite_ativo = limite_ativo != 0;
    let agora = Utc::now();
    if limite_ativo {
        match bloqueado_ate.as_deref().map(|t| DateTime::parse_from_rfc3339(t).map(|d| d.with_timezone(&Utc))) {
            None => {}
            Some(Ok(ate)) => {
                let faltam = (ate - agora).num_seconds();
                if faltam > ESPERA_MAXIMA_S {
                    // Relógio adiantado e depois corrigido: nenhum bloqueio dura mais que o teto.
                    gravar_bloqueio(pool, agora + Intervalo::seconds(ESPERA_MAXIMA_S)).await?;
                    return Ok(Conferencia::Bloqueada(ESPERA_MAXIMA_S));
                }
                if faltam > 0 {
                    return Ok(Conferencia::Bloqueada(faltam));
                }
            }
            Some(Err(_)) => {
                // Texto que não se lê vale como bloqueio (falhar aberto deixaria apagar o freio de propósito).
                gravar_bloqueio(pool, agora + Intervalo::seconds(ESPERA_MAXIMA_S)).await?;
                return Ok(Conferencia::Bloqueada(ESPERA_MAXIMA_S));
            }
        }
    }

    let confere = if senha.validar_formato().is_err() {
        false
    } else {
        crate::concorrencia::bloqueante_com_vaga(move || cofre::confere(&senha, &salt_hex, &hash_hex, iteracoes))
            .await?
    };

    if confere {
        if limite_ativo && (falhas > 0 || bloqueado_ate.is_some()) {
            sqlx::query("UPDATE seguranca SET falhas = 0, bloqueado_ate = NULL WHERE id = 1")
                .execute(pool)
                .await
                .map_err(erro_interno)?;
        }
        return Ok(Conferencia::Certa);
    }

    if limite_ativo {
        // Contagem e bloqueio numa transação só: uma queda entre os dois comandos deixava o 5º erro sem bloqueio.
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(erro_interno)?;
        let novas: i64 = sqlx::query_scalar("UPDATE seguranca SET falhas = falhas + 1 WHERE id = 1 RETURNING falhas")
            .fetch_one(&mut *tx)
            .await
            .map_err(erro_interno)?;
        if let Some(espera) = espera_do_bloqueio(novas) {
            sqlx::query("UPDATE seguranca SET bloqueado_ate = ? WHERE id = 1")
                .bind(formato_do_bloqueio(agora + Intervalo::seconds(espera)))
                .execute(&mut *tx)
                .await
                .map_err(erro_interno)?;
        }
        tx.commit().await.map_err(erro_interno)?;
    }
    tokio::time::sleep(p.espera_senha_errada).await;
    Ok(Conferencia::Errada)
}

fn formato_do_bloqueio(ate: DateTime<Utc>) -> String {
    ate.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

async fn gravar_bloqueio(pool: &SqlitePool, ate: DateTime<Utc>) -> Result<(), String> {
    sqlx::query("UPDATE seguranca SET bloqueado_ate = ? WHERE id = 1")
        .bind(formato_do_bloqueio(ate))
        .execute(pool)
        .await
        .map_err(erro_interno)?;
    Ok(())
}

/// Sem bloqueio ativo não há o que conferir — qualquer senha passa.
async fn verificar_senha(pool: &SqlitePool, senha: Senha, p: &Parametros) -> Result<bool, String> {
    match ler_registro(pool).await? {
        Some(registro) if registro.ativo => match conferir_registro(pool, senha, p).await? {
            Conferencia::Certa => Ok(true),
            Conferencia::Errada => Ok(false),
            Conferencia::Bloqueada(s) => Err(mensagem_de_bloqueio(s)),
        },
        _ => Ok(true),
    }
}

#[tauri::command]
pub async fn seguranca_verificar(db: State<'_, Db>, senha: Senha) -> Result<bool, String> {
    let confere = verificar_senha(&db.0, senha, &PRODUCAO).await?;
    if confere {
        destravar();
    }
    Ok(confere)
}

/// Exige a senha atual quando o bloqueio está ligado; desligado, libera (sem pegar a trava, para quem já a segura).
pub(crate) async fn exigir_senha_atual_sem_trava(
    pool: &SqlitePool,
    registro: Option<RegistroGravado>,
    senha_atual: Option<Senha>,
    p: &Parametros,
) -> Result<(), String> {
    let Some(registro) = registro.filter(|r| r.ativo) else {
        return Ok(());
    };
    let senha = senha_atual.ok_or(SENHA_ATUAL_OBRIGATORIA)?;
    let _ = registro;
    match conferir_sem_trava(pool, senha, p).await? {
        Conferencia::Certa => Ok(()),
        Conferencia::Errada => Err(SENHA_ATUAL_INCORRETA.into()),
        Conferencia::Bloqueada(s) => Err(mensagem_de_bloqueio(s)),
    }
}

/// Exige a senha atual quando o bloqueio está ligado; desligado, libera (pega a trava TENTATIVAS).
pub(crate) async fn exigir_senha_atual(
    pool: &SqlitePool,
    registro: Option<RegistroGravado>,
    senha_atual: Option<Senha>,
    p: &Parametros,
) -> Result<(), String> {
    let _vez = TENTATIVAS.lock().await;
    exigir_senha_atual_sem_trava(pool, registro, senha_atual, p).await
}

/// Ativa o bloqueio ou troca a senha — o salt é gerado aqui, nunca aceito
/// de fora, e as iterações são sempre as do backend.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegurancaDefinir {
    pub senha_nova: Senha,
    #[serde(default)]
    pub senha_atual: Option<Senha>,
}

pub(crate) async fn definir_seguranca(
    pool: &SqlitePool,
    dados: SegurancaDefinir,
    p: &Parametros,
) -> Result<(), String> {
    let _vez = TENTATIVAS.lock().await;
    let SegurancaDefinir { senha_nova, senha_atual } = dados;
    senha_nova.validar_formato()?;
    let registro = ler_registro(pool).await?;
    let minutos = registro.as_ref().map_or(MINUTOS_AUTO_TRAVA_PADRAO, |r| r.minutos_auto_trava);
    exigir_senha_atual_sem_trava(pool, registro, senha_atual, p).await?;

    let iteracoes = p.iteracoes;
    let novo = crate::concorrencia::bloqueante_com_vaga(move || cofre::gerar(&senha_nova, iteracoes)).await??;

    sqlx::query(
        "INSERT INTO seguranca (id, ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava) \
         VALUES (1, 1, ?, ?, ?, ?) \
         ON CONFLICT(id) DO UPDATE SET ativo = 1, salt_hex = excluded.salt_hex, \
         hash_hex = excluded.hash_hex, iteracoes = excluded.iteracoes, \
         minutos_auto_trava = excluded.minutos_auto_trava",
    )
    .bind(novo.salt_hex)
    .bind(novo.hash_hex)
    .bind(i64::from(novo.iteracoes))
    .bind(minutos)
    .execute(pool)
    .await
    .map_err(erro_interno)?;
    Ok(())
}

#[tauri::command]
pub async fn seguranca_definir(db: State<'_, Db>, dados: SegurancaDefinir) -> Result<(), String> {
    definir_seguranca(&db.0, dados, &PRODUCAO).await?;
    // Quem acabou de digitar o PIN novo (ou o atual, na troca) está com o app aberto.
    destravar();
    Ok(())
}

/// Desliga o bloqueio mediante a senha atual. Mantém salt/hash gravados —
/// religar sempre passa por `seguranca_definir`, que sobrescreve tudo.
async fn desativar_seguranca(pool: &SqlitePool, senha_atual: Senha, p: &Parametros) -> Result<(), String> {
    let _vez = TENTATIVAS.lock().await;
    let registro = ler_registro(pool).await?;
    exigir_senha_atual_sem_trava(pool, registro, Some(senha_atual), p).await?;
    sqlx::query(
        "UPDATE seguranca SET ativo = 0, recuperacao_salt_hex = NULL, recuperacao_hash_hex = NULL, \
         recuperacao_iteracoes = NULL WHERE id = 1",
    )
    .execute(pool)
    .await
    .map_err(erro_interno)?;
    Ok(())
}

#[tauri::command]
pub async fn seguranca_recuperacao_gerar(db: State<'_, Db>, senha_atual: Senha) -> Result<String, String> {
    recuperacao::gerar_recuperacao(&db.0, senha_atual, &PRODUCAO).await
}

#[tauri::command]
pub async fn seguranca_recuperacao_desativar(db: State<'_, Db>, senha_atual: Senha) -> Result<(), String> {
    recuperacao::desativar_recuperacao(&db.0, senha_atual, &PRODUCAO).await
}

/// Devolve a chave **nova**: a usada deixa de valer.
#[tauri::command]
pub async fn seguranca_recuperar(db: State<'_, Db>, dados: RecuperarDados) -> Result<String, String> {
    recuperacao::recuperar_pin(&db.0, dados.codigo, dados.senha_nova, &PRODUCAO).await
}

#[tauri::command]
pub async fn seguranca_opcoes_definir(db: State<'_, Db>, dados: OpcoesDados) -> Result<(), String> {
    recuperacao::definir_opcoes(&db.0, dados, &PRODUCAO).await
}

#[tauri::command]
pub async fn seguranca_desativar(db: State<'_, Db>, senha_atual: Senha) -> Result<(), String> {
    desativar_seguranca(&db.0, senha_atual, &PRODUCAO).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use sqlx::sqlite::SqlitePoolOptions;

    const TESTE: Parametros = Parametros { iteracoes: 1_000, espera_senha_errada: Duration::ZERO };

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[test]
    fn so_recusa_exportar_com_pin_ativo_e_app_travado() {
        assert!(recusa_exportar(true, true));
        assert!(!recusa_exportar(true, false), "destravado exporta");
        assert!(!recusa_exportar(false, true), "sem PIN ativo o bloqueio nem existe");
        assert!(!recusa_exportar(false, false));
    }

    #[tokio::test]
    async fn exigir_destravado_recusa_travado_e_libera_depois_do_pin() {
        // Estado global do processo: este é o único teste que o toca, e ele devolve o app a «travado» no fim.
        let pool = pool_migrado().await;

        travar();
        assert_eq!(exigir_destravado(&pool).await, Ok(()), "sem PIN ativo o app não trava");

        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        assert_eq!(exigir_destravado(&pool).await, Err(FalhaAoExportar::Travado), "PIN ativo e app travado recusa");

        destravar();
        assert_eq!(exigir_destravado(&pool).await, Ok(()));

        travar();
        assert_eq!(exigir_destravado(&pool).await, Err(FalhaAoExportar::Travado), "travar de novo recusa de novo");
    }

    #[tokio::test]
    async fn exportar_com_o_interruptor_ligado_pede_o_pin() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        assert_eq!(exigir_pin_ao_exportar(&pool, None, &TESTE).await, Err(FalhaAoExportar::PinObrigatorio));
        assert_eq!(
            exigir_pin_ao_exportar(&pool, Some(Senha::de("0000")), &TESTE).await,
            Err(FalhaAoExportar::PinIncorreto)
        );
        assert_eq!(exigir_pin_ao_exportar(&pool, Some(Senha::de("1234")), &TESTE).await, Ok(()));
    }

    #[tokio::test]
    async fn restaurar_com_pin_ativo_sempre_pede_o_pin_mesmo_com_o_interruptor_de_exportar_desligado() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        sqlx::query("UPDATE seguranca SET exportar_pede_pin = 0 WHERE id = 1").execute(&pool).await.unwrap();

        assert_eq!(exigir_pin_ao_restaurar(&pool, None, &TESTE).await, Err(FalhaAoExportar::PinObrigatorioAoRestaurar));
        assert_eq!(
            exigir_pin_ao_restaurar(&pool, Some(Senha::de("0000")), &TESTE).await,
            Err(FalhaAoExportar::PinIncorreto)
        );
        assert_eq!(exigir_pin_ao_restaurar(&pool, Some(Senha::de("1234")), &TESTE).await, Ok(()));
    }

    #[tokio::test]
    async fn restaurar_sem_pin_ativo_nao_pede_e_pin_errado_entra_na_contagem() {
        let pool = pool_migrado().await;
        assert_eq!(exigir_pin_ao_restaurar(&pool, None, &TESTE).await, Ok(()), "sem PIN ativo nada muda");

        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        for _ in 0..5 {
            let _ = exigir_pin_ao_restaurar(&pool, Some(Senha::de("0000")), &TESTE).await;
        }
        assert!(matches!(
            exigir_pin_ao_restaurar(&pool, Some(Senha::de("1234")), &TESTE).await,
            Err(FalhaAoExportar::Bloqueado(_))
        ));
    }

    #[test]
    fn pedir_o_pin_ao_restaurar_diz_restaurar_na_mensagem() {
        assert_eq!(FalhaAoExportar::PinObrigatorioAoRestaurar.mensagem(), "Digite o PIN para restaurar.");
    }

    #[tokio::test]
    async fn exportar_com_o_interruptor_desligado_ou_sem_pin_ativo_nao_pede() {
        let pool = pool_migrado().await;
        assert_eq!(exigir_pin_ao_exportar(&pool, None, &TESTE).await, Ok(()), "sem PIN ativo");

        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        sqlx::query("UPDATE seguranca SET exportar_pede_pin = 0 WHERE id = 1").execute(&pool).await.unwrap();
        assert_eq!(exigir_pin_ao_exportar(&pool, None, &TESTE).await, Ok(()), "interruptor desligado");
    }

    #[tokio::test]
    async fn pin_errado_ao_exportar_entra_na_contagem_e_bloqueia() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        for _ in 0..5 {
            let _ = exigir_pin_ao_exportar(&pool, Some(Senha::de("0000")), &TESTE).await;
        }
        assert!(matches!(
            exigir_pin_ao_exportar(&pool, Some(Senha::de("1234")), &TESTE).await,
            Err(FalhaAoExportar::Bloqueado(_))
        ));
    }

    #[tokio::test]
    async fn bloqueio_com_data_absurda_ou_ilegivel_vira_no_maximo_15_min_e_e_regravado() {
        // Relógio adiantado e corrigido depois (ou texto estranho na coluna): nunca meses de bloqueio, nunca «sem bloqueio».
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        for ruim in ["2999-01-01T00:00:00Z", "lixo"] {
            sqlx::query("UPDATE seguranca SET bloqueado_ate = ? WHERE id = 1").bind(ruim).execute(&pool).await.unwrap();
            assert!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await.is_err(), "{ruim}: continua bloqueado");
            let ate: String =
                sqlx::query_scalar("SELECT bloqueado_ate FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
            let faltam = (DateTime::parse_from_rfc3339(&ate).unwrap().with_timezone(&Utc) - Utc::now()).num_seconds();
            assert!(
                faltam > 0 && faltam <= ESPERA_MAXIMA_S,
                "{ruim}: regravado para no máximo 15 min, faltam {faltam}"
            );
            let lida = ler_seguranca(&pool).await.unwrap();
            assert!(lida.bloqueado_segundos.is_some_and(|s| s <= ESPERA_MAXIMA_S));
        }
    }

    #[tokio::test]
    async fn ler_seguranca_com_bloqueado_ate_ilegivel_falha_fechado_em_15_min() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        sqlx::query("UPDATE seguranca SET bloqueado_ate = 'lixo' WHERE id = 1").execute(&pool).await.unwrap();

        let lida = ler_seguranca(&pool).await.unwrap();
        assert_eq!(lida.bloqueado_segundos, Some(ESPERA_MAXIMA_S));
    }

    #[test]
    fn falha_interna_ao_exportar_nao_mostra_detalhe_do_banco() {
        let mensagem = FalhaAoExportar::Interno("no such column: salt_hex".into()).mensagem();
        assert!(!mensagem.contains("no such column") && !mensagem.contains("salt_hex"), "{mensagem}");
    }

    async fn errar_n_vezes(pool: &SqlitePool, n: usize) {
        for _ in 0..n {
            assert_eq!(verificar_senha(pool, Senha::de("0000"), &TESTE).await, Ok(false));
        }
    }

    async fn falhas_gravadas(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT falhas FROM seguranca WHERE id = 1").fetch_one(pool).await.unwrap()
    }

    /// Faz de conta que a espera do bloqueio já passou, sem relógio injetado.
    async fn bloqueio_vencido(pool: &SqlitePool) {
        sqlx::query("UPDATE seguranca SET bloqueado_ate = '2000-01-01T00:00:00Z' WHERE id = 1")
            .execute(pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn cinco_erros_seguidos_bloqueiam_ate_o_pin_certo() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        errar_n_vezes(&pool, 4).await;
        assert_eq!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await, Ok(true), "4 erros ainda não bloqueiam");

        errar_n_vezes(&pool, 5).await;
        let bloqueado = verificar_senha(&pool, Senha::de("1234"), &TESTE).await;
        let mensagem = bloqueado.expect_err("bloqueado: nem o PIN certo passa");
        assert!(mensagem.contains("Muitas tentativas"), "mensagem: {mensagem}");
    }

    #[tokio::test]
    async fn contagem_de_erros_e_gravada_e_o_pin_certo_zera() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        errar_n_vezes(&pool, 3).await;
        assert_eq!(falhas_gravadas(&pool).await, 3, "a contagem vive no banco, não na memória");

        assert_eq!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await, Ok(true));
        assert_eq!(falhas_gravadas(&pool).await, 0);
    }

    #[tokio::test]
    async fn depois_da_espera_o_pin_certo_destrava_e_zera() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        errar_n_vezes(&pool, 5).await;
        assert!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await.is_err());

        bloqueio_vencido(&pool).await;
        assert_eq!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await, Ok(true));
        assert_eq!(falhas_gravadas(&pool).await, 0);
    }

    #[tokio::test]
    async fn erro_logo_depois_da_espera_dobra_o_bloqueio() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        errar_n_vezes(&pool, 5).await;
        bloqueio_vencido(&pool).await;

        errar_n_vezes(&pool, 1).await;
        assert_eq!(falhas_gravadas(&pool).await, 6);
        let ate: String =
            sqlx::query_scalar("SELECT bloqueado_ate FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
        assert!(ate.as_str() > "2000-01-01T00:00:00Z", "o sexto erro grava um bloqueio novo, no futuro");
    }

    #[test]
    fn espera_do_bloqueio_comeca_em_30_s_dobra_e_para_em_15_min() {
        assert_eq!(espera_do_bloqueio(4), None);
        assert_eq!(espera_do_bloqueio(5), Some(30));
        assert_eq!(espera_do_bloqueio(6), Some(60));
        assert_eq!(espera_do_bloqueio(7), Some(120));
        assert_eq!(espera_do_bloqueio(10), Some(900), "30 · 2^5 = 960, limitado a 900");
        assert_eq!(espera_do_bloqueio(500), Some(900), "sem estouro de potência");
    }

    #[tokio::test]
    async fn tentativas_em_paralelo_nao_furam_o_limite() {
        // Várias chamadas ao mesmo tempo liam o mesmo contador velho e nenhuma chegava a 5: a leitura é dentro da trava.
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let erradas = (0..8).map(|_| verificar_senha(&pool, Senha::de("0000"), &TESTE));
        for resposta in futures_util::future::join_all(erradas).await {
            assert!(matches!(resposta, Ok(false) | Err(_)));
        }
        assert!(falhas_gravadas(&pool).await >= 5, "a contagem não pode ficar abaixo do limite");
        assert!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await.is_err(), "o PIN certo também espera");
    }

    #[tokio::test]
    async fn com_o_limite_desligado_nunca_bloqueia_nem_conta() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        sqlx::query("UPDATE seguranca SET limite_ativo = 0 WHERE id = 1").execute(&pool).await.unwrap();

        errar_n_vezes(&pool, 8).await;
        assert_eq!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await, Ok(true));
        assert_eq!(falhas_gravadas(&pool).await, 0, "sem limite não há contagem");
    }

    fn nova(senha: &str) -> SegurancaDefinir {
        SegurancaDefinir { senha_nova: Senha::de(senha), senha_atual: None }
    }

    fn troca(atual: &str, nova: &str) -> SegurancaDefinir {
        SegurancaDefinir { senha_nova: Senha::de(nova), senha_atual: Some(Senha::de(atual)) }
    }

    async fn gravado(pool: &SqlitePool) -> RegistroGravado {
        ler_registro(pool).await.unwrap().expect("registro deve existir")
    }

    async fn linhas_do_log(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM seguranca_log").fetch_one(pool).await.unwrap()
    }

    async fn salt_e_hash(pool: &SqlitePool) -> [String; 2] {
        let registro = gravado(pool).await;
        [registro.salt_hex, registro.hash_hex]
    }

    /// Toda coluna de cada linha lida como texto — inclusive as que um dia entrarem no schema.
    fn colunas_como_texto(linhas: &[sqlx::sqlite::SqliteRow]) -> Vec<String> {
        use sqlx::Row;
        linhas
            .iter()
            .flat_map(|linha| {
                (0..linha.len()).filter_map(move |i| linha.try_get_unchecked::<Option<String>, _>(i).unwrap())
            })
            .collect()
    }

    #[tokio::test]
    async fn sem_linha_devolve_padrao_inativo() {
        let pool = pool_migrado().await;

        let lida = ler_seguranca(&pool).await.unwrap();

        assert_eq!(
            lida,
            SegurancaLeitura {
                ativo: false,
                minutos_auto_trava: 15,
                limite_ativo: true,
                exportar_pede_pin: true,
                recuperacao_ativa: false,
                bloqueado_segundos: None,
            }
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn conferir_a_senha_passa_pela_vaga() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        assert!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await.unwrap());
        assert!(std::time::Instant::now() >= presas.liberam_em, "o PBKDF2 só podia rodar com uma vaga em mãos");
        presas.devolver().await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn gerar_a_senha_nova_passa_pela_vaga() {
        let pool = pool_migrado().await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "o PBKDF2 só podia rodar com uma vaga em mãos");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn leitura_nunca_expoe_salt_nem_hash_ao_renderer() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let registro = gravado(&pool).await;

        let json = serde_json::to_string(&ler_seguranca(&pool).await.unwrap()).unwrap();

        assert_eq!(
            json,
            r#"{"ativo":true,"minutosAutoTrava":15,"limiteAtivo":true,"exportarPedePin":true,"recuperacaoAtiva":false,"bloqueadoSegundos":null}"#
        );
        assert!(!json.contains(&registro.salt_hex) && !json.contains(&registro.hash_hex));
    }

    #[tokio::test]
    async fn definir_grava_salt_e_hash_gerados_no_backend_nunca_a_senha() {
        let pool = pool_migrado().await;

        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let registro = gravado(&pool).await;
        assert!(registro.ativo);
        assert_eq!(registro.salt_hex.len(), 32);
        assert_eq!(registro.hash_hex.len(), 64);
        assert_eq!(registro.iteracoes, 1_000);
        assert!(!registro.hash_hex.contains("1234"));
    }

    #[tokio::test]
    async fn verificar_aceita_a_senha_certa_e_recusa_a_errada() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        assert!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await.unwrap());
        assert!(!verificar_senha(&pool, Senha::de("4321"), &TESTE).await.unwrap());
    }

    #[tokio::test]
    async fn verificar_recusa_senha_gigante_sem_derivar() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let gigante = "1234".repeat(1_000_000);

        assert!(!verificar_senha(&pool, Senha::de(&gigante), &TESTE).await.unwrap());
    }

    #[tokio::test]
    async fn verificar_confere_hash_gravado_pelo_webcrypto_ate_a_v2_3_0() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO seguranca (id, ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava) VALUES \
             (1, 1, '000102030405060708090a0b0c0d0e0f', \
             '6342ebfb8ebb23d9976aa68fb713494bde6312bd3050015ab20bd75f3c806db1', 1000, 15)",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(verificar_senha(&pool, Senha::de("senhá1"), &TESTE).await.unwrap());
    }

    #[tokio::test]
    async fn definir_recusa_senha_curta() {
        let pool = pool_migrado().await;

        let erro = definir_seguranca(&pool, nova("123"), &TESTE).await.unwrap_err();

        assert!(erro.contains("pelo menos 4"));
        assert!(ler_registro(&pool).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn trocar_a_senha_exige_a_senha_atual_correta() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let antes = gravado(&pool).await.hash_hex;

        assert_eq!(definir_seguranca(&pool, nova("9999"), &TESTE).await.unwrap_err(), SENHA_ATUAL_OBRIGATORIA);
        assert_eq!(definir_seguranca(&pool, troca("0000", "9999"), &TESTE).await.unwrap_err(), SENHA_ATUAL_INCORRETA);
        assert_eq!(gravado(&pool).await.hash_hex, antes, "tentativa recusada não pode mexer no registro");

        definir_seguranca(&pool, troca("1234", "9999"), &TESTE).await.unwrap();
        assert!(verificar_senha(&pool, Senha::de("9999"), &TESTE).await.unwrap());
    }

    #[tokio::test]
    async fn desativar_exige_a_senha_atual_e_preserva_salt_e_hash() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let salt = gravado(&pool).await.salt_hex;

        assert_eq!(desativar_seguranca(&pool, Senha::de("0000"), &TESTE).await.unwrap_err(), SENHA_ATUAL_INCORRETA);
        assert!(gravado(&pool).await.ativo);

        desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        let registro = gravado(&pool).await;
        assert!(!registro.ativo);
        assert_eq!(registro.salt_hex, salt);
    }

    #[tokio::test]
    async fn religar_depois_de_desativado_nao_pede_a_senha_antiga() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        definir_seguranca(&pool, nova("5678"), &TESTE).await.unwrap();

        assert!(verificar_senha(&pool, Senha::de("5678"), &TESTE).await.unwrap());
    }

    #[tokio::test]
    async fn religar_pin_mantem_os_minutos_escolhidos() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        // A Proteção grava os minutos direto na tabela (`protecao::config`); aqui só o efeito importa.
        sqlx::query("UPDATE seguranca SET minutos_auto_trava = 5 WHERE id = 1").execute(&pool).await.unwrap();

        definir_seguranca(&pool, troca("1234", "5678"), &TESTE).await.unwrap();
        assert_eq!(gravado(&pool).await.minutos_auto_trava, 5, "trocar o PIN não pode devolver o padrão");

        desativar_seguranca(&pool, Senha::de("5678"), &TESTE).await.unwrap();
        definir_seguranca(&pool, nova("9012"), &TESTE).await.unwrap();
        assert_eq!(gravado(&pool).await.minutos_auto_trava, 5, "religar o PIN não pode devolver o padrão");
    }

    #[tokio::test]
    async fn definir_recusa_senha_longa_sem_gravar() {
        let pool = pool_migrado().await;

        let erro = definir_seguranca(&pool, nova(&"a".repeat(129)), &TESTE).await.unwrap_err();

        assert!(erro.contains("no máximo 128"));
        assert!(ler_registro(&pool).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn definir_com_bloqueio_desligado_ignora_a_senha_atual_errada() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, troca("0000", "1234"), &TESTE).await.unwrap();
        desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        definir_seguranca(&pool, troca("0000", "5678"), &TESTE).await.unwrap();

        assert!(gravado(&pool).await.ativo);
        assert!(verificar_senha(&pool, Senha::de("5678"), &TESTE).await.unwrap());
    }

    #[tokio::test]
    async fn desativar_sem_nunca_ter_ativado_nao_grava_nada() {
        let pool = pool_migrado().await;

        desativar_seguranca(&pool, Senha::de("0000"), &TESTE).await.unwrap();

        assert!(ler_registro(&pool).await.unwrap().is_none());
        assert_eq!(linhas_do_log(&pool).await, 0);
    }

    #[tokio::test]
    async fn desativar_duas_vezes_nao_repete_o_log() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        assert_eq!(linhas_do_log(&pool).await, 2, "insert + desativação");

        desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        assert_eq!(linhas_do_log(&pool).await, 2);
        assert!(!gravado(&pool).await.ativo);
    }

    #[tokio::test]
    async fn gravar_o_contador_de_tentativas_nao_enche_o_log() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let antes = linhas_do_log(&pool).await;

        sqlx::query("UPDATE seguranca SET falhas = falhas + 1 WHERE id = 1").execute(&pool).await.unwrap();
        sqlx::query("UPDATE seguranca SET bloqueado_ate = '2099-01-01T00:00:00Z' WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE seguranca SET falhas = 0, bloqueado_ate = NULL WHERE id = 1").execute(&pool).await.unwrap();

        assert_eq!(linhas_do_log(&pool).await, antes, "errar o PIN não é mudança de segurança");
    }

    #[tokio::test]
    async fn desligar_o_limite_de_tentativas_entra_no_log() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let antes = linhas_do_log(&pool).await;

        sqlx::query("UPDATE seguranca SET limite_ativo = 0 WHERE id = 1").execute(&pool).await.unwrap();

        assert_eq!(linhas_do_log(&pool).await, antes + 1);
        let ultima: (String, i64, i64, i64, i64, i64) = sqlx::query_as(
            "SELECT operacao, limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada, senha_trocada \
             FROM seguranca_log ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ultima, ("update".to_string(), 0, 1, 1, 0, 0));
    }

    #[tokio::test]
    async fn desligar_o_pin_ao_exportar_entra_no_log() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let antes = linhas_do_log(&pool).await;

        sqlx::query("UPDATE seguranca SET exportar_pede_pin = 0 WHERE id = 1").execute(&pool).await.unwrap();

        assert_eq!(linhas_do_log(&pool).await, antes + 1);
        let ultima: (String, i64, i64, i64, i64, i64) = sqlx::query_as(
            "SELECT operacao, limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada, senha_trocada \
             FROM seguranca_log ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ultima, ("update".to_string(), 1, 0, 1, 0, 0));
    }

    #[tokio::test]
    async fn desligar_a_recuperacao_entra_no_log() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let antes = linhas_do_log(&pool).await;

        sqlx::query(
            "UPDATE seguranca SET recuperacao_salt_hex = 'aa', recuperacao_hash_hex = 'bb', recuperacao_iteracoes = 1000 WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(linhas_do_log(&pool).await, antes + 1);
        let linha1: (String, i64, i64, i64, i64, i64) = sqlx::query_as(
            "SELECT operacao, limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada, senha_trocada \
             FROM seguranca_log ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(linha1, ("update".to_string(), 1, 1, 1, 1, 0));

        sqlx::query(
            "UPDATE seguranca SET recuperacao_ativa = 0, recuperacao_salt_hex = NULL, recuperacao_hash_hex = NULL, recuperacao_iteracoes = NULL WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(linhas_do_log(&pool).await, antes + 2);
        let linha2: (String, i64, i64, i64, i64, i64) = sqlx::query_as(
            "SELECT operacao, limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada, senha_trocada \
             FROM seguranca_log ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(linha2, ("update".to_string(), 1, 1, 0, 1, 0));
    }

    #[tokio::test]
    async fn regravar_o_mesmo_valor_nao_repete_o_log() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        let antes = linhas_do_log(&pool).await;

        sqlx::query("UPDATE seguranca SET limite_ativo = 1, exportar_pede_pin = 1, recuperacao_ativa = 1 WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        assert_eq!(linhas_do_log(&pool).await, antes);
    }

    #[tokio::test]
    async fn log_com_as_opcoes_nunca_guarda_salt_nem_hash() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        sqlx::query(
            "UPDATE seguranca SET recuperacao_salt_hex = 'saltsecreto', recuperacao_hash_hex = 'hashsecreto', recuperacao_iteracoes = 1000 WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        let linhas = sqlx::query("SELECT * FROM seguranca_log").fetch_all(&pool).await.unwrap();
        let textos = colunas_como_texto(&linhas);

        assert!(textos.iter().any(|t| t == "update"));
        for segredo in ["saltsecreto", "hashsecreto"] {
            assert!(!textos.iter().any(|t| t.contains(segredo)), "segredo {segredo} vazou para o log de seguranca");
        }
    }

    #[tokio::test]
    async fn definir_o_pin_pela_primeira_vez_registra_as_opcoes_no_insert() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let linha: (String, i64, i64, i64, i64) = sqlx::query_as(
            "SELECT operacao, limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada \
             FROM seguranca_log WHERE operacao = 'insert'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(linha, ("insert".to_string(), 1, 1, 1, 0));
    }

    #[tokio::test]
    async fn bloqueio_desligado_verificar_aceita_qualquer_texto() {
        let pool = pool_migrado().await;
        assert!(verificar_senha(&pool, Senha::de(""), &TESTE).await.unwrap(), "sem registro");

        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        for senha in ["", "0000", "1234", "😀"] {
            assert!(verificar_senha(&pool, Senha::de(senha), &TESTE).await.unwrap(), "desativado: {senha:?}");
        }
    }

    #[tokio::test]
    async fn historico_registra_cada_mudanca_sem_guardar_salt_nem_hash() {
        let pool = pool_migrado().await;
        let mut segredos = Vec::new();

        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();
        segredos.extend(salt_e_hash(&pool).await);
        definir_seguranca(&pool, troca("1234", "5678"), &TESTE).await.unwrap();
        segredos.extend(salt_e_hash(&pool).await);
        definir_seguranca(&pool, troca("0000", "1111"), &TESTE).await.unwrap_err();
        segredos.extend(salt_e_hash(&pool).await);
        desativar_seguranca(&pool, Senha::de("5678"), &TESTE).await.unwrap();
        segredos.extend(salt_e_hash(&pool).await);
        definir_seguranca(&pool, nova("9999"), &TESTE).await.unwrap();
        segredos.extend(salt_e_hash(&pool).await);

        let log: Vec<(String, i64, i64, i64)> =
            sqlx::query_as("SELECT operacao, ativo, senha_trocada, minutos_auto_trava FROM seguranca_log ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            log,
            [
                ("insert".to_string(), 1, 1, 15),
                ("update".to_string(), 1, 1, 15),
                ("update".to_string(), 0, 0, 15),
                ("update".to_string(), 1, 1, 15),
            ]
        );

        let mut textos =
            colunas_como_texto(&sqlx::query("SELECT * FROM seguranca_log").fetch_all(&pool).await.unwrap());
        textos.extend(colunas_como_texto(
            &sqlx::query("SELECT * FROM vw_seguranca_versoes").fetch_all(&pool).await.unwrap(),
        ));
        assert!(textos.iter().any(|t| t == "insert"), "a leitura das colunas precisa ter achado o log: {textos:?}");
        for segredo in &segredos {
            assert!(!textos.iter().any(|t| t.contains(segredo.as_str())), "segredo {segredo} vazou para o histórico");
        }
    }

    /// Caracterização: hoje o registro corrompido tranca o usuário.
    #[tokio::test]
    async fn registro_com_hash_corrompido_recusa_toda_senha_sem_erro() {
        let pool = pool_migrado().await;
        let corrompido = "zz".repeat(32);
        sqlx::query(
            "INSERT INTO seguranca (id, ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava) \
             VALUES (1, 1, '000102030405060708090a0b0c0d0e0f', ?, 600000, 15)",
        )
        .bind(&corrompido)
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(verificar_senha(&pool, Senha::de("1234"), &TESTE).await, Ok(false));
        assert_eq!(desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await, Err(SENHA_ATUAL_INCORRETA.into()));
        assert_eq!(definir_seguranca(&pool, troca("1234", "5678"), &TESTE).await, Err(SENHA_ATUAL_INCORRETA.into()));

        let registro = gravado(&pool).await;
        assert!(registro.ativo);
        assert_eq!((registro.hash_hex, registro.iteracoes), (corrompido, 600_000));
    }

    /// `TENTATIVAS` é global e outros testes disputam a vez — só o limite inferior vale.
    #[tokio::test]
    async fn senhas_erradas_em_paralelo_esperam_uma_depois_da_outra() {
        const FREIO: Parametros = Parametros { iteracoes: 1_000, espera_senha_errada: Duration::from_millis(100) };
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &FREIO).await.unwrap();

        let inicio = std::time::Instant::now();
        let resultados = tokio::join!(
            verificar_senha(&pool, Senha::de("0000"), &FREIO),
            verificar_senha(&pool, Senha::de("1111"), &FREIO),
        );

        assert_eq!(resultados, (Ok(false), Ok(false)));
        assert!(inicio.elapsed() >= Duration::from_millis(200), "levou só {:?}", inicio.elapsed());
    }

    #[tokio::test]
    async fn payload_do_renderer_desserializa_a_senha_sem_campos_de_hash() {
        let dados: SegurancaDefinir =
            serde_json::from_str(r#"{"senhaNova":"1234","senhaAtual":"0000"}"#).expect("payload válido");

        assert_eq!(format!("{:?}", dados.senha_atual), "Some(Senha(***))");
        assert!(serde_json::from_str::<SegurancaDefinir>(r#"{"saltHex":"aa","hashHex":"bb"}"#).is_err());
    }

    #[test]
    fn contrato_seguranca_so_inteiros() {
        assert_contrato(
            &SegurancaLeitura {
                ativo: true,
                minutos_auto_trava: 15,
                limite_ativo: true,
                exportar_pede_pin: true,
                recuperacao_ativa: true,
                bloqueado_segundos: Some(30),
            },
            &["ativo", "minutosAutoTrava", "limiteAtivo", "exportarPedePin", "recuperacaoAtiva", "bloqueadoSegundos"],
        );
    }

    #[tokio::test]
    async fn seguranca_recusa_minutos_auto_trava_zero() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let err = sqlx::query("UPDATE seguranca SET minutos_auto_trava = 0 WHERE id = 1").execute(&pool).await;
        assert!(err.is_err(), "seguranca deve recusar minutos_auto_trava = 0");

        let err_max = sqlx::query("UPDATE seguranca SET minutos_auto_trava = 1441 WHERE id = 1").execute(&pool).await;
        assert!(err_max.is_err(), "seguranca deve recusar minutos_auto_trava > 1440");
    }

    #[tokio::test]
    async fn seguranca_log_recusa_update_e_delete() {
        let pool = pool_migrado().await;
        definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap();

        let err_upd = sqlx::query("UPDATE seguranca_log SET ativo = 0").execute(&pool).await;
        assert!(err_upd.is_err(), "seguranca_log deve recusar UPDATE");

        let err_del = sqlx::query("DELETE FROM seguranca_log").execute(&pool).await;
        assert!(err_del.is_err(), "seguranca_log deve recusar DELETE");
    }

    #[tokio::test]
    async fn vw_seguranca_versoes_nao_tem_coluna_com_hash_ou_salt() {
        let pool = pool_migrado().await;

        let colunas: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('vw_seguranca_versoes')")
            .fetch_all(&pool)
            .await
            .unwrap();

        for col in &colunas {
            let minusculo = col.to_lowercase();
            assert!(!minusculo.contains("hash"), "coluna {col} não deve conter hash");
            assert!(!minusculo.contains("salt"), "coluna {col} não deve conter salt");
        }
    }

    #[tokio::test]
    async fn banco_sem_a_tabela_seguranca_devolve_a_mensagem_generica() {
        let pool = pool_migrado().await;
        sqlx::query("DROP TABLE seguranca").execute(&pool).await.unwrap();

        let err_ler = ler_seguranca(&pool).await.unwrap_err();
        assert_eq!(err_ler, FALHA_INTERNA);
        assert!(!err_ler.contains("no such table"));

        let err_definir = definir_seguranca(&pool, nova("1234"), &TESTE).await.unwrap_err();
        assert_eq!(err_definir, FALHA_INTERNA);
        assert!(!err_definir.contains("no such table"));

        let err_recuperar =
            recuperacao::recuperar_pin(&pool, Senha::de("AAAAA-BBBBB-CCCCC-DDDDD"), Senha::de("1234"), &TESTE)
                .await
                .unwrap_err();
        assert_eq!(err_recuperar, FALHA_INTERNA);
        assert!(!err_recuperar.contains("no such table"));
    }
}
