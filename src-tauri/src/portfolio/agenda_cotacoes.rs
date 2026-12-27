//! Preço sem clicar, só com o app aberto: renda variável a cada 15 min no
//! pregão (dias úteis, 10h–18h locais); Tesouro de hora em hora (o cache por
//! `Last-Modified` evita baixar os 14 MB à toa). Avisa a tela por evento.

use chrono::{Datelike, Local, NaiveDateTime, Timelike, Weekday};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager};

use super::{atualizar_cotacoes_logic, cotacoes::HttpState, TIPOS_RENDA_VARIAVEL};

pub(crate) const EVENTO_COTACOES: &str = "cotacoes-atualizadas";
const INTERVALO: std::time::Duration = std::time::Duration::from_secs(15 * 60);
const PRIMEIRA_RODADA: std::time::Duration = std::time::Duration::from_secs(60);

pub fn no_pregao(agora: NaiveDateTime) -> bool {
    !matches!(agora.weekday(), Weekday::Sat | Weekday::Sun) && (10..18).contains(&agora.hour())
}

pub fn tipos_a_cotar(agora: NaiveDateTime, ultima_tesouro: Option<NaiveDateTime>) -> Vec<&'static str> {
    let mut tipos: Vec<&'static str> = if no_pregao(agora) { TIPOS_RENDA_VARIAVEL.to_vec() } else { Vec::new() };
    if ultima_tesouro.is_none_or(|u| agora - u >= chrono::Duration::hours(1)) {
        tipos.push("tesouro_direto");
    }
    tipos
}

pub fn iniciar(app: &AppHandle, pool: SqlitePool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PRIMEIRA_RODADA).await;
        let mut ultima_tesouro: Option<NaiveDateTime> = None;
        loop {
            let agora = Local::now().naive_local();
            let tipos = tipos_a_cotar(agora, ultima_tesouro);
            if !tipos.is_empty() {
                let http = app.state::<HttpState>();
                match atualizar_cotacoes_logic(&pool, &http, Some(&tipos)).await {
                    Ok(r) => {
                        if tipos.contains(&"tesouro_direto") {
                            ultima_tesouro = Some(agora);
                        }
                        if r.atualizados > 0 {
                            let _ = app.emit(EVENTO_COTACOES, ());
                        }
                    }
                    Err(e) => tracing::warn!("cotação automática falhou: {e}"),
                }
            }
            tokio::time::sleep(INTERVALO).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn em(a: i32, m: u32, d: u32, h: u32, min: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(a, m, d).unwrap().and_hms_opt(h, min, 0).unwrap()
    }

    #[test]
    fn janela_do_pregao() {
        assert!(no_pregao(em(2026, 10, 9, 17, 59)), "sexta 17h59");
        assert!(!no_pregao(em(2026, 10, 9, 18, 0)), "sexta 18h00");
        assert!(!no_pregao(em(2026, 10, 10, 11, 0)), "sábado");
        assert!(!no_pregao(em(2026, 10, 12, 9, 59)), "segunda antes das 10h");
        assert!(no_pregao(em(2026, 10, 12, 10, 0)));
    }

    #[test]
    fn tesouro_de_hora_em_hora_e_renda_variavel_so_no_pregao() {
        let sabado = em(2026, 10, 10, 11, 0);
        assert_eq!(tipos_a_cotar(sabado, None), vec!["tesouro_direto"]);
        assert!(tipos_a_cotar(sabado, Some(em(2026, 10, 10, 10, 30))).is_empty(), "faz 30 min");
        let terca = em(2026, 10, 13, 11, 0);
        let t = tipos_a_cotar(terca, Some(em(2026, 10, 13, 10, 30)));
        assert!(t.contains(&"acao") && !t.contains(&"tesouro_direto"));
        assert!(tipos_a_cotar(terca, Some(em(2026, 10, 13, 10, 0))).contains(&"tesouro_direto"), "fez 1 hora");
    }
}
