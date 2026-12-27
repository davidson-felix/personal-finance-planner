//! Sistema e interface: iniciar com o Windows e as preferências de densidade
//! ("modo compacto") e foco ("só o essencial"), portadas do v1.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use tauri_plugin_autostart::ManagerExt;

use crate::caminhos::{gravar_config, ler_config};
use crate::db::Db;

/// Argumento que o próprio app pede ao Windows no autostart: sobe direto na
/// bandeja. Sem ele o app abria a janela no meio do login (evita abrir a janela durante o login,
/// `janela.js:43-50`).
pub const ARG_BANDEJA: &str = "--bandeja";

/// O processo foi iniciado pelo Windows no login (e não por um clique)?
pub fn iniciado_pelo_autostart() -> bool {
    std::env::args().any(|a| a == ARG_BANDEJA)
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PreferenciaInterface {
    Compacto,
    Essencial,
}

impl PreferenciaInterface {
    fn chave(self) -> &'static str {
        match self {
            Self::Compacto => "interface_compacto",
            Self::Essencial => "interface_essencial",
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreferenciasInterface {
    pub compacto: bool,
    pub essencial: bool,
}

/// Ambas desligadas por padrão: o app não muda de cara sem ser pedido.
async fn ligada(pool: &SqlitePool, preferencia: PreferenciaInterface) -> Result<bool, String> {
    Ok(ler_config(pool, preferencia.chave()).await?.is_some_and(|v| v == "true"))
}

async fn preferencias_lidas(pool: &SqlitePool) -> Result<PreferenciasInterface, String> {
    Ok(PreferenciasInterface {
        compacto: ligada(pool, PreferenciaInterface::Compacto).await?,
        essencial: ligada(pool, PreferenciaInterface::Essencial).await?,
    })
}

#[tauri::command]
pub async fn interface_preferencias_ler(db: State<'_, Db>) -> Result<PreferenciasInterface, String> {
    preferencias_lidas(&db.0).await
}

#[tauri::command]
pub async fn interface_preferencia_definir(
    db: State<'_, Db>,
    preferencia: PreferenciaInterface,
    ligado: bool,
) -> Result<(), String> {
    gravar_config(&db.0, preferencia.chave(), if ligado { "true" } else { "false" }).await
}

/// `ok: false` = o Windows recusou a entrada de inicialização (resultado de
/// negócio, não falha de IPC — mesmo contrato do atalho global).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutostartResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    pub ativo: bool,
}

/// O estado mora no Windows (chave `Run` do registro), não no banco: se o
/// usuário tirar o app da inicialização pelo Gerenciador de Tarefas, o
/// interruptor mostra a verdade.
#[tauri::command]
pub async fn autostart_ler(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| format!("não foi possível ler a inicialização do Windows: {e}"))
}

fn montar_resultado_autostart(
    ativo: bool,
    escrita: Result<(), String>,
    leitura: Result<bool, String>,
) -> AutostartResultado {
    match escrita {
        Ok(()) => AutostartResultado { ok: true, erro: None, ativo: leitura.unwrap_or(ativo) },
        Err(e) => {
            tracing::warn!("autostart ({ativo}) recusado: {e}");
            AutostartResultado {
                ok: false,
                erro: Some(format!("O Windows recusou: {e}")),
                ativo: leitura.unwrap_or(!ativo),
            }
        }
    }
}

#[tauri::command]
pub async fn autostart_definir(app: AppHandle, ativo: bool) -> Result<AutostartResultado, String> {
    let lancador = app.autolaunch();
    let escrita = if ativo { lancador.enable() } else { lancador.disable() }.map_err(|e| e.to_string());
    let leitura = lancador.is_enabled().map_err(|e| e.to_string());
    Ok(montar_resultado_autostart(ativo, escrita, leitura))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn preferencias_de_interface_nascem_desligadas() {
        let pool = pool_migrado().await;
        assert_eq!(
            preferencias_lidas(&pool).await.unwrap(),
            PreferenciasInterface { compacto: false, essencial: false }
        );
    }

    #[tokio::test]
    async fn preferencias_de_interface_devolvem_o_que_foi_gravado() {
        let pool = pool_migrado().await;
        gravar_config(&pool, PreferenciaInterface::Essencial.chave(), "true").await.unwrap();
        assert_eq!(
            preferencias_lidas(&pool).await.unwrap(),
            PreferenciasInterface { compacto: false, essencial: true }
        );
    }

    #[test]
    fn preferencia_desconhecida_e_recusada_na_fronteira_ipc() {
        assert_eq!(
            serde_json::from_str::<PreferenciaInterface>("\"compacto\"").unwrap(),
            PreferenciaInterface::Compacto
        );
        assert!(serde_json::from_str::<PreferenciaInterface>("\"ticker_visivel\"").is_err());
    }

    #[test]
    fn contratos_so_inteiros_e_chaves_travadas() {
        assert_contrato(&PreferenciasInterface { compacto: true, essencial: false }, &["compacto", "essencial"]);
        let recusado = AutostartResultado { ok: false, erro: Some("x".into()), ativo: false };
        assert_contrato(&recusado, &["ok", "erro", "ativo"]);
    }

    #[test]
    fn autostart_mantem_ativo_quando_escrita_ok_e_leitura_falha() {
        let res = montar_resultado_autostart(true, Ok(()), Err("erro leitura".into()));
        assert!(res.ok);
        assert_eq!(res.erro, None);
        assert!(res.ativo);

        let res_desligar = montar_resultado_autostart(false, Ok(()), Err("erro leitura".into()));
        assert!(res_desligar.ok);
        assert_eq!(res_desligar.erro, None);
        assert!(!res_desligar.ativo);

        let res_recusado = montar_resultado_autostart(true, Err("acesso negado".into()), Err("erro leitura".into()));
        assert!(!res_recusado.ok);
        assert_eq!(res_recusado.erro.as_deref(), Some("O Windows recusou: acesso negado"));
        assert!(!res_recusado.ativo);
    }
}
