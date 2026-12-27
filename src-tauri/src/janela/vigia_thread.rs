use std::time::{Duration, Instant};
use tauri::AppHandle;

pub const INTERVALO: Duration = Duration::from_secs(2);
pub const LIMITE: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
pub enum Veredito {
    Normal,
    Travou { parada_ha: Duration },
    Voltou { ficou_parada: Duration },
}

/// `ultima_resposta`: instante do último pong da thread da janela; `agora`: relógio;
/// `ja_avisou`: já gravamos «travou» neste episódio.
pub fn avaliar(ultima_resposta: Instant, agora: Instant, ja_avisou: bool, respondeu_agora: bool) -> Veredito {
    let delta = agora.saturating_duration_since(ultima_resposta);
    if respondeu_agora {
        if ja_avisou {
            Veredito::Voltou { ficou_parada: delta }
        } else {
            Veredito::Normal
        }
    } else if delta >= LIMITE && !ja_avisou {
        Veredito::Travou { parada_ha: delta }
    } else {
        Veredito::Normal
    }
}

pub fn iniciar(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("vigia-thread-janela".into()).spawn(move || {
        let mut ultima_resposta = Instant::now();
        let mut ja_avisou = false;
        let mut canal_anterior: Option<std::sync::mpsc::Receiver<()>> = None;

        loop {
            let inicio = Instant::now();
            let mut respondeu_agora = false;

            if let Some(rx_ant) = canal_anterior.take() {
                if rx_ant.try_recv().is_ok() {
                    respondeu_agora = true;
                }
            }

            let (tx, rx) = std::sync::mpsc::channel();
            let disparado = app
                .run_on_main_thread(move || {
                    let _ = tx.send(());
                })
                .is_ok();

            if disparado {
                match rx.recv_timeout(INTERVALO) {
                    Ok(()) => {
                        respondeu_agora = true;
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        canal_anterior = Some(rx);
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {}
                }
            }

            let agora = Instant::now();
            let veredito = avaliar(ultima_resposta, agora, ja_avisou, respondeu_agora);
            if respondeu_agora {
                ultima_resposta = agora;
            }

            match veredito {
                Veredito::Normal => {}
                Veredito::Travou { parada_ha } => {
                    ja_avisou = true;
                    tracing::error!(parada_ha_s = parada_ha.as_secs_f64(), "thread da janela sem resposta");
                }
                Veredito::Voltou { ficou_parada } => {
                    ja_avisou = false;
                    tracing::warn!(ficou_parada_s = ficou_parada.as_secs_f64(), "thread da janela voltou a responder");
                }
            }

            let decorrido = inicio.elapsed();
            if decorrido < INTERVALO {
                std::thread::sleep(INTERVALO - decorrido);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avaliar_responde_normal_sem_aviso() {
        let t0 = Instant::now();
        let agora = t0 + Duration::from_secs(1);
        let veredito = avaliar(t0, agora, false, true);
        assert_eq!(veredito, Veredito::Normal);
    }

    #[test]
    fn avaliar_trava_ao_passar_do_limite() {
        let t0 = Instant::now();
        let agora = t0 + Duration::from_secs(6);
        let veredito = avaliar(t0, agora, false, false);
        assert_eq!(veredito, Veredito::Travou { parada_ha: Duration::from_secs(6) });
    }

    #[test]
    fn avaliar_nao_repete_o_aviso_do_mesmo_episodio() {
        let t0 = Instant::now();
        let agora = t0 + Duration::from_secs(10);
        let veredito = avaliar(t0, agora, true, false);
        assert_eq!(veredito, Veredito::Normal);
    }

    #[test]
    fn avaliar_volta_e_conta_quanto_ficou_parada() {
        let t0 = Instant::now();
        let agora = t0 + Duration::from_secs(12);
        let veredito = avaliar(t0, agora, true, true);
        assert_eq!(veredito, Veredito::Voltou { ficou_parada: Duration::from_secs(12) });
    }

    #[test]
    fn avaliar_abaixo_do_limite_continua_normal() {
        let t0 = Instant::now();
        let agora = t0 + Duration::from_secs(4);
        let veredito = avaliar(t0, agora, false, false);
        assert_eq!(veredito, Veredito::Normal);
    }

    #[test]
    fn lib_liga_o_vigia_da_thread_da_janela() {
        let lib = include_str!("../lib.rs");
        assert!(
            lib.contains("janela::vigia_thread::iniciar(&handle);"),
            "lib.rs deve ligar o vigia da thread da janela no boot"
        );
    }
}
