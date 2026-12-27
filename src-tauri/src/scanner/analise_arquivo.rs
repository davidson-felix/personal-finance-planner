//! Análise de um único arquivo: classificação de tipo (documento/comprovante),
//! detecção de anulação/não-conta, tokens para agrupamento e classificação de
//! entidade. Porte de `scanner.js:264-345`.

use super::descoberta::MESES;
use super::dicionario::Dicionario;
use super::normalizacao::{
    extrair_competencia, extrair_parcela, remover_sufixo_copia, sem_acento, separar_parenteticos, tokenizar,
    Competencia,
};
use regex::Regex;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntidadeRef {
    pub chave: String,
    pub nome: String,
    pub categoria: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tipo {
    Documento,
    Comprovante,
}

/// Confiança da extração de valor. `Pendente` é o estado inicial, antes de
/// qualquer extração rodar (Passo 11) — nunca é persistida no SQLite, onde
/// a coluna `confianca` só aceita `alta`/`baixa`/`nenhuma`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Confianca {
    Alta,
    Baixa,
    Nenhuma,
    Pendente,
}

#[derive(Debug, Clone)]
pub struct Arquivo {
    pub caminho: PathBuf,
    pub nome_arquivo: String,
    pub nome_exibicao: String,
    pub tokens: Vec<String>,
    pub tokens_distintivos: Vec<String>,
    pub entidade: Option<EntidadeRef>,
    pub competencia: Competencia,
    pub parcela: Option<u32>,
    pub tipo: Tipo,
    pub anulada: bool,
    pub nao_conta: bool,
    pub tamanho: u64,
    /// Centavos — `None` é "não extraído", nunca vira `0` (regra de ouro do
    /// domínio).
    pub valor_extraido: Option<i64>,
    pub confianca: Confianca,
    pub vencimento: Option<String>,
    pub desconto_valor: Option<i64>,
    pub desconto_ate: Option<String>,
    pub faixas: Option<Vec<super::faixas::FaixaPagamento>>,
    pub data_pagamento: Option<String>,
    /// Ver `ValorExtraido::pdf_com_senha`.
    pub pdf_com_senha: bool,
    /// Nome da subpasta do mês em que o arquivo está (`OUT\Alimentação\x.jpg`
    /// → `Alimentação`). Vence o dicionário na categoria. `None` = solto no mês.
    pub categoria_pasta: Option<String>,
}

fn eh_nao_conta(nome_completo: &str, dic: &Dicionario) -> bool {
    dic.eh_nao_conta(nome_completo)
}

fn eh_comprovante(nome_completo: &str, dic: &Dicionario) -> bool {
    dic.casa_pagamento(&sem_acento(nome_completo))
}

fn eh_anulada(parenteticos: &[String], dic: &Dicionario) -> bool {
    let t = sem_acento(&parenteticos.join(" "));
    dic.marcadores_anulada.iter().any(|m| t.contains(m.as_str()))
}

/// Token que é só uma referência de data (mês abreviado + ano, ano isolado,
/// ordinal solto) — não deve virar token de agrupamento nem de entidade.
/// Porte da closure `ehData` em `analisarArquivo` (`scanner.js:306-310`).
fn eh_data(t: &str) -> bool {
    static RE_MES_ANO: OnceLock<Regex> = OnceLock::new();
    static RE_ORDINAL: OnceLock<Regex> = OnceLock::new();
    static RE_ANO: OnceLock<Regex> = OnceLock::new();

    let re_mes_ano = RE_MES_ANO
        .get_or_init(|| Regex::new(r"^\d{0,2}(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\d{2,4}$").unwrap());
    let re_ordinal = RE_ORDINAL.get_or_init(|| Regex::new(r"^\d+[oa°º]$").unwrap());
    let re_ano = RE_ANO.get_or_init(|| Regex::new(r"^(19|20)\d{2}$").unwrap());

    re_mes_ano.is_match(t)
        || MESES.iter().any(|m| m.eq_ignore_ascii_case(t))
        || re_ordinal.is_match(t)
        || re_ano.is_match(t)
}

/// Analisa um arquivo do disco: classificação (documento/comprovante),
/// anulação, tokens de agrupamento e classificação de entidade. Porte de
/// `analisarArquivo` (`scanner.js:294-345`).
pub fn analisar_arquivo(caminho: &Path, ano_pasta: &str, mes_pasta: &str, dic: &Dicionario) -> Arquivo {
    let tamanho = std::fs::metadata(caminho).map(|m| m.len()).unwrap_or(0);
    analisar_arquivo_com_tamanho(caminho, tamanho, ano_pasta, mes_pasta, dic)
}

/// Analisa um arquivo do disco com tamanho já conhecido (evitando stat extra):
/// classificação (documento/comprovante), anulação, tokens de agrupamento e
/// classificação de entidade.
pub fn analisar_arquivo_com_tamanho(
    caminho: &Path,
    tamanho: u64,
    ano_pasta: &str,
    mes_pasta: &str,
    dic: &Dicionario,
) -> Arquivo {
    static RE_EXT: OnceLock<Regex> = OnceLock::new();
    static RE_DIGITOS: OnceLock<Regex> = OnceLock::new();
    let re_ext = RE_EXT.get_or_init(|| Regex::new(r"\.[^.]+$").unwrap());
    let re_digitos = RE_DIGITOS.get_or_init(|| Regex::new(r"^\d+$").unwrap());

    let nome_arq = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let sem_ext = re_ext.replace(&nome_arq, "").into_owned();

    let (base, parenteticos) = separar_parenteticos(&sem_ext);
    let limpo = remover_sufixo_copia(&base);

    let comp = extrair_competencia(&sem_ext, ano_pasta, mes_pasta);
    let parcela = extrair_parcela(&sem_ext);

    let sem_ruido: Vec<String> =
        tokenizar(&limpo).into_iter().filter(|t| !dic.tokens_ruido.contains(t) && !eh_data(t)).collect();

    // Para casar entidade, dígitos soltos só atrapalham.
    let tokens: Vec<String> = sem_ruido.iter().filter(|t| !re_digitos.is_match(t)).cloned().collect();

    // Para agrupar item não classificado, os dígitos são justamente o que
    // distingue ("Pix Pessoa 1" vs "Pix Pessoa 2").
    let tokens_distintivos = sem_ruido;

    let entidade = dic.classificar_entidade(&tokens).map(|(chave, e)| EntidadeRef {
        chave: chave.to_string(),
        nome: e.nome.clone(),
        categoria: e.categoria.clone(),
    });

    let nome_exibicao = {
        static RE_ESPACOS: OnceLock<Regex> = OnceLock::new();
        let re_espacos = RE_ESPACOS.get_or_init(|| Regex::new(r"\s+").unwrap());
        re_espacos.replace_all(&limpo, " ").trim().to_string()
    };

    Arquivo {
        caminho: caminho.to_path_buf(),
        nome_arquivo: nome_arq,
        nome_exibicao,
        tokens,
        tokens_distintivos,
        entidade,
        competencia: comp,
        parcela,
        tipo: if eh_comprovante(&sem_ext, dic) { Tipo::Comprovante } else { Tipo::Documento },
        anulada: eh_anulada(&parenteticos, dic),
        nao_conta: eh_nao_conta(&sem_ext, dic),
        tamanho,
        valor_extraido: None,
        confianca: Confianca::Pendente,
        vencimento: None,
        desconto_valor: None,
        desconto_ate: None,
        faixas: None,
        data_pagamento: None,
        pdf_com_senha: false,
        categoria_pasta: caminho
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|pai| !pai.eq_ignore_ascii_case(mes_pasta)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn analisar(nome: &str) -> Arquivo {
        let dic = Dicionario::exemplo();
        analisar_arquivo(Path::new(nome), "2025", "DEZ", &dic)
    }

    #[test]
    fn classifica_documento_por_padrao_e_comprovante_por_marcador() {
        assert_eq!(analisar("Fatura Light DEZ25.pdf").tipo, Tipo::Documento);
        assert_eq!(analisar("Fatura Light DEZ25 pago.pdf").tipo, Tipo::Comprovante);
        assert_eq!(analisar("Comprovante Pix.jpg").tipo, Tipo::Comprovante);
    }

    #[test]
    fn detecta_anulacao_so_a_partir_do_parentetico() {
        assert!(analisar("Fatura Gas (Anulada).pdf").anulada);
        assert!(!analisar("Fatura Gas.pdf").anulada);
    }

    #[test]
    fn parenteticos_nao_contaminam_tokens_de_entidade() {
        // [REGRESSAO] scanner.test.js — 'Agua' dentro do parêntese não pode
        // casar a entidade Água.
        let a = analisar("Comprovante Pix Pessoa 1 (Restaurante, Farmacia, Lanche, Doces).jpg");
        assert!(a.entidade.is_none(), "não deveria casar nenhuma entidade");
    }

    #[test]
    fn pix_pessoa_1_e_pix_pessoa_2_mantem_digitos_distintivos() {
        // [REGRESSAO] os dígitos precisam sobreviver em tokens_distintivos
        // para não fundir os dois pagamentos na mesma conta.
        let a1 = analisar("Comprovante Pix Pessoa 1.jpg");
        let a2 = analisar("Comprovante Pix Pessoa 2.jpg");
        assert_ne!(a1.tokens_distintivos, a2.tokens_distintivos);
    }

    #[test]
    fn arquivo_inexistente_nao_lanca_erro_tamanho_fica_zero() {
        let dic = Dicionario::exemplo();
        let a = analisar_arquivo(Path::new("Z:/nao/existe/arquivo.pdf"), "2025", "DEZ", &dic);
        assert_eq!(a.tamanho, 0);
    }

    #[test]
    fn eh_data_identifica_padroes_de_data_sem_alocacao() {
        assert!(eh_data("jan"));
        assert!(eh_data("JAN"));
        assert!(eh_data("jan25"));
        assert!(eh_data("2025"));
        assert!(eh_data("1o"));
        assert!(eh_data("1º"));
        assert!(!eh_data("luz"));
        assert!(!eh_data("aluguel"));
    }

    #[test]
    fn eh_nao_conta_normaliza_frases_corretamente() {
        let dic = Dicionario::exemplo();
        assert!(eh_nao_conta("manual de instrucoes.pdf", &dic));
        assert!(eh_nao_conta("Controle Financeiro 2025.xlsx", &dic));
        assert!(eh_nao_conta("Inspecao Veicular.pdf", &dic));
        assert!(!eh_nao_conta("Fatura Light.pdf", &dic));
    }

    #[test]
    fn regexes_estaticos_compilam_e_inicializam_sem_falha() {
        // RE_MES_ANO, RE_ORDINAL, RE_ANO
        assert!(eh_data("jan25"));
        assert!(eh_data("1o"));
        assert!(eh_data("2025"));
        // RE_EXT, RE_DIGITOS, RE_ESPACOS
        let dic = Dicionario::exemplo();
        let _ = analisar_arquivo(Path::new("conta 123.pdf"), "2025", "DEZ", &dic);
        assert!(eh_nao_conta("manual   de   servico.pdf", &dic));
    }
}
