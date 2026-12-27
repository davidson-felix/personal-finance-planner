//! A área de transferência do Windows, por chamada direta (`windows-sys`, já no projeto): sem plugin e sem
//! permissão nova. O dono da área é a janela principal, porque `EmptyClipboard` com dono nulo faz o
//! `SetClipboardData` seguinte falhar.

use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

use super::AreaDoSistema;

/// Sem janela principal (ou fora do Windows) não há dono para a área: recusa, nunca pânico.
pub(crate) struct SemJanela;

impl AreaDoSistema for SemJanela {
    fn gravar_privado(&self, _texto: &str) -> Result<(), String> {
        Err("A área de transferência não está disponível agora.".into())
    }
    fn ler_texto(&self) -> Result<Option<Zeroizing<String>>, String> {
        Err("A área de transferência não está disponível agora.".into())
    }
    fn esvaziar(&self) -> Result<(), String> {
        Err("A área de transferência não está disponível agora.".into())
    }
}

pub(crate) fn da_janela_principal(app: &AppHandle) -> Box<dyn AreaDoSistema> {
    let janela = app.get_webview_window("main");
    #[cfg(windows)]
    {
        if let Some(hwnd) = janela.and_then(|janela| janela.hwnd().ok()) {
            return Box::new(windows::Janela { hwnd: hwnd.0 as isize });
        }
    }
    #[cfg(not(windows))]
    drop(janela);
    Box::new(SemJanela)
}

/// UTF-16 terminado em zero, o que `CF_UNICODETEXT` espera. Zera o buffer ao sair de escopo.
pub(crate) fn utf16_com_nulo(texto: &str) -> Zeroizing<Vec<u16>> {
    Zeroizing::new(texto.encode_utf16().chain(std::iter::once(0)).collect())
}

#[cfg(windows)]
mod windows {
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{GlobalFree, HANDLE, HWND};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
        RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
    use zeroize::Zeroizing;

    use super::{utf16_com_nulo, AreaDoSistema};

    /// `CF_UNICODETEXT`.
    const FORMATO_TEXTO: u32 = 13;
    /// Outro programa pode estar com a área aberta por alguns milissegundos.
    const TENTATIVAS_DE_ABRIR: u32 = 10;
    const ESPERA_ENTRE_TENTATIVAS: Duration = Duration::from_millis(20);
    /// Formatos que a documentação do Windows manda marcar com DWORD 0 para o conteúdo não ir ao histórico
    /// (Win+V), à área de transferência na nuvem nem ao monitoramento.
    const FORMATOS_PRIVADOS: [&str; 3] =
        ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard", "ExcludeClipboardContentFromMonitorProcessing"];

    pub(super) struct Janela {
        pub(super) hwnd: isize,
    }

    /// Fecha a área de transferência ao sair de escopo, mesmo no meio de um erro.
    struct Aberta;

    impl Drop for Aberta {
        fn drop(&mut self) {
            // SAFETY: fecha a área de transferência aberta com sucesso anteriormente pelo OpenClipboard.
            unsafe { CloseClipboard() };
        }
    }

    impl Janela {
        fn abrir(&self) -> Result<Aberta, String> {
            for tentativa in 0..TENTATIVAS_DE_ABRIR {
                // SAFETY: self.hwnd é o identificador da janela do app e OpenClipboard associa a área a ela ou falha com 0.
                if unsafe { OpenClipboard(self.hwnd as HWND) } != 0 {
                    return Ok(Aberta);
                }
                if tentativa + 1 < TENTATIVAS_DE_ABRIR {
                    std::thread::sleep(ESPERA_ENTRE_TENTATIVAS);
                }
            }
            Err("A área de transferência está em uso por outro programa. Tente de novo.".into())
        }
    }

    /// Entrega uma memória global com os bytes ao Windows (que passa a ser o dono dela se der certo).
    fn colocar(formato: u32, bytes: &[u8]) -> Result<(), String> {
        // SAFETY: aloca e bloqueia memória global do Windows, copia bytes válidos e transfere a posse via SetClipboardData.
        unsafe {
            let memoria = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if memoria.is_null() {
                return Err("Sem memória para copiar.".into());
            }
            let destino = GlobalLock(memoria) as *mut u8;
            if destino.is_null() {
                GlobalFree(memoria);
                return Err("Não deu para copiar.".into());
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), destino, bytes.len());
            GlobalUnlock(memoria);
            if SetClipboardData(formato, memoria as HANDLE).is_null() {
                GlobalFree(memoria);
                return Err("Não deu para copiar.".into());
            }
        }
        Ok(())
    }

    impl AreaDoSistema for Janela {
        fn gravar_privado(&self, texto: &str) -> Result<(), String> {
            let _aberta = self.abrir()?;
            // SAFETY: a área de transferência está aberta por _aberta associada a esta janela.
            if unsafe { EmptyClipboard() } == 0 {
                return Err("Não deu para copiar.".into());
            }
            for nome in FORMATOS_PRIVADOS {
                let nome: Vec<u16> = nome.encode_utf16().chain(std::iter::once(0)).collect();
                // SAFETY: a fatia de u16 termina com nulo e é válida durante a chamada a RegisterClipboardFormatW.
                let formato = unsafe { RegisterClipboardFormatW(nome.as_ptr()) };
                if formato == 0 {
                    return Err("Não deu para copiar fora do histórico.".into());
                }
                colocar(formato, &0u32.to_le_bytes())?;
            }
            let utf16 = utf16_com_nulo(texto);
            // SAFETY: utf16 está vivo durante toda a chamada, com dados válidos e tamanho em bytes utf16.len() * 2.
            let bytes: &[u8] = unsafe { std::slice::from_raw_parts(utf16.as_ptr().cast(), utf16.len() * 2) };
            colocar(FORMATO_TEXTO, bytes)
        }

        fn ler_texto(&self) -> Result<Option<Zeroizing<String>>, String> {
            let _aberta = self.abrir()?;
            // SAFETY: consulta se o formato está disponível com a área de transferência aberta por _aberta.
            if unsafe { IsClipboardFormatAvailable(FORMATO_TEXTO) } == 0 {
                return Ok(None);
            }
            // SAFETY: GetClipboardData recupera handle válido da área aberta; ponteiro é verificado contra nulo e desbloqueado ao fim.
            unsafe {
                let memoria = GetClipboardData(FORMATO_TEXTO);
                if memoria.is_null() {
                    return Err("Não deu para ler a área de transferência.".into());
                }
                extrair_texto_de_memoria(memoria)
            }
        }

        fn esvaziar(&self) -> Result<(), String> {
            let _aberta = self.abrir()?;
            // SAFETY: a área de transferência já foi aberta por _aberta nesta thread e janela.
            if unsafe { EmptyClipboard() } == 0 {
                return Err("Não deu para limpar.".into());
            }
            Ok(())
        }
    }

    pub(super) unsafe fn extrair_texto_de_memoria(memoria: HANDLE) -> Result<Option<Zeroizing<String>>, String> {
        let ponteiro = GlobalLock(memoria) as *const u16;
        if ponteiro.is_null() {
            return Err("Não deu para ler a área de transferência.".into());
        }
        let max_unidades = GlobalSize(memoria) / std::mem::size_of::<u16>();
        let mut tamanho = 0usize;
        while tamanho < max_unidades && *ponteiro.add(tamanho) != 0 {
            tamanho += 1;
        }
        let unidades = std::slice::from_raw_parts(ponteiro, tamanho);
        let texto = Zeroizing::new(String::from_utf16_lossy(unidades));
        GlobalUnlock(memoria);
        Ok(Some(texto))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_termina_em_zero_e_guarda_acentos() {
        let unidades = utf16_com_nulo("Aç");
        assert_eq!(unidades.as_slice(), &[0x41, 0xE7, 0]);
    }

    #[test]
    fn sem_janela_recusa_copiar_e_nao_le_nada() {
        assert!(SemJanela.gravar_privado("segredo").is_err());
        assert!(SemJanela.ler_texto().is_err());
    }

    #[cfg(windows)]
    #[test]
    fn ler_texto_delimita_por_global_size_sem_terminador_nulo() {
        use windows_sys::Win32::Foundation::GlobalFree;
        use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

        // Aloca 4 bytes (2 unidades u16) sem terminador nulo: 'A', 'B' (0x0041, 0x0042)
        let chars: [u16; 2] = [0x0041, 0x0042];
        let bytes: &[u8] = unsafe { std::slice::from_raw_parts(chars.as_ptr().cast(), 4) };

        unsafe {
            let memoria = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            assert!(!memoria.is_null());
            let destino = GlobalLock(memoria) as *mut u8;
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), destino, bytes.len());
            GlobalUnlock(memoria);

            let res = windows::extrair_texto_de_memoria(memoria);
            GlobalFree(memoria);

            let texto = res.expect("leitura da memória").expect("texto presente");
            assert_eq!(texto.as_str(), "AB");
        }
    }
}
