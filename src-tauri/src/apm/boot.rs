//! Cold start: do `main()` do Rust ao Time to Interactive do React.
//!
//! Rust e WebView2 não compartilham relógio monotônico, então a ponte é o
//! relógio de parede: o Rust guarda a época Unix do `main()` e o front manda
//! `performance.timeOrigin` (época Unix da navegação da webview) junto com os
//! tempos relativos das suas marcas. Os dois relógios são o mesmo relógio do
//! sistema, com resolução de ~1 ms — suficiente para um orçamento de segundos.

use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

/// Janela aberta e interativa em até 2 s depois do duplo-clique no atalho.
pub const ORCAMENTO_COLD_START: Duration = Duration::from_secs(2);
/// Navegação da webview muito depois do `main()` não é boot: é um F5/HMR
/// recarregando a página com o app já de pé.
const LIMITE_RECARGA: Duration = Duration::from_secs(30);

struct Marco {
    instante: Instant,
    epoch_ms: f64,
}

static MAIN: OnceLock<Marco> = OnceLock::new();

pub fn marcar_main() {
    MAIN.get_or_init(|| Marco {
        instante: Instant::now(),
        epoch_ms: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0),
    });
}

pub fn desde_main() -> Duration {
    MAIN.get().map(|m| m.instante.elapsed()).unwrap_or_default()
}

pub fn epoch_main_ms() -> Option<f64> {
    MAIN.get().map(|m| m.epoch_ms)
}

/// Enviado uma vez pelo front quando a UI fica ociosa depois do 1º render.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelatorioBoot {
    /// `performance.timeOrigin` — época Unix (ms) em que a navegação começou.
    pub time_origin_ms: f64,
    /// Marca `apm:js-inicio`, relativa ao timeOrigin.
    pub js_inicio_ms: f64,
    /// Marca `apm:tti`, relativa ao timeOrigin.
    pub tti_ms: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ColdStart {
    pub main_ate_webview: Duration,
    pub webview_ate_js: Duration,
    pub js_ate_tti: Duration,
    pub total: Duration,
    pub recarga: bool,
}

impl ColdStart {
    pub fn estourou_orcamento(&self) -> bool {
        !self.recarga && self.total > ORCAMENTO_COLD_START
    }
}

pub fn calcular(epoch_main_ms: f64, relatorio: &RelatorioBoot) -> Result<ColdStart, String> {
    let RelatorioBoot { time_origin_ms, js_inicio_ms, tti_ms } = *relatorio;
    let valido = |v: f64| v.is_finite() && v >= 0.0;
    if !(valido(time_origin_ms) && valido(js_inicio_ms) && valido(tti_ms)) || js_inicio_ms > tti_ms {
        return Err(format!("relatório de boot inválido: {relatorio:?}"));
    }
    // Relógio de parede pode andar para trás por ajuste de NTP entre os dois
    // instantes — nesse caso a parcela vira 0 em vez de negativa.
    let main_ate_webview = ms(time_origin_ms - epoch_main_ms);
    Ok(ColdStart {
        main_ate_webview,
        webview_ate_js: ms(js_inicio_ms),
        js_ate_tti: ms(tti_ms - js_inicio_ms),
        total: main_ate_webview + ms(tti_ms),
        recarga: main_ate_webview > LIMITE_RECARGA,
    })
}

fn ms(valor: f64) -> Duration {
    Duration::from_secs_f64(valor.max(0.0) / 1000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN_MS: f64 = 1_790_000_000_000.0;

    fn relatorio(origem_apos_main: f64, js: f64, tti: f64) -> RelatorioBoot {
        RelatorioBoot { time_origin_ms: MAIN_MS + origem_apos_main, js_inicio_ms: js, tti_ms: tti }
    }

    #[test]
    fn decompoe_o_cold_start_em_fases_que_somam_o_total() {
        let cold = calcular(MAIN_MS, &relatorio(300.0, 150.0, 900.0)).unwrap();

        assert_eq!(cold.main_ate_webview, Duration::from_millis(300));
        assert_eq!(cold.webview_ate_js, Duration::from_millis(150));
        assert_eq!(cold.js_ate_tti, Duration::from_millis(750));
        assert_eq!(cold.total, Duration::from_millis(1200));
        assert!(!cold.recarga);
        assert!(!cold.estourou_orcamento());
    }

    #[test]
    fn acima_de_2s_estoura_o_orcamento() {
        let cold = calcular(MAIN_MS, &relatorio(900.0, 400.0, 1_500.0)).unwrap();

        assert!(cold.estourou_orcamento());
    }

    #[test]
    fn navegacao_muito_depois_do_main_e_recarga_e_nao_conta_como_cold_start() {
        let cold = calcular(MAIN_MS, &relatorio(120_000.0, 100.0, 5_000.0)).unwrap();

        assert!(cold.recarga);
        assert!(!cold.estourou_orcamento());
    }

    #[test]
    fn relogio_que_andou_para_tras_zera_a_parcela_em_vez_de_ficar_negativa() {
        let cold = calcular(MAIN_MS, &relatorio(-40.0, 100.0, 500.0)).unwrap();

        assert_eq!(cold.main_ate_webview, Duration::ZERO);
        assert_eq!(cold.total, Duration::from_millis(500));
    }

    #[test]
    fn rejeita_relatorio_com_numero_invalido_ou_fora_de_ordem() {
        for invalido in [
            relatorio(0.0, f64::NAN, 500.0),
            relatorio(0.0, -1.0, 500.0),
            relatorio(0.0, 600.0, 500.0),
            RelatorioBoot { time_origin_ms: f64::INFINITY, js_inicio_ms: 1.0, tti_ms: 2.0 },
        ] {
            assert!(calcular(MAIN_MS, &invalido).is_err(), "{invalido:?}");
        }
    }

    #[test]
    fn marcar_main_e_idempotente() {
        marcar_main();
        let primeira = epoch_main_ms();
        marcar_main();

        assert!(primeira.is_some());
        assert_eq!(epoch_main_ms(), primeira);
    }
}
