//! Calculadoras em que um saldo cresce com aporte mensal e juros compostos:
//! Juros Compostos, Idade do Milhão e Independência Financeira. Porte de
//! `calculadoras.js` do app legado, agora em centavos inteiros.

use serde::{Deserialize, Serialize};

use super::comparacao::{Comparacoes, SaldosComparados};
use super::taxa::{self, TaxaMensal, BP_TOTAL};
use super::{entra_na_serie, validar_centavos, validar_meses, validar_positivo, validar_taxa, MESES_SERIE_MENSAL};

// ---------------------------------------------------------------- juros compostos

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JurosCompostosEntrada {
    pub inicial_centavos: i64,
    pub aporte_centavos: i64,
    pub taxa_anual_bp: i64,
    pub meses: i64,
    pub inflacao_anual_bp: i64,
    /// CDI ao ano (SGS 4389) em milionésimos de ponto percentual; ausente =
    /// sem série "No CDI". `default`: a entrada gravada no histórico não traz.
    #[serde(default)]
    pub cdi_anual_micro_pct: Option<i64>,
    /// Poupança do mês (SGS 195) em milionésimos de ponto percentual.
    #[serde(default)]
    pub poupanca_mensal_micro_pct: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PontoJuros {
    pub mes: i64,
    pub aportado_centavos: i64,
    pub saldo_centavos: i64,
    /// Saldo em poder de compra de hoje (descontada a inflação).
    pub saldo_real_centavos: i64,
    /// Mesmo fluxo no CDI bruto; `null` sem a taxa do dia (nunca zero).
    pub cdi_centavos: Option<i64>,
    /// Mesmo fluxo na poupança; `null` sem a taxa do dia (nunca zero).
    pub poupanca_centavos: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JurosCompostosResultado {
    pub saldo_final_centavos: i64,
    pub total_aportado_centavos: i64,
    pub total_juros_centavos: i64,
    pub juros_sobre_saldo_bp: i64,
    /// Primeiro mês em que o rendimento supera o aporte — o dinheiro passa a
    /// trabalhar mais que você. `None` se não acontece no período.
    pub mes_inflexao: Option<i64>,
    pub saldo_real_centavos: i64,
    pub perda_inflacao_centavos: i64,
    pub saldo_final_cdi_centavos: Option<i64>,
    pub saldo_final_poupanca_centavos: Option<i64>,
    pub serie: Vec<PontoJuros>,
}

fn validar_juros(e: &JurosCompostosEntrada) -> Result<(), String> {
    validar_centavos("Aporte inicial", e.inicial_centavos)?;
    validar_centavos("Aporte mensal", e.aporte_centavos)?;
    validar_taxa("Taxa", e.taxa_anual_bp)?;
    validar_taxa("Inflação", e.inflacao_anual_bp)?;
    validar_meses("Período", e.meses)
}

pub(super) fn juros_compostos(e: &JurosCompostosEntrada) -> Result<JurosCompostosResultado, String> {
    validar_juros(e)?;
    let taxa = TaxaMensal::de_anual_bp(e.taxa_anual_bp);
    let desconto_inflacao = TaxaMensal::de_anual_bp(e.inflacao_anual_bp).desconto();
    let aporte = i128::from(e.aporte_centavos);

    let mut saldo = i128::from(e.inicial_centavos);
    let mut aportado = saldo;
    let mut comparacoes = Comparacoes::abrir(e.cdi_anual_micro_pct, e.poupanca_mensal_micro_pct, saldo)?;
    let mut deflator = taxa::ESCALA;
    let mut mes_inflexao = None;
    let mut serie = vec![ponto_juros(0, aportado, saldo, deflator, comparacoes.saldos())];

    for mes in 1..=e.meses {
        let rendimento = taxa.juros(saldo);
        saldo = taxa::limitar(saldo + rendimento + aporte)?;
        comparacoes.avancar(aporte)?;
        aportado += aporte;
        deflator = taxa::multiplicar(deflator, desconto_inflacao);
        if mes_inflexao.is_none() && aporte > 0 && rendimento > aporte {
            mes_inflexao = Some(mes);
        }
        if entra_na_serie(mes, 0, e.meses) {
            serie.push(ponto_juros(mes, aportado, saldo, deflator, comparacoes.saldos()));
        }
    }

    let saldo_real = taxa::multiplicar(saldo, deflator);
    let juros = saldo - aportado;
    let finais = comparacoes.saldos();
    Ok(JurosCompostosResultado {
        saldo_final_centavos: taxa::para_i64(saldo),
        total_aportado_centavos: taxa::para_i64(aportado),
        total_juros_centavos: taxa::para_i64(juros),
        juros_sobre_saldo_bp: if saldo > 0 { taxa::razao_bp(juros, saldo) } else { 0 },
        mes_inflexao,
        saldo_real_centavos: taxa::para_i64(saldo_real),
        perda_inflacao_centavos: taxa::para_i64(saldo - saldo_real),
        saldo_final_cdi_centavos: finais.cdi,
        saldo_final_poupanca_centavos: finais.poupanca,
        serie,
    })
}

fn ponto_juros(mes: i64, aportado: i128, saldo: i128, deflator: i128, comparados: SaldosComparados) -> PontoJuros {
    PontoJuros {
        mes,
        aportado_centavos: taxa::para_i64(aportado),
        saldo_centavos: taxa::para_i64(saldo),
        saldo_real_centavos: taxa::para_i64(taxa::multiplicar(saldo, deflator)),
        cdi_centavos: comparados.cdi,
        poupanca_centavos: comparados.poupanca,
    }
}

/// Um mês de acumulação: rende e recebe o aporte.
fn acumular(saldo: i128, taxa: TaxaMensal, aporte: i128) -> Result<i128, String> {
    taxa::limitar(saldo + taxa.juros(saldo) + aporte)
}

// ---------------------------------------------------------------- idade do milhão

/// Teto da projeção: 80 anos (paridade com o legado).
const MESES_MAXIMOS_MILHAO: i64 = 80 * 12;

/// Marcos no caminho até a meta: R$ 100 mil, 250 mil, 500 mil e 1 milhão.
const MARCOS_CENTAVOS: [i64; 4] = [10_000_000, 25_000_000, 50_000_000, 100_000_000];

const IDADE_MAXIMA: i64 = 120;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdadeDoMilhaoEntrada {
    pub idade_atual_anos: i64,
    pub patrimonio_atual_centavos: i64,
    pub aporte_mensal_centavos: i64,
    pub taxa_anual_bp: i64,
    pub meta_centavos: i64,
    pub inflacao_anual_bp: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Marco {
    pub valor_centavos: i64,
    pub meses: i64,
    pub idade_meses: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PontoIdade {
    pub mes: i64,
    pub idade_meses: i64,
    pub saldo_centavos: i64,
    pub aportado_centavos: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdadeDoMilhaoResultado {
    pub alcancou: bool,
    /// Meses até a meta; `0` se o patrimônio atual já chega lá.
    pub meses: Option<i64>,
    pub idade_final_meses: Option<i64>,
    pub saldo_final_centavos: i64,
    pub total_aportado_centavos: i64,
    /// Só os marcos ainda à frente (acima do patrimônio atual), mais a meta.
    pub marcos: Vec<Marco>,
    /// Quanto a meta vale em dinheiro de hoje no dia em que é alcançada.
    pub meta_em_valor_de_hoje_centavos: i64,
    /// Meta necessária para ter, lá na frente, o poder de compra da meta de hoje.
    pub meta_corrigida_centavos: i64,
    pub serie: Vec<PontoIdade>,
}

fn validar_idade_do_milhao(e: &IdadeDoMilhaoEntrada) -> Result<(), String> {
    if !(0..=IDADE_MAXIMA).contains(&e.idade_atual_anos) {
        return Err(format!("Idade atual: informe entre 0 e {IDADE_MAXIMA} anos."));
    }
    validar_centavos("Patrimônio atual", e.patrimonio_atual_centavos)?;
    validar_centavos("Aporte mensal", e.aporte_mensal_centavos)?;
    validar_taxa("Taxa", e.taxa_anual_bp)?;
    validar_positivo("Meta", e.meta_centavos)?;
    validar_taxa("Inflação", e.inflacao_anual_bp)
}

/// Marcos ainda à frente (acima do patrimônio atual), em ordem, com a meta por último.
fn marcos_pendentes(patrimonio: i64, meta: i64) -> Vec<i64> {
    MARCOS_CENTAVOS.into_iter().filter(|&m| m < meta).chain(std::iter::once(meta)).filter(|&m| m > patrimonio).collect()
}

/// `(meta em dinheiro de hoje, meta corrigida)` daqui a `meses` de inflação.
/// Desconto abaixo da resolução é erro de escala — nunca uma meta "0".
fn meta_pela_inflacao(meta: i128, inflacao_bp: i64, meses: i64) -> Result<(i128, i128), String> {
    let desconto = taxa::potencia_desconto(TaxaMensal::de_anual_bp(inflacao_bp).desconto(), meses);
    if desconto == 0 {
        return Err(taxa::ESTOURO.to_string());
    }
    Ok((taxa::multiplicar(meta, desconto), taxa::limitar(taxa::dividir(meta * taxa::ESCALA, desconto))?))
}

pub(super) fn idade_do_milhao(e: &IdadeDoMilhaoEntrada) -> Result<IdadeDoMilhaoResultado, String> {
    validar_idade_do_milhao(e)?;
    let taxa = TaxaMensal::de_anual_bp(e.taxa_anual_bp);
    let aporte = i128::from(e.aporte_mensal_centavos);
    let meta = i128::from(e.meta_centavos);
    let idade_inicial = e.idade_atual_anos * 12;

    let mut pendentes = marcos_pendentes(e.patrimonio_atual_centavos, e.meta_centavos);
    let mut marcos = Vec::with_capacity(pendentes.len());
    let mut saldo = i128::from(e.patrimonio_atual_centavos);
    let mut aportado = saldo;
    let mut mes = 0;
    let mut pontos = vec![ponto_idade(0, idade_inicial, saldo, aportado)];
    while saldo < meta && mes < MESES_MAXIMOS_MILHAO {
        saldo = acumular(saldo, taxa, aporte)?;
        aportado += aporte;
        mes += 1;
        if mes == MESES_SERIE_MENSAL + 1 {
            pontos.retain(|p| p.mes % 12 == 0);
        }
        if mes <= MESES_SERIE_MENSAL || mes % 12 == 0 || saldo >= meta || mes == MESES_MAXIMOS_MILHAO {
            pontos.push(ponto_idade(mes, idade_inicial, saldo, aportado));
        }
        pendentes.retain(|&valor| {
            let atingido = saldo >= i128::from(valor);
            if atingido {
                marcos.push(Marco { valor_centavos: valor, meses: mes, idade_meses: idade_inicial + mes });
            }
            !atingido
        });
    }

    let alcancou = saldo >= meta;
    let (meta_hoje, meta_corrigida) = meta_pela_inflacao(meta, e.inflacao_anual_bp, mes)?;
    Ok(IdadeDoMilhaoResultado {
        alcancou,
        meses: alcancou.then_some(mes),
        idade_final_meses: alcancou.then_some(idade_inicial + mes),
        saldo_final_centavos: taxa::para_i64(saldo),
        total_aportado_centavos: taxa::para_i64(aportado),
        marcos,
        meta_em_valor_de_hoje_centavos: taxa::para_i64(meta_hoje),
        meta_corrigida_centavos: taxa::para_i64(meta_corrigida),
        serie: pontos,
    })
}

fn ponto_idade(mes: i64, idade_inicial: i64, saldo: i128, aportado: i128) -> PontoIdade {
    PontoIdade {
        mes,
        idade_meses: idade_inicial + mes,
        saldo_centavos: taxa::para_i64(saldo),
        aportado_centavos: taxa::para_i64(aportado),
    }
}

// ------------------------------------------------ independência financeira (regra dos 4%)

/// Teto da projeção: 70 anos (paridade com o legado).
const MESES_MAXIMOS_INDEPENDENCIA: i64 = 70 * 12;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndependenciaEntrada {
    pub gasto_mensal_centavos: i64,
    pub patrimonio_atual_centavos: i64,
    pub aporte_mensal_centavos: i64,
    pub taxa_anual_bp: i64,
    pub taxa_retirada_bp: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PontoIndependencia {
    pub mes: i64,
    pub saldo_centavos: i64,
    /// Renda mensal que o saldo sustenta pela taxa de retirada.
    pub renda_passiva_centavos: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndependenciaResultado {
    /// Patrimônio que sustenta o gasto: gasto anual ÷ taxa de retirada.
    pub numero_magico_centavos: i64,
    pub alcancou: bool,
    pub meses: Option<i64>,
    /// Quanto do número mágico já existe hoje (teto 100%).
    pub percentual_atual_bp: i64,
    pub renda_passiva_atual_centavos: i64,
    /// Quanto do gasto mensal a renda passiva de hoje cobre (pode passar de 100%).
    pub cobertura_hoje_bp: i64,
    pub serie: Vec<PontoIndependencia>,
}

pub(super) fn independencia(e: &IndependenciaEntrada) -> Result<IndependenciaResultado, String> {
    validar_positivo("Gasto mensal", e.gasto_mensal_centavos)?;
    validar_centavos("Patrimônio atual", e.patrimonio_atual_centavos)?;
    validar_centavos("Aporte mensal", e.aporte_mensal_centavos)?;
    validar_taxa("Rentabilidade", e.taxa_anual_bp)?;
    if !(1..=BP_TOTAL).contains(&e.taxa_retirada_bp) {
        return Err("Taxa de retirada: informe entre 0,01% e 100% ao ano.".to_string());
    }

    let gasto = i128::from(e.gasto_mensal_centavos);
    let retirada = e.taxa_retirada_bp;
    let numero_magico = taxa::limitar(taxa::dividir(gasto * 12 * i128::from(BP_TOTAL), i128::from(retirada)))?;
    let renda = |saldo: i128| taxa::dividir(taxa::aplicar_bp(saldo, retirada), 12);

    let taxa_mensal = TaxaMensal::de_anual_bp(e.taxa_anual_bp);
    let aporte = i128::from(e.aporte_mensal_centavos);
    let inicial = i128::from(e.patrimonio_atual_centavos);

    let mut saldo = inicial;
    let mut mes = 0;
    let mut pontos = vec![ponto_independencia(0, saldo, renda(saldo))];
    while saldo < numero_magico && mes < MESES_MAXIMOS_INDEPENDENCIA {
        saldo = acumular(saldo, taxa_mensal, aporte)?;
        mes += 1;
        if mes == MESES_SERIE_MENSAL + 1 {
            pontos.retain(|p| p.mes % 12 == 0);
        }
        if mes <= MESES_SERIE_MENSAL || mes % 12 == 0 || saldo >= numero_magico || mes == MESES_MAXIMOS_INDEPENDENCIA {
            pontos.push(ponto_independencia(mes, saldo, renda(saldo)));
        }
    }
    let alcancou = saldo >= numero_magico;

    Ok(IndependenciaResultado {
        numero_magico_centavos: taxa::para_i64(numero_magico),
        alcancou,
        meses: alcancou.then_some(mes),
        percentual_atual_bp: taxa::razao_bp(inicial, numero_magico).min(BP_TOTAL),
        renda_passiva_atual_centavos: taxa::para_i64(renda(inicial)),
        cobertura_hoje_bp: taxa::razao_bp(renda(inicial), gasto),
        serie: pontos,
    })
}

fn ponto_independencia(mes: i64, saldo: i128, renda: i128) -> PontoIndependencia {
    PontoIndependencia { mes, saldo_centavos: taxa::para_i64(saldo), renda_passiva_centavos: taxa::para_i64(renda) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::{chaves, todo_numero_e_inteiro};

    fn juros(inicial: i64, aporte: i64, taxa_bp: i64, meses: i64, inflacao_bp: i64) -> JurosCompostosResultado {
        juros_compostos(&JurosCompostosEntrada {
            inicial_centavos: inicial,
            aporte_centavos: aporte,
            taxa_anual_bp: taxa_bp,
            meses,
            inflacao_anual_bp: inflacao_bp,
            cdi_anual_micro_pct: None,
            poupanca_mensal_micro_pct: None,
        })
        .unwrap()
    }

    #[test]
    fn mil_reais_a_12_por_cento_ao_ano_por_um_ano_viram_1120() {
        let r = juros(100_000, 0, 1_200, 12, 0);
        assert!((r.saldo_final_centavos - 112_000).abs() <= 1, "{}", r.saldo_final_centavos);
        assert_eq!(r.total_aportado_centavos, 100_000);
        assert_eq!(r.saldo_real_centavos, r.saldo_final_centavos, "sem inflação o real é o nominal");
    }

    #[test]
    fn aporte_de_500_por_20_anos_a_10_por_cento_bate_com_a_formula_fechada() {
        // FV de série: 500 × ((1+i)^240 − 1) / i, i = 1,1^(1/12) − 1 → R$ 359.129,61 (±1 centavo por mês).
        let r = juros(0, 50_000, 1_000, 240, 0);
        assert!((r.saldo_final_centavos - 35_912_961).abs() <= 240, "{}", r.saldo_final_centavos);
        assert_eq!(r.total_aportado_centavos, 12_000_000);
        assert_eq!(r.total_juros_centavos, r.saldo_final_centavos - 12_000_000);
    }

    #[test]
    fn ponto_de_inflexao_e_o_primeiro_mes_em_que_o_rendimento_supera_o_aporte() {
        let r = juros(0, 50_000, 1_000, 240, 0);
        let mes = r.mes_inflexao.expect("em 20 anos a 10% o rendimento passa o aporte");
        // Saldo ≥ aporte / i ≈ R$ 62.822 — por volta do 8º ano.
        assert!((85..=100).contains(&mes), "{mes}");
        assert_eq!(juros(0, 50_000, 1_000, 12, 0).mes_inflexao, None);
    }

    #[test]
    fn inflacao_desconta_o_saldo_real() {
        let r = juros(100_000, 0, 0, 12, 1_000);
        // R$ 1.000 daqui a um ano, com 10% de inflação, compram R$ 909,09 de hoje.
        assert_eq!(r.saldo_real_centavos, 90_909);
        assert_eq!(r.perda_inflacao_centavos, 9_091);
    }

    #[test]
    fn serie_comeca_no_mes_zero_e_termina_no_ultimo_mes() {
        let r = juros(100_000, 10_000, 1_000, 125, 450);
        assert_eq!(r.serie.first().map(|p| p.mes), Some(0));
        assert_eq!(r.serie.last().map(|p| p.mes), Some(125));
        assert_eq!(r.serie.last().map(|p| p.saldo_centavos), Some(r.saldo_final_centavos));
        assert_eq!(r.serie.len(), 12);
    }

    #[test]
    fn saldo_acima_do_teto_vira_erro_e_nao_panico() {
        let erro = juros_compostos(&JurosCompostosEntrada {
            inicial_centavos: super::super::VALOR_MAXIMO_CENTAVOS,
            aporte_centavos: 0,
            taxa_anual_bp: 10_000,
            meses: 1_200,
            inflacao_anual_bp: 0,
            cdi_anual_micro_pct: None,
            poupanca_mensal_micro_pct: None,
        })
        .unwrap_err();
        assert_eq!(erro, taxa::ESTOURO);
    }

    #[test]
    fn contrato_juros_compostos_so_inteiros() {
        let json = serde_json::to_value(juros(0, 50_000, 1_000, 240, 450)).unwrap();
        assert_eq!(
            chaves(&json),
            [
                "jurosSobreSaldoBp",
                "mesInflexao",
                "perdaInflacaoCentavos",
                "saldoFinalCdiCentavos",
                "saldoFinalCentavos",
                "saldoFinalPoupancaCentavos",
                "saldoRealCentavos",
                "serie",
                "totalAportadoCentavos",
                "totalJurosCentavos"
            ]
            .map(String::from)
            .into()
        );
        assert_eq!(
            chaves(&json["serie"][0]),
            ["aportadoCentavos", "cdiCentavos", "mes", "poupancaCentavos", "saldoCentavos", "saldoRealCentavos"]
                .map(String::from)
                .into()
        );
        assert!(todo_numero_e_inteiro(&json));
        assert!(json["serie"][0]["cdiCentavos"].is_null(), "sem taxa = null, nunca 0");

        let comparado = serde_json::to_value(juros_comparado(Some(13_650_000), Some(665_400))).unwrap();
        assert!(todo_numero_e_inteiro(&comparado));
        assert!(comparado["saldoFinalCdiCentavos"].is_i64());
        assert!(comparado["serie"][1]["poupancaCentavos"].is_i64());
    }

    fn juros_comparado(cdi: Option<i64>, poupanca: Option<i64>) -> JurosCompostosResultado {
        juros_compostos(&JurosCompostosEntrada {
            inicial_centavos: 500_000,
            aporte_centavos: 50_000,
            taxa_anual_bp: 900,
            meses: 60,
            inflacao_anual_bp: 450,
            cdi_anual_micro_pct: cdi,
            poupanca_mensal_micro_pct: poupanca,
        })
        .unwrap()
    }

    #[test]
    fn cdi_e_poupanca_seguem_o_mesmo_fluxo_sem_mexer_no_saldo_principal() {
        let sem = juros_comparado(None, None);
        let com = juros_comparado(Some(13_650_000), Some(665_400));
        assert_eq!(com.saldo_final_centavos, sem.saldo_final_centavos);
        assert_eq!(com.serie.len(), sem.serie.len(), "mesma amostragem da série");
        let inicio = &com.serie[0];
        assert_eq!((inicio.cdi_centavos, inicio.poupanca_centavos), (Some(500_000), Some(500_000)));
        let cdi = com.saldo_final_cdi_centavos.unwrap();
        let poupanca = com.saldo_final_poupanca_centavos.unwrap();
        assert!(cdi > com.saldo_final_centavos, "13,65% rende mais que 9%: {cdi}");
        assert!(poupanca > com.total_aportado_centavos, "{poupanca}");
        assert_eq!(com.serie.last().and_then(|p| p.cdi_centavos), Some(cdi));
        assert_eq!(com.serie.last().and_then(|p| p.poupanca_centavos), Some(poupanca));
    }

    #[test]
    fn entrada_antiga_do_historico_sem_as_taxas_ainda_e_lida() {
        let json =
            r#"{"inicialCentavos":0,"aporteCentavos":50000,"taxaAnualBp":1000,"meses":240,"inflacaoAnualBp":450}"#;
        let e: JurosCompostosEntrada = serde_json::from_str(json).unwrap();
        assert_eq!((e.cdi_anual_micro_pct, e.poupanca_mensal_micro_pct), (None, None));
    }

    // ------------------------------------------- bordas e propriedades de juros compostos

    use crate::calculadoras::sorteio::Sorteio;
    use crate::calculadoras::{MESES_MAXIMOS, TAXA_MAXIMA_BP, VALOR_MAXIMO_CENTAVOS};

    #[test]
    fn tudo_zero_da_saldo_zero_sem_dividir_por_zero() {
        let r = juros(0, 0, 0, 12, 0);
        assert_eq!((r.saldo_final_centavos, r.total_juros_centavos, r.juros_sobre_saldo_bp), (0, 0, 0));
        assert_eq!(r.mes_inflexao, None);
    }

    #[test]
    fn taxa_zero_devolve_exatamente_o_que_foi_aportado() {
        // Arrange + Act
        let r = juros(100_000, 10_000, 0, 120, 450);
        // Assert
        assert_eq!(r.saldo_final_centavos, 1_300_000);
        assert_eq!(r.total_aportado_centavos, 1_300_000);
        assert_eq!(r.total_juros_centavos, 0);
        assert_eq!(r.mes_inflexao, None, "sem rendimento o juro nunca passa o aporte");
    }

    #[test]
    fn prazo_de_um_mes_e_de_cem_anos_sao_aceitos() {
        assert_eq!(juros(100_000, 0, 1_000, 1, 0).serie.len(), 2, "mês 0 e mês 1");
        let longo = juros(0, 1_000, 500, MESES_MAXIMOS, 0);
        assert_eq!(longo.serie.last().map(|p| p.mes), Some(MESES_MAXIMOS));
    }

    #[test]
    fn inicial_e_aporte_no_teto_sem_juros_por_um_mes_passam() {
        let r = juros(VALOR_MAXIMO_CENTAVOS, VALOR_MAXIMO_CENTAVOS, 0, 1, 0);
        assert_eq!(r.saldo_final_centavos, 2 * VALOR_MAXIMO_CENTAVOS);
    }

    #[test]
    fn juros_compostos_fecham_em_qualquer_entrada_valida() {
        let mut s = Sorteio::novo(42);
        let mut conferidos = 0;
        for _ in 0..300 {
            // Arrange
            let entrada = JurosCompostosEntrada {
                inicial_centavos: s.entre(0, 100_000_000_000),
                aporte_centavos: s.entre(0, 1_000_000_000),
                taxa_anual_bp: s.entre(0, TAXA_MAXIMA_BP),
                meses: s.entre(1, MESES_MAXIMOS),
                inflacao_anual_bp: s.entre(0, TAXA_MAXIMA_BP),
                cdi_anual_micro_pct: None,
                poupanca_mensal_micro_pct: None,
            };
            // Act
            let r = match juros_compostos(&entrada) {
                Err(e) if e == taxa::ESTOURO => continue,
                outro => outro.expect("só o estouro é erro numa entrada válida"),
            };
            // Assert
            let caso = format!("{entrada:?}");
            assert!(r.saldo_final_centavos >= r.total_aportado_centavos, "{caso}");
            assert!(r.saldo_real_centavos <= r.saldo_final_centavos, "{caso}");
            assert!(r.serie.windows(2).all(|par| par[0].saldo_centavos <= par[1].saldo_centavos), "{caso}");
            assert!(r.serie.len() <= 102, "{} pontos: {caso}", r.serie.len());
            let ultimo = r.serie.last().expect("série nunca vazia");
            assert_eq!(
                (ultimo.saldo_centavos, ultimo.aportado_centavos),
                (r.saldo_final_centavos, r.total_aportado_centavos)
            );
            conferidos += 1;
        }
        assert!(conferidos >= 100, "estouro demais no sorteio: só {conferidos} conferidos");
    }

    // ------------------------------------------- bordas da idade do milhão e da independência

    fn milhao_aos(
        idade: i64,
        patrimonio: i64,
        aporte: i64,
        taxa_bp: i64,
        meta: i64,
        inflacao_bp: i64,
    ) -> Result<IdadeDoMilhaoResultado, String> {
        idade_do_milhao(&IdadeDoMilhaoEntrada {
            idade_atual_anos: idade,
            patrimonio_atual_centavos: patrimonio,
            aporte_mensal_centavos: aporte,
            taxa_anual_bp: taxa_bp,
            meta_centavos: meta,
            inflacao_anual_bp: inflacao_bp,
        })
    }

    #[test]
    fn idade_de_0_a_120_anos_e_aceita_e_121_e_recusada() {
        assert!(milhao_aos(0, 0, 100_000, 1_000, 100_000_000, 450).is_ok());
        assert!(milhao_aos(IDADE_MAXIMA, 0, 100_000, 1_000, 100_000_000, 450).is_ok());
        assert!(milhao_aos(IDADE_MAXIMA + 1, 0, 100_000, 1_000, 100_000_000, 450)
            .unwrap_err()
            .starts_with("Idade atual:"));
    }

    #[test]
    fn patrimonio_igual_a_meta_ja_alcancou_e_meta_de_um_centavo_leva_um_mes() {
        let igual = milhao_aos(30, 100_000_000, 0, 1_000, 100_000_000, 450).unwrap();
        assert_eq!(igual.meses, Some(0));
        let centavo = milhao_aos(30, 0, 1, 0, 1, 0).unwrap();
        assert_eq!(centavo.meses, Some(1));
        assert_eq!(centavo.marcos.iter().map(|m| m.valor_centavos).collect::<Vec<_>>(), vec![1]);
    }

    #[test]
    fn marcos_crescem_em_valor_e_em_mes() {
        for (patrimonio, meta) in [(0, 100_000_000), (20_000_000, 100_000_000), (0, 300_000_000), (0, 15_000_000)] {
            let r = milhao_aos(30, patrimonio, 300_000, 1_000, meta, 450).unwrap();
            assert!(r
                .marcos
                .windows(2)
                .all(|par| par[0].valor_centavos < par[1].valor_centavos && par[0].meses <= par[1].meses));
            assert_eq!(r.marcos.last().map(|m| m.valor_centavos), Some(meta), "a meta é o último marco");
            assert!(r.marcos.iter().all(|m| m.valor_centavos > patrimonio), "marco já passado não entra");
        }
    }

    #[test]
    fn d5_inflacao_alta_sem_alcancar_a_meta_estoura_a_meta_corrigida() {
        // D5 (caracterização): 30% a.a. por 80 anos multiplica a meta por ~1,3 bilhão,
        // passa do teto e a conta inteira devolve o estouro em vez de "não alcança".
        assert_eq!(milhao_aos(30, 0, 1_000, 0, 100_000_000, 3_000).unwrap_err(), taxa::ESTOURO);
    }

    #[test]
    fn idade_do_milhao_e_independencia_mantem_amostragem_exata_em_36_37_e_longo_prazo() {
        // Exatamente 36 meses: mantém todos os meses 0..=36
        let m36 = milhao_aos(30, 0, 10_000, 0, 360_000, 0).unwrap();
        assert_eq!(m36.meses, Some(36));
        assert_eq!(m36.serie.iter().map(|p| p.mes).collect::<Vec<_>>(), (0..=36).collect::<Vec<_>>());

        // 37 meses: descarta meses intermediários e mantém [0, 12, 24, 36, 37]
        let m37 = milhao_aos(30, 0, 10_000, 0, 370_000, 0).unwrap();
        assert_eq!(m37.meses, Some(37));
        assert_eq!(m37.serie.iter().map(|p| p.mes).collect::<Vec<_>>(), vec![0, 12, 24, 36, 37]);

        // 50 meses: mantém [0, 12, 24, 36, 48, 50]
        let m50 = milhao_aos(30, 0, 10_000, 0, 500_000, 0).unwrap();
        assert_eq!(m50.meses, Some(50));
        assert_eq!(m50.serie.iter().map(|p| p.mes).collect::<Vec<_>>(), vec![0, 12, 24, 36, 48, 50]);

        // Independência: 37 meses (numero_magico = 370_000 -> gasto = 370_000 * 4% / 12)
        // Com taxa_retirada = 100% (10_000 bp) e gasto = 100_000 -> numero_magico = 1_200_000.
        let i36 = independencia(&IndependenciaEntrada {
            gasto_mensal_centavos: 100_000,
            patrimonio_atual_centavos: 0,
            aporte_mensal_centavos: 33_334,
            taxa_anual_bp: 0,
            taxa_retirada_bp: BP_TOTAL,
        })
        .unwrap();
        assert_eq!(i36.meses, Some(36));
        assert_eq!(i36.serie.iter().map(|p| p.mes).collect::<Vec<_>>(), (0..=36).collect::<Vec<_>>());

        let i37 = independencia(&IndependenciaEntrada {
            gasto_mensal_centavos: 370_000,
            patrimonio_atual_centavos: 0,
            aporte_mensal_centavos: 120_000,
            taxa_anual_bp: 0,
            taxa_retirada_bp: BP_TOTAL,
        })
        .unwrap();
        assert_eq!(i37.meses, Some(37));
        assert_eq!(i37.serie.iter().map(|p| p.mes).collect::<Vec<_>>(), vec![0, 12, 24, 36, 37]);
    }

    #[test]
    fn retirada_de_1_bp_e_de_100_por_cento_e_gasto_de_um_centavo() {
        assert_eq!(fire(500_000, 0, 100_000, 700, 1).numero_magico_centavos, 60_000_000_000);
        assert_eq!(fire(500_000, 0, 100_000, 700, BP_TOTAL).numero_magico_centavos, 6_000_000);
        let centavo = fire(1, 0, 100, 700, 400);
        assert_eq!(centavo.numero_magico_centavos, 300);
        assert_eq!(centavo.meses, Some(3));
    }

    #[test]
    fn numero_magico_acima_do_teto_vira_estouro() {
        let erro = independencia(&IndependenciaEntrada {
            gasto_mensal_centavos: VALOR_MAXIMO_CENTAVOS,
            patrimonio_atual_centavos: 0,
            aporte_mensal_centavos: 0,
            taxa_anual_bp: 700,
            taxa_retirada_bp: 1,
        })
        .unwrap_err();
        assert_eq!(erro, taxa::ESTOURO);
    }

    #[test]
    fn patrimonio_igual_ao_numero_magico_ja_e_independente() {
        let r = fire(500_000, 150_000_000, 0, 700, 400);
        assert_eq!((r.meses, r.percentual_atual_bp), (Some(0), BP_TOTAL));
    }

    fn milhao(patrimonio: i64, aporte: i64, taxa_bp: i64, meta: i64) -> IdadeDoMilhaoResultado {
        idade_do_milhao(&IdadeDoMilhaoEntrada {
            idade_atual_anos: 30,
            patrimonio_atual_centavos: patrimonio,
            aporte_mensal_centavos: aporte,
            taxa_anual_bp: taxa_bp,
            meta_centavos: meta,
            inflacao_anual_bp: 450,
        })
        .unwrap()
    }

    #[test]
    fn idade_do_milhao_com_mil_por_mes_a_10_por_cento() {
        let r = milhao(0, 100_000, 1_000, 100_000_000);
        assert!(r.alcancou);
        // Legado (float): 277 meses — 23 anos e 1 mês, aos 53 anos.
        assert_eq!(r.meses, Some(277));
        assert_eq!(r.idade_final_meses, Some(30 * 12 + 277));
        assert_eq!(r.marcos.iter().map(|m| m.valor_centavos).collect::<Vec<_>>(), MARCOS_CENTAVOS.to_vec());
        assert!(r.marcos.windows(2).all(|par| par[0].meses < par[1].meses));
        assert!(r.meta_corrigida_centavos > r.meta_em_valor_de_hoje_centavos);
    }

    #[test]
    fn idade_do_milhao_ja_alcancada_no_mes_zero_sem_marcos() {
        let r = milhao(150_000_000, 0, 1_000, 100_000_000);
        assert!(r.alcancou);
        assert_eq!(r.meses, Some(0));
        assert!(r.marcos.is_empty(), "marco já passado não é marco à frente");
        assert_eq!(r.meta_corrigida_centavos, 100_000_000);
    }

    #[test]
    fn idade_do_milhao_meta_propria_entra_como_ultimo_marco() {
        let r = milhao(0, 500_000, 1_000, 30_000_000);
        let valores: Vec<i64> = r.marcos.iter().map(|m| m.valor_centavos).collect();
        assert_eq!(valores, vec![10_000_000, 25_000_000, 30_000_000]);
    }

    #[test]
    fn idade_do_milhao_inalcancavel_em_80_anos() {
        let r = milhao(0, 1_000, 0, 100_000_000);
        assert!(!r.alcancou);
        assert_eq!(r.meses, None);
        assert_eq!(r.serie.last().map(|p| p.mes), Some(MESES_MAXIMOS_MILHAO));
    }

    #[test]
    fn contrato_idade_do_milhao_so_inteiros() {
        let json = serde_json::to_value(milhao(0, 100_000, 1_000, 100_000_000)).unwrap();
        assert_eq!(
            chaves(&json),
            [
                "alcancou",
                "idadeFinalMeses",
                "marcos",
                "meses",
                "metaCorrigidaCentavos",
                "metaEmValorDeHojeCentavos",
                "saldoFinalCentavos",
                "serie",
                "totalAportadoCentavos"
            ]
            .map(String::from)
            .into()
        );
        assert_eq!(chaves(&json["marcos"][0]), ["idadeMeses", "meses", "valorCentavos"].map(String::from).into());
        assert_eq!(
            chaves(&json["serie"][0]),
            ["aportadoCentavos", "idadeMeses", "mes", "saldoCentavos"].map(String::from).into()
        );
        assert!(todo_numero_e_inteiro(&json));
    }

    fn fire(gasto: i64, patrimonio: i64, aporte: i64, taxa_bp: i64, retirada_bp: i64) -> IndependenciaResultado {
        independencia(&IndependenciaEntrada {
            gasto_mensal_centavos: gasto,
            patrimonio_atual_centavos: patrimonio,
            aporte_mensal_centavos: aporte,
            taxa_anual_bp: taxa_bp,
            taxa_retirada_bp: retirada_bp,
        })
        .unwrap()
    }

    #[test]
    fn numero_magico_e_25_vezes_o_gasto_anual_na_regra_dos_4() {
        let r = fire(500_000, 0, 100_000, 700, 400);
        assert_eq!(r.numero_magico_centavos, 150_000_000);
        assert!(r.alcancou);
        assert_eq!(r.serie.last().map(|p| p.mes), r.meses);
    }

    #[test]
    fn cobertura_e_percentual_de_hoje() {
        let r = fire(500_000, 75_000_000, 0, 0, 400);
        assert_eq!(r.percentual_atual_bp, 5_000);
        assert_eq!(r.renda_passiva_atual_centavos, 250_000);
        assert_eq!(r.cobertura_hoje_bp, 5_000);
        assert!(!r.alcancou, "sem aporte e sem rendimento não chega");
    }

    #[test]
    fn ja_independente_tem_percentual_travado_em_100_e_zero_meses() {
        let r = fire(500_000, 300_000_000, 0, 700, 400);
        assert_eq!(r.percentual_atual_bp, BP_TOTAL);
        assert_eq!(r.cobertura_hoje_bp, 20_000);
        assert_eq!(r.meses, Some(0));
    }

    #[test]
    fn taxa_de_retirada_zero_e_recusada() {
        let erro = independencia(&IndependenciaEntrada {
            gasto_mensal_centavos: 500_000,
            patrimonio_atual_centavos: 0,
            aporte_mensal_centavos: 0,
            taxa_anual_bp: 700,
            taxa_retirada_bp: 0,
        })
        .unwrap_err();
        assert!(erro.starts_with("Taxa de retirada"));
    }

    #[test]
    fn contrato_independencia_so_inteiros() {
        let json = serde_json::to_value(fire(500_000, 1_000_000, 100_000, 700, 400)).unwrap();
        assert_eq!(
            chaves(&json),
            [
                "alcancou",
                "coberturaHojeBp",
                "meses",
                "numeroMagicoCentavos",
                "percentualAtualBp",
                "rendaPassivaAtualCentavos",
                "serie"
            ]
            .map(String::from)
            .into()
        );
        assert_eq!(
            chaves(&json["serie"][0]),
            ["mes", "rendaPassivaCentavos", "saldoCentavos"].map(String::from).into()
        );
        assert!(todo_numero_e_inteiro(&json));
    }

    // ------------------------------------------- testes de caracterização do Painel de Metas

    #[test]
    fn metas_patrimonio_zero_e_aporte_zero_com_taxa_positiva_nao_alcanca() {
        // (a) patrimônio 0 e aporte 0 com taxa > 0 → alcancou = false
        let r = milhao_aos(30, 0, 0, 1_000, 100_000_000, 450).unwrap();
        assert!(!r.alcancou);
        assert_eq!(r.meses, None);
        assert_eq!(r.saldo_final_centavos, 0);
    }

    #[test]
    fn metas_aporte_zero_e_patrimonio_positivo_com_taxa_positiva_alcanca() {
        // (b) aporte 0 e patrimônio > 0 com taxa > 0 alcança em número finito de meses
        let r = milhao_aos(30, 50_000_000, 0, 1_000, 100_000_000, 450).unwrap();
        assert!(r.alcancou);
        assert!(r.meses.is_some());
        let meses = r.meses.unwrap();
        assert!(meses > 0 && meses < MESES_MAXIMOS_MILHAO, "alcançou em {meses} meses");
    }

    #[test]
    fn metas_meta_um_centavo_acima_do_patrimonio_sem_aporte_e_sem_taxa_nao_alcanca() {
        // (c) meta = patrimônio + 1 centavo com aporte 0 e taxa 0 → não alcança
        let r = milhao_aos(30, 50_000_000, 0, 0, 50_000_001, 450).unwrap();
        assert!(!r.alcancou);
        assert_eq!(r.meses, None);
        assert_eq!(r.saldo_final_centavos, 50_000_000);
    }

    #[test]
    fn metas_borda_de_80_anos_alcancou_muda_entre_mes_960_e_961() {
        // (d) o caso que alcança no mês 960 e o que alcançaria no 961 (cap de 80 anos): alcancou muda
        let aporte = 100_000;
        let meta_960 = 960 * aporte;
        let r_960 = milhao_aos(30, 0, aporte, 0, meta_960, 0).unwrap();
        assert!(r_960.alcancou);
        assert_eq!(r_960.meses, Some(960));

        let meta_961 = 960 * aporte + 1;
        let r_961 = milhao_aos(30, 0, aporte, 0, meta_961, 0).unwrap();
        assert!(!r_961.alcancou);
        assert_eq!(r_961.meses, None);
    }

    #[test]
    fn metas_d3_bissecao_maior_inflacao_sem_estouro() {
        // (e) D3: bissecção sobre inflacao_anual_bp com meta de R$ 1 mi, patrimônio 0, aporte 1 000,
        // taxa 0 (inalcançável): no máximo 14 passos sobre 0..=10_000 bp acha o maior valor sem ESTOURO.
        let mut low = 0;
        let mut high = 10_000;
        let mut passos = 0;
        while low < high {
            let mid = (low + high + 1) / 2;
            passos += 1;
            if milhao_aos(30, 0, 1_000, 0, 100_000_000, mid).is_ok() {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        assert!(passos <= 14, "bissecção levou {passos} passos");
        const MAIOR_INFLACAO_SEM_ESTOURO_BP: i64 = 2572;
        assert_eq!(low, MAIOR_INFLACAO_SEM_ESTOURO_BP);
        assert!(milhao_aos(30, 0, 1_000, 0, 100_000_000, MAIOR_INFLACAO_SEM_ESTOURO_BP).is_ok());
        assert_eq!(
            milhao_aos(30, 0, 1_000, 0, 100_000_000, MAIOR_INFLACAO_SEM_ESTOURO_BP + 1).unwrap_err(),
            taxa::ESTOURO
        );
    }

    #[test]
    fn metas_d2_valor_maximo_centavos_e_meta_acima_do_teto_recusada() {
        // (f) D2: VALOR_MAXIMO_CENTAVOS = 10¹³ e meta = 10¹³ + 1 é recusada com "Meta:"
        assert_eq!(VALOR_MAXIMO_CENTAVOS, 10_000_000_000_000);
        let erro = milhao_aos(30, 0, 100_000, 1_000, VALOR_MAXIMO_CENTAVOS + 1, 450).unwrap_err();
        assert!(erro.starts_with("Meta:"), "esperado prefixo 'Meta:', obtido: {erro}");
    }

    #[test]
    fn metas_propriedades_monotonicidade_e_marcos_idade_do_milhao() {
        let mut s = Sorteio::novo(42);
        fn prazo(r: &IdadeDoMilhaoResultado) -> i64 {
            if r.alcancou {
                r.meses.expect("alcancou implica Some(meses)")
            } else {
                i64::MAX
            }
        }

        let mut conferidos = 0;
        for _ in 0..300 {
            let idade = s.entre(0, 100);
            let patrimonio = s.entre(0, 500_000_000);
            let aporte = s.entre(0, 10_000_000);
            let taxa_bp = s.entre(0, 3_000);
            let meta = s.entre(1, 1_000_000_000);
            let inflacao_bp = s.entre(0, 1_000);

            let entrada_base = IdadeDoMilhaoEntrada {
                idade_atual_anos: idade,
                patrimonio_atual_centavos: patrimonio,
                aporte_mensal_centavos: aporte,
                taxa_anual_bp: taxa_bp,
                meta_centavos: meta,
                inflacao_anual_bp: inflacao_bp,
            };

            let r_base = match idade_do_milhao(&entrada_base) {
                Err(e) if e == taxa::ESTOURO => continue,
                outro => outro.expect("entrada válida não deve falhar"),
            };

            // saldo_final ≥ total_aportado com taxa ≥ 0
            assert!(
                r_base.saldo_final_centavos >= r_base.total_aportado_centavos,
                "saldo_final ({}) < total_aportado ({}) para {:?}",
                r_base.saldo_final_centavos,
                r_base.total_aportado_centavos,
                entrada_base
            );

            // marcos estritamente crescentes
            assert!(
                r_base
                    .marcos
                    .windows(2)
                    .all(|par| par[0].valor_centavos < par[1].valor_centavos && par[0].meses <= par[1].meses),
                "marcos não estritamente crescentes: {:?}",
                r_base.marcos
            );

            // meses não cresce quando o aporte sobe
            let aporte_maior = aporte + s.entre(1, 5_000_000);
            let mut entrada_mais_aporte = entrada_base.clone();
            entrada_mais_aporte.aporte_mensal_centavos = aporte_maior;
            if let Ok(r_mais_aporte) = idade_do_milhao(&entrada_mais_aporte) {
                assert!(
                    prazo(&r_mais_aporte) <= prazo(&r_base),
                    "aporte subiu de {} para {}, mas meses subiu de {:?} para {:?}",
                    aporte,
                    aporte_maior,
                    r_base.meses,
                    r_mais_aporte.meses
                );
            }

            // meses não cresce quando a taxa sobe
            let taxa_maior_bp = taxa_bp + s.entre(1, 1_000);
            let mut entrada_mais_taxa = entrada_base.clone();
            entrada_mais_taxa.taxa_anual_bp = taxa_maior_bp;
            if let Ok(r_mais_taxa) = idade_do_milhao(&entrada_mais_taxa) {
                assert!(
                    prazo(&r_mais_taxa) <= prazo(&r_base),
                    "taxa subiu de {} para {}, mas meses subiu de {:?} para {:?}",
                    taxa_bp,
                    taxa_maior_bp,
                    r_base.meses,
                    r_mais_taxa.meses
                );
            }

            conferidos += 1;
        }

        assert!(conferidos >= 250, "poucos casos conferidos: {conferidos}");
    }
}
