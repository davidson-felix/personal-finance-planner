//! Conferências sobre os valores oficiais — nenhuma delas troca o número
//! mostrado, só avisa.
//!
//! - **Regra da poupança** (Lei 8.177/91, art. 12, redação da Lei
//!   12.703/12): com a Selic meta acima de 8,5% ao ano, a poupança rende
//!   0,5% ao mês + TR; com 8,5% ou menos, 70% da Selic meta ao ano,
//!   mensalizada, + TR. A série oficial (SGS 195) já traz a TR embutida, e
//!   é ela que a tela usa; aqui só se confere que o valor publicado cabe na
//!   regra (base ≤ oficial ≤ base + folga para a TR). Fora disso, aviso no log.
//! - **Desatualizada**: valor de referência com mais de 5 dias úteis. Dias
//!   úteis contados só por dia da semana (sem calendário de feriados): num
//!   feriado nacional o aviso pode chegar um dia antes — do lado seguro.

use chrono::{Datelike, NaiveDate, Weekday};

use crate::calculadoras::taxa::{dividir, TaxaMensal};

/// Selic meta acima disto (8,5% a.a.) → poupança de 0,5% ao mês + TR.
const SELIC_LIMITE_DA_REGRA_MICRO_PCT: i64 = 8_500_000;
/// 0,5% ao mês.
const POUPANCA_SELIC_ALTA_MICRO_PCT: i64 = 500_000;
/// 70% da Selic meta, em milésimos.
const PARCELA_DA_SELIC_POR_MIL: i128 = 700;
/// A 195 é publicada com 4 casas de %: meio passo da última casa (0,00005%).
const TOLERANCIA_ARREDONDAMENTO_MICRO_PCT: i64 = 50;
/// Folga para a TR, que se soma à base (0,5 ponto percentual ao mês).
const FOLGA_TR_MICRO_PCT: i64 = 500_000;
/// Mais que isto de dias úteis desde a data de referência = desatualizada.
const DIAS_UTEIS_ATE_DESATUALIZAR: i64 = 5;

/// Remuneração básica da poupança ao mês (sem a TR) para a Selic meta dada.
fn base_legal_mensal_micro_pct(selic_meta_micro_pct: i64) -> i64 {
    if selic_meta_micro_pct > SELIC_LIMITE_DA_REGRA_MICRO_PCT {
        return POUPANCA_SELIC_ALTA_MICRO_PCT;
    }
    let setenta_por_cento = dividir(i128::from(selic_meta_micro_pct) * PARCELA_DA_SELIC_POR_MIL, 1_000);
    TaxaMensal::de_anual_micro_pct(i64::try_from(setenta_por_cento).unwrap_or(i64::MAX)).em_micro_pct()
}

/// `Some(motivo)` quando a poupança publicada não cabe na regra legal.
pub(super) fn divergencia_poupanca(oficial_micro_pct: i64, selic_meta_micro_pct: i64) -> Option<String> {
    let base = base_legal_mensal_micro_pct(selic_meta_micro_pct);
    let minimo = base - TOLERANCIA_ARREDONDAMENTO_MICRO_PCT;
    let maximo = base + FOLGA_TR_MICRO_PCT;
    (!(minimo..=maximo).contains(&oficial_micro_pct)).then(|| {
        format!(
            "poupança oficial {oficial_micro_pct} µ% fora da regra (base {base} µ% com Selic meta {selic_meta_micro_pct} µ%, \
             aceito de {minimo} a {maximo})"
        )
    })
}

/// Dias de segunda a sexta em `(de, ate]`; 0 se `ate ≤ de`.
fn dias_uteis_entre(de: NaiveDate, ate: NaiveDate) -> i64 {
    de.iter_days()
        .skip(1)
        .take_while(|d| *d <= ate)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .count() as i64
}

pub(super) fn esta_desatualizada(data_referencia: NaiveDate, hoje: NaiveDate) -> bool {
    dias_uteis_entre(data_referencia, hoje) > DIAS_UTEIS_ATE_DESATUALIZAR
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dia(texto: &str) -> NaiveDate {
        NaiveDate::parse_from_str(texto, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn selic_acima_de_8_5_da_base_de_meio_por_cento_ao_mes() {
        assert_eq!(base_legal_mensal_micro_pct(13_750_000), 500_000);
        assert_eq!(base_legal_mensal_micro_pct(8_510_000), 500_000);
    }

    #[test]
    fn selic_ate_8_5_da_70_por_cento_mensalizados_e_a_fronteira_fica_nessa_faixa() {
        // 8,5% × 0,7 = 5,95% a.a. → (1,0595)^(1/12) − 1 = 0,482804% a.m.
        let fronteira = base_legal_mensal_micro_pct(8_500_000);
        assert!((fronteira - 482_804).abs() <= 1, "{fronteira}");
        assert!(fronteira < 500_000, "na fronteira vale a regra dos 70%");
        // 2% × 0,7 = 1,4% a.a. → 0,115925% a.m.
        let baixa = base_legal_mensal_micro_pct(2_000_000);
        assert!((baixa - 115_925).abs() <= 1, "{baixa}");
    }

    #[test]
    fn poupanca_publicada_com_tr_cabe_na_regra_e_valor_estranho_diverge() {
        // SGS 195 em 24/09/2026 com a Selic meta de 13,75%: 0,6654% = 0,5% + TR.
        assert_eq!(divergencia_poupanca(665_400, 13_750_000), None);
        assert_eq!(divergencia_poupanca(500_000, 13_750_000), None, "TR zero");
        assert!(divergencia_poupanca(482_804, 13_750_000).is_some(), "abaixo da base");
        assert!(divergencia_poupanca(1_200_000, 13_750_000).is_some(), "TR implausível");
        assert!(divergencia_poupanca(665_400, 2_000_000).is_some(), "Selic de 2%: base 0,116%, teto 0,616%");
    }

    #[test]
    fn dias_uteis_ignoram_fim_de_semana() {
        // Quinta 24/09/2026 → domingo 27: só a sexta.
        assert_eq!(dias_uteis_entre(dia("2026-09-24"), dia("2026-09-27")), 1);
        assert_eq!(dias_uteis_entre(dia("2026-09-24"), dia("2026-09-24")), 0);
        assert_eq!(dias_uteis_entre(dia("2026-09-27"), dia("2026-09-24")), 0);
        assert_eq!(dias_uteis_entre(dia("2026-09-18"), dia("2026-09-28")), 6);
    }

    #[test]
    fn mais_de_cinco_dias_uteis_marca_desatualizada() {
        let quinta = dia("2026-09-24");
        assert!(!esta_desatualizada(quinta, dia("2026-10-01")), "5 dias úteis ainda vale");
        assert!(esta_desatualizada(quinta, dia("2026-10-02")), "6 dias úteis");
    }

    #[test]
    fn propriedade_dias_uteis_entre_com_sorteio_e_casos_fixos() {
        use crate::calculadoras::sorteio::Sorteio;

        let base = dia("2026-01-01");
        let fim = dia("2028-12-31");
        let total_dias = (fim - base).num_days();

        let mut s = Sorteio::novo(42);
        for _ in 0..300 {
            let d1 = base + chrono::Duration::days(s.entre(0, total_dias));
            let d2 = base + chrono::Duration::days(s.entre(0, total_dias));
            let esperado = if d2 <= d1 {
                0
            } else {
                d1.iter_days()
                    .skip(1)
                    .take_while(|d| *d <= d2)
                    .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
                    .count() as i64
            };
            assert_eq!(dias_uteis_entre(d1, d2), esperado, "par {d1} -> {d2}");
        }

        assert_eq!(dias_uteis_entre(dia("2026-12-31"), dia("2027-01-04")), 2);
        assert_eq!(dias_uteis_entre(dia("2028-02-28"), dia("2028-03-01")), 2);
    }

    #[test]
    fn base_legal_mensal_propriedade_monotona_e_teto_acima_do_limite() {
        use crate::calculadoras::sorteio::Sorteio;

        let mut s = Sorteio::novo(42);
        let mut selics: Vec<i64> = (0..300).map(|_| s.entre(0, 8_500_000)).collect();
        selics.sort_unstable();

        let mut anterior = 0;
        for selic in selics {
            let base = base_legal_mensal_micro_pct(selic);
            assert!(base >= anterior, "não cai: {base} >= {anterior} para selic {selic}");
            assert!(base < 500_000, "abaixo de 500.000: {base} para selic {selic}");
            anterior = base;
        }

        for selic in [8_500_001, 8_500_050, 9_000_000, 13_750_000, 50_000_000] {
            assert_eq!(base_legal_mensal_micro_pct(selic), 500_000, "acima de 8.5% é 500.000 exato");
        }
    }
}
