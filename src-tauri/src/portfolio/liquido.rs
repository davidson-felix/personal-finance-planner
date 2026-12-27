//! Valor líquido de um título do Tesouro, lote a lote: custódia da B3
//! (0,20% a.a.), IOF regressivo nos primeiros 30 dias e IR regressivo pelos
//! dias de cada lote. Lote no prejuízo paga zero e não abate o ganho de
//! outro lote. Puro, em inteiros.

use chrono::NaiveDate;
use serde::Serialize;

use super::lotes::Lote;

const CUSTODIA_BP_ANO: i128 = 20;
/// Tabela regressiva do IOF (Decreto 6.306/2007), dia 1 a 29; do dia 30 em diante é zero.
const IOF_PERCENTUAL: [i64; 29] =
    [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoteLiquido {
    pub data: String,
    pub dias: i64,
    pub quantidade_micros: i64,
    pub custo_centavos: i64,
    pub bruto_centavos: i64,
    pub custodia_centavos: i64,
    pub iof_centavos: i64,
    pub ir_centavos: i64,
    pub liquido_centavos: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Liquido {
    pub bruto_centavos: i64,
    pub custodia_centavos: i64,
    pub iof_centavos: i64,
    pub ir_centavos: i64,
    pub liquido_centavos: i64,
    pub lotes: Vec<LoteLiquido>,
}

pub fn aliquota_ir_bp(dias: i64) -> i64 {
    match dias {
        ..=180 => 2250,
        181..=360 => 2000,
        361..=720 => 1750,
        _ => 1500,
    }
}

pub fn iof_percentual(dias: i64) -> i64 {
    let dia = dias.max(1);
    if dia >= 30 {
        0
    } else {
        IOF_PERCENTUAL[(dia - 1) as usize]
    }
}

fn lote_liquido(lote: &Lote, preco_centavos: i64, hoje: NaiveDate) -> LoteLiquido {
    let dias = (hoje - lote.data).num_days().max(0);
    let bruto = (preco_centavos as i128 * lote.quantidade_micros as i128 / 1_000_000) as i64;
    let custodia = (bruto as i128 * CUSTODIA_BP_ANO * dias as i128 / (10_000 * 365)) as i64;
    let ganho = bruto - lote.custo_centavos - custodia;
    let (iof, ir) = if ganho <= 0 {
        (0, 0)
    } else {
        let iof = ganho * iof_percentual(dias) / 100;
        let ir = ((ganho - iof) as i128 * aliquota_ir_bp(dias) as i128 / 10_000) as i64;
        (iof, ir)
    };
    LoteLiquido {
        data: lote.data.format("%Y-%m-%d").to_string(),
        dias,
        quantidade_micros: lote.quantidade_micros,
        custo_centavos: lote.custo_centavos,
        bruto_centavos: bruto,
        custodia_centavos: custodia,
        iof_centavos: iof,
        ir_centavos: ir,
        liquido_centavos: bruto - custodia - iof - ir,
    }
}

pub fn calcular(lotes: &[Lote], preco_centavos: i64, hoje: NaiveDate) -> Liquido {
    let lotes: Vec<LoteLiquido> = lotes.iter().map(|l| lote_liquido(l, preco_centavos, hoje)).collect();
    let soma = |f: fn(&LoteLiquido) -> i64| lotes.iter().map(f).sum::<i64>();
    Liquido {
        bruto_centavos: soma(|l| l.bruto_centavos),
        custodia_centavos: soma(|l| l.custodia_centavos),
        iof_centavos: soma(|l| l.iof_centavos),
        ir_centavos: soma(|l| l.ir_centavos),
        liquido_centavos: soma(|l| l.liquido_centavos),
        lotes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portfolio::lotes::Lote;

    fn d(a: i32, m: u32, dia: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(a, m, dia).unwrap()
    }
    fn lote(data: NaiveDate, q: i64, custo: i64) -> Lote {
        Lote { data, quantidade_micros: q, custo_centavos: custo, movimentacao_id: 0 }
    }

    #[test]
    fn caso_sintetico_quatro_lotes_soma_custodia_e_ir() {
        // Fixture sintética: preço R$1.000,00; 3 lotes com ganho (>30 dias) e 1 lote no prejuízo.
        let preco = 100_000;
        let lotes = vec![
            lote(d(2026, 7, 2), 200_000, 18_000),
            lote(d(2026, 8, 1), 200_000, 18_500),
            lote(d(2026, 9, 1), 200_000, 19_000),
            lote(d(2026, 10, 6), 400_000, 42_000),
        ];
        let l = calcular(&lotes, preco, d(2026, 10, 10));
        assert_eq!(l.bruto_centavos, 100_000);
        assert_eq!(l.custodia_centavos, 21);
        assert_eq!(l.iof_centavos, 0);
        assert_eq!(l.ir_centavos, 1_006);
        assert_eq!(l.liquido_centavos, 98_973);
        assert_eq!(l.lotes[3].ir_centavos, 0, "lote de 06/10 está no prejuízo");
        assert_eq!(l.lotes.len(), 4);
    }

    #[test]
    fn lote_no_prejuizo_nao_abate_o_lucro_de_outro() {
        let lotes = vec![lote(d(2026, 1, 1), 1_000_000, 100_000), lote(d(2026, 1, 1), 1_000_000, 200_000)];
        let l = calcular(&lotes, 150_000, d(2026, 12, 31));
        assert!(l.lotes[0].ir_centavos > 0);
        assert_eq!(l.lotes[1].ir_centavos, 0);
        assert_eq!(l.ir_centavos, l.lotes[0].ir_centavos);
    }

    #[test]
    fn iof_no_dia_4_pega_86_por_cento_do_ganho() {
        assert_eq!(iof_percentual(4), 86);
        let l = calcular(&[lote(d(2026, 10, 6), 1_000_000, 100_000)], 110_000, d(2026, 10, 10));
        let ganho = 10_000 - l.lotes[0].custodia_centavos;
        assert_eq!(l.lotes[0].iof_centavos, ganho * 86 / 100);
    }

    #[test]
    fn iof_some_do_dia_30_em_diante_e_dia_0_conta_como_1() {
        assert_eq!(iof_percentual(0), 96);
        assert_eq!(iof_percentual(1), 96);
        assert_eq!(iof_percentual(29), 3);
        assert_eq!(iof_percentual(30), 0);
    }

    #[test]
    fn faixas_de_ir_nas_fronteiras() {
        assert_eq!(aliquota_ir_bp(180), 2250);
        assert_eq!(aliquota_ir_bp(181), 2000);
        assert_eq!(aliquota_ir_bp(360), 2000);
        assert_eq!(aliquota_ir_bp(361), 1750);
        assert_eq!(aliquota_ir_bp(720), 1750);
        assert_eq!(aliquota_ir_bp(721), 1500);
    }

    #[test]
    fn somas_batem_com_os_lotes() {
        let lotes = vec![lote(d(2025, 1, 2), 500_000, 40_000), lote(d(2026, 3, 2), 500_000, 45_000)];
        let l = calcular(&lotes, 100_000, d(2026, 10, 10));
        assert_eq!(l.bruto_centavos, l.lotes.iter().map(|x| x.bruto_centavos).sum::<i64>());
        assert_eq!(l.liquido_centavos, l.bruto_centavos - l.custodia_centavos - l.iof_centavos - l.ir_centavos);
    }
}
