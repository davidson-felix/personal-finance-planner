//! Golden das calculadoras contra fórmula fechada, gerado em Python `decimal`
//! (`scripts/gerar_golden_calculadoras.py`), sem olhar para este código.

use serde_json::Value;

use super::{acumulacao, financiamento};

const GOLDEN: &str = include_str!("../../tests/fixtures/calculadoras/golden_parte1.json");

/// Resultado da calculadora do caso, já no JSON do contrato da tela.
fn calcular(calculadora: &str, entrada: Value) -> Value {
    fn json<T: serde::Serialize>(r: Result<T, String>) -> Value {
        serde_json::to_value(r.expect("caso do golden é entrada válida")).expect("resultado serializa")
    }
    match calculadora {
        "juros_compostos" => json(acumulacao::juros_compostos(&serde_json::from_value(entrada).unwrap())),
        "idade_do_milhao" => json(acumulacao::idade_do_milhao(&serde_json::from_value(entrada).unwrap())),
        "independencia" => json(acumulacao::independencia(&serde_json::from_value(entrada).unwrap())),
        "financiamento" => json(financiamento::comparar(&serde_json::from_value(entrada).unwrap())),
        outra => panic!("calculadora desconhecida no golden: {outra}"),
    }
}

/// `"sac.totalJurosCentavos"` → o número nesse caminho.
fn campo(resultado: &Value, caminho: &str) -> i64 {
    caminho
        .split('.')
        .fold(resultado, |v, parte| &v[parte])
        .as_i64()
        .unwrap_or_else(|| panic!("campo {caminho} ausente ou não inteiro"))
}

#[test]
fn calculadoras_batem_com_a_formula_fechada_dentro_da_tolerancia() {
    let casos: Vec<Value> = serde_json::from_str(GOLDEN).expect("golden é JSON válido");
    assert!(casos.len() >= 10, "golden encolheu: {}", casos.len());
    for caso in &casos {
        // Arrange
        let nome = caso["nome"].as_str().unwrap();
        // Act
        let resultado = calcular(caso["calculadora"].as_str().unwrap(), caso["entrada"].clone());
        // Assert
        for (caminho, esperado) in caso["esperado"].as_object().unwrap() {
            let (esperado, obtido) = (esperado.as_i64().unwrap(), campo(&resultado, caminho));
            let tolerancia = caso["tolerancia"][caminho].as_i64().unwrap();
            assert!(
                (obtido - esperado).abs() <= tolerancia,
                "{nome} · {caminho}: obtido {obtido}, esperado {esperado} ± {tolerancia}"
            );
        }
    }
}
