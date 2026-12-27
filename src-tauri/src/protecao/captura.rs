//! Camada 5 (P6 item 3): a janela some de prints e gravações com `SetWindowDisplayAffinity`. Chamada direta
//! (-R4), porque o `set_content_protected` do Tauri descarta o resultado e a tela nunca saberia da recusa.
//! O efeito entra por `AfinidadeJanela` para os testes trocarem o Windows por um falso.

use std::sync::atomic::Ordering;

use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

use super::config::{self, Interruptor};
use super::erro::{Codigo, ProtecaoErro};
use super::status::ProtecaoState;

/// Valores de `WINDOW_DISPLAY_AFFINITY`; no Windows o `const` abaixo confere com os da `windows-sys`.
pub(crate) const WDA_NONE: u32 = 0x0;
pub(crate) const WDA_MONITOR: u32 = 0x1;

#[cfg(windows)]
const _: () = {
    assert!(WDA_NONE == windows_sys::Win32::UI::WindowsAndMessaging::WDA_NONE);
    assert!(WDA_MONITOR == windows_sys::Win32::UI::WindowsAndMessaging::WDA_MONITOR);
};

/// Falha do boot no histórico: só o código, como todo `detalhes` (R6 do).
const SQL_REGISTRAR_NAO_APLICADA: &str = "INSERT INTO protecao_log (camada, acao, detalhes) \
     VALUES ('capturaBloqueada', 'verificar', 'captura_nao_aplicada')";

/// Ligar mostra a janela preta em capturas (`WDA_MONITOR`); desligar devolve o normal.
pub(crate) fn afinidade_pedida(bloquear: bool) -> u32 {
    if bloquear {
        WDA_MONITOR
    } else {
        WDA_NONE
    }
}

/// Aplica a afinidade e confere com a leitura do sistema; qualquer recusa é `CAPTURA_DISPLAY_FALHOU`.
pub(crate) trait AfinidadeJanela: Send + Sync {
    fn definir(&self, afinidade: u32) -> Result<(), ProtecaoErro>;
}

/// Sem janela principal (ou fora do Windows) não há o que bloquear: recusa, nunca pânico.
pub(crate) struct SemJanela;

impl AfinidadeJanela for SemJanela {
    fn definir(&self, _afinidade: u32) -> Result<(), ProtecaoErro> {
        Err(Codigo::CapturaDisplayFalhou.into())
    }
}

/// A janela «main» de verdade. O `HWND` vira `isize` para o tipo ser `Send` dentro do comando async.
#[cfg(windows)]
pub(crate) struct JanelaWindows {
    hwnd: isize,
}

#[cfg(windows)]
impl AfinidadeJanela for JanelaWindows {
    fn definir(&self, afinidade: u32) -> Result<(), ProtecaoErro> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowDisplayAffinity, SetWindowDisplayAffinity};

        let hwnd = self.hwnd as windows_sys::Win32::Foundation::HWND;
        let mut lida: u32 = u32::MAX;
        // SAFETY: `hwnd` veio de `WebviewWindow::hwnd()` da janela que existe enquanto o app roda (fechar só
        // esconde); as duas funções só leem o handle, e `lida` é um `u32` vivo nesta pilha.
        let (aplicou, leu) =
            unsafe { (SetWindowDisplayAffinity(hwnd, afinidade), GetWindowDisplayAffinity(hwnd, &mut lida)) };
        if aplicou == 0 || leu == 0 || lida != afinidade {
            tracing::warn!("afinidade da janela não pegou (pedida {afinidade}, lida {lida})");
            return Err(Codigo::CapturaDisplayFalhou.into());
        }
        Ok(())
    }
}

/// O efeito da janela principal; sem ela (ou fora do Windows), `SemJanela`.
pub(crate) fn da_janela_principal(app: &AppHandle) -> Box<dyn AfinidadeJanela> {
    let janela = app.get_webview_window("main");
    #[cfg(windows)]
    {
        if let Some(hwnd) = janela.and_then(|janela| janela.hwnd().ok()) {
            return Box::new(JanelaWindows { hwnd: hwnd.0 as isize });
        }
    }
    #[cfg(not(windows))]
    drop(janela);
    Box::new(SemJanela)
}

fn aplicar(estado: &ProtecaoState, janela: &dyn AfinidadeJanela, bloquear: bool) -> Result<(), ProtecaoErro> {
    janela.definir(afinidade_pedida(bloquear))?;
    estado.captura_efetiva.store(bloquear, Ordering::Release);
    Ok(())
}

/// Liga ou desliga a camada: janela primeiro, flag depois, sob `MUDANCA_DE_CAMADA`. Quem chama já conferiu o PIN.
/// Se a gravação falha, a janela volta ao que era antes.
pub(crate) async fn definir(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    janela: &dyn AfinidadeJanela,
    ativar: bool,
) -> Result<(), ProtecaoErro> {
    config::definir_interruptor(
        pool,
        Interruptor::CapturaBloqueada,
        ativar,
        || async move { aplicar(estado, janela, ativar) },
        || async move {
            if aplicar(estado, janela, !ativar).is_err() {
                tracing::warn!("captura: não deu para devolver a janela ao estado anterior");
            }
        },
    )
    .await
}

/// Boot: com a camada ligada, aplica antes de a janela aparecer. Falha só avisa e registra; nunca derruba o boot.
/// O flag fica como o usuário deixou, e a tela mostra «Não aplicada».
pub(crate) async fn aplicar_no_boot(pool: &SqlitePool, estado: &ProtecaoState, janela: &dyn AfinidadeJanela) {
    let ligada = match config::ler_interruptores(pool).await {
        Ok(interruptores) => interruptores.ligado(Interruptor::CapturaBloqueada),
        Err(erro) => {
            tracing::warn!("captura: não deu para ler a camada no boot ({})", erro.codigo);
            return;
        }
    };
    if !ligada || aplicar(estado, janela, true).is_ok() {
        return;
    }
    tracing::warn!("captura: o Windows recusou o bloqueio no boot; a janela abre sem ele");
    if sqlx::query(SQL_REGISTRAR_NAO_APLICADA).execute(pool).await.is_err() {
        tracing::warn!(origem = "log", "captura: falha ao registrar captura_nao_aplicada");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::time::Duration;

    use chrono::{DateTime, TimeZone, Utc};

    use super::*;
    use crate::protecao::alternar_camada;
    use crate::protecao::apoio_de_teste::{parametros, pool_migrado, UM_POR_VEZ};
    use crate::protecao::config::{ler_interruptores, Interruptor};
    use crate::protecao::contrato::{AlternarCamadaRequisicao, CamadaProtecaoId, ProtecaoStatusDto};
    use crate::protecao::status::montar_status;
    use crate::seguranca::{definir_seguranca, SegurancaDefinir, Senha};

    /// Janela falsa: guarda cada afinidade pedida e pode recusar.
    #[derive(Default)]
    struct JanelaFalsa {
        chamadas: Mutex<Vec<u32>>,
        recusar: bool,
    }

    impl JanelaFalsa {
        fn recusando() -> Self {
            Self { recusar: true, ..Self::default() }
        }

        fn chamadas(&self) -> Vec<u32> {
            self.chamadas.lock().map(|c| c.clone()).unwrap_or_default()
        }
    }

    impl AfinidadeJanela for JanelaFalsa {
        fn definir(&self, afinidade: u32) -> Result<(), ProtecaoErro> {
            if let Ok(mut chamadas) = self.chamadas.lock() {
                chamadas.push(afinidade);
            }
            if self.recusar {
                return Err(Codigo::CapturaDisplayFalhou.into());
            }
            Ok(())
        }
    }

    fn agora() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 10, 15, 12, 0, 0).single().unwrap_or_default()
    }

    async fn com_pin(pin: &str) -> SqlitePool {
        let pool = pool_migrado(5).await;
        let dados = SegurancaDefinir { senha_nova: Senha::de(pin), senha_atual: None };
        definir_seguranca(&pool, dados, &parametros(Duration::ZERO)).await.expect("PIN de teste deve gravar");
        pool
    }

    async fn alternar(
        pool: &SqlitePool,
        estado: &ProtecaoState,
        janela: &dyn AfinidadeJanela,
        ativar: bool,
        pin: Option<&str>,
    ) -> Result<ProtecaoStatusDto, &'static str> {
        let requisicao =
            AlternarCamadaRequisicao { camada: CamadaProtecaoId::CapturaBloqueada, ativar, pin: pin.map(Senha::de) };
        alternar_camada(pool, estado, janela, requisicao, &parametros(Duration::ZERO), agora())
            .await
            .map_err(|erro| erro.codigo)
    }

    async fn flag(pool: &SqlitePool) -> bool {
        ler_interruptores(pool).await.unwrap().ligado(Interruptor::CapturaBloqueada)
    }

    async fn ligar_flag_direto(pool: &SqlitePool) {
        sqlx::query("UPDATE protecao_config SET captura_bloqueada_ativo = 1 WHERE id = 1").execute(pool).await.unwrap();
    }

    async fn registros_de_boot(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM protecao_log WHERE camada = 'capturaBloqueada' AND acao = 'verificar' \
             AND detalhes = 'captura_nao_aplicada'",
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[test]
    fn ligar_pede_monitor_e_desligar_pede_none() {
        assert_eq!(afinidade_pedida(true), WDA_MONITOR);
        assert_eq!(afinidade_pedida(false), WDA_NONE);
    }

    #[tokio::test]
    async fn ativar_captura_aplica_monitor_e_desativar_aplica_none() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = com_pin("1234").await;
        let estado = ProtecaoState::default();
        let janela = JanelaFalsa::default();

        let ligada = alternar(&pool, &estado, &janela, true, None).await.unwrap();
        assert!(ligada.captura_bloqueada.ativo && !ligada.captura_bloqueada.nao_aplicada);
        assert!(flag(&pool).await);

        let desligada = alternar(&pool, &estado, &janela, false, Some("1234")).await.unwrap();
        assert!(!desligada.captura_bloqueada.ativo);
        assert!(!flag(&pool).await);
        assert_eq!(janela.chamadas(), vec![WDA_MONITOR, WDA_NONE]);
    }

    #[tokio::test]
    async fn falha_da_api_devolve_captura_display_falhou_e_nao_grava() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = com_pin("1234").await;
        let estado = ProtecaoState::default();

        let erro = alternar(&pool, &estado, &JanelaFalsa::recusando(), true, None).await.unwrap_err();

        assert_eq!(erro, "CAPTURA_DISPLAY_FALHOU");
        assert!(!flag(&pool).await, "o flag só vai ao banco depois do sucesso");
        assert!(!estado.captura_efetiva.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn janela_inexistente_devolve_erro_tratado() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = com_pin("1234").await;

        let erro = alternar(&pool, &ProtecaoState::default(), &SemJanela, true, None).await.unwrap_err();

        assert_eq!(erro, "CAPTURA_DISPLAY_FALHOU");
        assert!(!flag(&pool).await);
    }

    #[tokio::test]
    async fn desligar_sem_pin_recusa_antes_de_tocar_na_janela() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = com_pin("1234").await;
        let estado = ProtecaoState::default();
        let janela = JanelaFalsa::default();
        alternar(&pool, &estado, &janela, true, None).await.unwrap();

        let erro = alternar(&pool, &estado, &janela, false, None).await.unwrap_err();

        assert_eq!(erro, "PIN_OBRIGATORIO");
        assert_eq!(janela.chamadas(), vec![WDA_MONITOR], "a janela continua bloqueada");
        assert!(flag(&pool).await);
    }

    #[tokio::test]
    async fn gravacao_que_falha_devolve_a_janela_ao_estado_anterior() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = com_pin("1234").await;
        let estado = ProtecaoState::default();
        let janela = JanelaFalsa::default();
        pool.close().await;

        let erro = alternar(&pool, &estado, &janela, true, None).await;

        assert!(erro.is_err());
        assert_eq!(janela.chamadas(), vec![WDA_MONITOR, WDA_NONE]);
        assert!(!estado.captura_efetiva.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn status_nao_diz_ligada_se_a_afinidade_nao_pegou() {
        let pool = pool_migrado(2).await;
        ligar_flag_direto(&pool).await;

        let status = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();

        assert!(!status.captura_bloqueada.ativo);
        assert!(status.captura_bloqueada.nao_aplicada);
        assert_eq!(status.camadas_ligadas, 1, "só `pastas_seguras` conta; a captura não pegou");
    }

    #[tokio::test]
    async fn boot_com_flag_ligado_aplica_antes_de_mostrar_a_janela() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(2).await;
        ligar_flag_direto(&pool).await;
        let estado = ProtecaoState::default();
        let janela = JanelaFalsa::default();

        aplicar_no_boot(&pool, &estado, &janela).await;

        assert_eq!(janela.chamadas(), vec![WDA_MONITOR]);
        let status = montar_status(&pool, &estado, agora()).await.unwrap();
        assert!(status.captura_bloqueada.ativo && !status.captura_bloqueada.nao_aplicada);
    }

    #[tokio::test]
    async fn boot_com_flag_desligado_nao_toca_na_janela() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(2).await;
        let janela = JanelaFalsa::default();

        aplicar_no_boot(&pool, &ProtecaoState::default(), &janela).await;

        assert!(janela.chamadas().is_empty());
        assert_eq!(registros_de_boot(&pool).await, 0);
    }

    #[tokio::test]
    async fn boot_com_falha_so_avisa_e_registra_captura_nao_aplicada() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(2).await;
        ligar_flag_direto(&pool).await;
        let estado = ProtecaoState::default();

        aplicar_no_boot(&pool, &estado, &JanelaFalsa::recusando()).await;

        assert_eq!(registros_de_boot(&pool).await, 1);
        assert!(flag(&pool).await, "a escolha do usuário fica; a tela mostra «Não aplicada»");
        let status = montar_status(&pool, &estado, agora()).await.unwrap();
        assert!(status.captura_bloqueada.nao_aplicada);
    }

    #[derive(Clone, Default)]
    struct CapturaLog(std::sync::Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for CapturaLog {
        fn write(&mut self, dados: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(dados);
            Ok(dados.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn boot_com_falha_no_log_nao_escreve_texto_cru_do_sqlx_no_tracing() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(2).await;
        ligar_flag_direto(&pool).await;
        sqlx::query("DROP TABLE protecao_log").execute(&pool).await.unwrap();

        let captura = CapturaLog::default();
        let escritor = captura.clone();
        let assinante = tracing_subscriber::fmt()
            .with_writer(move || escritor.clone())
            .with_ansi(false)
            .with_max_level(tracing::Level::TRACE)
            .finish();
        let guard = tracing::subscriber::set_default(assinante);

        aplicar_no_boot(&pool, &ProtecaoState::default(), &JanelaFalsa::recusando()).await;
        drop(guard);

        let bytes = captura.0.lock().unwrap().clone();
        let log = String::from_utf8_lossy(&bytes);
        assert!(log.contains("captura: falha ao registrar captura_nao_aplicada"), "log esperado: {log}");
        assert!(!log.contains("no such table"), "vazou erro cru do sqlx: {log}");
        assert!(!log.contains("protecao_log"), "vazou nome de tabela do sqlx: {log}");
    }
}
