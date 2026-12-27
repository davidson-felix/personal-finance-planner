//! Calculadoras de dívida: SAC × Price e Amortizar ou Investir. Porte de
//! `calculadoras.js` do app legado, em centavos inteiros: cada tabela fecha
//! o saldo em zero exato (no Price a parcela é recalculada pelo saldo e prazo restantes,
//! sem acumular erro até o fim), em vez do "se sobrou menos de R$ 1, zera" que o float exigia.

use serde::{Deserialize, Serialize};

use super::taxa::{self, TaxaMensal};
use super::{entra_na_serie, validar_centavos, validar_meses, validar_positivo, validar_taxa};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sistema {
    /// Amortização constante: parcela começa alta e cai.
    Sac,
    /// Parcela constante: começa menor, paga mais juros no total.
    Price,
}

/// Uma linha da tabela de amortização, em centavos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Parcela {
    parcela: i128,
    juros: i128,
    saldo: i128,
}

/// Tabela completa de `meses` parcelas. No SAC a amortização é constante
/// e o resto entra nas primeiras parcelas; no Price a parcela é recalculada
/// a cada mês pelo saldo e prazo restantes, variando no máximo alguns centavos
/// sem deixar resíduo acumulado para a última parcela; em qualquer sistema
/// a última parcela quita o que sobrou, então o saldo final é sempre 0.
fn tabela(principal: i128, taxa: TaxaMensal, meses: i64, sistema: Sistema) -> Vec<Parcela> {
    let n = i128::from(meses);
    let mut saldo = principal;
    let mut linhas = Vec::with_capacity(usize::try_from(meses).unwrap_or(0));

    for mes in 1..=meses {
        let juros = taxa.juros(saldo);
        let amortizacao = if mes == meses {
            saldo
        } else {
            match sistema {
                // O resto da divisão entra um centavo por mês nas primeiras parcelas.
                Sistema::Sac => principal / n + i128::from(i128::from(mes) <= principal % n),
                Sistema::Price => {
                    let prestacao = prestacao_price(saldo, taxa, meses - mes + 1);
                    (prestacao - juros).clamp(0, saldo)
                }
            }
        };
        saldo -= amortizacao;
        linhas.push(Parcela { parcela: amortizacao + juros, juros, saldo });
    }
    linhas
}

/// Price: `PMT = P × i / (1 − (1 + i)^−n)`, com `(1 + i)^−n` por desconto
/// (nunca cresce, nunca estoura). Taxa zero: `P / n`.
fn prestacao_price(principal: i128, taxa: TaxaMensal, meses: i64) -> i128 {
    if taxa.eh_zero() {
        return taxa::dividir(principal, i128::from(meses));
    }
    let vn = taxa::potencia_desconto(taxa.desconto(), meses);
    taxa::dividir(principal * taxa.taxa(), taxa::ESCALA - vn)
}

fn juros_acumulados(linhas: &[Parcela]) -> Vec<i128> {
    linhas
        .iter()
        .scan(0_i128, |soma, l| {
            *soma += l.juros;
            Some(*soma)
        })
        .collect()
}

// -------------------------------------------------------------------- SAC × Price

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinanciamentoEntrada {
    pub principal_centavos: i64,
    pub taxa_anual_bp: i64,
    pub meses: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoFinanciamento {
    pub primeira_parcela_centavos: i64,
    pub ultima_parcela_centavos: i64,
    pub total_juros_centavos: i64,
    pub total_pago_centavos: i64,
    /// Juros totais sobre o valor financiado.
    pub custo_efetivo_bp: i64,
}

/// Qual sistema custa menos no total (menos juros pagos).
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SistemaVantajoso {
    Sac,
    Price,
    Empate,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PontoFinanciamento {
    pub mes: i64,
    pub parcela_sac_centavos: i64,
    pub parcela_price_centavos: i64,
    pub saldo_sac_centavos: i64,
    pub saldo_price_centavos: i64,
    pub juros_acumulados_sac_centavos: i64,
    pub juros_acumulados_price_centavos: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FinanciamentoResultado {
    pub sac: ResumoFinanciamento,
    pub price: ResumoFinanciamento,
    pub mais_vantajoso: SistemaVantajoso,
    /// Diferença de juros entre os dois sistemas (sempre ≥ 0).
    pub economia_juros_centavos: i64,
    /// 1ª parcela do SAC menos 1ª do Price — o preço de pagar menos juros.
    pub diferenca_primeira_parcela_centavos: i64,
    pub serie: Vec<PontoFinanciamento>,
}

pub(super) fn comparar(e: &FinanciamentoEntrada) -> Result<FinanciamentoResultado, String> {
    validar_positivo("Valor financiado", e.principal_centavos)?;
    validar_taxa("Taxa", e.taxa_anual_bp)?;
    validar_meses("Prazo", e.meses)?;

    let principal = i128::from(e.principal_centavos);
    let taxa = TaxaMensal::de_anual_bp(e.taxa_anual_bp);
    let sac = tabela(principal, taxa, e.meses, Sistema::Sac);
    let price = tabela(principal, taxa, e.meses, Sistema::Price);
    let resumo_sac = resumir(&sac, principal);
    let resumo_price = resumir(&price, principal);

    let (juros_sac, juros_price) = (juros_acumulados(&sac), juros_acumulados(&price));
    let serie = (1..=e.meses)
        .filter(|&mes| entra_na_serie(mes, 1, e.meses))
        .map(|mes| {
            let i = usize::try_from(mes - 1).unwrap_or(0);
            PontoFinanciamento {
                mes,
                parcela_sac_centavos: taxa::para_i64(sac[i].parcela),
                parcela_price_centavos: taxa::para_i64(price[i].parcela),
                saldo_sac_centavos: taxa::para_i64(sac[i].saldo),
                saldo_price_centavos: taxa::para_i64(price[i].saldo),
                juros_acumulados_sac_centavos: taxa::para_i64(juros_sac[i]),
                juros_acumulados_price_centavos: taxa::para_i64(juros_price[i]),
            }
        })
        .collect();

    let mais_vantajoso = match resumo_sac.total_juros_centavos.cmp(&resumo_price.total_juros_centavos) {
        std::cmp::Ordering::Less => SistemaVantajoso::Sac,
        std::cmp::Ordering::Greater => SistemaVantajoso::Price,
        std::cmp::Ordering::Equal => SistemaVantajoso::Empate,
    };
    Ok(FinanciamentoResultado {
        mais_vantajoso,
        economia_juros_centavos: (resumo_price.total_juros_centavos - resumo_sac.total_juros_centavos).abs(),
        diferenca_primeira_parcela_centavos: resumo_sac.primeira_parcela_centavos
            - resumo_price.primeira_parcela_centavos,
        sac: resumo_sac,
        price: resumo_price,
        serie,
    })
}

fn resumir(linhas: &[Parcela], principal: i128) -> ResumoFinanciamento {
    let total_juros: i128 = linhas.iter().map(|l| l.juros).sum();
    let parcela = |l: Option<&Parcela>| taxa::para_i64(l.map_or(0, |l| l.parcela));
    ResumoFinanciamento {
        primeira_parcela_centavos: parcela(linhas.first()),
        ultima_parcela_centavos: parcela(linhas.last()),
        total_juros_centavos: taxa::para_i64(total_juros),
        total_pago_centavos: taxa::para_i64(principal + total_juros),
        custo_efetivo_bp: if principal > 0 { taxa::razao_bp(total_juros, principal) } else { 0 },
    }
}

// ------------------------------------------------------------- amortizar ou investir

/// O que fazer com a parcela depois de amortizar.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ModoAmortizacao {
    /// Mantém a parcela e termina a dívida antes.
    Prazo,
    /// Mantém o prazo e paga uma parcela menor.
    Parcela,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmortizarOuInvestirEntrada {
    pub saldo_devedor_centavos: i64,
    pub taxa_divida_anual_bp: i64,
    pub meses: i64,
    pub valor_extra_centavos: i64,
    pub rendimento_anual_bp: i64,
    pub aliquota_ir_bp: i64,
    pub modo: ModoAmortizacao,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Vencedor {
    Amortizar,
    Investir,
    Empate,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Investimento {
    pub bruto_centavos: i64,
    pub ir_centavos: i64,
    pub liquido_centavos: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PontoAmortizarOuInvestir {
    pub mes: i64,
    /// Juros que deixaram de ser pagos até este mês, se amortizar.
    pub economia_acumulada_centavos: i64,
    /// Ganho líquido de IR até este mês, se investir.
    pub ganho_liquido_centavos: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AmortizarOuInvestirResultado {
    pub economia_juros_centavos: i64,
    pub ganho_investindo_centavos: i64,
    /// Vantagem do vencedor sobre o outro (sempre ≥ 0).
    pub diferenca_centavos: i64,
    pub vencedor: Vencedor,
    pub meses_economizados: i64,
    pub parcela_atual_centavos: i64,
    pub nova_parcela_centavos: i64,
    pub investimento: Investimento,
    pub serie: Vec<PontoAmortizarOuInvestir>,
}

fn validar_amortizar(e: &AmortizarOuInvestirEntrada) -> Result<(), String> {
    validar_positivo("Saldo devedor", e.saldo_devedor_centavos)?;
    validar_taxa("Taxa da dívida", e.taxa_divida_anual_bp)?;
    validar_meses("Prazo restante", e.meses)?;
    validar_centavos("Valor disponível", e.valor_extra_centavos)?;
    if e.valor_extra_centavos > e.saldo_devedor_centavos {
        return Err("Valor disponível: passa do saldo devedor — com ele você quita a dívida inteira.".to_string());
    }
    validar_taxa("Rendimento", e.rendimento_anual_bp)?;
    validar_taxa("Alíquota de IR", e.aliquota_ir_bp)
}

/// O investimento mês a mês: ganho líquido de IR até cada mês (índice 0 =
/// hoje) e o valor bruto no fim do prazo.
fn simular_investimento(extra: i128, e: &AmortizarOuInvestirEntrada) -> Result<(Vec<i128>, i128), String> {
    let taxa = TaxaMensal::de_anual_bp(e.rendimento_anual_bp);
    let mut bruto = extra;
    let mut ganho_ate = Vec::with_capacity(usize::try_from(e.meses + 1).unwrap_or(0));
    ganho_ate.push(0);
    for _ in 1..=e.meses {
        bruto = taxa::limitar(bruto + taxa.juros(bruto))?;
        ganho_ate.push(liquido_de_ir(bruto, extra, e.aliquota_ir_bp) - extra);
    }
    Ok((ganho_ate, bruto))
}

fn serie_amortizar(meses: i64, economia_ate: &[i128], ganho_ate: &[i128]) -> Vec<PontoAmortizarOuInvestir> {
    (0..=meses)
        .filter(|&mes| entra_na_serie(mes, 0, meses))
        .filter_map(|mes| {
            let i = usize::try_from(mes).ok()?;
            Some(PontoAmortizarOuInvestir {
                mes,
                economia_acumulada_centavos: taxa::para_i64(*economia_ate.get(i)?),
                ganho_liquido_centavos: taxa::para_i64(*ganho_ate.get(i)?),
            })
        })
        .collect()
}

pub(super) fn amortizar_ou_investir(e: &AmortizarOuInvestirEntrada) -> Result<AmortizarOuInvestirResultado, String> {
    validar_amortizar(e)?;
    let taxa_divida = TaxaMensal::de_anual_bp(e.taxa_divida_anual_bp);
    let saldo = i128::from(e.saldo_devedor_centavos);
    let extra = i128::from(e.valor_extra_centavos);

    // A parcela de hoje: a 1ª do Price no prazo restante.
    let price = tabela(saldo, taxa_divida, e.meses, Sistema::Price);
    let parcela_atual = price.first().map_or(0, |l| l.parcela);
    // Cenário base (a dívida segue como está) e cenário A (o dinheiro abate o
    // saldo agora) pela mesma regra: sem extra os dois são a mesma tabela.
    let (sem_extra, com_extra) = match e.modo {
        ModoAmortizacao::Prazo => (
            mesma_parcela(saldo, taxa_divida, parcela_atual, e.meses)?,
            mesma_parcela(saldo - extra, taxa_divida, parcela_atual, e.meses)?,
        ),
        ModoAmortizacao::Parcela => (price, tabela(saldo - extra, taxa_divida, e.meses, Sistema::Price)),
    };
    let economia_ate = economia_acumulada(&sem_extra, &com_extra, e.meses);
    // Cenário B: o mesmo dinheiro rende pelo prazo original e paga IR sobre o lucro.
    let (ganho_ate, bruto) = simular_investimento(extra, e)?;
    let ir = taxa::aplicar_bp((bruto - extra).max(0), e.aliquota_ir_bp);

    let economia = economia_ate.last().copied().unwrap_or(0);
    let ganho = ganho_ate.last().copied().unwrap_or(0);
    let vencedor = match economia.cmp(&ganho) {
        std::cmp::Ordering::Greater => Vencedor::Amortizar,
        std::cmp::Ordering::Less => Vencedor::Investir,
        std::cmp::Ordering::Equal => Vencedor::Empate,
    };
    Ok(AmortizarOuInvestirResultado {
        economia_juros_centavos: taxa::para_i64(economia),
        ganho_investindo_centavos: taxa::para_i64(ganho),
        diferenca_centavos: taxa::para_i64((economia - ganho).abs()),
        vencedor,
        meses_economizados: i64::try_from(sem_extra.len().saturating_sub(com_extra.len())).unwrap_or(0),
        parcela_atual_centavos: taxa::para_i64(parcela_atual),
        nova_parcela_centavos: taxa::para_i64(com_extra.first().map_or(0, |l| l.parcela)),
        investimento: Investimento {
            bruto_centavos: taxa::para_i64(bruto),
            ir_centavos: taxa::para_i64(ir),
            liquido_centavos: taxa::para_i64(bruto - ir),
        },
        serie: serie_amortizar(e.meses, &economia_ate, &ganho_ate),
    })
}

/// "Reduzir prazo": paga a mesma parcela sobre o saldo até quitar; no último
/// mês do prazo a parcela fecha o que sobrou, como a última do Price. Saldo
/// zero = nenhuma parcela. Parcela que não cobre os juros do mês (dívida
/// minúscula para o prazo, parcela arredondada a zero) é erro — nunca uma
/// quitação inventada.
fn mesma_parcela(principal: i128, taxa: TaxaMensal, parcela: i128, prazo: i64) -> Result<Vec<Parcela>, String> {
    let prazo = usize::try_from(prazo).unwrap_or(0);
    let mut saldo = principal;
    let mut linhas = Vec::new();
    while saldo > 0 && linhas.len() < prazo {
        let juros = taxa.juros(saldo);
        let amortizacao = if linhas.len() + 1 == prazo {
            saldo
        } else if parcela <= juros {
            return Err(PARCELA_NAO_COBRE.to_string());
        } else {
            (parcela - juros).min(saldo)
        };
        saldo -= amortizacao;
        linhas.push(Parcela { parcela: amortizacao + juros, juros, saldo });
    }
    Ok(linhas)
}

const PARCELA_NAO_COBRE: &str = "Saldo devedor: pequeno demais para o prazo — a parcela não cobre nem os juros do mês.";

/// Juros economizados até cada mês `t` de 0 a `meses`: juros pagos sem
/// amortizar menos juros pagos com a amortização, ambos até `t`. Tabela que
/// já terminou conta o total dela.
fn economia_acumulada(sem_extra: &[Parcela], com_extra: &[Parcela], meses: i64) -> Vec<i128> {
    let (sem, com) = (juros_acumulados(sem_extra), juros_acumulados(com_extra));
    let ate = |acumulado: &[i128], i: usize| {
        if i == 0 {
            0
        } else {
            acumulado.get(i - 1).or(acumulado.last()).copied().unwrap_or(0)
        }
    };
    (0..=usize::try_from(meses).unwrap_or(0)).map(|i| ate(&sem, i) - ate(&com, i)).collect()
}

fn liquido_de_ir(bruto: i128, aplicado: i128, aliquota_bp: i64) -> i128 {
    bruto - taxa::aplicar_bp((bruto - aplicado).max(0), aliquota_bp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::{chaves, todo_numero_e_inteiro};

    fn financiamento(principal: i64, taxa_bp: i64, meses: i64) -> FinanciamentoResultado {
        comparar(&FinanciamentoEntrada { principal_centavos: principal, taxa_anual_bp: taxa_bp, meses }).unwrap()
    }

    #[test]
    fn tabelas_fecham_o_saldo_em_zero_exato_e_somam_o_principal() {
        let taxa = TaxaMensal::de_anual_bp(1_100);
        for sistema in [Sistema::Sac, Sistema::Price] {
            let linhas = tabela(30_000_000, taxa, 360, sistema);
            assert_eq!(linhas.len(), 360);
            assert_eq!(linhas.last().map(|l| l.saldo), Some(0), "{sistema:?}");
            let amortizado: i128 = linhas.iter().map(|l| l.parcela - l.juros).sum();
            assert_eq!(amortizado, 30_000_000, "{sistema:?}");
        }
    }

    #[test]
    fn price_varia_poucos_centavos_e_fecha_em_zero_no_mes_n() {
        let linhas = tabela(30_000_000, TaxaMensal::de_anual_bp(1_100), 360, Sistema::Price);
        let primeira = linhas[0].parcela;
        assert!(linhas.iter().all(|l| (l.parcela - primeira).abs() <= 5));
        assert!(linhas[..359].iter().all(|l| l.saldo > 0));
        assert_eq!(linhas[359].saldo, 0);
    }

    #[test]
    fn sac_300_mil_a_11_por_cento_em_30_anos() {
        let r = financiamento(30_000_000, 1_100, 360);
        // Amortização de R$ 833,33 + juros de 0,873459% sobre R$ 300 mil.
        assert_eq!(r.sac.primeira_parcela_centavos, 83_334 + 262_038);
        assert!(r.sac.ultima_parcela_centavos < 84_100);
        assert_eq!(r.mais_vantajoso, SistemaVantajoso::Sac);
        assert!(r.sac.total_juros_centavos < r.price.total_juros_centavos);
        assert_eq!(r.economia_juros_centavos, r.price.total_juros_centavos - r.sac.total_juros_centavos);
        assert!(r.diferenca_primeira_parcela_centavos > 0, "SAC começa mais alto");
    }

    #[test]
    fn price_bate_com_a_formula_da_prestacao() {
        // 1% ao mês = 12,6825% ao ano. PMT(100 mil, 0,9998%, 12) = R$ 8.884,77.
        let parcela = prestacao_price(10_000_000, TaxaMensal::de_anual_bp(1_268), 12);
        assert!((parcela - 888_477).abs() <= 3, "{parcela}");
    }

    #[test]
    fn taxa_zero_empata_e_divide_o_principal() {
        let r = financiamento(1_000_000, 0, 3);
        assert_eq!(r.mais_vantajoso, SistemaVantajoso::Empate);
        assert_eq!(r.economia_juros_centavos, 0);
        assert_eq!(r.sac.primeira_parcela_centavos, 333_334);
        assert!(r.serie.iter().all(|p| [333_333, 333_334].contains(&p.parcela_price_centavos)));
    }

    #[test]
    fn serie_do_financiamento_vai_do_primeiro_ao_ultimo_mes() {
        let r = financiamento(30_000_000, 1_100, 360);
        assert_eq!(r.serie.first().map(|p| p.mes), Some(1));
        assert_eq!(r.serie.last().map(|p| p.mes), Some(360));
        assert_eq!(r.serie.len(), 31);
        let ultimo = r.serie.last().unwrap();
        assert_eq!((ultimo.saldo_sac_centavos, ultimo.saldo_price_centavos), (0, 0));
        assert_eq!(ultimo.juros_acumulados_sac_centavos, r.sac.total_juros_centavos);
    }

    #[test]
    fn contrato_financiamento_so_inteiros() {
        let json = serde_json::to_value(financiamento(30_000_000, 1_100, 360)).unwrap();
        assert_eq!(
            chaves(&json),
            ["diferencaPrimeiraParcelaCentavos", "economiaJurosCentavos", "maisVantajoso", "price", "sac", "serie"]
                .map(String::from)
                .into()
        );
        assert_eq!(json["maisVantajoso"], "sac");
        assert_eq!(
            chaves(&json["sac"]),
            [
                "custoEfetivoBp",
                "primeiraParcelaCentavos",
                "totalJurosCentavos",
                "totalPagoCentavos",
                "ultimaParcelaCentavos"
            ]
            .map(String::from)
            .into()
        );
        assert_eq!(
            chaves(&json["serie"][0]),
            [
                "jurosAcumuladosPriceCentavos",
                "jurosAcumuladosSacCentavos",
                "mes",
                "parcelaPriceCentavos",
                "parcelaSacCentavos",
                "saldoPriceCentavos",
                "saldoSacCentavos"
            ]
            .map(String::from)
            .into()
        );
        assert!(todo_numero_e_inteiro(&json));
    }

    // ------------------------------------------- propriedades de SAC × Price (semente 42)

    use crate::calculadoras::sorteio::Sorteio;

    /// Cada tabela fecha em zero, nunca fica negativa e amortiza o principal
    /// inteiro; SAC amortiza `p/n` ou `p/n + 1`; Price repete a parcela.
    fn conferir_tabelas(principal: i64, taxa_bp: i64, meses: i64) {
        let caso = format!("{principal} centavos a {taxa_bp} bp em {meses} meses");
        let (p, n) = (i128::from(principal), i128::from(meses));
        let taxa = TaxaMensal::de_anual_bp(taxa_bp);
        for sistema in [Sistema::Sac, Sistema::Price] {
            let linhas = tabela(p, taxa, meses, sistema);
            let (ultima, anteriores) = linhas.split_last().expect("prazo ≥ 1");
            assert_eq!(ultima.saldo, 0, "{sistema:?}: {caso}");
            assert!(linhas.iter().all(|l| l.saldo >= 0), "{sistema:?} ficou negativo: {caso}");
            assert_eq!(linhas.iter().map(|l| l.parcela - l.juros).sum::<i128>(), p, "{sistema:?}: {caso}");
            if sistema == Sistema::Sac {
                assert!(
                    anteriores.iter().all(|l| [p / n, p / n + 1].contains(&(l.parcela - l.juros))),
                    "SAC fora de p/n: {caso}"
                );
            }
        }
    }

    /// Os totais do resultado batem entre si e com a série.
    fn conferir_resultado(r: &FinanciamentoResultado, principal: i64, caso: &str) {
        for resumo in [&r.sac, &r.price] {
            assert_eq!(resumo.total_pago_centavos, principal + resumo.total_juros_centavos, "{caso}");
        }
        assert!(r.sac.total_juros_centavos <= r.price.total_juros_centavos, "SAC pagou mais juros: {caso}");
        let esperado = match r.sac.total_juros_centavos.cmp(&r.price.total_juros_centavos) {
            std::cmp::Ordering::Less => SistemaVantajoso::Sac,
            std::cmp::Ordering::Equal => SistemaVantajoso::Empate,
            std::cmp::Ordering::Greater => SistemaVantajoso::Price,
        };
        assert_eq!(r.mais_vantajoso, esperado, "{caso}");
        assert_eq!(r.economia_juros_centavos, (r.price.total_juros_centavos - r.sac.total_juros_centavos).abs());
        let ultimo = r.serie.last().expect("série nunca vazia");
        assert_eq!(ultimo.juros_acumulados_sac_centavos, r.sac.total_juros_centavos, "{caso}");
        assert_eq!(ultimo.juros_acumulados_price_centavos, r.price.total_juros_centavos, "{caso}");
        assert_eq!((ultimo.saldo_sac_centavos, ultimo.saldo_price_centavos), (0, 0), "{caso}");
    }

    #[test]
    fn sac_e_price_fecham_em_qualquer_entrada_valida() {
        let mut s = Sorteio::novo(42);
        for _ in 0..300 {
            // Arrange
            let principal = s.entre(1, crate::calculadoras::VALOR_MAXIMO_CENTAVOS);
            let taxa_bp = s.entre(0, crate::calculadoras::TAXA_MAXIMA_BP);
            let meses = s.entre(1, crate::calculadoras::MESES_MAXIMOS);
            let caso = format!("{principal} centavos a {taxa_bp} bp em {meses} meses");
            // Act
            let r = financiamento(principal, taxa_bp, meses);
            // Assert
            conferir_tabelas(principal, taxa_bp, meses);
            conferir_resultado(&r, principal, &caso);
        }
    }

    #[test]
    fn price_recalcula_a_parcela_e_quita_no_ultimo_mes_em_qualquer_entrada_valida() {
        let mut s = Sorteio::novo(42);
        let mut entradas: Vec<(i64, i64, i64)> = (0..300)
            .map(|_| {
                (
                    s.entre(1, crate::calculadoras::VALOR_MAXIMO_CENTAVOS),
                    s.entre(0, crate::calculadoras::TAXA_MAXIMA_BP),
                    s.entre(1, crate::calculadoras::MESES_MAXIMOS),
                )
            })
            .collect();
        entradas.push((6_314_941_904_287, 8_459, 510));

        for (principal, taxa_bp, meses) in entradas {
            let caso = format!("{principal} centavos a {taxa_bp} bp em {meses} meses");
            let linhas = tabela(i128::from(principal), TaxaMensal::de_anual_bp(taxa_bp), meses, Sistema::Price);
            assert_eq!(linhas.len(), usize::try_from(meses).unwrap());
            assert_eq!(linhas.last().unwrap().saldo, 0, "saldo final deve ser 0: {caso}");
            let parcela_1 = linhas[0].parcela;
            let tolerancia = 5.max(parcela_1 / 1_000_000);
            for l in &linhas {
                assert!(
                    (l.parcela - parcela_1).abs() <= tolerancia,
                    "parcela variou além da tolerância ({tolerancia}): {} vs {parcela_1} ({caso})",
                    l.parcela
                );
            }
            if principal >= meses {
                let (ultima, anteriores) = linhas.split_last().unwrap();
                assert!(anteriores.iter().all(|l| l.saldo > 0), "saldo zerou antes do fim: {caso}");
                assert!(ultima.parcela > 0, "última parcela zerou: {caso}");
            }
        }
    }

    #[test]
    fn um_centavo_e_cinco_centavos_em_doze_meses_fecham() {
        for (principal, meses) in [(1, 1), (1, 12), (1, 1_200), (5, 12)] {
            conferir_tabelas(principal, 1_100, meses);
            conferir_resultado(&financiamento(principal, 1_100, meses), principal, &format!("{principal} em {meses}"));
        }
    }

    #[test]
    fn prazo_de_um_mes_paga_tudo_mais_um_mes_de_juros_nos_dois_sistemas() {
        // Arrange
        let (principal, taxa_bp) = (10_000_000, 1_200);
        let esperado = principal + taxa::para_i64(TaxaMensal::de_anual_bp(taxa_bp).juros(i128::from(principal)));
        // Act
        let r = financiamento(principal, taxa_bp, 1);
        // Assert
        assert_eq!((r.sac.primeira_parcela_centavos, r.price.primeira_parcela_centavos), (esperado, esperado));
        assert_eq!(r.mais_vantajoso, SistemaVantajoso::Empate);
    }

    #[test]
    fn principal_no_teto_a_100_por_cento_em_100_anos_nao_entra_em_panico() {
        let entrada = FinanciamentoEntrada {
            principal_centavos: crate::calculadoras::VALOR_MAXIMO_CENTAVOS,
            taxa_anual_bp: crate::calculadoras::TAXA_MAXIMA_BP,
            meses: crate::calculadoras::MESES_MAXIMOS,
        };
        match comparar(&entrada) {
            Ok(r) => conferir_resultado(&r, entrada.principal_centavos, "teto"),
            Err(e) => assert_eq!(e, taxa::ESTOURO),
        }
    }

    fn entrada_amortizar(modo: ModoAmortizacao) -> AmortizarOuInvestirEntrada {
        AmortizarOuInvestirEntrada {
            saldo_devedor_centavos: 10_000_000,
            taxa_divida_anual_bp: 1_200,
            meses: 120,
            valor_extra_centavos: 2_000_000,
            rendimento_anual_bp: 1_000,
            aliquota_ir_bp: 1_500,
            modo,
        }
    }

    #[test]
    fn divida_mais_cara_que_o_investimento_liquido_manda_amortizar() {
        let r = amortizar_ou_investir(&entrada_amortizar(ModoAmortizacao::Prazo)).unwrap();
        assert_eq!(r.vencedor, Vencedor::Amortizar);
        assert_eq!(r.diferenca_centavos, r.economia_juros_centavos - r.ganho_investindo_centavos);
        assert!(r.meses_economizados > 0, "mesma parcela sobre saldo menor termina antes");
        assert_eq!(r.nova_parcela_centavos, r.parcela_atual_centavos);
        assert_eq!(r.investimento.liquido_centavos, r.investimento.bruto_centavos - r.investimento.ir_centavos);
        assert_eq!(r.ganho_investindo_centavos, r.investimento.liquido_centavos - 2_000_000);
    }

    #[test]
    fn reduzir_parcela_mantem_o_prazo_e_baixa_a_parcela() {
        let r = amortizar_ou_investir(&entrada_amortizar(ModoAmortizacao::Parcela)).unwrap();
        assert_eq!(r.meses_economizados, 0);
        assert!(r.nova_parcela_centavos < r.parcela_atual_centavos);
        let prazo = amortizar_ou_investir(&entrada_amortizar(ModoAmortizacao::Prazo)).unwrap();
        assert!(prazo.economia_juros_centavos > r.economia_juros_centavos, "encurtar o prazo economiza mais juros");
    }

    #[test]
    fn investimento_que_rende_mais_que_a_divida_manda_investir() {
        let mut e = entrada_amortizar(ModoAmortizacao::Prazo);
        e.taxa_divida_anual_bp = 300;
        e.rendimento_anual_bp = 1_500;
        let r = amortizar_ou_investir(&e).unwrap();
        assert_eq!(r.vencedor, Vencedor::Investir);
    }

    #[test]
    fn valor_extra_maior_que_o_saldo_e_recusado_com_explicacao() {
        let mut e = entrada_amortizar(ModoAmortizacao::Prazo);
        e.valor_extra_centavos = 20_000_000;
        assert!(amortizar_ou_investir(&e).unwrap_err().contains("quita a dívida"));
    }

    #[test]
    fn divida_minuscula_para_o_prazo_e_recusada_e_nao_quitada_do_nada() {
        let mut e = entrada_amortizar(ModoAmortizacao::Prazo);
        // R$ 0,20 em 10 anos: a parcela do Price arredonda para 0 centavo.
        e.saldo_devedor_centavos = 20;
        e.valor_extra_centavos = 10;
        assert_eq!(amortizar_ou_investir(&e).unwrap_err(), PARCELA_NAO_COBRE);
    }

    #[test]
    fn quitar_tudo_economiza_todos_os_juros() {
        let mut e = entrada_amortizar(ModoAmortizacao::Prazo);
        e.valor_extra_centavos = e.saldo_devedor_centavos;
        let r = amortizar_ou_investir(&e).unwrap();
        let taxa = TaxaMensal::de_anual_bp(1_200);
        let parcela_price = tabela(10_000_000, taxa, 120, Sistema::Price)[0].parcela;
        let base = mesma_parcela(10_000_000, taxa, parcela_price, 120).unwrap();
        assert_eq!(i128::from(r.economia_juros_centavos), base.iter().map(|l| l.juros).sum::<i128>());
        assert_eq!(r.meses_economizados, 120);
        assert_eq!(r.nova_parcela_centavos, 0);
    }

    #[test]
    fn serie_de_amortizar_termina_nos_totais() {
        let r = amortizar_ou_investir(&entrada_amortizar(ModoAmortizacao::Prazo)).unwrap();
        let ultimo = r.serie.last().unwrap();
        assert_eq!(
            r.serie.first().map(|p| (p.mes, p.economia_acumulada_centavos, p.ganho_liquido_centavos)),
            Some((0, 0, 0))
        );
        assert_eq!(ultimo.mes, 120);
        assert_eq!(ultimo.economia_acumulada_centavos, r.economia_juros_centavos);
        assert_eq!(ultimo.ganho_liquido_centavos, r.ganho_investindo_centavos);
    }

    #[test]
    fn contrato_amortizar_ou_investir_so_inteiros() {
        let json =
            serde_json::to_value(amortizar_ou_investir(&entrada_amortizar(ModoAmortizacao::Prazo)).unwrap()).unwrap();
        assert_eq!(
            chaves(&json),
            [
                "diferencaCentavos",
                "economiaJurosCentavos",
                "ganhoInvestindoCentavos",
                "investimento",
                "mesesEconomizados",
                "novaParcelaCentavos",
                "parcelaAtualCentavos",
                "serie",
                "vencedor"
            ]
            .map(String::from)
            .into()
        );
        assert_eq!(json["vencedor"], "amortizar");
        assert_eq!(
            chaves(&json["serie"][0]),
            ["economiaAcumuladaCentavos", "ganhoLiquidoCentavos", "mes"].map(String::from).into()
        );
        assert!(todo_numero_e_inteiro(&json));
    }

    #[test]
    fn amortizar_ou_investir_fecha_as_contas_em_qualquer_entrada_valida() {
        let mut s = Sorteio::novo(42);
        let mut conferidos = 0;
        for i in 0..300 {
            // Arrange: extra de 1 centavo ao saldo inteiro; extra 0 e prazo 1.200 são os itens do B18 e do B19.
            let saldo = s.entre(1, 100_000_000_000);
            let e = AmortizarOuInvestirEntrada {
                saldo_devedor_centavos: saldo,
                taxa_divida_anual_bp: s.entre(0, 3_000),
                meses: s.entre(1, 600),
                valor_extra_centavos: s.entre(1, saldo),
                rendimento_anual_bp: s.entre(0, 3_000),
                aliquota_ir_bp: s.entre(0, 2_250),
                modo: if i % 2 == 0 { ModoAmortizacao::Prazo } else { ModoAmortizacao::Parcela },
            };
            // Act
            let r = match amortizar_ou_investir(&e) {
                Err(erro) if erro == PARCELA_NAO_COBRE || erro == taxa::ESTOURO => continue,
                outro => outro.expect("só parcela que não cobre e estouro são erro numa entrada válida"),
            };
            // Assert
            let caso = format!("{e:?}");
            let inv = &r.investimento;
            assert_eq!(inv.liquido_centavos, inv.bruto_centavos - inv.ir_centavos, "{caso}");
            assert_eq!(r.ganho_investindo_centavos, inv.liquido_centavos - e.valor_extra_centavos, "{caso}");
            assert_eq!(r.diferenca_centavos, (r.economia_juros_centavos - r.ganho_investindo_centavos).abs(), "{caso}");
            let vencedor = match r.economia_juros_centavos.cmp(&r.ganho_investindo_centavos) {
                std::cmp::Ordering::Greater => Vencedor::Amortizar,
                std::cmp::Ordering::Less => Vencedor::Investir,
                std::cmp::Ordering::Equal => Vencedor::Empate,
            };
            assert_eq!(r.vencedor, vencedor, "{caso}");
            let (primeiro, ultimo) = (r.serie.first().unwrap(), r.serie.last().unwrap());
            assert_eq!(
                (primeiro.mes, primeiro.economia_acumulada_centavos, primeiro.ganho_liquido_centavos),
                (0, 0, 0)
            );
            assert_eq!(
                (ultimo.mes, ultimo.economia_acumulada_centavos, ultimo.ganho_liquido_centavos),
                (e.meses, r.economia_juros_centavos, r.ganho_investindo_centavos),
                "{caso}"
            );
            match e.modo {
                ModoAmortizacao::Parcela => {
                    assert_eq!(r.meses_economizados, 0, "{caso}");
                    assert!(r.nova_parcela_centavos <= r.parcela_atual_centavos, "{caso}");
                }
                // A parcela só cai quando a dívida que sobra quita numa parcela só.
                ModoAmortizacao::Prazo => assert!(
                    r.nova_parcela_centavos == r.parcela_atual_centavos || e.meses - r.meses_economizados <= 1,
                    "{caso}"
                ),
            }
            conferidos += 1;
        }
        assert!(conferidos >= 200, "erro demais no sorteio: só {conferidos} conferidos");
    }

    #[test]
    fn b18_reduzir_prazo_sem_valor_extra_nao_economiza_nada() {
        // B18 (corrigido): pagar sempre a 1ª parcela do Price pedia 361 meses em vez de
        // 360, e a tela mostrava "−1 mês economizado". Base e cenário seguem a mesma regra.
        // Arrange
        let mut e = entrada_amortizar(ModoAmortizacao::Prazo);
        (e.saldo_devedor_centavos, e.taxa_divida_anual_bp, e.meses) = (30_000_000, 1_100, 360);
        e.valor_extra_centavos = 0;
        // Act
        let zero = amortizar_ou_investir(&e).unwrap();
        e.valor_extra_centavos = 1;
        let centavo = amortizar_ou_investir(&e).unwrap();
        // Assert
        assert!(
            (zero.meses_economizados, zero.economia_juros_centavos, zero.vencedor) == (0, 0, Vencedor::Empate)
                && centavo.meses_economizados >= 0,
            "B18: sem extra {:?} meses e {} centavos ({:?}); com 1 centavo {} meses",
            zero.meses_economizados,
            zero.economia_juros_centavos,
            zero.vencedor,
            centavo.meses_economizados
        );
    }

    #[test]
    fn b19_reduzir_prazo_no_prazo_maximo_quita_a_divida_ate_o_fim() {
        // B19 (corrigido): o laço parava em `MESES_MAXIMOS` com dívida aberta. Medido:
        // 73.622.224 centavos com 12 de extra paravam com 939 centavos em aberto.
        let mut s = Sorteio::novo(42);
        let mut aberta = None;
        for _ in 0..1_000 {
            // Arrange: prazo máximo e extra pequeno, o caso em que a quitação pode pedir 1.201 parcelas.
            let saldo = s.entre(1_000_000, 100_000_000);
            let taxa = TaxaMensal::de_anual_bp(s.entre(100, 3_000));
            let extra = s.entre(0, 100);
            let parcela =
                tabela(i128::from(saldo), taxa, crate::calculadoras::MESES_MAXIMOS, Sistema::Price)[0].parcela;
            // Act
            let Ok(linhas) =
                mesma_parcela(i128::from(saldo - extra), taxa, parcela, crate::calculadoras::MESES_MAXIMOS)
            else {
                continue;
            };
            // Assert (coleta o primeiro caso aberto)
            if linhas.last().is_some_and(|l| l.saldo > 0) {
                aberta = Some((saldo, extra, linhas.len(), linhas.last().map(|l| l.saldo)));
                break;
            }
        }
        assert!(aberta.is_none(), "B19: tabela para com dívida aberta (saldo, extra, parcelas, sobra): {aberta:?}");
    }

    #[test]
    fn modo_chega_da_tela_em_minusculas() {
        let e: AmortizarOuInvestirEntrada = serde_json::from_str(
            r#"{"saldoDevedorCentavos":1,"taxaDividaAnualBp":0,"meses":1,"valorExtraCentavos":0,"rendimentoAnualBp":0,"aliquotaIrBp":0,"modo":"parcela"}"#,
        )
        .unwrap();
        assert_eq!(e.modo, ModoAmortizacao::Parcela);
    }
}
