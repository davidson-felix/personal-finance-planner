//! Guarda Win32 de instância única executada antes de `apm::iniciar()` e do plugin
//! `single-instance`, fechando a janela de corrida de duplo clique rápido no atalho.

#[cfg(windows)]
mod nativo {
    use std::ptr::null;
    use std::sync::Mutex;
    use std::thread;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows_sys::Win32::System::Threading::CreateMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW;

    pub const NOME_MUTEX_PADRAO: &str = "Local\\dev.davidsonfelix.financeplanner.instancia-unica";
    /// Classe e título exatos criados por `tauri-plugin-single-instance` no Windows.
    const CLASSE_SINGLE_INSTANCE: &str = "dev.davidsonfelix.financeplanner-sic";
    const TITULO_SINGLE_INSTANCE: &str = "dev.davidsonfelix.financeplanner-siw";
    const ESPERA_JANELA_MS: u64 = 2_000;
    const PASSO_POLL_MS: u64 = 50;

    static GUARDA_GLOBAL: Mutex<Option<GuardaInstancia>> = Mutex::new(None);

    #[derive(Debug)]
    pub struct GuardaInstancia(HANDLE);

    // SAFETY: um handle de mutex Win32 só precisa permanecer aberto até ser fechado
    // uma única vez em `Drop` (ou explicitamente via `liberar()` antes de `app.restart()`).
    unsafe impl Send for GuardaInstancia {}

    impl Drop for GuardaInstancia {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    #[derive(Debug)]
    pub enum AquisicaoInstancia {
        Unica(GuardaInstancia),
        RepassarParaExistente,
        EncerrarSilencioso,
    }

    fn para_utf16_z(texto: &str) -> Vec<u16> {
        texto.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn janela_single_instance_existe() -> bool {
        let classe = para_utf16_z(CLASSE_SINGLE_INSTANCE);
        let por_classe = unsafe { FindWindowW(classe.as_ptr(), null()) };
        if !por_classe.is_null() {
            return true;
        }
        let titulo = para_utf16_z(TITULO_SINGLE_INSTANCE);
        let por_titulo = unsafe { FindWindowW(null(), titulo.as_ptr()) };
        !por_titulo.is_null()
    }

    pub fn adquirir_com_nome(nome_mutex: &str, espera_janela_ms: u64) -> AquisicaoInstancia {
        let wide = para_utf16_z(nome_mutex);
        let handle = unsafe { CreateMutexW(null(), 0, wide.as_ptr()) };
        if handle.is_null() {
            // Falha ao criar o mutex nunca pode impedir o app de abrir — cai no plugin padrão.
            return AquisicaoInstancia::RepassarParaExistente;
        }
        let erro = unsafe { GetLastError() };
        if erro != ERROR_ALREADY_EXISTS {
            return AquisicaoInstancia::Unica(GuardaInstancia(handle));
        }

        // Já existe outra instância: fecha o handle duplicado imediatamente.
        unsafe {
            CloseHandle(handle);
        }

        if espera_janela_ms == 0 {
            return if janela_single_instance_existe() {
                AquisicaoInstancia::RepassarParaExistente
            } else {
                AquisicaoInstancia::EncerrarSilencioso
            };
        }

        let prazo = Instant::now() + Duration::from_millis(espera_janela_ms);
        loop {
            if janela_single_instance_existe() {
                return AquisicaoInstancia::RepassarParaExistente;
            }
            if Instant::now() >= prazo {
                return AquisicaoInstancia::EncerrarSilencioso;
            }
            thread::sleep(Duration::from_millis(PASSO_POLL_MS));
        }
    }

    pub fn adquirir_e_reter() -> bool {
        match adquirir_com_nome(NOME_MUTEX_PADRAO, ESPERA_JANELA_MS) {
            AquisicaoInstancia::Unica(guarda) => {
                if let Ok(mut slot) = GUARDA_GLOBAL.lock() {
                    *slot = Some(guarda);
                }
                true
            }
            AquisicaoInstancia::RepassarParaExistente => true,
            AquisicaoInstancia::EncerrarSilencioso => false,
        }
    }

    /// Libera o handle global do mutex antes de `app.restart()` e no `RunEvent::Exit`,
    /// porque `app.restart()` chama `spawn()` + `std::process::exit(0)` sem rodar `Drop`.
    pub fn liberar() {
        if let Ok(mut slot) = GUARDA_GLOBAL.lock() {
            slot.take();
        }
    }
}

#[cfg(not(windows))]
mod nativo {
    pub fn adquirir_e_reter() -> bool {
        true
    }

    pub fn liberar() {}
}

pub use nativo::{adquirir_e_reter, liberar};

#[cfg(all(test, windows))]
mod tests {
    use super::nativo::{adquirir_com_nome, AquisicaoInstancia};

    #[test]
    fn segunda_aquisicao_bloqueia_e_apos_drop_volta_a_ser_unica() {
        let nome = format!("Local\\planejador-teste-instancia-{}", uuid::Uuid::new_v4());

        let primeira = adquirir_com_nome(&nome, 0);
        let guarda = match primeira {
            AquisicaoInstancia::Unica(g) => g,
            outro => panic!("1ª aquisição devia ser Unica, veio {outro:?}"),
        };

        let segunda = adquirir_com_nome(&nome, 0);
        assert!(
            !matches!(segunda, AquisicaoInstancia::Unica(_)),
            "2ª aquisição com o mutex vivo não pode ser Unica: {segunda:?}"
        );

        drop(guarda);

        let terceira = adquirir_com_nome(&nome, 0);
        assert!(
            matches!(terceira, AquisicaoInstancia::Unica(_)),
            "3ª aquisição após drop devia voltar a ser Unica: {terceira:?}"
        );
    }
}
