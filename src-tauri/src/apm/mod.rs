//! APM local: cold start, latência IPC e retenção de memória por rota,
//! gravados em `~/.planejador/logs/perf.log` — nada sai da máquina.
//!
//! Interface: `iniciar()` na 1ª linha de `run()` (instala o subscriber e
//! devolve o estado gerenciado), `setup_concluido` no fim do setup,
//! `iniciar_resumo_periodico` e `Apm::resumir_ipc` no `Exit`, mais os
//! comandos `apm_boot`/`apm_rota` chamados por `src/lib/apm.ts`.
//! Nível do log: variável `PLANEJADOR_LOG` (`debug` registra toda chamada
//! IPC, não só as lentas); padrão `info`.

mod boot;
mod fases;
mod ipc;
mod log_rotativo;
pub(crate) mod memoria;
mod retencao;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Manager, State};
use tracing::Level;
use tracing_appender::non_blocking::{NonBlocking, NonBlockingBuilder, WorkerGuard};
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt::time::ChronoLocal;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::Layer;

pub use fases::{detalhar, fase};
use ipc::{CamadaIpc, EstatisticasIpc};
use log_rotativo::LogRotativo;
use retencao::{Leitura, Retencao};

pub const LIMITE_LOG_BYTES: u64 = 5 * 1024 * 1024;
pub const INTERVALO_RESUMO_IPC: Duration = Duration::from_secs(15 * 60);
const TOP_RESUMO_IPC: usize = 10;
const VARIAVEL_NIVEL: &str = "PLANEJADOR_LOG";
const FORMATO_HORA: &str = "%Y-%m-%d %H:%M:%S%.3f";
const TAMANHO_MAX_ROTA: usize = 64;

/// Estado gerenciado pelo Tauri (`app.manage`).
pub struct Apm {
    ipc: Arc<EstatisticasIpc>,
    retencao: Mutex<Retencao>,
    /// Mantém viva a thread que grava o `perf.log`; soltá-lo esvazia a fila.
    escrita_do_log: Mutex<Option<WorkerGuard>>,
}

/// Marca o instante do `main()` e instala o subscriber global. Nunca falha:
/// sem pasta de log, o app sobe igual, só sem `perf.log`.
pub fn iniciar() -> Apm {
    boot::marcar_main();
    let ipc = Arc::new(EstatisticasIpc::default());
    let escrita_do_log = Mutex::new(instalar_assinante(ipc.clone()));
    Apm { ipc, retencao: Mutex::default(), escrita_do_log }
}

/// O `perf.log` é escrito numa thread própria: o evento só entra numa fila
/// em memória, e quem registrou (uma worker do tokio, no meio de um comando)
/// nunca espera `write`/rotação em disco. Com a fila cheia (128 mil linhas
/// pendentes) a linha excedente é descartada — telemetria nunca segura o app.
fn escritor_nao_bloqueante<W: std::io::Write + Send + 'static>(destino: W) -> (NonBlocking, WorkerGuard) {
    NonBlockingBuilder::default().lossy(true).thread_name("perf-log").finish(destino)
}

fn caminho_log() -> Option<PathBuf> {
    let casa = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(casa).join(".planejador").join("logs").join("perf.log"))
}

fn nivel_configurado() -> Level {
    std::env::var(VARIAVEL_NIVEL).ok().and_then(|valor| valor.trim().parse().ok()).unwrap_or(Level::INFO)
}

fn instalar_assinante(estatisticas: Arc<EstatisticasIpc>) -> Option<WorkerGuard> {
    // Só o próprio app no nível configurado; dependências (tauri, sqlx,
    // reqwest…) só aparecem se avisarem de algo.
    let filtro_app =
        Targets::new().with_default(Level::WARN).with_target(env!("CARGO_CRATE_NAME"), nivel_configurado());
    let log = caminho_log()
        .ok_or_else(|| "USERPROFILE/HOME ausente".to_owned())
        .and_then(|caminho| LogRotativo::abrir(caminho, LIMITE_LOG_BYTES).map_err(|e| e.to_string()));
    let (camada_arquivo, guarda) = match log {
        Ok(log) => {
            let (escritor, guarda) = escritor_nao_bloqueante(log);
            let camada = tracing_subscriber::fmt::layer()
                .with_writer(escritor)
                .with_ansi(false)
                .with_timer(ChronoLocal::new(FORMATO_HORA.to_owned()))
                .with_filter(filtro_app.clone());
            (Some(camada), Some(guarda))
        }
        Err(e) => {
            eprintln!("[apm] perf.log indisponível, telemetria só no console: {e}");
            (None, None)
        }
    };
    // Em `tauri dev` o mesmo fluxo aparece no terminal.
    let camada_console = cfg!(debug_assertions).then(|| {
        tracing_subscriber::fmt::layer()
            .with_writer(std::io::stderr)
            .with_timer(ChronoLocal::new(FORMATO_HORA.to_owned()))
            .with_filter(filtro_app)
    });
    let assinante = tracing_subscriber::registry()
        .with(camada_arquivo)
        .with(camada_console)
        .with(CamadaIpc::new(estatisticas).with_filter(ipc::filtro()));
    if let Err(e) = tracing::subscriber::set_global_default(assinante) {
        eprintln!("[apm] subscriber global já instalado: {e}");
    }
    guarda
}

/// Fases do lado Rust. `inicio_setup` = 1ª linha do closure de setup;
/// `db` = quanto o `db::conectar` (bloqueante, na thread principal) custou.
/// `main_ate_setup` não é só plugins: no Tauri v2 a janela do config e o
/// ambiente WebView2 são criados ANTES do closure de setup — medido em campo,
/// a navegação da webview começa antes dele, então essa fase é dominada pelo
/// boot da WebView2.
pub fn setup_concluido(inicio_setup: Instant, db: Duration) {
    let setup = inicio_setup.elapsed();
    let main_ate_janela = boot::desde_main();
    tracing::info!(
        main_ate_setup_ms = em_ms(main_ate_janela.saturating_sub(setup)),
        db_ms = em_ms(db),
        setup_ms = em_ms(setup),
        main_ate_janela_ms = em_ms(main_ate_janela),
        "boot Rust"
    );
}

pub fn iniciar_resumo_periodico(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut relogio = tokio::time::interval(INTERVALO_RESUMO_IPC);
        relogio.tick().await; // o 1º tick é imediato — não há o que resumir ainda
        loop {
            relogio.tick().await;
            app.state::<Apm>().resumir_ipc();
        }
    });
}

impl Apm {
    /// Último passo do `Exit`: solta a thread do `perf.log`, que grava o que
    /// ainda estava na fila antes do processo terminar. Linhas registradas
    /// depois disto não chegam ao arquivo.
    pub fn encerrar_log(&self) {
        let guarda = self.escrita_do_log.lock().unwrap_or_else(|e| e.into_inner()).take();
        drop(guarda);
    }

    /// Grava no log o resumo da janela (os comandos mais caros primeiro) e a
    /// zera. Chamado a cada 15 min e ao sair do app.
    pub fn resumir_ipc(&self) {
        let janela = self.ipc.drenar();
        if janela.is_empty() {
            return;
        }
        let chamadas: u64 = janela.iter().map(|(_, a)| a.chamadas).sum();
        let lentas: u64 = janela.iter().map(|(_, a)| a.acima_do_orcamento).sum();
        tracing::info!(comandos = janela.len(), chamadas, acima_16ms = lentas, "resumo IPC da janela");
        for (comando, agregado) in janela.iter().take(TOP_RESUMO_IPC) {
            tracing::info!(
                cmd = %comando,
                chamadas = agregado.chamadas,
                media_ms = em_ms(agregado.media()),
                max_ms = em_ms(agregado.maximo),
                total_ms = em_ms(agregado.total),
                acima_16ms = agregado.acima_do_orcamento,
                "resumo IPC"
            );
        }
    }
}

#[tauri::command]
pub async fn apm_boot(relatorio: boot::RelatorioBoot) -> Result<(), String> {
    // Antes de qualquer `?`: o React montou, mesmo que a medição falhe.
    crate::janela::marcar_front_vivo();
    let epoch_main = boot::epoch_main_ms().ok_or("marco do main() ausente")?;
    let cold = boot::calcular(epoch_main, &relatorio)?;
    let (total, webview, js, tti) =
        (em_ms(cold.total), em_ms(cold.main_ate_webview), em_ms(cold.webview_ate_js), em_ms(cold.js_ate_tti));
    if cold.recarga {
        tracing::info!(webview_ate_js_ms = js, js_ate_tti_ms = tti, "recarga da webview (não é cold start)");
    } else if cold.estourou_orcamento() {
        tracing::warn!(
            total_ms = total,
            main_ate_webview_ms = webview,
            webview_ate_js_ms = js,
            js_ate_tti_ms = tti,
            "cold start main→TTI acima do orçamento de 2 s"
        );
    } else {
        tracing::info!(
            total_ms = total,
            main_ate_webview_ms = webview,
            webview_ate_js_ms = js,
            js_ate_tti_ms = tti,
            "cold start main→TTI"
        );
    }
    Ok(())
}

/// Amostra do front ao assentar numa rota (UI ociosa após a navegação).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmostraRota {
    rota: String,
    /// `performance.memory.usedJSHeapSize` — `null` fora do Chromium.
    heap_js_bytes: Option<u64>,
    nos_dom: u32,
}

#[tauri::command]
pub async fn apm_rota(amostra: AmostraRota, apm: State<'_, Apm>) -> Result<(), String> {
    validar_rota(&amostra.rota)?;
    // Snapshot de processos é chamada de sistema bloqueante — fora do runtime.
    let processos = tauri::async_runtime::spawn_blocking(memoria::medir)
        .await
        .map_err(|e| format!("leitura de memória abortou: {e}"))?;
    let leitura = Leitura {
        heap_js_bytes: amostra.heap_js_bytes,
        nos_dom: amostra.nos_dom,
        rust_bytes: processos.rust_bytes,
        webview_bytes: processos.webview_bytes,
    };
    let veredito = apm.retencao.lock().unwrap_or_else(|e| e.into_inner()).avaliar(&amostra.rota, leitura);
    let heap_js = amostra.heap_js_bytes.map(|b| em_mib(b as i64)).unwrap_or_default();
    let (rust, webview, extrator) = (
        em_mib(processos.rust_bytes as i64),
        em_mib(processos.webview_bytes as i64),
        em_mib(processos.extrator_bytes as i64),
    );
    match veredito {
        None => tracing::info!(
            rota = %amostra.rota,
            rust_mib = rust,
            webview_mib = webview,
            webview_processos = processos.webview_processos,
            extrator_mib = extrator,
            heap_js_mib = heap_js,
            nos_dom = amostra.nos_dom,
            "memória: linha de base da rota"
        ),
        Some(v) => {
            let delta_heap_js = v.delta_heap_js.map(em_mib).unwrap_or_default();
            let (delta_rust, delta_webview) = (em_mib(v.delta_rust), em_mib(v.delta_webview));
            if v.retendo {
                tracing::warn!(
                    rota = %amostra.rota,
                    visita = v.visita,
                    delta_rust_mib = delta_rust,
                    delta_webview_mib = delta_webview,
                    delta_heap_js_mib = delta_heap_js,
                    delta_nos_dom = v.delta_nos_dom,
                    rust_mib = rust,
                    webview_mib = webview,
                    "memória: possível retenção ao voltar à rota"
                );
            } else {
                tracing::info!(
                    rota = %amostra.rota,
                    visita = v.visita,
                    delta_rust_mib = delta_rust,
                    delta_webview_mib = delta_webview,
                    delta_heap_js_mib = delta_heap_js,
                    delta_nos_dom = v.delta_nos_dom,
                    "memória: revisita da rota"
                );
            }
        }
    }
    Ok(())
}

/// Rotas do hash router: `/`, `/extrato`, `/configuracoes`… Qualquer outra
/// coisa não vira chave do mapa de linhas de base nem linha de log.
fn validar_rota(rota: &str) -> Result<(), String> {
    let formato_ok = rota.starts_with('/')
        && rota.len() <= TAMANHO_MAX_ROTA
        && rota.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_'));
    if formato_ok {
        Ok(())
    } else {
        Err("rota inválida para telemetria".to_owned())
    }
}

fn em_ms(duracao: Duration) -> f64 {
    (duracao.as_secs_f64() * 10_000.0).round() / 10.0
}

fn em_mib(bytes: i64) -> f64 {
    (bytes as f64 / (1024.0 * 1024.0) * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Destino que demora 50 ms por escrita — um disco lento de propósito.
    struct DestinoLento(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for DestinoLento {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            std::thread::sleep(Duration::from_millis(50));
            self.0.lock().expect("destino de teste").extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn evento_de_log_nao_espera_o_disco_e_nada_se_perde_ao_encerrar() {
        let destino = Arc::new(Mutex::new(Vec::new()));
        let (escritor, guarda) = escritor_nao_bloqueante(DestinoLento(Arc::clone(&destino)));
        let assinante = tracing_subscriber::registry()
            .with(tracing_subscriber::fmt::layer().with_writer(escritor).with_ansi(false));
        let _padrao = tracing::subscriber::set_default(assinante);

        let inicio = Instant::now();
        for i in 0..5 {
            tracing::info!(i, "linha de teste");
        }
        let decorrido = inicio.elapsed();
        drop(guarda);

        // Síncrono, as 5 linhas levariam 5 × 50 ms = 250 ms no próprio emissor.
        assert!(decorrido < Duration::from_millis(150), "o evento esperou o disco: {decorrido:?}");
        let texto = String::from_utf8(destino.lock().expect("destino de teste").clone()).expect("utf-8");
        assert_eq!(texto.matches("linha de teste").count(), 5, "o encerramento perdeu linhas: {texto}");
    }

    #[test]
    fn validar_rota_aceita_as_rotas_do_router() {
        for rota in ["/", "/extrato", "/configuracoes", "/calculadoras/juros_compostos"] {
            assert_eq!(validar_rota(rota), Ok(()), "{rota}");
        }
    }

    #[test]
    fn validar_rota_recusa_formato_estranho_ou_longo_demais() {
        let longa = format!("/{}", "a".repeat(TAMANHO_MAX_ROTA));
        for rota in ["", "extrato", "/extrato?x=1", "/../etc", "/extrato\n", longa.as_str()] {
            assert!(validar_rota(rota).is_err(), "{rota:?}");
        }
    }

    #[test]
    fn em_ms_arredonda_para_um_decimo_de_milissegundo() {
        assert_eq!(em_ms(Duration::from_micros(16_049)), 16.0);
        assert_eq!(em_ms(Duration::from_micros(16_051)), 16.1);
    }

    #[test]
    fn em_mib_preserva_sinal_do_delta() {
        assert_eq!(em_mib(-5 * 1024 * 1024), -5.0);
        assert_eq!(em_mib(1536 * 1024), 1.5);
    }
}
