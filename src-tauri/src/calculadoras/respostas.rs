//! Só o número-resposta de cada variação, para as Alavancas.
//!
//! As Alavancas pedem até 13 contas por pausa na digitação (a base, +passo e
//! +10 % de cada campo). Chamar o comando completo de cada uma levaria sete
//! séries de ~100 pontos pelo IPC para ler um número de cada; aqui vai uma
//! lista de entradas e volta uma lista curta de respostas, na mesma ordem.
//! A conta é a mesma dos comandos completos (paridade travada em teste).

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{acumulacao, financiamento};

/// Mais que isso por chamada é engano da tela, não uma Alavanca.
const MAXIMO_ENTRADAS: usize = 32;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Calculadora {
    JurosCompostos,
    Financiamento,
    AmortizarOuInvestir,
    IdadeDoMilhao,
    Independencia,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EstadoResposta {
    Ok,
    /// Milhão e Independência: a meta não chega dentro do prazo projetado.
    NaoAlcanca,
    /// O JSON não lê ou o validador recusa; só esta entrada, nunca o lote.
    Invalida,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct Resposta {
    pub estado: EstadoResposta,
    /// Juros: saldo final · SAC × Price: economia de juros · Amortizar:
    /// amortizar − investir (positivo = amortizar vence) · Milhão e
    /// Independência: meses. `None` fora de `ok`.
    pub valor: Option<i64>,
}

const INVALIDA: Resposta = Resposta { estado: EstadoResposta::Invalida, valor: None };
const NAO_ALCANCA: Resposta = Resposta { estado: EstadoResposta::NaoAlcanca, valor: None };

fn ok(valor: i64) -> Resposta {
    Resposta { estado: EstadoResposta::Ok, valor: Some(valor) }
}

/// JSON que não lê vira `None`, como entrada recusada pelo validador.
fn ler<T: DeserializeOwned>(v: Value) -> Option<T> {
    serde_json::from_value(v).ok()
}

fn prazo(alcancou: bool, meses: Option<i64>) -> Resposta {
    match meses {
        Some(m) if alcancou => ok(m),
        _ => NAO_ALCANCA,
    }
}

fn uma(calculadora: Calculadora, entrada: Value) -> Resposta {
    let resposta = match calculadora {
        Calculadora::JurosCompostos => {
            ler(entrada).and_then(|e| acumulacao::juros_compostos(&e).ok()).map(|r| ok(r.saldo_final_centavos))
        }
        Calculadora::Financiamento => {
            ler(entrada).and_then(|e| financiamento::comparar(&e).ok()).map(|r| ok(r.economia_juros_centavos))
        }
        Calculadora::AmortizarOuInvestir => ler(entrada)
            .and_then(|e| financiamento::amortizar_ou_investir(&e).ok())
            .map(|r| ok(r.economia_juros_centavos - r.ganho_investindo_centavos)),
        Calculadora::IdadeDoMilhao => {
            ler(entrada).and_then(|e| acumulacao::idade_do_milhao(&e).ok()).map(|r| prazo(r.alcancou, r.meses))
        }
        Calculadora::Independencia => {
            ler(entrada).and_then(|e| acumulacao::independencia(&e).ok()).map(|r| prazo(r.alcancou, r.meses))
        }
    };
    resposta.unwrap_or(INVALIDA)
}

fn responder(calculadora: Calculadora, entradas: Vec<Value>) -> Result<Vec<Resposta>, String> {
    if entradas.len() > MAXIMO_ENTRADAS {
        return Err(format!("Variações demais: no máximo {MAXIMO_ENTRADAS} por vez."));
    }
    Ok(entradas.into_iter().map(|e| uma(calculadora, e)).collect())
}

#[tauri::command]
pub async fn calculadora_respostas(calculadora: Calculadora, entradas: Vec<Value>) -> Result<Vec<Resposta>, String> {
    responder(calculadora, entradas)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calculadoras::sorteio::Sorteio;
    use crate::calculadoras::{MESES_MAXIMOS, TAXA_MAXIMA_BP};
    use serde_json::json;

    fn ler<T: DeserializeOwned>(v: &Value) -> T {
        serde_json::from_value(v.clone()).expect("entrada sorteada lê")
    }

    /// O número que a Alavanca leria do comando completo, ou `INVALIDA` se ele recusa.
    fn do_comando_completo(calculadora: Calculadora, v: &Value) -> Resposta {
        match calculadora {
            Calculadora::JurosCompostos => {
                acumulacao::juros_compostos(&ler(v)).map_or(INVALIDA, |r| ok(r.saldo_final_centavos))
            }
            Calculadora::Financiamento => {
                financiamento::comparar(&ler(v)).map_or(INVALIDA, |r| ok(r.economia_juros_centavos))
            }
            Calculadora::AmortizarOuInvestir => financiamento::amortizar_ou_investir(&ler(v))
                .map_or(INVALIDA, |r| ok(r.economia_juros_centavos - r.ganho_investindo_centavos)),
            Calculadora::IdadeDoMilhao => acumulacao::idade_do_milhao(&ler(v))
                .map_or(INVALIDA, |r| r.meses.filter(|_| r.alcancou).map_or(NAO_ALCANCA, ok)),
            Calculadora::Independencia => acumulacao::independencia(&ler(v))
                .map_or(INVALIDA, |r| r.meses.filter(|_| r.alcancou).map_or(NAO_ALCANCA, ok)),
        }
    }

    fn dinheiro(s: &mut Sorteio) -> i64 {
        // Até R$ 10 milhões: cobre o uso real sem estourar o teto em toda conta.
        s.entre(0, 1_000_000_000)
    }

    fn sortear(calculadora: Calculadora, s: &mut Sorteio) -> Value {
        match calculadora {
            Calculadora::JurosCompostos => json!({
                "inicialCentavos": dinheiro(s), "aporteCentavos": dinheiro(s) / 100,
                "taxaAnualBp": s.entre(0, 3_000), "meses": s.entre(1, MESES_MAXIMOS),
                "inflacaoAnualBp": s.entre(0, 1_500),
            }),
            Calculadora::Financiamento => json!({
                "principalCentavos": s.entre(1, 1_000_000_000), "taxaAnualBp": s.entre(0, TAXA_MAXIMA_BP),
                "meses": s.entre(1, MESES_MAXIMOS),
            }),
            Calculadora::AmortizarOuInvestir => json!({
                "saldoDevedorCentavos": s.entre(1, 1_000_000_000), "taxaDividaAnualBp": s.entre(0, 3_000),
                "meses": s.entre(1, 600), "valorExtraCentavos": dinheiro(s) / 10,
                "rendimentoAnualBp": s.entre(0, 3_000), "aliquotaIrBp": s.entre(0, 2_750),
                "modo": if s.entre(0, 1) == 0 { "prazo" } else { "parcela" },
            }),
            Calculadora::IdadeDoMilhao => json!({
                "idadeAtualAnos": s.entre(0, 90), "patrimonioAtualCentavos": dinheiro(s),
                "aporteMensalCentavos": dinheiro(s) / 100, "taxaAnualBp": s.entre(0, 3_000),
                "metaCentavos": s.entre(1, 2_000_000_000), "inflacaoAnualBp": s.entre(0, 1_500),
            }),
            Calculadora::Independencia => json!({
                "gastoMensalCentavos": s.entre(1, 10_000_000), "patrimonioAtualCentavos": dinheiro(s),
                "aporteMensalCentavos": dinheiro(s) / 100, "taxaAnualBp": s.entre(0, 3_000),
                "taxaRetiradaBp": s.entre(1, 1_000),
            }),
        }
    }

    const TODAS: [Calculadora; 5] = [
        Calculadora::JurosCompostos,
        Calculadora::Financiamento,
        Calculadora::AmortizarOuInvestir,
        Calculadora::IdadeDoMilhao,
        Calculadora::Independencia,
    ];

    #[test]
    fn resposta_bate_com_o_comando_completo_em_200_entradas_sorteadas() {
        let mut s = Sorteio::novo(42);
        for calculadora in TODAS {
            let mut estados = std::collections::HashSet::new();
            for _ in 0..200 / MAXIMO_ENTRADAS + 1 {
                // Arrange
                let lote: Vec<Value> = (0..MAXIMO_ENTRADAS).map(|_| sortear(calculadora, &mut s)).collect();
                // Act
                let respostas = responder(calculadora, lote.clone()).expect("lote dentro do limite");
                // Assert
                assert_eq!(respostas.len(), lote.len(), "{calculadora:?}");
                for (entrada, resposta) in lote.iter().zip(&respostas) {
                    assert_eq!(*resposta, do_comando_completo(calculadora, entrada), "{calculadora:?} {entrada}");
                    estados.insert(format!("{:?}", resposta.estado));
                }
            }
            assert!(estados.contains("Ok"), "{calculadora:?} sorteio sem nenhuma resposta ok");
        }
    }

    #[test]
    fn amortizar_positivo_quando_amortizar_vence() {
        let e = json!({"saldoDevedorCentavos": 10_000_000, "taxaDividaAnualBp": 2_400, "meses": 120,
            "valorExtraCentavos": 2_000_000, "rendimentoAnualBp": 500, "aliquotaIrBp": 1_500, "modo": "prazo"});
        let completo = financiamento::amortizar_ou_investir(&ler(&e)).unwrap();
        assert_eq!(completo.vencedor, financiamento::Vencedor::Amortizar);
        let r = responder(Calculadora::AmortizarOuInvestir, vec![e]).unwrap();
        assert_eq!(r[0].valor, Some(completo.diferenca_centavos));
    }

    #[test]
    fn entrada_invalida_nao_derruba_o_lote() {
        let boa = json!({"principalCentavos": 30_000_000, "taxaAnualBp": 1_100, "meses": 360});
        let lote = vec![
            boa.clone(),
            json!({"principalCentavos": 0, "taxaAnualBp": 1_100, "meses": 360}),
            json!({"principalCentavos": "texto"}),
            boa,
        ];
        let r = responder(Calculadora::Financiamento, lote).unwrap();
        assert_eq!(r.len(), 4);
        assert_eq!(r[0].estado, EstadoResposta::Ok);
        assert_eq!(r[1], INVALIDA);
        assert_eq!(r[2], INVALIDA);
        assert_eq!(r[3], r[0]);
    }

    #[test]
    fn meta_inalcancavel_vira_nao_alcanca() {
        let milhao = json!({"idadeAtualAnos": 30, "patrimonioAtualCentavos": 0, "aporteMensalCentavos": 100,
            "taxaAnualBp": 0, "metaCentavos": 100_000_000_000_i64, "inflacaoAnualBp": 0});
        let independencia = json!({"gastoMensalCentavos": 10_000_000, "patrimonioAtualCentavos": 0,
            "aporteMensalCentavos": 100, "taxaAnualBp": 0, "taxaRetiradaBp": 400});
        assert_eq!(responder(Calculadora::IdadeDoMilhao, vec![milhao]).unwrap(), vec![NAO_ALCANCA]);
        assert_eq!(responder(Calculadora::Independencia, vec![independencia]).unwrap(), vec![NAO_ALCANCA]);
    }

    #[test]
    fn mais_de_32_entradas_e_recusado() {
        let e = json!({"principalCentavos": 30_000_000, "taxaAnualBp": 1_100, "meses": 360});
        assert_eq!(responder(Calculadora::Financiamento, vec![e.clone(); MAXIMO_ENTRADAS]).map(|r| r.len()), Ok(32));
        assert!(responder(Calculadora::Financiamento, vec![e; MAXIMO_ENTRADAS + 1]).is_err());
    }

    #[test]
    fn contrato_do_ipc() {
        let c: Calculadora = serde_json::from_value(json!("amortizar_ou_investir")).unwrap();
        assert_eq!(c, Calculadora::AmortizarOuInvestir);
        assert_eq!(serde_json::to_value(ok(5)).unwrap(), json!({"estado": "ok", "valor": 5}));
        assert_eq!(serde_json::to_value(NAO_ALCANCA).unwrap(), json!({"estado": "nao_alcanca", "valor": null}));
        assert_eq!(serde_json::to_value(INVALIDA).unwrap(), json!({"estado": "invalida", "valor": null}));
    }
}
