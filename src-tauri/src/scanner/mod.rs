//! Scanner de pastas: varre `<raiz>/<AAAA>/Contas/<MES>/`, classifica
//! arquivos contra o dicionário de fornecedores e agrupa em "contas" via a
//! lógica de consolidação de valores em 5 casos. Porte de `scanner.js`.
//!
//! `escanear_mes` é consumido por `contas::scan_*` (Passo 6), que faz seu
//! próprio laço mês a mês em cima dele (não existe um `escanear_ano` aqui —
//! `contas` já precisa iterar os meses de qualquer forma para juntar
//! avulsos e overrides, então uma segunda função só duplicaria esse laço).
//! Dicionário vem de `dicionario::carregar` (SQLite, Passo 5) e `valores`
//! da tabela `valores_extraidos` (ainda sempre vazia até a extração Python
//! ser ligada no Passo 11).

pub mod analise_arquivo;
pub mod consolidacao;
pub mod descoberta;
pub mod dicionario;
pub mod faixas;
pub mod normalizacao;

pub use analise_arquivo::{Arquivo, Confianca, Tipo};
pub use consolidacao::{Conta, Origem};
pub use descoberta::{ano_valido, listar_meses, mes_num, mes_valido, pasta_de_receitas, pasta_de_renda_extra, MESES};
pub use dicionario::Dicionario;

use analise_arquivo::analisar_arquivo_com_tamanho;
use consolidacao::agrupar;
use descoberta::listar_arquivos_com_tamanho;

use std::collections::HashMap;
use std::path::Path;

/// Valor já extraído (cache de OCR/PDF) para um arquivo, indexado por
/// [`chave_cache`]. Porte do shape de `valores_extraidos.json`.
#[derive(Debug, Clone)]
pub struct ValorExtraido {
    pub valor: Option<i64>,
    pub confianca: Confianca,
    pub vencimento: Option<String>,
    pub desconto_valor: Option<i64>,
    pub desconto_ate: Option<String>,
    /// Faixas de pagamento lidas do documento (ver `faixas.rs`).
    pub faixas: Option<Vec<faixas::FaixaPagamento>>,
    /// Data de pagamento lida de um comprovante.
    pub data_pagamento: Option<String>,
    /// O extrator não abriu o PDF por senha de abertura (ausente ou errada).
    pub pdf_com_senha: bool,
}

/// Chave do cache de valores: caminho RELATIVO à raiz, com `/`, minúsculo —
/// precisa casar exatamente com a gerada pelo `extrator_valores.py`. Porte
/// de `chaveCache` (`scanner.js:510-512`).
pub fn chave_cache(raiz: &Path, caminho: &Path) -> String {
    let relativo = caminho.strip_prefix(raiz).unwrap_or(caminho);
    relativo.to_string_lossy().replace('\\', "/").to_lowercase()
}

/// Escaneia um mês: lista arquivos, analisa cada um, aplica valores já
/// extraídos (se houver no cache) e agrupa em contas consolidadas. Porte de
/// `escanearMes` (`scanner.js:514-530`).
pub fn escanear_mes(
    raiz: &Path,
    ano: &str,
    mes: &str,
    valores: &HashMap<String, ValorExtraido>,
    dic: &Dicionario,
) -> Vec<Conta> {
    if !ano_valido(ano) || !mes_valido(mes) {
        return Vec::new();
    }
    let mes_canon = mes.to_ascii_uppercase();

    let arquivos: Vec<Arquivo> = listar_arquivos_com_tamanho(raiz, ano, &mes_canon, dic)
        .into_iter()
        .map(|(caminho, tamanho)| {
            let mut a = analisar_arquivo_com_tamanho(&caminho, tamanho, ano, &mes_canon, dic);
            if let Some(v) = valores.get(&chave_cache(raiz, &caminho)) {
                a.valor_extraido = v.valor;
                a.confianca = v.confianca;
                a.vencimento = v.vencimento.clone();
                a.desconto_valor = v.desconto_valor;
                a.desconto_ate = v.desconto_ate.clone();
                a.faixas = v.faixas.clone();
                a.data_pagamento = v.data_pagamento.clone();
                a.pdf_com_senha = v.pdf_com_senha;
            }
            a
        })
        .collect();

    agrupar(arquivos, &chrono::Local::now().date_naive().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn raiz_com(ano: &str, mes: &str) -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join(ano).join("Contas").join(mes)).unwrap();
        tmp
    }

    #[test]
    fn pdf_de_zero_bytes_nao_derruba_o_scanner() {
        let tmp = raiz_com("2024", "MAR");
        let dir = tmp.path().join("2024").join("Contas").join("MAR");
        fs::write(dir.join("Fatura Light MAR24.pdf"), b"").unwrap();

        let dic = Dicionario::exemplo();
        let contas = escanear_mes(tmp.path(), "2024", "MAR", &HashMap::new(), &dic);
        assert_eq!(contas.len(), 1);
        assert_eq!(contas[0].arquivos[0].tamanho, 0);
    }

    #[test]
    fn valores_do_cache_sao_aplicados_por_chave_relativa() {
        // Nome sem marcador de pagamento: precisa classificar como
        // "documento" para o vencimento do cache ser herdado pela conta
        // (vencimento só vem de documento, nunca de comprovante).
        let tmp = raiz_com("2025", "DEZ");
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");
        fs::write(dir.join("Fatura Claro DEZ25.pdf"), b"a").unwrap();

        let caminho = dir.join("Fatura Claro DEZ25.pdf");
        let chave = chave_cache(tmp.path(), &caminho);
        assert_eq!(chave, "2025/contas/dez/fatura claro dez25.pdf");

        let mut valores = HashMap::new();
        valores.insert(
            chave,
            ValorExtraido {
                valor: Some(9900),
                confianca: Confianca::Alta,
                vencimento: Some("2025-12-10".to_string()),
                desconto_valor: None,
                desconto_ate: None,
                faixas: None,
                data_pagamento: None,
                pdf_com_senha: false,
            },
        );

        let dic = Dicionario::exemplo();
        let contas = escanear_mes(tmp.path(), "2025", "DEZ", &valores, &dic);
        assert_eq!(contas[0].valor_final, Some(9900));
        assert_eq!(contas[0].vencimento.as_deref(), Some("2025-12-10"));
    }

    #[test]
    fn varredura_completa_nao_lanca_excecao() {
        let tmp = tempfile::tempdir().unwrap();
        for (ano, meses) in [("2024", vec!["JAN", "FEV"]), ("2025", vec!["DEZ"])] {
            for mes in meses {
                let dir = tmp.path().join(ano).join("Contas").join(mes);
                fs::create_dir_all(&dir).unwrap();
                fs::write(dir.join("Fatura Light.pdf"), b"a").unwrap();
                fs::write(dir.join("Fatura Light paga.pdf"), b"a").unwrap();
            }
        }

        let dic = Dicionario::exemplo();
        for ano in descoberta::listar_anos(tmp.path()) {
            for mes in descoberta::listar_meses(tmp.path(), &ano) {
                escanear_mes(tmp.path(), &ano, &mes, &HashMap::new(), &dic);
            }
        }
    }

    #[test]
    fn ano_ou_mes_invalido_devolve_lista_vazia() {
        let tmp = raiz_com("2025", "DEZ");
        let dic = Dicionario::exemplo();
        assert!(escanear_mes(tmp.path(), "../..", "DEZ", &HashMap::new(), &dic).is_empty());
        assert!(escanear_mes(tmp.path(), "2025", "NAOEXISTE", &HashMap::new(), &dic).is_empty());
    }

    #[test]
    fn subpasta_vira_categoria_e_arquivo_solto_continua_pelo_dicionario() {
        let tmp = raiz_com("2026", "OUT");
        let mes = tmp.path().join("2026").join("Contas").join("OUT");
        fs::create_dir_all(mes.join("Alimentação")).unwrap();
        fs::write(mes.join("Alimentação").join("iFood pago.jpg"), b"x").unwrap();
        fs::write(mes.join("Ovo pago.jpg"), b"x").unwrap();
        fs::write(mes.join("Fatura Light OUT26.pdf"), b"x").unwrap();
        let dic = Dicionario::exemplo();
        let contas = escanear_mes(tmp.path(), "2026", "OUT", &HashMap::new(), &dic);
        let cat = |nome: &str| contas.iter().find(|c| c.entidade_nome.contains(nome)).unwrap().categoria.clone();
        assert_eq!(cat("iFood"), "Alimentação");
        assert_eq!(cat("Ovo"), "Outros");
        // Solto no mês e conhecido do dicionário: a categoria continua vindo dele.
        let light = contas.iter().find(|c| c.entidade_chave.is_some()).unwrap();
        assert_eq!(light.categoria, dic.entidades[light.entidade_chave.as_deref().unwrap()].categoria);
    }

    /// Review Focus 1 do plano da caixa de entrada: o agrupamento
    /// (`consolidacao::chave_grupo`) não olha a pasta, então o mesmo nome em
    /// duas subpastas do mesmo mês vira UMA conta só (a categoria fica a da
    /// primeira). Quem evita isso é o movimento da caixa, que checa colisão de
    /// nome no mês inteiro (`nome_livre_considera_subpastas_do_mes`, Task 7).
    #[test]
    fn nome_igual_em_duas_subpastas_do_mes_vira_uma_conta_so() {
        let tmp = raiz_com("2026", "OUT");
        let mes = tmp.path().join("2026").join("Contas").join("OUT");
        for sub in ["Alimentação", "Casa"] {
            fs::create_dir_all(mes.join(sub)).unwrap();
            fs::write(mes.join(sub).join("Mercado pago.jpg"), b"x").unwrap();
        }
        let contas = escanear_mes(tmp.path(), "2026", "OUT", &HashMap::new(), &Dicionario::exemplo());
        assert_eq!(contas.len(), 1);
        assert_eq!(contas[0].arquivos.len(), 2);
        assert_eq!(contas[0].categoria, "Alimentação");
    }

    #[test]
    fn escanear_mes_em_minusculas_normaliza_competencia_e_id_da_conta() {
        let tmp = raiz_com("2026", "OUT");
        let dir = tmp.path().join("2026").join("Contas").join("OUT");
        fs::write(dir.join("Fatura Light OUT26.pdf"), b"a").unwrap();

        let dic = Dicionario::exemplo();
        let contas = escanear_mes(tmp.path(), "2026", "out", &HashMap::new(), &dic);
        assert_eq!(contas.len(), 1);
        assert_eq!(contas[0].id, "energia|2026-10");
        assert_eq!(contas[0].competencia_mes, "OUT");
    }
}
