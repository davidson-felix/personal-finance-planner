//! Ajuda dos testes de contrato IPC: todo DTO devolvido ao front é conferido
//! pelo conjunto de chaves (camelCase) e por só carregar números inteiros —
//! centavos, pontos-base, contagens. Float no IPC quebra o teste.

use std::collections::BTreeSet;

use serde::Serialize;

/// Todo número do JSON é inteiro (cabe em `i64`).
pub(crate) fn todo_numero_e_inteiro(valor: &serde_json::Value) -> bool {
    match valor {
        serde_json::Value::Number(n) => n.is_i64(),
        serde_json::Value::Array(itens) => itens.iter().all(todo_numero_e_inteiro),
        serde_json::Value::Object(campos) => campos.values().all(todo_numero_e_inteiro),
        _ => true,
    }
}

/// Chaves do objeto no primeiro nível.
pub(crate) fn chaves(valor: &serde_json::Value) -> BTreeSet<String> {
    valor.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default()
}

/// Serializa `dto`, exige exatamente as `esperadas` chaves e só inteiros.
pub(crate) fn assert_contrato<T: Serialize>(dto: &T, esperadas: &[&str]) {
    let json = serde_json::to_value(dto).expect("DTO serializa");
    let esperadas: BTreeSet<String> = esperadas.iter().map(|c| (*c).to_string()).collect();
    assert_eq!(chaves(&json), esperadas, "chaves do contrato");
    assert!(todo_numero_e_inteiro(&json), "número não inteiro no contrato: {json}");
}
