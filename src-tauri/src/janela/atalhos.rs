//! Mantém o ícone dos atalhos do Windows (Área de Trabalho, Menu Iniciar e
//! barra de tarefas) igual ao tema escolhido. A janela e a bandeja já trocam
//! em tempo real por `aplicar_tema`; o `.lnk` guarda o ícone por conta própria.
//!
//! Cada tema tem um `.ico` com nome próprio, gravado ao lado do executável:
//! nome novo invalida o cache de ícones do Explorer sem reiniciá-lo.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use tokio::process::Command;

use super::{ico_do_tema, TemaIcone};

const SCRIPT: &str = include_str!("../../scripts/atualizar_atalhos.ps1");

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Pasta onde o `.ico` do tema fica: a do próprio executável.
fn pasta_dos_icones(exe: &Path) -> PathBuf {
    exe.parent().map(Path::to_path_buf).unwrap_or_default()
}

/// Grava o `.ico` só se mudou, para não mexer em arquivo que o Explorer lê.
async fn gravar_ico(destino: &Path, bytes: &[u8]) -> Result<(), String> {
    if tokio::fs::read(destino).await.is_ok_and(|atual| atual == bytes) {
        return Ok(());
    }
    tokio::fs::write(destino, bytes).await.map_err(|e| format!("não consegui gravar {}: {e}", destino.display()))
}

/// Roda o script PowerShell embutido a partir de um arquivo temporário (via
/// stdin o PowerShell para no primeiro bloco de várias linhas). Caminhos vão
/// por variável de ambiente: nada do que vem do disco entra no texto do script.
/// `pastas` (separadas por `|`) substitui a lista padrão — usado nos testes.
async fn executar_script(exe: &Path, ico: &Path, pastas: Option<&str>) -> Result<String, String> {
    // BOM: o PowerShell 5.1 só lê UTF-8 com acentos se o arquivo o tiver.
    static SEQUENCIA: AtomicU64 = AtomicU64::new(0);
    let arquivo = std::env::temp_dir().join(format!(
        "planejador-atalhos-{}-{}.ps1",
        std::process::id(),
        SEQUENCIA.fetch_add(1, Ordering::Relaxed)
    ));
    tokio::fs::write(&arquivo, format!("\u{feff}{SCRIPT}"))
        .await
        .map_err(|e| format!("não consegui gravar o script temporário: {e}"))?;

    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&arquivo)
        .env("PLAN_EXE", exe)
        .env("PLAN_ICO", ico)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(pastas) = pastas {
        cmd.env("PLAN_DIRS", pastas);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let resultado = match cmd.spawn() {
        Ok(filho) => filho.wait_with_output().await.map_err(|e| format!("PowerShell não terminou: {e}")),
        Err(e) => Err(format!("não consegui iniciar o PowerShell: {e}")),
    };
    let _ = tokio::fs::remove_file(&arquivo).await;
    let saida = resultado?;
    let texto = String::from_utf8_lossy(&saida.stdout).trim().to_string();
    if saida.status.success() {
        Ok(texto)
    } else {
        Err(format!("PowerShell saiu com {}: {}", saida.status, String::from_utf8_lossy(&saida.stderr).trim()))
    }
}

/// Grava o `.ico` do tema ao lado do exe e aponta para ele todo atalho que
/// abre este exe. Atalhos de outros programas (ou de outro exe do app, como a
/// versão legada) nunca são tocados.
pub async fn atualizar_atalhos(tema: TemaIcone) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("exe atual desconhecido: {e}"))?;
    let (nome, bytes) = ico_do_tema(tema);
    let ico = pasta_dos_icones(&exe).join(nome);
    gravar_ico(&ico, bytes).await?;
    let relatorio = executar_script(&exe, &ico, None).await?;
    tracing::info!("atalhos do tema {}: {relatorio}", tema.como_texto());
    Ok(())
}

/// Fila de um lugar só para regravar os atalhos: um PowerShell por vez e, se o tema mudou no meio, o último
/// pedido vence (os intermediários não rodam). Sem isso, a execução que **terminar** por último decide o ícone
/// dos atalhos, e não a que foi pedida por último.
struct FilaDeAtalhos {
    pedido: Mutex<Option<TemaIcone>>,
    executando: AtomicBool,
}

/// Se `aplicar` entrar em pânico ou a tarefa for abortada, devolve a drenagem: sem isso `executando` ficaria
/// `true` e nenhum pedido seguinte seria aplicado até reiniciar o app.
struct SoltaAoCair<'a>(&'a AtomicBool);

impl Drop for SoltaAoCair<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl FilaDeAtalhos {
    const fn nova() -> Self {
        Self { pedido: Mutex::new(None), executando: AtomicBool::new(false) }
    }

    async fn pedir<F, Fut>(&self, tema: TemaIcone, aplicar: F)
    where
        F: Fn(TemaIcone) -> Fut,
        Fut: Future<Output = ()>,
    {
        *self.pedido.lock().unwrap_or_else(PoisonError::into_inner) = Some(tema);
        if self.executando.swap(true, Ordering::AcqRel) {
            return; // quem já está drenando pega o pedido novo
        }
        loop {
            let proximo = self.pedido.lock().unwrap_or_else(PoisonError::into_inner).take();
            match proximo {
                Some(t) => {
                    let guarda = SoltaAoCair(&self.executando);
                    aplicar(t).await;
                    std::mem::forget(guarda); // terminou sem cair: a posse segue com este laço
                }
                None => {
                    self.executando.store(false, Ordering::Release);
                    // pedido que chegou entre o `take` e o `store` não pode ficar sem dono
                    let sobrou = self.pedido.lock().unwrap_or_else(PoisonError::into_inner).is_some();
                    if !sobrou || self.executando.swap(true, Ordering::AcqRel) {
                        return;
                    }
                }
            }
        }
    }
}

static FILA: FilaDeAtalhos = FilaDeAtalhos::nova();

/// Dispara `atualizar_atalhos` sem esperar: a troca de tema na tela e a abertura do app nunca dependem do
/// PowerShell. Falha só vira aviso no log.
pub fn atualizar_em_segundo_plano(tema: TemaIcone) {
    tauri::async_runtime::spawn(async move {
        FILA.pedir(tema, |t| async move {
            if let Err(e) = atualizar_atalhos(t).await {
                tracing::warn!("falha ao atualizar ícone dos atalhos: {e}");
            }
        })
        .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasta_dos_icones_e_a_do_executavel() {
        let exe = Path::new(r"C:\Users\x\AppData\Local\Planejador de Contas\tauri-app.exe");
        assert_eq!(pasta_dos_icones(exe), Path::new(r"C:\Users\x\AppData\Local\Planejador de Contas"));
    }

    #[test]
    fn script_so_toca_o_exe_atual_e_nao_interpola_caminhos() {
        assert!(SCRIPT.contains("$env:PLAN_EXE") && SCRIPT.contains("$env:PLAN_ICO"));
        assert!(!SCRIPT.contains("Legado"), "atalho do legado nunca é tratado por nome");
        assert!(SCRIPT.contains("-ne $exe"), "só atalhos cujo destino é o exe atual");
    }

    #[tokio::test]
    async fn gravar_ico_cria_e_nao_regrava_o_que_ja_esta_igual() {
        let dir = tempfile::tempdir().unwrap();
        let destino = dir.path().join("icon-ouro.ico");
        gravar_ico(&destino, &[0, 0, 1, 0]).await.unwrap();
        let antes = std::fs::metadata(&destino).unwrap().modified().unwrap();
        gravar_ico(&destino, &[0, 0, 1, 0]).await.unwrap();
        assert_eq!(std::fs::metadata(&destino).unwrap().modified().unwrap(), antes);
        gravar_ico(&destino, &[0, 0, 1, 0, 9]).await.unwrap();
        assert_eq!(std::fs::read(&destino).unwrap(), [0, 0, 1, 0, 9]);
    }

    /// Cria um `.lnk` via PowerShell (a mesma COM que o script usa).
    #[cfg(windows)]
    fn criar_lnk(lnk: &Path, alvo: &Path, icone: &str) {
        let script = "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:T_LNK);\
                      $s.TargetPath=$env:T_ALVO;$s.IconLocation=$env:T_ICO;$s.Save()";
        let ok = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("T_LNK", lnk)
            .env("T_ALVO", alvo)
            .env("T_ICO", icone)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(ok, "powershell deveria criar {}", lnk.display());
    }

    #[cfg(windows)]
    fn ler_icone(lnk: &Path) -> String {
        let saida = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "(New-Object -ComObject WScript.Shell).CreateShortcut($env:T_LNK).IconLocation",
            ])
            .env("T_LNK", lnk)
            .output()
            .expect("powershell deveria rodar");
        String::from_utf8_lossy(&saida.stdout).trim().to_string()
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn script_troca_o_icone_so_dos_atalhos_do_exe_atual() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("tauri-app.exe");
        let outro = dir.path().join("legado.exe");
        std::fs::write(&exe, b"x").unwrap();
        std::fs::write(&outro, b"x").unwrap();
        let area = dir.path().join("desk");
        std::fs::create_dir(&area).unwrap();
        let meu = area.join("Planejador de Contas.lnk");
        let legado = area.join("Planejador de Contas (Legado).lnk");
        criar_lnk(&meu, &exe, "C:\\velho.ico,0");
        criar_lnk(&legado, &outro, "C:\\velho.ico,0");
        let ico = dir.path().join("icon-ouro.ico");
        std::fs::write(&ico, [0, 0, 1, 0]).unwrap();

        let pastas = area.to_string_lossy().to_string();
        let relatorio = executar_script(&exe, &ico, Some(&pastas)).await.unwrap();
        assert_eq!(relatorio, "alterados=1");
        assert_eq!(ler_icone(&meu), format!("{},0", ico.display()));
        assert_eq!(ler_icone(&legado), "C:\\velho.ico,0", "atalho de outro exe fica como está");

        let de_novo = executar_script(&exe, &ico, Some(&pastas)).await.unwrap();
        assert_eq!(de_novo, "alterados=0", "segunda rodada é idempotente");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn rajada_de_trocas_roda_uma_por_vez_e_o_ultimo_tema_vence() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::{Arc, Mutex};
        use std::time::Duration;

        let fila = Arc::new(FilaDeAtalhos::nova());
        let ativas = Arc::new(AtomicUsize::new(0));
        let pico = Arc::new(AtomicUsize::new(0));
        let vistos = Arc::new(Mutex::new(Vec::new()));
        let aplicar = {
            let (ativas, pico, vistos) = (Arc::clone(&ativas), Arc::clone(&pico), Arc::clone(&vistos));
            move |tema: TemaIcone| {
                let (ativas, pico, vistos) = (Arc::clone(&ativas), Arc::clone(&pico), Arc::clone(&vistos));
                async move {
                    let agora = ativas.fetch_add(1, Ordering::SeqCst) + 1;
                    pico.fetch_max(agora, Ordering::SeqCst);
                    vistos.lock().unwrap().push(tema);
                    tokio::time::sleep(Duration::from_millis(60)).await;
                    ativas.fetch_sub(1, Ordering::SeqCst);
                }
            }
        };

        let primeira = {
            let (fila, aplicar) = (Arc::clone(&fila), aplicar.clone());
            tokio::spawn(async move { fila.pedir(TemaIcone::Ouro, aplicar).await })
        };
        tokio::time::sleep(Duration::from_millis(15)).await; // a primeira já está rodando
        fila.pedir(TemaIcone::Silver, aplicar.clone()).await;
        fila.pedir(TemaIcone::Ouro, aplicar.clone()).await;
        fila.pedir(TemaIcone::Silver, aplicar.clone()).await; // o último pedido
        primeira.await.unwrap();

        assert_eq!(pico.load(Ordering::SeqCst), 1, "nunca dois PowerShell ao mesmo tempo");
        assert_eq!(
            *vistos.lock().unwrap(),
            [TemaIcone::Ouro, TemaIcone::Silver],
            "os intermediários não rodam; o último vence"
        );
    }

    #[tokio::test]
    async fn pedido_que_entra_em_panico_nao_trava_a_fila_para_sempre() {
        use std::sync::atomic::Ordering;
        use std::sync::Arc;

        let fila = Arc::new(FilaDeAtalhos::nova());
        let quebra = {
            let fila = Arc::clone(&fila);
            tokio::spawn(async move { fila.pedir(TemaIcone::Ouro, |_| async { panic!("falha proposital") }).await })
        };
        assert!(quebra.await.is_err(), "a tarefa tem de ter caído");
        assert!(!fila.executando.load(Ordering::Acquire), "a drenagem tem de voltar a ficar livre");

        let rodou = Arc::new(std::sync::Mutex::new(Vec::new()));
        let anota = Arc::clone(&rodou);
        fila.pedir(TemaIcone::Silver, move |t| {
            let anota = Arc::clone(&anota);
            async move { anota.lock().unwrap().push(t) }
        })
        .await;
        assert_eq!(*rodou.lock().unwrap(), [TemaIcone::Silver], "pedido seguinte volta a ser aplicado");
    }
}
