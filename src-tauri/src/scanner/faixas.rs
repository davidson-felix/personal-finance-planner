//! Faixas de pagamento de uma conta: quanto custa pagar até cada data.
//! Produzidas pelo `extrator_valores.py` (schema 5, `avaliar_faixas`) e
//! guardadas em `valores_extraidos.faixas_json` (migração 0020) já em
//! centavos, no mesmo formato camelCase que vai para a UI
//! (`FaixaPagamento` em `src/types/domain.ts`).
//!
//! Semântica: pagar até `ate` custa `valor_centavos`. `normal` = valor cheio
//! até o vencimento; `desconto` = antes dele; `encargo` = depois dele
//! (`ate = None` = sem limite impresso). Encargo percentual ou juros por dia
//! nunca viram número aqui: ficam em `regra`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TipoFaixa {
    Desconto,
    Normal,
    Encargo,
}

/// Encargo que o documento descreve mas que depende do dia do pagamento.
/// Só os campos impressos no documento vêm preenchidos.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegraEncargo {
    /// Multa em pontos-base (2% = 200).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multa_bp: Option<i64>,
    /// Juros ao mês em pontos-base (1% a.m. = 100).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub juros_mes_bp: Option<i64>,
    /// Juros ao dia em partes por milhão (0,033% ao dia = 330) — Claro.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub juros_dia_ppm: Option<i64>,
    /// Juros ao dia com valor impresso em reais, já em centavos.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub juros_dia_centavos: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaixaPagamento {
    /// `aaaa-mm-dd` ou `None` (sem limite).
    pub ate: Option<String>,
    pub valor_centavos: i64,
    pub tipo: TipoFaixa,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regra: Option<RegraEncargo>,
}

/// Texto da coluna `faixas_json` → faixas. JSON inválido (coluna mexida à
/// mão) vira `None`, nunca derruba a leitura do mês.
pub fn de_json(texto: Option<&str>) -> Option<Vec<FaixaPagamento>> {
    texto.and_then(|t| serde_json::from_str(t).ok())
}

/// Faixas → texto da coluna `faixas_json` (`None` e lista vazia = NULL).
pub fn para_json(faixas: Option<&[FaixaPagamento]>) -> Option<String> {
    faixas.filter(|f| !f.is_empty()).and_then(|f| serde_json::to_string(f).ok())
}

/// Determina o valor devido atual em centavos na data `hoje` (formato `AAAA-MM-DD`).
/// Porte puro de `valorDevido` (`src/lib/faixas.ts:58`).
pub fn valor_devido(faixas: Option<&[FaixaPagamento]>, hoje: &str) -> Option<i64> {
    let faixas = faixas?;
    if faixas.is_empty() {
        return None;
    }
    let mut ordenadas: Vec<&FaixaPagamento> = faixas.iter().collect();
    ordenadas.sort_by(|a, b| match (&a.ate, &b.ate) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(da), Some(db)) => da.cmp(db),
    });

    let mut idx = None;
    for (i, f) in ordenadas.iter().enumerate() {
        if f.ate.as_deref().is_none_or(|ate| hoje <= ate) {
            idx = Some(i);
            break;
        }
    }
    let idx = idx.unwrap_or(ordenadas.len() - 1);
    Some(ordenadas[idx].valor_centavos)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_em_camel_case_sem_regra_ausente() {
        let faixas = vec![
            FaixaPagamento {
                ate: Some("2025-12-10".into()),
                valor_centavos: 20000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento {
                ate: None,
                valor_centavos: 10000,
                tipo: TipoFaixa::Encargo,
                regra: Some(RegraEncargo { multa_bp: Some(200), juros_dia_ppm: Some(330), ..Default::default() }),
            },
        ];
        let json = para_json(Some(&faixas)).unwrap();
        assert_eq!(
            json,
            r#"[{"ate":"2025-12-10","valorCentavos":20000,"tipo":"normal"},{"ate":null,"valorCentavos":10000,"tipo":"encargo","regra":{"multaBp":200,"jurosDiaPpm":330}}]"#
        );
        assert_eq!(de_json(Some(&json)), Some(faixas));
    }

    #[test]
    fn vazio_vira_null_e_json_invalido_vira_none() {
        assert_eq!(para_json(Some(&[])), None);
        assert_eq!(para_json(None), None);
        assert_eq!(de_json(Some("não é json")), None);
        assert_eq!(de_json(None), None);
    }

    #[test]
    fn valor_devido_vazio_ou_none_retorna_none() {
        assert_eq!(valor_devido(None, "2026-05-10"), None);
        assert_eq!(valor_devido(Some(&[]), "2026-05-10"), None);
    }

    #[test]
    fn valor_devido_faixa_unica_sem_data_limite() {
        let faixas = vec![FaixaPagamento { ate: None, valor_centavos: 15000, tipo: TipoFaixa::Normal, regra: None }];
        assert_eq!(valor_devido(Some(&faixas), "2026-09-28"), Some(15000));
    }

    #[test]
    fn valor_devido_faixa_unica_com_data_limite() {
        let faixas = vec![FaixaPagamento {
            ate: Some("2026-10-15".into()),
            valor_centavos: 8990,
            tipo: TipoFaixa::Normal,
            regra: None,
        }];
        assert_eq!(valor_devido(Some(&faixas), "2026-10-14"), Some(8990));
        assert_eq!(valor_devido(Some(&faixas), "2026-10-15"), Some(8990));
        assert_eq!(valor_devido(Some(&faixas), "2026-10-16"), Some(8990));
    }

    #[test]
    fn valor_devido_virada_de_dia_com_desconto_clube() {
        let faixas = vec![
            FaixaPagamento {
                ate: Some("2025-12-05".into()),
                valor_centavos: 19000,
                tipo: TipoFaixa::Desconto,
                regra: None,
            },
            FaixaPagamento {
                ate: Some("2025-12-10".into()),
                valor_centavos: 20000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento {
                ate: Some("2025-12-18".into()),
                valor_centavos: 20000,
                tipo: TipoFaixa::Encargo,
                regra: None,
            },
        ];
        // Antes do fim do desconto
        assert_eq!(valor_devido(Some(&faixas), "2025-12-04"), Some(19000));
        // No último dia do desconto (hoje == ate)
        assert_eq!(valor_devido(Some(&faixas), "2025-12-05"), Some(19000));
        // No dia seguinte ao desconto (hoje = ate + 1 passa para próxima)
        assert_eq!(valor_devido(Some(&faixas), "2025-12-06"), Some(20000));
        // No vencimento normal
        assert_eq!(valor_devido(Some(&faixas), "2025-12-10"), Some(20000));
        // Após vencimento normal
        assert_eq!(valor_devido(Some(&faixas), "2025-12-11"), Some(20000));
        // Passou de todas
        assert_eq!(valor_devido(Some(&faixas), "2025-12-19"), Some(20000));
    }

    #[test]
    fn valor_devido_multa_encargo_sem_data_limite() {
        let faixas = vec![
            FaixaPagamento {
                ate: Some("2026-05-20".into()),
                valor_centavos: 8000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento { ate: None, valor_centavos: 10000, tipo: TipoFaixa::Encargo, regra: None },
        ];
        assert_eq!(valor_devido(Some(&faixas), "2026-05-19"), Some(8000));
        assert_eq!(valor_devido(Some(&faixas), "2026-05-20"), Some(8000));
        assert_eq!(valor_devido(Some(&faixas), "2026-05-21"), Some(10000));
    }

    #[test]
    fn valor_devido_lista_fora_de_ordem() {
        let faixas = vec![
            FaixaPagamento { ate: None, valor_centavos: 300, tipo: TipoFaixa::Encargo, regra: None },
            FaixaPagamento {
                ate: Some("2026-01-20".into()),
                valor_centavos: 200,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento {
                ate: Some("2026-01-10".into()),
                valor_centavos: 100,
                tipo: TipoFaixa::Desconto,
                regra: None,
            },
        ];
        assert_eq!(valor_devido(Some(&faixas), "2026-01-05"), Some(100));
        assert_eq!(valor_devido(Some(&faixas), "2026-01-15"), Some(200));
        assert_eq!(valor_devido(Some(&faixas), "2026-01-25"), Some(300));
    }

    #[test]
    fn valor_devido_virada_de_ano_31_12_para_01_01() {
        let faixas = vec![
            FaixaPagamento {
                ate: Some("2025-12-31".into()),
                valor_centavos: 1000,
                tipo: TipoFaixa::Desconto,
                regra: None,
            },
            FaixaPagamento {
                ate: Some("2026-01-01".into()),
                valor_centavos: 2000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
        ];
        assert_eq!(valor_devido(Some(&faixas), "2025-12-31"), Some(1000));
        assert_eq!(valor_devido(Some(&faixas), "2026-01-01"), Some(2000));
        assert_eq!(valor_devido(Some(&faixas), "2026-01-02"), Some(2000));
    }

    #[test]
    fn de_json_com_tipo_desconhecido_descarta_lista_inteira() {
        let json = r#"[{"ate":"2026-10-10","valorCentavos":1000,"tipo":"multa"}]"#;
        assert_eq!(de_json(Some(json)), None);
    }

    #[test]
    fn de_json_com_valor_centavos_como_string_descarta_lista_inteira() {
        let json = r#"[{"ate":"2026-10-10","valorCentavos":"100","tipo":"normal"}]"#;
        assert_eq!(de_json(Some(json)), None);
    }

    #[test]
    fn de_json_ignora_campos_extras_na_faixa_e_na_regra() {
        let json = r#"[{"ate":"2026-10-10","valorCentavos":5000,"tipo":"encargo","fonte":"x","regra":{"multaBp":200,"extra":"y"}}]"#;
        let esperado = vec![FaixaPagamento {
            ate: Some("2026-10-10".into()),
            valor_centavos: 5000,
            tipo: TipoFaixa::Encargo,
            regra: Some(RegraEncargo { multa_bp: Some(200), ..Default::default() }),
        }];
        assert_eq!(de_json(Some(json)), Some(esperado));
    }

    #[test]
    fn de_json_com_chave_ate_ausente_vira_none() {
        let json = r#"[{"valorCentavos":5000,"tipo":"normal"}]"#;
        let esperado = vec![FaixaPagamento { ate: None, valor_centavos: 5000, tipo: TipoFaixa::Normal, regra: None }];
        assert_eq!(de_json(Some(json)), Some(esperado));
    }

    #[test]
    fn propriedade_ida_e_volta_para_json_de_json() {
        struct Rng(u64);
        impl Rng {
            fn next_u64(&mut self) -> u64 {
                let mut x = self.0;
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                self.0 = x;
                x
            }
            fn gen_range(&mut self, min: i64, max: i64) -> i64 {
                let range = (max - min + 1) as u64;
                min + (self.next_u64() % range) as i64
            }
        }

        let mut rng = Rng(42);
        let tipos = [TipoFaixa::Desconto, TipoFaixa::Normal, TipoFaixa::Encargo];

        for _ in 0..500 {
            let n_faixas = rng.gen_range(1, 8) as usize;
            let mut faixas = Vec::with_capacity(n_faixas);
            for _ in 0..n_faixas {
                let ate = if rng.gen_range(0, 3) == 0 {
                    None
                } else {
                    let dia = rng.gen_range(1, 28);
                    let mes = rng.gen_range(1, 12);
                    let ano = rng.gen_range(2024, 2030);
                    Some(format!("{ano:04}-{mes:02}-{dia:02}"))
                };
                let valor_centavos = rng.gen_range(1, 100_000_000);
                let tipo = tipos[rng.gen_range(0, 2) as usize];
                let regra = if rng.gen_range(0, 2) == 0 {
                    None
                } else {
                    Some(RegraEncargo {
                        multa_bp: if rng.gen_range(0, 1) == 1 { Some(rng.gen_range(1, 1000)) } else { None },
                        juros_mes_bp: if rng.gen_range(0, 1) == 1 { Some(rng.gen_range(1, 500)) } else { None },
                        juros_dia_ppm: if rng.gen_range(0, 1) == 1 { Some(rng.gen_range(1, 1000)) } else { None },
                        juros_dia_centavos: if rng.gen_range(0, 1) == 1 { Some(rng.gen_range(1, 1000)) } else { None },
                    })
                };
                faixas.push(FaixaPagamento { ate, valor_centavos, tipo, regra });
            }

            let json = para_json(Some(&faixas)).expect("deve serializar lista válida");
            let recuperadas = de_json(Some(&json)).expect("deve desserializar json gerado");
            assert_eq!(recuperadas, faixas);
        }
    }
}
