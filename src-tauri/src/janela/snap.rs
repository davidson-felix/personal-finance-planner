//! Layouts de encaixe do Windows 11 (hover no Maximizar) numa janela sem moldura.
//!
//! O WebView2 cobre a área cliente inteira e responde ao mouse antes da janela
//! principal, então `WM_NCHITTEST` nunca vê o botão HTML de maximizar. Uma janela
//! filha nativa e transparente, posta por cima do botão, responde `HTMAXBUTTON`
//! e o Windows abre o flyout de layouts. Clique e hover voltam ao front por evento.

use std::sync::atomic::{AtomicBool, AtomicIsize};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};

/// Nome do evento que o front escuta (`src/lib/janelaSnap.ts` tem o mesmo texto; um teste trava os dois).
pub const EVENTO_FRONT: &str = "janela:snap";

/// Retângulo em pixels físicos, relativo ao canto da área cliente da janela.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Retangulo {
    pub x: i32,
    pub y: i32,
    pub largura: i32,
    pub altura: i32,
}

/// Teto em pixels físicos: um botão de 46 dip a 300 % de DPI e 200 % de zoom
/// dá ~276 px. Acima disso o front mandou medida errada, e uma janela filha
/// grande engoliria os cliques do app.
const LARGURA_MAX: i32 = 480;
const ALTURA_MAX: i32 = 240;

pub fn validar(r: Retangulo) -> Result<Retangulo, String> {
    if r.x < 0 || r.y < 0 {
        return Err(format!("posição fora da janela: {},{}", r.x, r.y));
    }
    if r.largura <= 0 || r.altura <= 0 {
        return Err(format!("tamanho vazio: {}x{}", r.largura, r.altura));
    }
    if r.largura > LARGURA_MAX || r.altura > ALTURA_MAX {
        return Err(format!("tamanho grande demais para um botão: {}x{}", r.largura, r.altura));
    }
    Ok(r)
}

/// O que a janela filha avisa ao front.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Evento {
    Entrou,
    Saiu,
    Pressionou,
    Clicou,
}

impl Evento {
    pub fn nome(self) -> &'static str {
        match self {
            Evento::Entrou => "enter",
            Evento::Saiu => "leave",
            Evento::Pressionou => "down",
            Evento::Clicou => "click",
        }
    }
}

type Emissor = Box<dyn Fn(Evento) + Send + Sync>;

static EMISSOR: OnceLock<Emissor> = OnceLock::new();
static SOBRE_O_BOTAO: AtomicBool = AtomicBool::new(false);
static SOBREPOSICAO: AtomicIsize = AtomicIsize::new(0);

/// Define quem entrega os eventos ao front. Só a primeira chamada vale.
pub fn definir_emissor(emissor: impl Fn(Evento) + Send + Sync + 'static) {
    let _ = EMISSOR.set(Box::new(emissor));
}

fn emitir(evento: Evento) {
    if let Some(emissor) = EMISSOR.get() {
        emissor(evento);
    }
}

/// Cria (uma vez) e reposiciona a janela filha. Chamar só na thread da janela pai.
#[cfg(windows)]
pub fn posicionar(pai: isize, r: Retangulo) -> Result<(), String> {
    nativo::posicionar(pai, r)
}

#[cfg(not(windows))]
pub fn posicionar(_pai: isize, _r: Retangulo) -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
mod nativo {
    use super::{emitir, Evento, Retangulo, SOBREPOSICAO, SOBRE_O_BOTAO};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::Ordering;
    use std::sync::Once;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, RegisterClassExW, SetWindowPos, HTMAXBUTTON, HWND_TOP, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WNDCLASSEXW,
        WS_CHILD, WS_CLIPSIBLINGS, WS_VISIBLE,
    };

    static REGISTRO: Once = Once::new();

    /// "PlanejadorSnapMaximizar" em UTF-16, terminado em zero.
    fn nome_da_classe() -> Vec<u16> {
        "PlanejadorSnapMaximizar\0".encode_utf16().collect()
    }

    unsafe extern "system" fn procedimento(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        match msg {
            WM_NCHITTEST => HTMAXBUTTON as LRESULT,
            WM_NCMOUSEMOVE => {
                if !SOBRE_O_BOTAO.swap(true, Ordering::Relaxed) {
                    let mut pedido = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE | TME_NONCLIENT,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut pedido);
                    emitir(Evento::Entrou);
                }
                0
            }
            WM_NCMOUSELEAVE => {
                SOBRE_O_BOTAO.store(false, Ordering::Relaxed);
                emitir(Evento::Saiu);
                0
            }
            WM_NCLBUTTONDOWN => {
                emitir(Evento::Pressionou);
                0
            }
            WM_NCLBUTTONUP => {
                emitir(Evento::Clicou);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn posicionar(pai: isize, r: Retangulo) -> Result<(), String> {
        let pai = pai as HWND;
        let existente = SOBREPOSICAO.load(Ordering::Relaxed) as HWND;
        let janela = if existente.is_null() { criar(pai, r)? } else { existente };
        // HWND_TOP: o WebView2 é irmão e foi criado antes; a filha tem de ficar por cima.
        let ok =
            unsafe { SetWindowPos(janela, HWND_TOP, r.x, r.y, r.largura, r.altura, SWP_NOACTIVATE | SWP_SHOWWINDOW) };
        if ok == 0 {
            return Err("SetWindowPos falhou ao posicionar a sobreposição do Maximizar".into());
        }
        Ok(())
    }

    fn criar(pai: HWND, r: Retangulo) -> Result<HWND, String> {
        let nome = nome_da_classe();
        let instancia = unsafe { GetModuleHandleW(null()) };
        REGISTRO.call_once(|| {
            let classe = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: 0,
                lpfnWndProc: Some(procedimento),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: instancia,
                hIcon: null_mut(),
                hCursor: null_mut(),
                hbrBackground: null_mut(),
                lpszMenuName: null(),
                lpszClassName: nome.as_ptr(),
                hIconSm: null_mut(),
            };
            unsafe { RegisterClassExW(&classe) };
        });
        let janela = unsafe {
            CreateWindowExW(
                0,
                nome.as_ptr(),
                null(),
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                r.x,
                r.y,
                r.largura,
                r.altura,
                pai,
                null_mut(),
                instancia,
                null(),
            )
        };
        if janela.is_null() {
            return Err("CreateWindowExW falhou ao criar a sobreposição do Maximizar".into());
        }
        SOBREPOSICAO.store(janela as isize, Ordering::Relaxed);
        Ok(janela)
    }
}

/// Liga os eventos da janela filha ao front. Chamar uma vez no `setup`.
pub fn ligar(app: &AppHandle) {
    let app = app.clone();
    definir_emissor(move |evento| {
        let _ = app.emit(EVENTO_FRONT, evento.nome());
    });
}

/// O front mede o botão Maximizar (`getBoundingClientRect() × devicePixelRatio`) e manda aqui;
/// a janela filha nativa passa a cobrir exatamente esse retângulo.
#[tauri::command]
pub fn janela_snap_posicionar(app: AppHandle, x: i32, y: i32, largura: i32, altura: i32) -> Result<(), String> {
    let r = validar(Retangulo { x, y, largura, altura })?;
    let janela = app.get_webview_window("main").ok_or("janela principal ausente")?;
    #[cfg(windows)]
    let pai = janela.hwnd().map_err(|e| e.to_string())?.0 as isize;
    #[cfg(not(windows))]
    let pai = 0isize;
    janela
        .run_on_main_thread(move || {
            if let Err(e) = posicionar(pai, r) {
                tracing::warn!("snap layouts: {e}");
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn botao() -> Retangulo {
        Retangulo { x: 1500, y: 0, largura: 69, altura: 48 }
    }

    #[test]
    fn aceita_o_botao_normal() {
        assert_eq!(validar(botao()), Ok(botao()));
    }

    #[test]
    fn recusa_tamanho_vazio_ou_negativo() {
        assert!(validar(Retangulo { largura: 0, ..botao() }).is_err());
        assert!(validar(Retangulo { altura: -1, ..botao() }).is_err());
    }

    #[test]
    fn recusa_posicao_fora_da_janela() {
        assert!(validar(Retangulo { x: -1, ..botao() }).is_err());
        assert!(validar(Retangulo { y: -5, ..botao() }).is_err());
    }

    #[test]
    fn recusa_retangulo_que_engoliria_o_app() {
        assert!(validar(Retangulo { largura: 1600, altura: 900, ..botao() }).is_err());
        assert!(validar(Retangulo { largura: 481, ..botao() }).is_err());
        assert!(validar(Retangulo { altura: 241, ..botao() }).is_err());
    }

    #[test]
    fn aceita_o_maior_botao_plausivel() {
        assert!(validar(Retangulo { largura: 480, altura: 240, ..botao() }).is_ok());
    }

    #[test]
    fn nomes_dos_eventos_sao_o_contrato_com_o_front() {
        assert_eq!(Evento::Entrou.nome(), "enter");
        assert_eq!(Evento::Saiu.nome(), "leave");
        assert_eq!(Evento::Pressionou.nome(), "down");
        assert_eq!(Evento::Clicou.nome(), "click");
        assert_eq!(EVENTO_FRONT, "janela:snap");
    }
}
