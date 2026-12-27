//! Memória privada (commit charge) do app e da sua árvore de processos.
//!
//! Private bytes, não working set: o working set cai quando o Windows apara a
//! RAM de uma janela minimizada e sobe de novo ao restaurar — oscila sem que
//! nada tenha vazado. Private bytes só cresce quando alguém de fato retém
//! memória, que é o sinal que interessa entre rotas.
//!
//! A WebView2 roda fora do processo do app: `msedgewebview2.exe` (browser,
//! renderer, GPU, utilitários) descende do `tauri-app.exe`, assim como os
//! workers do extrator. Por isso a leitura percorre a árvore a partir do PID
//! do app e soma por tipo.

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MemoriaProcessos {
    pub rust_bytes: u64,
    pub webview_bytes: u64,
    pub webview_processos: u32,
    pub extrator_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Processo {
    pub pid: u32,
    pub pai: u32,
    pub nome: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tipo {
    WebView,
    Extrator,
    Outro,
}

fn tipo(nome: &str) -> Tipo {
    let nome = nome.to_ascii_lowercase();
    if nome == "msedgewebview2.exe" {
        Tipo::WebView
    } else if nome.starts_with("extrator_valores") {
        Tipo::Extrator
    } else {
        Tipo::Outro
    }
}

/// Todos os descendentes de `raiz` (filhos, netos…), em largura. O conjunto
/// de visitados protege contra ciclo — o snapshot do Windows pode trazer um
/// PID de pai já reciclado apontando de volta para a árvore.
pub fn descendentes(raiz: u32, processos: &[Processo]) -> Vec<&Processo> {
    let mut visitados = std::collections::HashSet::from([raiz]);
    let mut fila = std::collections::VecDeque::from([raiz]);
    let mut achados = Vec::new();
    while let Some(pai) = fila.pop_front() {
        for filho in processos.iter().filter(|p| p.pai == pai && p.pid != p.pai) {
            if visitados.insert(filho.pid) {
                fila.push_back(filho.pid);
                achados.push(filho);
            }
        }
    }
    achados
}

/// Lista os processos ativos no sistema. Custa um snapshot (~1–3 ms) —
/// chame fora da thread principal. Falha de leitura devolve lista vazia.
pub(crate) fn listar_processos() -> Vec<Processo> {
    sistema::listar_processos()
}

/// Lê a memória do app e dos filhos. Custa um snapshot de processos (~1–3 ms)
/// — chame fora da thread principal. Falha de leitura vira 0, nunca erro: a
/// telemetria não pode derrubar nada.
pub fn medir() -> MemoriaProcessos {
    let processos = sistema::listar_processos();
    let mut memoria =
        MemoriaProcessos { rust_bytes: sistema::memoria_privada(None).unwrap_or(0), ..MemoriaProcessos::default() };
    for processo in descendentes(sistema::pid_atual(), &processos) {
        let tipo = tipo(&processo.nome);
        if tipo == Tipo::Outro {
            continue;
        }
        let bytes = sistema::memoria_privada(Some(processo.pid)).unwrap_or(0);
        match tipo {
            Tipo::WebView => {
                memoria.webview_bytes += bytes;
                memoria.webview_processos += 1;
            }
            Tipo::Extrator => memoria.extrator_bytes += bytes,
            Tipo::Outro => {}
        }
    }
    memoria
}

#[cfg(windows)]
mod sistema {
    use super::Processo;
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    pub fn pid_atual() -> u32 {
        // SAFETY: sem argumentos nem efeito colateral.
        unsafe { GetCurrentProcessId() }
    }

    /// `None` = o próprio processo; `Some(pid)` = outro processo.
    pub fn memoria_privada(pid: Option<u32>) -> Option<u64> {
        // SAFETY: o handle aberto aqui é fechado antes de sair; a struct de
        // contadores é zerada, tem `cb` preenchido e vive até o fim da chamada.
        unsafe {
            let (handle, deve_fechar) = match pid {
                None => (GetCurrentProcess(), false),
                Some(pid) => {
                    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                    if handle.is_null() {
                        return None;
                    }
                    (handle, true)
                }
            };
            let mut contadores: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
            contadores.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let ok = GetProcessMemoryInfo(
                handle,
                (&mut contadores as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>(),
                contadores.cb,
            );
            if deve_fechar {
                CloseHandle(handle);
            }
            (ok != 0).then_some(contadores.PrivateUsage as u64)
        }
    }

    pub fn listar_processos() -> Vec<Processo> {
        // SAFETY: snapshot fechado antes de sair; `dwSize` preenchido como a
        // API exige; `szExeFile` é lido só até o primeiro NUL.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Vec::new();
            }
            let mut entrada: PROCESSENTRY32W = std::mem::zeroed();
            entrada.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut processos = Vec::new();
            let mut ok = Process32FirstW(snapshot, &mut entrada);
            while ok != 0 {
                let nome = &entrada.szExeFile;
                let fim = nome.iter().position(|&c| c == 0).unwrap_or(nome.len());
                processos.push(Processo {
                    pid: entrada.th32ProcessID,
                    pai: entrada.th32ParentProcessID,
                    nome: String::from_utf16_lossy(&nome[..fim]),
                });
                ok = Process32NextW(snapshot, &mut entrada);
            }
            CloseHandle(snapshot);
            processos
        }
    }
}

#[cfg(not(windows))]
mod sistema {
    use super::Processo;

    pub fn pid_atual() -> u32 {
        std::process::id()
    }

    pub fn memoria_privada(_pid: Option<u32>) -> Option<u64> {
        None
    }

    pub fn listar_processos() -> Vec<Processo> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn processo(pid: u32, pai: u32, nome: &str) -> Processo {
        Processo { pid, pai, nome: nome.to_owned() }
    }

    #[test]
    fn descendentes_inclui_netos_e_ignora_processos_de_fora_da_arvore() {
        let processos = [
            processo(10, 1, "tauri-app.exe"),
            processo(20, 10, "msedgewebview2.exe"),
            processo(21, 20, "msedgewebview2.exe"),
            processo(30, 10, "extrator_valores-x86_64-pc-windows-msvc.exe"),
            processo(99, 1, "msedgewebview2.exe"), // outra app com WebView2
        ];

        let pids: Vec<u32> = descendentes(10, &processos).iter().map(|p| p.pid).collect();

        assert_eq!(pids, [20, 30, 21]);
    }

    #[test]
    fn descendentes_nao_entra_em_laco_com_pid_de_pai_reciclado() {
        let processos = [processo(10, 30, "tauri-app.exe"), processo(20, 10, "a.exe"), processo(30, 20, "b.exe")];

        let pids: Vec<u32> = descendentes(10, &processos).iter().map(|p| p.pid).collect();

        assert_eq!(pids, [20, 30]);
    }

    #[test]
    fn tipo_reconhece_webview_e_extrator_sem_diferenciar_maiusculas() {
        assert_eq!(tipo("MSEdgeWebView2.exe"), Tipo::WebView);
        assert_eq!(tipo("extrator_valores-x86_64-pc-windows-msvc.exe"), Tipo::Extrator);
        assert_eq!(tipo("conhost.exe"), Tipo::Outro);
    }

    #[cfg(windows)]
    #[test]
    fn medir_le_a_memoria_privada_do_proprio_processo() {
        let memoria = medir();

        assert!(memoria.rust_bytes > 0, "private bytes do processo de teste deveria ser > 0");
    }
}
