//! Calculadoras financeiras — Juros Compostos, SAC × Price, Amortizar ou
//! Investir, Idade do Milhão e Independência Financeira.
//!
//! Simulação pura: entra centavos (`i64`), taxa em pontos-base e prazo em
//! meses; sai centavos, pontos-base e uma série já amostrada para o
//! gráfico. A conta não toca banco nem rede; só o histórico curto do botão
//! "Recentes" (`historico.rs`, 0015) grava. Estavam em `lib/calculadoras.ts`, em
//! float de reais; vieram para cá para que o dinheiro seja inteiro de ponta
//! a ponta (mesma invariante de Carteira e Orçamentos) e a conta tenha um
//! só dono, testado no `cargo test`.
//!
//! Cada comando valida a entrada na fronteira e devolve `Err` com mensagem
//! para a tela — nunca `unwrap`/`panic!`. A série é reduzida aqui (um ponto
//! por ano acima de 3 anos), então o IPC leva no máximo ~100 pontos, não
//! 1200 linhas mês a mês.

mod acumulacao;
mod comparacao;
mod financiamento;
#[cfg(test)]
mod golden;
pub mod historico;
pub mod respostas;
pub(crate) mod taxa;

pub use acumulacao::{
    IdadeDoMilhaoEntrada, IdadeDoMilhaoResultado, IndependenciaEntrada, IndependenciaResultado, JurosCompostosEntrada,
    JurosCompostosResultado,
};
pub use financiamento::{
    AmortizarOuInvestirEntrada, AmortizarOuInvestirResultado, FinanciamentoEntrada, FinanciamentoResultado,
};

/// Teto de prazo simulado (100 anos). Um "30000" digitado por engano não
/// vira 360 mil iterações.
const MESES_MAXIMOS: i64 = 1_200;

/// Maior valor aceito em qualquer campo de dinheiro: R$ 100 bilhões.
const VALOR_MAXIMO_CENTAVOS: i64 = 10_000_000_000_000;

/// Maior taxa aceita: 100% ao ano. Acima disso o saldo passa do teto de
/// `taxa::LIMITE_CENTAVOS` em poucas décadas.
const TAXA_MAXIMA_BP: i64 = 10_000;

/// Abaixo disso a série sai mês a mês; acima, um ponto por ano.
const MESES_SERIE_MENSAL: i64 = 36;

fn validar_centavos(rotulo: &str, valor: i64) -> Result<(), String> {
    if (0..=VALOR_MAXIMO_CENTAVOS).contains(&valor) {
        Ok(())
    } else {
        Err(format!("{rotulo}: informe um valor entre R$ 0 e R$ 100 bilhões."))
    }
}

fn validar_positivo(rotulo: &str, valor: i64) -> Result<(), String> {
    validar_centavos(rotulo, valor)?;
    if valor == 0 {
        return Err(format!("{rotulo}: informe um valor maior que zero."));
    }
    Ok(())
}

fn validar_taxa(rotulo: &str, bp: i64) -> Result<(), String> {
    if (0..=TAXA_MAXIMA_BP).contains(&bp) {
        Ok(())
    } else {
        Err(format!("{rotulo}: informe entre 0% e 100% ao ano."))
    }
}

fn validar_meses(rotulo: &str, meses: i64) -> Result<(), String> {
    if (1..=MESES_MAXIMOS).contains(&meses) {
        Ok(())
    } else {
        Err(format!("{rotulo}: informe entre 1 mês e 100 anos."))
    }
}

/// O mês entra na série? Início e fim sempre; no meio, todo mês em prazos
/// curtos e um por ano nos longos.
fn entra_na_serie(mes: i64, primeiro: i64, ultimo: i64) -> bool {
    mes == primeiro || mes == ultimo || ultimo <= MESES_SERIE_MENSAL || mes % 12 == 0
}

#[tauri::command]
pub async fn calculadora_juros_compostos(entrada: JurosCompostosEntrada) -> Result<JurosCompostosResultado, String> {
    acumulacao::juros_compostos(&entrada)
}

#[tauri::command]
pub async fn calculadora_financiamento(entrada: FinanciamentoEntrada) -> Result<FinanciamentoResultado, String> {
    financiamento::comparar(&entrada)
}

#[tauri::command]
pub async fn calculadora_amortizar_ou_investir(
    entrada: AmortizarOuInvestirEntrada,
) -> Result<AmortizarOuInvestirResultado, String> {
    financiamento::amortizar_ou_investir(&entrada)
}

#[tauri::command]
pub async fn calculadora_idade_do_milhao(entrada: IdadeDoMilhaoEntrada) -> Result<IdadeDoMilhaoResultado, String> {
    acumulacao::idade_do_milhao(&entrada)
}

#[tauri::command]
pub async fn calculadora_independencia(entrada: IndependenciaEntrada) -> Result<IndependenciaResultado, String> {
    acumulacao::independencia(&entrada)
}

/// Sorteio das propriedades das calculadoras, compartilhado pelos testes dos submódulos.
#[cfg(test)]
pub(crate) mod sorteio {
    /// xorshift com semente fixa: o mesmo sorteio a cada execução.
    pub(crate) struct Sorteio(u64);

    impl Sorteio {
        pub(crate) fn novo(semente: u64) -> Self {
            Self(semente)
        }

        pub(crate) fn proximo(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }

        /// Inteiro em `min..=max`.
        pub(crate) fn entre(&mut self, min: i64, max: i64) -> i64 {
            let largura = u64::try_from(max - min).expect("max ≥ min") + 1;
            min + i64::try_from(self.proximo() % largura).expect("cabe em i64")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serie_curta_e_mensal_e_longa_e_anual() {
        let curta: Vec<i64> = (0..=24).filter(|&m| entra_na_serie(m, 0, 24)).collect();
        assert_eq!(curta.len(), 25);
        let longa: Vec<i64> = (0..=125).filter(|&m| entra_na_serie(m, 0, 125)).collect();
        assert_eq!(longa, vec![0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 125]);
    }

    // ------------------------------------------- entrada malformada vinda da tela

    use serde::de::DeserializeOwned;
    use serde_json::{json, Value};

    /// Calculadora, entrada válida e o rótulo da mensagem de cada campo numérico.
    type Caso = (&'static str, Value, Vec<(&'static str, &'static str)>);

    fn calculadoras() -> Vec<Caso> {
        vec![
            (
                "juros_compostos",
                json!({"inicialCentavos": 0, "aporteCentavos": 50_000, "taxaAnualBp": 1_000, "meses": 240, "inflacaoAnualBp": 450}),
                vec![
                    ("inicialCentavos", "Aporte inicial:"),
                    ("aporteCentavos", "Aporte mensal:"),
                    ("taxaAnualBp", "Taxa:"),
                    ("meses", "Período:"),
                    ("inflacaoAnualBp", "Inflação:"),
                ],
            ),
            (
                "financiamento",
                json!({"principalCentavos": 30_000_000, "taxaAnualBp": 1_100, "meses": 360}),
                vec![("principalCentavos", "Valor financiado:"), ("taxaAnualBp", "Taxa:"), ("meses", "Prazo:")],
            ),
            (
                "amortizar_ou_investir",
                json!({"saldoDevedorCentavos": 10_000_000, "taxaDividaAnualBp": 1_200, "meses": 120, "valorExtraCentavos": 2_000_000, "rendimentoAnualBp": 1_000, "aliquotaIrBp": 1_500, "modo": "prazo"}),
                vec![
                    ("saldoDevedorCentavos", "Saldo devedor:"),
                    ("taxaDividaAnualBp", "Taxa da dívida:"),
                    ("meses", "Prazo restante:"),
                    ("valorExtraCentavos", "Valor disponível:"),
                    ("rendimentoAnualBp", "Rendimento:"),
                    ("aliquotaIrBp", "Alíquota de IR:"),
                ],
            ),
            (
                "idade_do_milhao",
                json!({"idadeAtualAnos": 30, "patrimonioAtualCentavos": 0, "aporteMensalCentavos": 100_000, "taxaAnualBp": 1_000, "metaCentavos": 100_000_000, "inflacaoAnualBp": 450}),
                vec![
                    ("idadeAtualAnos", "Idade atual:"),
                    ("patrimonioAtualCentavos", "Patrimônio atual:"),
                    ("aporteMensalCentavos", "Aporte mensal:"),
                    ("taxaAnualBp", "Taxa:"),
                    ("metaCentavos", "Meta:"),
                    ("inflacaoAnualBp", "Inflação:"),
                ],
            ),
            (
                "independencia",
                json!({"gastoMensalCentavos": 500_000, "patrimonioAtualCentavos": 0, "aporteMensalCentavos": 100_000, "taxaAnualBp": 700, "taxaRetiradaBp": 400}),
                vec![
                    ("gastoMensalCentavos", "Gasto mensal:"),
                    ("patrimonioAtualCentavos", "Patrimônio atual:"),
                    ("aporteMensalCentavos", "Aporte mensal:"),
                    ("taxaAnualBp", "Rentabilidade:"),
                    ("taxaRetiradaBp", "Taxa de retirada:"),
                ],
            ),
        ]
    }

    /// O que o comando do Tauri faz: lê o JSON da tela e calcula. `Err` de leitura começa com "leitura:".
    fn rodar(calculadora: &str, entrada: Value) -> Result<(), String> {
        fn ler<T: DeserializeOwned>(v: Value) -> Result<T, String> {
            serde_json::from_value(v).map_err(|e| format!("leitura: {e}"))
        }
        match calculadora {
            "juros_compostos" => acumulacao::juros_compostos(&ler(entrada)?).map(drop),
            "financiamento" => financiamento::comparar(&ler(entrada)?).map(drop),
            "amortizar_ou_investir" => financiamento::amortizar_ou_investir(&ler(entrada)?).map(drop),
            "idade_do_milhao" => acumulacao::idade_do_milhao(&ler(entrada)?).map(drop),
            "independencia" => acumulacao::independencia(&ler(entrada)?).map(drop),
            outra => panic!("calculadora desconhecida: {outra}"),
        }
    }

    fn com(base: &Value, campo: &str, valor: Value) -> Value {
        let mut v = base.clone();
        v[campo] = valor;
        v
    }

    #[test]
    fn entrada_valida_e_campo_extra_sao_aceitos() {
        for (calculadora, base, _) in calculadoras() {
            assert_eq!(rodar(calculadora, base.clone()), Ok(()), "{calculadora}");
            assert_eq!(rodar(calculadora, com(&base, "fonte", json!("x"))), Ok(()), "{calculadora} com campo extra");
        }
    }

    #[test]
    fn entrada_malformada_vira_erro_de_leitura_sem_panico() {
        let estragos = [
            ("float", json!(10.5)),
            ("float inteiro", json!(10.0)),
            ("texto", json!("12")),
            ("null", Value::Null),
            ("acima de i64", json!(u64::MAX)),
        ];
        for (calculadora, base, campos) in calculadoras() {
            for (campo, _) in &campos {
                // Arrange
                let mut sem_campo = base.clone();
                sem_campo.as_object_mut().unwrap().remove(*campo);
                let casos = estragos
                    .iter()
                    .map(|(nome, v)| (*nome, com(&base, campo, v.clone())))
                    .chain([("faltando", sem_campo)]);
                for (nome, entrada) in casos {
                    // Act
                    let r = rodar(calculadora, entrada);
                    // Assert
                    assert!(
                        r.as_ref().is_err_and(|e| e.starts_with("leitura:")),
                        "{calculadora}.{campo} {nome}: {r:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn modo_fora_das_minusculas_e_recusado() {
        let (_, base, _) = calculadoras().into_iter().find(|(c, _, _)| *c == "amortizar_ou_investir").unwrap();
        for modo in ["PRAZO", "Parcela", "", "outro"] {
            let r = rodar("amortizar_ou_investir", com(&base, "modo", json!(modo)));
            assert!(r.as_ref().is_err_and(|e| e.starts_with("leitura:")), "modo {modo:?}: {r:?}");
        }
    }

    #[test]
    fn valor_negativo_e_recusado_com_o_nome_do_campo() {
        for (calculadora, base, campos) in calculadoras() {
            for (campo, rotulo) in campos {
                let r = rodar(calculadora, com(&base, campo, json!(-1)));
                assert!(r.as_ref().is_err_and(|e| e.starts_with(rotulo)), "{calculadora}.{campo}: {r:?}");
            }
        }
    }

    #[test]
    fn validacao_recusa_fora_da_faixa_com_mensagem_para_a_tela() {
        assert!(validar_centavos("Aporte", -1).unwrap_err().starts_with("Aporte:"));
        assert!(validar_centavos("Aporte", VALOR_MAXIMO_CENTAVOS + 1).is_err());
        assert!(validar_positivo("Gasto", 0).is_err());
        assert!(validar_taxa("Taxa", TAXA_MAXIMA_BP + 1).is_err());
        assert!(validar_taxa("Taxa", -1).is_err());
        assert!(validar_meses("Prazo", 0).is_err());
        assert!(validar_meses("Prazo", MESES_MAXIMOS + 1).is_err());
        assert!(validar_meses("Prazo", MESES_MAXIMOS).is_ok());
    }
}
