//! Normalização de texto/nome de arquivo: remoção de acento, tokenização,
//! extração de parcela e competência. Porte de `scanner.js:53-290`.

use regex::Regex;
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

/// Minúsculas sem acento. Base de toda comparação de texto — porte de
/// `semAcento` (`scanner.js:56-58`).
pub fn sem_acento(s: &str) -> String {
    s.nfd().filter(|c| !unicode_normalization::char::is_combining_mark(*c)).collect::<String>().to_lowercase()
}

/// Competência de um arquivo: sempre a pasta física, nunca o nome do
/// arquivo. Porte de `extrairCompetencia` (`scanner.js:237-239`) — já era
/// identidade no original desde a correção de 09/2026 (ver comentário lá).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Competencia {
    pub mes: String,
    pub ano: String,
    pub origem: &'static str,
}

pub fn extrair_competencia(_texto: &str, ano_pasta: &str, mes_pasta: &str) -> Competencia {
    Competencia { mes: mes_pasta.to_string(), ano: ano_pasta.to_string(), origem: "pasta" }
}

/// Separa o nome em base + parentéticos. Os parentéticos não entram na
/// detecção de entidade (evita que "(Restaurante, Farmacia...)"
/// contamine a classificação) mas ainda são lidos para tipo de comprovante,
/// parcela e anulação. Porte de `separarParenteticos` (`scanner.js:201-208`).
pub fn separar_parenteticos(nome_sem_ext: &str) -> (String, Vec<String>) {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\(([^)]*)\)").unwrap());

    let mut parenteticos = Vec::new();
    let base = re
        .replace_all(nome_sem_ext, |caps: &regex::Captures| {
            parenteticos.push(caps[1].to_string());
            " ".to_string()
        })
        .into_owned();
    (base, parenteticos)
}

/// Remove sufixos de cópia do Windows e numeração solta de segunda via.
/// Porte de `removerSufixoCopia` (`scanner.js:215-221`).
pub fn remover_sufixo_copia(s: &str) -> String {
    static RE_COPIA_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_PAGO_NUM: OnceLock<Regex> = OnceLock::new();
    let re_copia_num = RE_COPIA_NUM.get_or_init(|| Regex::new(r"(?i)\s*-\s*(copia|copy)\s*\d*\s*$").unwrap());
    let re_pago_num = RE_PAGO_NUM.get_or_init(|| Regex::new(r"(?i)(pag[oa])\s*\d+\s*$").unwrap());

    let sem_copia = re_copia_num.replace(s, "");
    let sem_pago_num = re_pago_num.replace(&sem_copia, "$1");
    sem_pago_num.trim().to_string()
}

/// Normaliza as seis notações de parcela dos dados reais (ver casos em
/// `scanner.test.js`). Porte de `extrairParcela` (`scanner.js:249-257`).
pub fn extrair_parcela(texto: &str) -> Option<u32> {
    static RE_DE: OnceLock<Regex> = OnceLock::new();
    static RE_ORDINAL: OnceLock<Regex> = OnceLock::new();
    static RE_PARCELA: OnceLock<Regex> = OnceLock::new();
    static RE_COTA: OnceLock<Regex> = OnceLock::new();

    let t = sem_acento(texto);

    let re_de = RE_DE.get_or_init(|| Regex::new(r"parcela\s*(\d+)\s*(?:de|/|-)\s*\d+").unwrap());
    if let Some(c) = re_de.captures(&t) {
        return c[1].parse().ok();
    }

    let re_ordinal = RE_ORDINAL.get_or_init(|| Regex::new(r"(\d+)\s*[oa°º]?\s*parcela").unwrap());
    if let Some(c) = re_ordinal.captures(&t) {
        return c[1].parse().ok();
    }

    let re_parcela = RE_PARCELA.get_or_init(|| Regex::new(r"parcela\s*(\d+)").unwrap());
    if let Some(c) = re_parcela.captures(&t) {
        return c[1].parse().ok();
    }

    let re_cota = RE_COTA.get_or_init(|| Regex::new(r"cota\s*(\d+)").unwrap());
    if let Some(c) = re_cota.captures(&t) {
        return c[1].parse().ok();
    }

    None
}

/// Quebra a base do nome (já sem parentéticos/sufixo de cópia) em tokens
/// normalizados. Porte de `tokenizar` (`scanner.js:274-279`).
pub fn tokenizar(base: &str) -> Vec<String> {
    static RE_SEP: OnceLock<Regex> = OnceLock::new();
    let re_sep = RE_SEP.get_or_init(|| Regex::new(r"[_\-.,;:!?/\\|]+").unwrap());

    let normalizado = sem_acento(base);
    let com_espacos = re_sep.replace_all(&normalizado, " ");
    com_espacos.split_whitespace().map(|s| s.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sem_acento_normaliza_acentos_e_caixa() {
        assert_eq!(sem_acento("Água"), "agua");
        assert_eq!(sem_acento("Março"), "marco");
        assert_eq!(sem_acento("CONSTRUÇÃO"), "construcao");
    }

    #[test]
    fn regressao_pasta_vence_o_nome_do_arquivo() {
        // Bug de projeção corrigido em 09/2026: a pasta manda, sempre.
        let r = extrair_competencia("Comprovante Aluguel DEZ24 pago", "2025", "JAN");
        assert_eq!(r.mes, "JAN");
        assert_eq!(r.ano, "2025");
        assert_eq!(r.origem, "pasta");
    }

    #[test]
    fn nome_com_mes_ano_formato_mmmaa_nao_muda_competencia_da_pasta() {
        let r = extrair_competencia("Fatura Light JUL26", "2026", "SET");
        assert_eq!((r.mes.as_str(), r.ano.as_str()), ("SET", "2026"));
    }

    #[test]
    fn sem_data_no_nome_cai_para_a_pasta() {
        let r = extrair_competencia("Fatura Light", "2023", "NOV");
        assert_eq!((r.mes.as_str(), r.ano.as_str()), ("NOV", "2023"));
    }

    #[test]
    fn so_o_ano_no_nome_tambem_nao_muda_competencia_da_pasta() {
        let r = extrair_competencia("1 Parcela IPVA 2025", "2025", "JAN");
        assert_eq!((r.mes.as_str(), r.ano.as_str()), ("JAN", "2025"));
    }

    #[test]
    fn extrai_parcela_das_seis_notacoes_reais_do_ipva() {
        let casos = [
            ("1 Parcela IPVA 2025", 1),
            ("IPVA (2 parcela) - FEV25", 2),
            ("Boleto 3 Parcela IPVA 2024", 3),
            ("Boleto Parcela 3-3 IPVA", 3),
            ("IPVA (Parcela 3 de 3) ABR26", 3),
            ("IPVA Cota 2", 2),
            ("Boleto GRD (IPVA - Cota 1) - 09JAN24", 1),
        ];
        for (nome, esperado) in casos {
            assert_eq!(extrair_parcela(nome), Some(esperado), "nome: {nome}");
        }
    }

    #[test]
    fn conta_sem_parcela_devolve_none() {
        assert_eq!(extrair_parcela("Fatura Light JUL26"), None);
    }

    #[test]
    fn separar_parenteticos_isola_conteudo_dos_parenteses() {
        let (base, parenteticos) = separar_parenteticos("Comprovante Pix Pessoa 1 (Restaurante, Farmacia)");
        assert!(!base.to_lowercase().contains("restaurante"));
        assert_eq!(parenteticos, vec!["Restaurante, Farmacia".to_string()]);
    }

    #[test]
    fn remover_sufixo_copia_remove_marcadores_de_segunda_via() {
        assert_eq!(remover_sufixo_copia("Aluguel FEV26 pago 2"), "Aluguel FEV26 pago");
        assert_eq!(remover_sufixo_copia("Aluguel MAR26 pago2"), "Aluguel MAR26 pago");
        assert_eq!(remover_sufixo_copia("Boleto_001 - Copia"), "Boleto_001");
        assert_eq!(remover_sufixo_copia("Boleto_001 - Copia (2)"), "Boleto_001 - Copia (2)");
    }

    #[test]
    fn regexes_estaticos_compilam_e_inicializam_sem_falha() {
        // RE (parênteses)
        let (base, _) = separar_parenteticos("teste (conteudo)");
        assert_eq!(base.trim(), "teste");
        // RE_COPIA_NUM e RE_PAGO_NUM
        assert_eq!(remover_sufixo_copia("Fatura - copia 1"), "Fatura");
        assert_eq!(remover_sufixo_copia("Fatura pago 2"), "Fatura pago");
        // RE_DE, RE_ORDINAL, RE_PARCELA, RE_COTA
        assert_eq!(extrair_parcela("parcela 1 de 2"), Some(1));
        assert_eq!(extrair_parcela("1a parcela"), Some(1));
        assert_eq!(extrair_parcela("parcela 2"), Some(2));
        assert_eq!(extrair_parcela("cota 3"), Some(3));
        // RE_SEP
        assert_eq!(tokenizar("a,b;c_d"), vec!["a", "b", "c", "d"]);
    }
}
