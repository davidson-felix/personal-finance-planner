//! Decisão da triagem: função pura, sem disco nem banco (spec §6, em ordem).
//! Quem chama já resolveu regra, histórico e duplicados.

use super::nome::{exibicao_do_destinatario, nome_base};
use crate::scanner::descoberta::MESES;
use chrono::{Datelike, Duration, NaiveDate};

pub const JANELA_DIAS: i64 = 45;

#[derive(Debug, Clone, PartialEq)]
pub enum Leitura {
    /// O OCR ainda não passou por este arquivo (ou o cache é de outro arquivo).
    NaoLida,
    Falhou,
    Lida {
        valor_centavos: Option<i64>,
        data_pagamento: Option<NaiveDate>,
        destinatario: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum TipoRegra {
    Gasto { categoria: String },
    NaoGasto,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegraAplicada {
    pub nome: String,
    pub tipo: TipoRegra,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Visto {
    pub arquivo: String,
    pub data: NaiveDate,
}

#[derive(Debug, Clone)]
pub struct Entrada<'a> {
    pub stem: &'a str,
    pub ainda_chegando: bool,
    pub leitura: &'a Leitura,
    pub chegada: NaiveDate,
    pub hoje: NaiveDate,
    pub regra: Option<&'a RegraAplicada>,
    pub maior_ja_pago: Option<i64>,
    pub duplicado_hash: Option<&'a Visto>,
    pub possivel_duplicado: Option<&'a str>,
    /// O hash tem um `desfazer` mais recente que qualquer `mover` ativo: o usuário já mandou voltar.
    pub desfeito: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Destino {
    Ignorar,
    /// `descartavel`: cópia de outro comprovante (travas 2, 6 e 7); na tela
    /// a ação secundária vira "Mandar para a Lixeira" (spec §8).
    Revisar {
        motivo: String,
        descartavel: bool,
    },
    Gasto {
        ano: String,
        mes: String,
        categoria: String,
        nome_base: String,
    },
    NaoGasto {
        ano: String,
        mes: String,
        nome_base: String,
    },
}

pub fn mes_de(data: NaiveDate) -> (String, String) {
    (format!("{:04}", data.year()), MESES[data.month0() as usize].to_string())
}

pub fn data_br(data: NaiveDate) -> String {
    data.format("%d/%m/%Y").to_string()
}

fn revisar(motivo: impl Into<String>) -> Destino {
    Destino::Revisar { motivo: motivo.into(), descartavel: false }
}

/// Revisar uma cópia: o usuário pode mandá-la para a Lixeira.
fn revisar_copia(motivo: impl Into<String>) -> Destino {
    Destino::Revisar { motivo: motivo.into(), descartavel: true }
}

pub fn decidir(e: &Entrada) -> Destino {
    if e.ainda_chegando {
        return Destino::Ignorar;
    }
    if e.stem.contains(".sync-conflict") {
        return revisar_copia("Conflito do Syncthing");
    }
    if e.desfeito {
        return revisar("Desfeito, escolha de novo");
    }
    let Leitura::Lida { valor_centavos, data_pagamento, destinatario } = e.leitura else {
        return revisar(if *e.leitura == Leitura::NaoLida { "Aguardando leitura" } else { "Leitura indisponível" });
    };
    let Some(data) = *data_pagamento else {
        return revisar("Data ilegível");
    };
    if data > e.hoje || data < e.chegada - Duration::days(JANELA_DIAS) {
        return revisar(format!("Data fora do esperado ({})", data_br(data)));
    }
    if let Some(v) = e.duplicado_hash {
        return revisar_copia(format!("Duplicado de {} ({})", v.arquivo, data_br(v.data)));
    }
    if let Some(arquivo) = e.possivel_duplicado {
        return revisar_copia(format!("Possível duplicado de {arquivo}"));
    }
    let Some(valor) = *valor_centavos else {
        return revisar("Valor ilegível");
    };
    if valor <= 0 {
        return revisar("Valor não lido");
    }
    let Some(regra) = e.regra else {
        return revisar(if destinatario.is_some() { "Destinatário novo" } else { "Destinatário ilegível" });
    };
    let exibicao = destinatario.as_deref().map(exibicao_do_destinatario).unwrap_or_else(|| regra.nome.clone());
    let nome = nome_base(e.stem, Some(&exibicao));
    let (ano, mes) = mes_de(data);
    match &regra.tipo {
        TipoRegra::NaoGasto => Destino::NaoGasto { ano, mes, nome_base: nome },
        TipoRegra::Gasto { categoria } => {
            if let Some(maior) = e.maior_ja_pago.filter(|m| *m > 0) {
                if valor > 2 * maior {
                    let vezes = format!("{:.1}", valor as f64 / maior as f64).replace('.', ",");
                    return revisar(format!(
                        "{} é {vezes}x o maior já pago a {}",
                        crate::scanner::consolidacao::fmt_brl(valor),
                        regra.nome
                    ));
                }
            }
            Destino::Gasto { ano, mes, categoria: categoria.clone(), nome_base: nome }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }
    fn lida(valor: Option<i64>, data: Option<&str>, dest: Option<&str>) -> Leitura {
        Leitura::Lida { valor_centavos: valor, data_pagamento: data.map(d), destinatario: dest.map(String::from) }
    }
    fn gasto(cat: &str) -> RegraAplicada {
        RegraAplicada { nome: "Ifood".into(), tipo: TipoRegra::Gasto { categoria: cat.into() } }
    }
    fn base<'a>(leitura: &'a Leitura, regra: Option<&'a RegraAplicada>) -> Entrada<'a> {
        Entrada {
            stem: "IMG-20261010-WA0094",
            ainda_chegando: false,
            leitura,
            chegada: d("2026-10-10"),
            hoje: d("2026-10-11"),
            regra,
            maior_ja_pago: Some(10_000),
            duplicado_hash: None,
            possivel_duplicado: None,
            desfeito: false,
        }
    }
    fn motivo(dest: Destino) -> String {
        match dest {
            Destino::Revisar { motivo, .. } => motivo,
            outro => panic!("esperava Revisar, veio {outro:?}"),
        }
    }

    #[test]
    fn t01_ainda_chegando_ignora() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let e = Entrada { ainda_chegando: true, ..base(&l, Some(&r)) };
        assert_eq!(decidir(&e), Destino::Ignorar);
    }

    #[test]
    fn t02_conflito_do_syncthing() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let e = Entrada { stem: "iFood.sync-conflict-20261010-1", ..base(&l, Some(&r)) };
        assert_eq!(motivo(decidir(&e)), "Conflito do Syncthing");
    }

    fn descartavel(dest: Destino) -> bool {
        matches!(dest, Destino::Revisar { descartavel: true, .. })
    }

    #[test]
    fn so_copias_de_outro_comprovante_sao_descartaveis() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let v = Visto { arquivo: "iFood pago.jpg".into(), data: d("2026-10-10") };
        let conflito = Entrada { stem: "iFood.sync-conflict-20261010-1", ..base(&l, Some(&r)) };
        let por_hash = Entrada { duplicado_hash: Some(&v), ..base(&l, Some(&r)) };
        let possivel = Entrada { possivel_duplicado: Some("iFood pago.jpg"), ..base(&l, Some(&r)) };
        for e in [conflito, por_hash, possivel] {
            assert!(descartavel(decidir(&e)), "{}", motivo(decidir(&e)));
        }
        let falhou = Leitura::Falhou;
        assert!(!descartavel(decidir(&base(&falhou, None))));
        assert!(!descartavel(decidir(&base(&l, None))), "destinatário novo");
        let desfeito = Entrada { desfeito: true, ..base(&l, Some(&r)) };
        assert!(!descartavel(decidir(&desfeito)));
    }

    #[test]
    fn t03_leitura_falhou() {
        let l = Leitura::Falhou;
        assert_eq!(motivo(decidir(&base(&l, None))), "Leitura indisponível");
    }

    #[test]
    fn arquivo_ainda_nao_lido_aguarda_leitura() {
        let l = Leitura::NaoLida;
        assert_eq!(motivo(decidir(&base(&l, None))), "Aguardando leitura");
        assert!(!descartavel(decidir(&base(&l, None))));
    }

    #[test]
    fn t04_sem_data_nao_move() {
        let l = lida(Some(9691), None, Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        assert_eq!(motivo(decidir(&base(&l, Some(&r)))), "Data ilegível");
    }

    #[test]
    fn t05_data_no_futuro_e_antiga_demais() {
        let r = gasto("Alimentação");
        let futuro = lida(Some(9691), Some("2026-10-12"), Some("IFOOD.COM"));
        assert_eq!(motivo(decidir(&base(&futuro, Some(&r)))), "Data fora do esperado (12/10/2026)");
        let antiga = lida(Some(9691), Some("2026-08-25"), Some("IFOOD.COM")); // 46 dias antes da chegada
        assert_eq!(motivo(decidir(&base(&antiga, Some(&r)))), "Data fora do esperado (25/08/2026)");
    }

    #[test]
    fn t05b_exatamente_45_dias_passa() {
        let r = gasto("Alimentação");
        let l = lida(Some(9691), Some("2026-08-26"), Some("IFOOD.COM"));
        assert!(matches!(decidir(&base(&l, Some(&r))), Destino::Gasto { .. }));
    }

    #[test]
    fn t06_duplicado_por_hash() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let v = Visto { arquivo: "iFood pago.jpg".into(), data: d("2026-10-10") };
        let e = Entrada { duplicado_hash: Some(&v), ..base(&l, Some(&r)) };
        assert_eq!(motivo(decidir(&e)), "Duplicado de iFood pago.jpg (10/10/2026)");
    }

    #[test]
    fn t07_possivel_duplicado() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let e = Entrada { possivel_duplicado: Some("iFood pago.jpg"), ..base(&l, Some(&r)) };
        assert_eq!(motivo(decidir(&e)), "Possível duplicado de iFood pago.jpg");
    }

    #[test]
    fn t08_sem_valor() {
        let l = lida(None, Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        assert_eq!(motivo(decidir(&base(&l, Some(&r)))), "Valor ilegível");
    }

    #[test]
    fn t08b_valor_zero_ou_negativo_nao_move() {
        let r = gasto("Alimentação");
        for valor in [0, -100] {
            let l = lida(Some(valor), Some("2026-10-10"), Some("IFOOD.COM"));
            assert_eq!(motivo(decidir(&base(&l, Some(&r)))), "Valor não lido", "{valor}");
        }
    }

    #[test]
    fn mes_de_segue_o_calendario() {
        let meses: Vec<String> = (1..=12).map(|m| mes_de(NaiveDate::from_ymd_opt(2026, m, 1).unwrap()).1).collect();
        assert_eq!(meses, ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"]);
    }

    #[test]
    fn t09_destinatario_novo_e_ilegivel() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        assert_eq!(motivo(decidir(&base(&l, None))), "Destinatário novo");
        let sem = lida(Some(9691), Some("2026-10-10"), None);
        assert_eq!(motivo(decidir(&base(&sem, None))), "Destinatário ilegível");
    }

    #[test]
    fn t10_nao_gasto() {
        let l = lida(Some(500_000), Some("2026-10-10"), Some("EXA"));
        let r = RegraAplicada { nome: "EXA".into(), tipo: TipoRegra::NaoGasto };
        assert_eq!(
            decidir(&base(&l, Some(&r))),
            Destino::NaoGasto { ano: "2026".into(), mes: "OUT".into(), nome_base: "EXA pago".into() }
        );
    }

    #[test]
    fn t11_dobro_exato_passa_e_um_centavo_a_mais_pede_confirmacao() {
        let r = gasto("Alimentação");
        let dobro = lida(Some(20_000), Some("2026-10-10"), Some("IFOOD.COM"));
        assert!(matches!(decidir(&base(&dobro, Some(&r))), Destino::Gasto { .. }));
        let acima = lida(Some(20_001), Some("2026-10-10"), Some("IFOOD.COM"));
        assert_eq!(motivo(decidir(&base(&acima, Some(&r)))), "R$ 200,01 é 2,0x o maior já pago a Ifood");
    }

    #[test]
    fn t11b_sem_historico_nao_pede_confirmacao() {
        let r = gasto("Alimentação");
        let l = lida(Some(999_999), Some("2026-10-10"), Some("IFOOD.COM"));
        let e = Entrada { maior_ja_pago: None, ..base(&l, Some(&r)) };
        assert!(matches!(decidir(&e), Destino::Gasto { .. }));
    }

    #[test]
    fn t12_gasto_com_nome_digitado_e_generico() {
        let r = gasto("Alimentação");
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM *AGENCIA"));
        assert_eq!(
            decidir(&base(&l, Some(&r))),
            Destino::Gasto {
                ano: "2026".into(),
                mes: "OUT".into(),
                categoria: "Alimentação".into(),
                nome_base: "Ifood pago".into()
            }
        );
        let e = Entrada { stem: "iFood", ..base(&l, Some(&r)) };
        assert!(matches!(decidir(&e), Destino::Gasto { nome_base, .. } if nome_base == "iFood pago"));
    }

    #[test]
    fn pix_de_31_10_chegando_em_01_11_vai_para_outubro() {
        let r = gasto("Alimentação");
        let l = lida(Some(9691), Some("2026-10-31"), Some("IFOOD.COM"));
        let e = Entrada { chegada: d("2026-11-01"), hoje: d("2026-11-01"), ..base(&l, Some(&r)) };
        assert!(matches!(decidir(&e), Destino::Gasto { mes, .. } if mes == "OUT"));
    }

    #[test]
    fn fmt_brl_formata_milhar_e_negativo() {
        use crate::scanner::consolidacao::fmt_brl;
        assert_eq!(fmt_brl(123_456), "R$ 1.234,56");
        assert_eq!(fmt_brl(5), "R$ 0,05");
        assert_eq!(fmt_brl(-123_456), "-R$ 1.234,56");
        assert_eq!(fmt_brl(-5), "-R$ 0,05");
    }

    #[test]
    fn desfeito_vai_para_revisar_mesmo_com_regra_conhecida() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let e = Entrada { desfeito: true, ..base(&l, Some(&r)) };
        assert_eq!(motivo(decidir(&e)), "Desfeito, escolha de novo");
    }

    #[test]
    fn desfeito_ainda_chegando_continua_ignorado() {
        let l = lida(Some(9691), Some("2026-10-10"), Some("IFOOD.COM"));
        let r = gasto("Alimentação");
        let e = Entrada { desfeito: true, ainda_chegando: true, ..base(&l, Some(&r)) };
        assert_eq!(decidir(&e), Destino::Ignorar);
    }
}
