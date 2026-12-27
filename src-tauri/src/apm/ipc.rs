//! Middleware de latência IPC como `Layer` do tracing-subscriber.
//!
//! Com a feature `tracing` do tauri, cada `invoke` do front abre o span
//! `ipc::request::handle` (campo `cmd`) quando o pedido chega e o fecha logo
//! depois que a resposta é entregue à webview — inclusive nos comandos
//! `async`, cujo retorno acontece bem depois do despacho. Medir da criação ao
//! fechamento desse span dá a latência real de cada comando do lado Rust
//! (desserialização + execução + serialização), sem tocar nos ~70 handlers.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id};
use tracing::{Level, Subscriber};
use tracing_subscriber::filter::Targets;
use tracing_subscriber::layer::{Context, Layer};
use tracing_subscriber::registry::LookupSpan;

/// Um frame a 60 FPS. Comando acima disso segura a UI por pelo menos um frame
/// quando o front espera por ele (loading, transição de rota).
pub const ORCAMENTO_FRAME: Duration = Duration::from_millis(16);

/// Módulo do tauri que cria o span de pedido IPC (alvo padrão do tracing).
const ALVO_TAURI_IPC: &str = "tauri::ipc::protocol";
const SPAN_PEDIDO_IPC: &str = "ipc::request::handle";
/// Comandos da própria telemetria: disparados sem ninguém esperar (fora do
/// caminho da UI), entram no resumo mas não geram WARN — senão o medidor
/// acusaria a si mesmo a cada navegação.
const PREFIXO_TELEMETRIA: &str = "apm_";

/// A chamada merece WARN de frame? Só se estourou e não é telemetria.
fn alerta_de_frame(comando: &str, excedeu: bool) -> bool {
    excedeu && !comando.starts_with(PREFIXO_TELEMETRIA)
}

/// Só o span de pedido interessa à camada — o resto do tracing do tauri
/// (event loop, deserialização por argumento) fica desligado na origem.
pub fn filtro() -> Targets {
    Targets::new().with_target(ALVO_TAURI_IPC, Level::TRACE)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Agregado {
    pub chamadas: u64,
    pub total: Duration,
    pub maximo: Duration,
    pub acima_do_orcamento: u64,
}

impl Agregado {
    pub fn media(&self) -> Duration {
        match u32::try_from(self.chamadas) {
            Ok(n) if n > 0 => self.total / n,
            _ => Duration::ZERO,
        }
    }
}

/// Estatística por comando da janela corrente (zerada a cada `drenar`).
#[derive(Default)]
pub struct EstatisticasIpc {
    por_comando: Mutex<HashMap<String, Agregado>>,
}

impl EstatisticasIpc {
    /// Registra uma chamada; devolve `true` se ela estourou o orçamento.
    pub fn registrar(&self, comando: &str, duracao: Duration) -> bool {
        let excedeu = duracao > ORCAMENTO_FRAME;
        let mut mapa = self.por_comando.lock().unwrap_or_else(|e| e.into_inner());
        let agregado = match mapa.get_mut(comando) {
            Some(existente) => existente,
            None => mapa.entry(comando.to_owned()).or_default(),
        };
        agregado.chamadas += 1;
        agregado.total += duracao;
        agregado.maximo = agregado.maximo.max(duracao);
        agregado.acima_do_orcamento += u64::from(excedeu);
        excedeu
    }

    /// Esvazia a janela e devolve os comandos do mais caro (tempo total) ao
    /// mais barato — é o que aparece primeiro no resumo do `perf.log`.
    pub fn drenar(&self) -> Vec<(String, Agregado)> {
        let mapa = std::mem::take(&mut *self.por_comando.lock().unwrap_or_else(|e| e.into_inner()));
        let mut lista: Vec<_> = mapa.into_iter().collect();
        lista.sort_by(|a, b| b.1.total.cmp(&a.1.total).then_with(|| a.0.cmp(&b.0)));
        lista
    }
}

pub struct CamadaIpc {
    estatisticas: Arc<EstatisticasIpc>,
}

impl CamadaIpc {
    pub fn new(estatisticas: Arc<EstatisticasIpc>) -> Self {
        Self { estatisticas }
    }
}

/// Guardado nas extensões do span entre a abertura e o fechamento.
struct PedidoEmAndamento {
    comando: String,
    inicio: Instant,
}

#[derive(Default)]
struct LeitorComando(Option<String>);

impl Visit for LeitorComando {
    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "cmd" {
            self.0 = Some(value.to_owned());
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        if field.name() == "cmd" && self.0.is_none() {
            self.0 = Some(format!("{value:?}").trim_matches('"').to_owned());
        }
    }
}

impl<S> Layer<S> for CamadaIpc
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    fn on_new_span(&self, attrs: &Attributes<'_>, id: &Id, ctx: Context<'_, S>) {
        if attrs.metadata().name() != SPAN_PEDIDO_IPC {
            return;
        }
        let mut leitor = LeitorComando::default();
        attrs.record(&mut leitor);
        let (Some(comando), Some(span)) = (leitor.0, ctx.span(id)) else {
            return;
        };
        span.extensions_mut().insert(PedidoEmAndamento { comando, inicio: Instant::now() });
    }

    fn on_close(&self, id: Id, ctx: Context<'_, S>) {
        let Some(pedido) = ctx.span(&id).and_then(|span| span.extensions_mut().remove::<PedidoEmAndamento>()) else {
            return;
        };
        let duracao = pedido.inicio.elapsed();
        let excedeu = self.estatisticas.registrar(&pedido.comando, duracao);
        if alerta_de_frame(&pedido.comando, excedeu) {
            let ms = format!("{:.1}", duracao.as_secs_f64() * 1000.0);
            tracing::warn!(cmd = %pedido.comando, ms = %ms, "IPC acima do orçamento de frame (16 ms)");
        } else if tracing::enabled!(tracing::Level::DEBUG) {
            let ms = format!("{:.1}", duracao.as_secs_f64() * 1000.0);
            tracing::debug!(cmd = %pedido.comando, ms = %ms, "IPC");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tracing_subscriber::layer::SubscriberExt;

    #[test]
    fn registrar_agrega_chamadas_e_marca_so_as_acima_de_16ms() {
        let estatisticas = EstatisticasIpc::default();

        assert!(!estatisticas.registrar("scan_month", Duration::from_millis(4)));
        assert!(!estatisticas.registrar("scan_month", ORCAMENTO_FRAME));
        assert!(estatisticas.registrar("scan_month", Duration::from_millis(40)));

        let [(comando, agregado)] = estatisticas.drenar().try_into().unwrap();
        assert_eq!(comando, "scan_month");
        assert_eq!(agregado.chamadas, 3);
        assert_eq!(agregado.total, Duration::from_millis(60));
        assert_eq!(agregado.maximo, Duration::from_millis(40));
        assert_eq!(agregado.acima_do_orcamento, 1);
        assert_eq!(agregado.media(), Duration::from_millis(20));
    }

    #[test]
    fn drenar_ordena_por_tempo_total_e_zera_a_janela() {
        let estatisticas = EstatisticasIpc::default();
        estatisticas.registrar("barato", Duration::from_millis(1));
        estatisticas.registrar("caro", Duration::from_millis(30));

        let nomes: Vec<_> = estatisticas.drenar().into_iter().map(|(nome, _)| nome).collect();

        assert_eq!(nomes, ["caro", "barato"]);
        assert!(estatisticas.drenar().is_empty());
    }

    #[test]
    fn comando_de_telemetria_lento_nao_gera_alerta_de_frame() {
        assert!(alerta_de_frame("scan_visao_geral", true));
        assert!(!alerta_de_frame("scan_visao_geral", false));
        assert!(!alerta_de_frame("apm_rota", true));
    }

    #[test]
    fn media_de_agregado_vazio_e_zero() {
        assert_eq!(Agregado::default().media(), Duration::ZERO);
    }

    #[test]
    fn camada_mede_o_span_de_pedido_ipc_do_tauri_e_ignora_os_demais() {
        let estatisticas = Arc::new(EstatisticasIpc::default());
        let assinante = tracing_subscriber::registry().with(CamadaIpc::new(estatisticas.clone()).with_filter(filtro()));

        tracing::subscriber::with_default(assinante, || {
            let pedido =
                tracing::trace_span!(target: "tauri::ipc::protocol", "ipc::request::handle", cmd = "scan_month");
            drop(pedido);
            let outro = tracing::trace_span!(target: "tauri::ipc::protocol", "ipc::request::deserialize");
            drop(outro);
            let fora_do_alvo = tracing::info_span!("ipc::request::handle", cmd = "nao_conta");
            drop(fora_do_alvo);
        });

        let drenado = estatisticas.drenar();
        assert_eq!(drenado.len(), 1);
        assert_eq!(drenado[0].0, "scan_month");
        assert_eq!(drenado[0].1.chamadas, 1);
    }

    #[test]
    fn camada_le_cmd_gravado_como_string_dinamica() {
        let estatisticas = Arc::new(EstatisticasIpc::default());
        let assinante = tracing_subscriber::registry().with(CamadaIpc::new(estatisticas.clone()).with_filter(filtro()));
        let comando = String::from("portfolio_listar");

        tracing::subscriber::with_default(assinante, || {
            drop(tracing::trace_span!(target: "tauri::ipc::protocol", "ipc::request::handle", cmd = comando));
        });

        assert_eq!(estatisticas.drenar()[0].0, "portfolio_listar");
    }
}
