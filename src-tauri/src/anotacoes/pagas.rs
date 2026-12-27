//! Liga conta paga à linha da anotação do mês: o comprovante chega, a conta
//! vira paga e o item com o mesmo nome passa para OK ("Pago" na tela). Só
//! decide QUAIS linhas marcar; a gravação passa por `aplicar_edicao`.

use std::collections::HashMap;

use crate::contas::{esta_paga, ContaSaida};

use super::parser::{Documento, Item, Status};

/// Palavras sem acento e em minúsculas — "Água" e "AGUA" viram `["agua"]`.
fn palavras(texto: &str) -> Vec<String> {
    crate::scanner::normalizacao::sem_acento(texto)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect()
}

/// O termo aparece no nome como palavras inteiras e seguidas: "claro" casa
/// com "Claro Celular", mas não com "Clarone".
fn contem_termo(nome: &[String], termo: &[String]) -> bool {
    !termo.is_empty() && nome.windows(termo.len()).any(|janela| janela == termo)
}

/// Nomes pelos quais o usuário pode ter chamado a conta: entidade, chave e apelidos.
fn termos_da_conta(conta: &ContaSaida, apelidos: &HashMap<String, Vec<String>>) -> Vec<Vec<String>> {
    let mut termos = vec![palavras(&conta.entidade_nome)];
    if let Some(chave) = &conta.entidade_chave {
        termos.push(palavras(chave));
        termos.extend(apelidos.get(chave).into_iter().flatten().map(|a| palavras(a)));
    }
    termos.retain(|t| !t.is_empty());
    termos
}

fn casa(item: &Item, termos: &[Vec<String>]) -> bool {
    let nome = palavras(&item.nome);
    termos.iter().any(|t| contem_termo(&nome, t))
}

/// Linhas da anotação que devem virar OK. Regras (D2 do plano): mesma
/// competência; item sem status ou FALTA (PARCIAL e OK ficam como estão);
/// exatamente uma conta paga casa com o item e essa conta casa com um item só
/// ("Claro" × "Claro Celular" não mexe em nenhum dos dois).
pub fn itens_pagos(doc: &Documento, contas: &[ContaSaida], apelidos: &HashMap<String, Vec<String>>) -> Vec<usize> {
    let Some(comp) = &doc.competencia else { return Vec::new() };
    let ano = comp.ano.to_string();
    let pagas: Vec<Vec<Vec<String>>> = contas
        .iter()
        .filter(|c| {
            !c.nao_classificado
                && c.competencia_ano == ano
                && c.competencia_mes.eq_ignore_ascii_case(&comp.mes)
                && esta_paga(c)
        })
        .map(|c| termos_da_conta(c, apelidos))
        .filter(|t| !t.is_empty())
        .collect();

    let mut linhas = Vec::new();
    for item in doc.itens.iter().filter(|i| !i.ambiguo && matches!(i.status, None | Some(Status::Falta))) {
        let casadas: Vec<_> = pagas.iter().filter(|termos| casa(item, termos)).collect();
        match casadas.as_slice() {
            [] => {}
            [termos] if doc.itens.iter().filter(|outro| casa(outro, termos)).count() == 1 => linhas.push(item.linha),
            [_] => tracing::info!("anotações: a conta de \"{}\" casa com mais de um item, fica como está", item.nome),
            _ => tracing::info!("anotações: \"{}\" casa com mais de uma conta paga, fica como está", item.nome),
        }
    }
    linhas
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::anotacoes::parser::analisar;

    /// Recorte do formato de exemplo do arquivo de anotações (OUT26).
    const ANOTACAO: &str = "OUT26\r\n\
1) Claro: dia 10 (89,90) FALTA\r\n\
2) Aluguel: dia 15 (1.500,00)\r\n\
3) Clube Exemplo PARCIAL\r\n\
4) Empréstimo Itaú FALTA\r\n\
5) Água FALTA\r\n\
______________________________________________________________\r\n\
Não esquecer\r\n";

    fn conta(nome: &str, chave: Option<&str>, mes: &str) -> ContaSaida {
        ContaSaida {
            id: format!("{nome}|{mes}"),
            entidade_chave: chave.map(str::to_string),
            entidade_nome: nome.to_string(),
            categoria: "Casa".to_string(),
            competencia_ano: "2026".to_string(),
            competencia_mes: mes.to_string(),
            competencia_origem: "pasta".to_string(),
            parcela: None,
            arquivos: Vec::new(),
            valor_final: Some(8990),
            previsto_centavos: None,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: None,
            consolidado: false,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            valor_manual: false,
            observacao: None,
            observacao_manual: None,
            status_manual: None,
            nao_classificado: false,
            avulso: false,
        }
    }

    fn paga(mut c: ContaSaida) -> ContaSaida {
        c.data_pagamento = Some("2026-10-10".to_string());
        c
    }

    fn apelidos() -> HashMap<String, Vec<String>> {
        HashMap::from([
            ("telecom".to_string(), vec!["claro".to_string()]),
            ("aluguel".to_string(), vec!["imobiliaria".to_string()]),
            ("clube_exemplo".to_string(), vec![]),
            ("saneamento".to_string(), vec!["agua".to_string()]),
        ])
    }

    fn linha_de(doc: &Documento, nome: &str) -> usize {
        doc.itens.iter().find(|i| i.nome.starts_with(nome)).unwrap().linha
    }

    #[test]
    fn claro_paga_marca_so_a_linha_da_claro() {
        let doc = analisar(ANOTACAO);
        let contas = [paga(conta("Telecom", Some("telecom"), "OUT")), conta("Aluguel", Some("aluguel"), "OUT")];
        assert_eq!(itens_pagos(&doc, &contas, &apelidos()), [linha_de(&doc, "Claro")]);
    }

    #[test]
    fn item_sem_status_tambem_vira_ok() {
        let doc = analisar(ANOTACAO);
        let contas = [paga(conta("Aluguel", Some("aluguel"), "OUT"))];
        assert_eq!(itens_pagos(&doc, &contas, &apelidos()), [linha_de(&doc, "Aluguel")]);
    }

    #[test]
    fn parcial_e_ok_ficam_intocados() {
        let doc = analisar(&ANOTACAO.replace("Itaú FALTA", "Itaú OK"));
        let contas = [paga(conta("Clube Exemplo", Some("clube_exemplo"), "OUT")), paga(conta("Itaú", Some("itau"), "OUT"))];
        assert!(itens_pagos(&doc, &contas, &apelidos()).is_empty(), "Clube Exemplo é PARCIAL e Itaú já está OK");
    }

    #[test]
    fn status_manual_pago_tambem_conta() {
        let doc = analisar(ANOTACAO);
        let mut c = conta("Telecom", Some("telecom"), "OUT");
        c.status_manual = Some("pago".to_string());
        assert_eq!(itens_pagos(&doc, &[c], &apelidos()), [linha_de(&doc, "Claro")]);
    }

    #[test]
    fn competencia_diferente_nao_mexe() {
        let doc = analisar(ANOTACAO);
        let contas = [paga(conta("Telecom", Some("telecom"), "SET"))];
        assert!(itens_pagos(&doc, &contas, &apelidos()).is_empty());
        let sem_competencia = analisar("1) Claro FALTA\n");
        let contas = [paga(conta("Telecom", Some("telecom"), "OUT"))];
        assert!(itens_pagos(&sem_competencia, &contas, &apelidos()).is_empty());
    }

    #[test]
    fn conta_nao_paga_nao_mexe() {
        let doc = analisar(ANOTACAO);
        assert!(itens_pagos(&doc, &[conta("Telecom", Some("telecom"), "OUT")], &apelidos()).is_empty());
    }

    #[test]
    fn dois_casamentos_nao_mexem() {
        let doc = analisar(ANOTACAO);
        let contas = [paga(conta("Telecom", Some("telecom"), "OUT")), paga(conta("Claro", None, "OUT"))];
        assert!(itens_pagos(&doc, &contas, &apelidos()).is_empty(), "duas contas pagas casam com \"Claro\"");

        let doc = analisar("OUT26\n1) Claro FALTA\n2) Claro Celular FALTA\n");
        let contas = [paga(conta("Telecom", Some("telecom"), "OUT"))];
        assert!(itens_pagos(&doc, &contas, &apelidos()).is_empty(), "a conta casa com dois itens");
    }

    #[test]
    fn acento_e_caixa_casam_e_palavra_tem_que_ser_inteira() {
        let doc = analisar(ANOTACAO);
        let contas = [paga(conta("Água", Some("saneamento"), "OUT"))];
        assert_eq!(itens_pagos(&doc, &contas, &apelidos()), [linha_de(&doc, "Água")]);

        let doc = analisar("OUT26\n1) AGUA FALTA\n2) Clarone FALTA\n");
        let contas = [paga(conta("Água", Some("saneamento"), "OUT")), paga(conta("Telecom", Some("telecom"), "OUT"))];
        assert_eq!(itens_pagos(&doc, &contas, &apelidos()), [1], "\"Clarone\" não é \"Claro\"");
    }

    #[test]
    fn item_sem_conta_e_conta_nao_classificada_ficam_de_fora() {
        let doc = analisar(ANOTACAO);
        let mut solta = paga(conta("Empréstimo Itaú", None, "OUT"));
        solta.nao_classificado = true;
        assert!(itens_pagos(&doc, &[solta], &apelidos()).is_empty());
    }
}
