//! Juros Compostos comparados: o mesmo fluxo (inicial + aportes mensais)
//! rendendo no CDI e na poupança, lado a lado com a taxa escolhida. As taxas
//! chegam na entrada, já lidas do Banco Central pela tela
//! (`taxas_referencia`), em milionésimos de ponto percentual — a conta
//! continua pura, sem rede. Taxa ausente = série ausente (`None`), nunca zero.
//!
//! O CDI é **bruto** (antes do IR, que depende do prazo e do produto); a
//! poupança é isenta. A taxa da poupança já é mensal (SGS 195) e entra sem
//! conversão anual → mensal.

use super::taxa::{self, TaxaMensal, MICRO_PCT_TOTAL};

/// Teto do CDI aceito: 100% ao ano, o mesmo das outras taxas da tela.
const CDI_MAXIMO_MICRO_PCT: i64 = MICRO_PCT_TOTAL;

/// Teto da poupança aceita: 10% ao mês — muito acima de qualquer valor
/// publicado; só barra lixo na entrada.
const POUPANCA_MAXIMA_MICRO_PCT: i64 = 10_000_000;

/// Um saldo acumulando com a mesma entrada, a outra taxa.
#[derive(Debug, Clone, Copy)]
struct Trilha {
    taxa: TaxaMensal,
    saldo: i128,
}

impl Trilha {
    fn avancar(&mut self, aporte: i128) -> Result<(), String> {
        self.saldo = taxa::limitar(self.saldo + self.taxa.juros(self.saldo) + aporte)?;
        Ok(())
    }
}

/// As trilhas de comparação de uma simulação (cada uma só se a taxa veio).
#[derive(Debug, Clone, Copy)]
pub(super) struct Comparacoes {
    cdi: Option<Trilha>,
    poupanca: Option<Trilha>,
}

/// Saldos das trilhas num mês, em centavos; `None` = sem taxa.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct SaldosComparados {
    pub cdi: Option<i64>,
    pub poupanca: Option<i64>,
}

fn validar(rotulo: &str, valor: Option<i64>, maximo: i64) -> Result<(), String> {
    match valor {
        Some(v) if !(0..=maximo).contains(&v) => Err(format!("{rotulo}: taxa fora da faixa aceita.")),
        _ => Ok(()),
    }
}

impl Comparacoes {
    /// Valida as taxas e abre as trilhas com o aporte inicial.
    pub(super) fn abrir(cdi_anual: Option<i64>, poupanca_mensal: Option<i64>, inicial: i128) -> Result<Self, String> {
        validar("CDI", cdi_anual, CDI_MAXIMO_MICRO_PCT)?;
        validar("Poupança", poupanca_mensal, POUPANCA_MAXIMA_MICRO_PCT)?;
        let trilha = |taxa| Trilha { taxa, saldo: inicial };
        Ok(Self {
            cdi: cdi_anual.map(|v| trilha(TaxaMensal::de_anual_micro_pct(v))),
            poupanca: poupanca_mensal.map(|v| trilha(TaxaMensal::de_mensal_micro_pct(v))),
        })
    }

    /// Um mês: cada trilha rende a própria taxa e recebe o mesmo aporte.
    pub(super) fn avancar(&mut self, aporte: i128) -> Result<(), String> {
        for trilha in [&mut self.cdi, &mut self.poupanca].into_iter().flatten() {
            trilha.avancar(aporte)?;
        }
        Ok(())
    }

    pub(super) fn saldos(&self) -> SaldosComparados {
        let centavos = |t: &Option<Trilha>| t.map(|t| taxa::para_i64(t.saldo));
        SaldosComparados { cdi: centavos(&self.cdi), poupanca: centavos(&self.poupanca) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn simular(cdi: Option<i64>, poupanca: Option<i64>, inicial: i128, aporte: i128, meses: i64) -> SaldosComparados {
        let mut c = Comparacoes::abrir(cdi, poupanca, inicial).unwrap();
        for _ in 0..meses {
            c.avancar(aporte).unwrap();
        }
        c.saldos()
    }

    #[test]
    fn sem_taxa_nao_ha_serie_nem_zero() {
        assert_eq!(simular(None, None, 500_000, 50_000, 12), SaldosComparados { cdi: None, poupanca: None });
    }

    #[test]
    fn poupanca_rende_a_taxa_mensal_publicada_sem_conversao() {
        // R$ 10.000 a 0,5% ao mês por 12 meses = 10.000 × 1,005¹² = R$ 10.616,78
        // (fórmula fechada); o juro de cada mês é arredondado ao centavo.
        let poupanca = simular(None, Some(500_000), 1_000_000, 0, 12).poupanca.unwrap();
        assert!((poupanca - 1_061_678).abs() <= 12, "{poupanca}");
    }

    #[test]
    fn cdi_anual_vira_mensal_equivalente_e_fecha_o_ano_na_taxa_cheia() {
        // R$ 10.000 a 13,65% ao ano por 12 meses ≈ R$ 11.365,00 (arredondamento mensal ao centavo).
        let s = simular(Some(13_650_000), None, 1_000_000, 0, 12);
        let cdi = s.cdi.unwrap();
        assert!((cdi - 1_136_500).abs() <= 2, "{cdi}");
    }

    #[test]
    fn taxa_fora_da_faixa_e_recusada_com_mensagem() {
        assert!(Comparacoes::abrir(Some(-1), None, 0).unwrap_err().starts_with("CDI:"));
        assert!(Comparacoes::abrir(None, Some(POUPANCA_MAXIMA_MICRO_PCT + 1), 0).unwrap_err().starts_with("Poupança:"));
    }

    #[test]
    fn limites_aceitos_e_recusados_com_rotulo() {
        assert!(Comparacoes::abrir(Some(0), None, 0).is_ok());
        assert!(Comparacoes::abrir(Some(CDI_MAXIMO_MICRO_PCT), None, 0).is_ok());
        assert!(Comparacoes::abrir(None, Some(0), 0).is_ok());
        assert!(Comparacoes::abrir(None, Some(POUPANCA_MAXIMA_MICRO_PCT), 0).is_ok());

        let err_cdi = Comparacoes::abrir(Some(CDI_MAXIMO_MICRO_PCT + 1), None, 0).unwrap_err();
        assert!(err_cdi.starts_with("CDI:"), "{err_cdi}");

        let err_poupanca = Comparacoes::abrir(None, Some(-1), 0).unwrap_err();
        assert!(err_poupanca.starts_with("Poupança:"), "{err_poupanca}");
    }

    #[test]
    fn taxa_zero_saldo_e_inicial_mais_aporte_vezes_meses_exato() {
        let inicial = 100_000;
        let aporte = 50_000;
        let meses = 24;
        let saldos = simular(Some(0), Some(0), inicial, aporte, meses);
        let esperado = i64::try_from(inicial + aporte * i128::from(meses)).unwrap();
        assert_eq!(saldos.cdi, Some(esperado));
        assert_eq!(saldos.poupanca, Some(esperado));
    }

    #[test]
    fn estouro_numa_trilha_devolve_err_sem_panico() {
        use crate::calculadoras::VALOR_MAXIMO_CENTAVOS;

        let mut c = Comparacoes::abrir(Some(CDI_MAXIMO_MICRO_PCT), None, i128::from(VALOR_MAXIMO_CENTAVOS)).unwrap();
        let mut erro = None;
        for _ in 0..1_200 {
            if let Err(e) = c.avancar(0) {
                erro = Some(e);
                break;
            }
        }
        let e = erro.expect("deve estourar ao longo de 1.200 meses a 100% a.a.");
        assert!(e.contains("limite") || e.contains("passa"), "{e}");
    }

    #[test]
    fn propriedade_cdi_tem_o_mesmo_saldo_que_regua_juros_compostos() {
        use crate::calculadoras::sorteio::Sorteio;

        let mut s = Sorteio::novo(42);
        let mut conferidos = 0;

        for _ in 0..300 {
            let inicial = s.entre(0, 100_000_000);
            let aporte = s.entre(0, 100_000_000);
            let bp = s.entre(0, 3_000);
            let meses = s.entre(1, 600);

            let mut c = Comparacoes::abrir(Some(bp * 10_000), None, i128::from(inicial)).unwrap();
            let taxa_ref = TaxaMensal::de_anual_bp(bp);
            let mut saldo_ref = i128::from(inicial);

            let mut estourou = false;
            for mes in 1..=meses {
                if c.avancar(i128::from(aporte)).is_err() {
                    estourou = true;
                    break;
                }
                match taxa::limitar(saldo_ref + taxa_ref.juros(saldo_ref) + i128::from(aporte)) {
                    Ok(novo) => saldo_ref = novo,
                    Err(_) => {
                        estourou = true;
                        break;
                    }
                }
                let cdi_saldo = c.saldos().cdi.unwrap();
                assert_eq!(
                    cdi_saldo,
                    taxa::para_i64(saldo_ref),
                    "mês {mes}: inicial={inicial}, aporte={aporte}, bp={bp}"
                );
            }
            if !estourou {
                conferidos += 1;
            }
        }
        assert!(conferidos > 0, "deve ter casos conferidos sem estouro");
    }
}
