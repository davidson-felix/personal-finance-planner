//! Nome final do comprovante e chave do destinatário (spec §5 "Nome final" e §7).
//! Funções puras: nada aqui toca em disco.

use crate::scanner::normalizacao::sem_acento;
use regex::Regex;
use std::sync::OnceLock;

const MAX_NOME: usize = 80;

/// Caracteres que o Windows não aceita em nome de arquivo/pasta. Única fonte
/// no Rust (`sanitizar` e a validação de categoria); o CHECK de `caixa_regras`
/// no SQL (migration 0027) repete a lista como trava do banco.
pub const CARACTERES_PROIBIDOS: [char; 9] = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];

/// Nomes de dispositivo do Windows: reservados mesmo com extensão (`CON.txt`).
const NOMES_RESERVADOS: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2",
    "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn proibido(c: char) -> bool {
    c.is_control() || CARACTERES_PROIBIDOS.contains(&c)
}

fn eh_reservado(cabeca: &str) -> bool {
    let c = cabeca.trim_end();
    NOMES_RESERVADOS.iter().any(|r| r.eq_ignore_ascii_case(c))
}

/// O nome já serve como arquivo/pasta no Windows sem mudar nada? Recusa
/// caractere proibido ou de controle, ponto/espaço no fim, vazio e nome
/// reservado (`CON`, `nul.txt`…). Para validar a categoria digitada.
pub fn eh_nome_seguro(nome: &str) -> bool {
    let cabeca = nome.split('.').next().unwrap_or("");
    !nome.is_empty() && !nome.chars().any(proibido) && !nome.ends_with(['.', ' ']) && !eh_reservado(cabeca)
}

/// Sem acento, minúsculo, sem domínio (`.com`, `.com.br`), cortado no 1º `*`,
/// sem números longos (CPF/CNPJ), só letras/números e espaços colapsados.
pub fn chave_destinatario(nome: &str) -> String {
    let antes_do_asterisco = nome.split('*').next().unwrap_or("");
    let mut s = sem_acento(antes_do_asterisco).to_lowercase();
    for dominio in [".com.br", ".com"] {
        s = s.replace(dominio, " ");
    }
    let limpo: String = s.chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    limpo
        .split_whitespace()
        .filter(|t| !(t.len() >= 5 && t.chars().all(|c| c.is_ascii_digit())))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Nome que o celular inventou (`IMG-…`, `Screenshot_…`, `PXL_…`, só números).
pub fn eh_nome_generico(stem: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^(img|screenshot|pxl|whatsapp image|captura)[\s_\-]|^[\d\s_\-.]+$|^img_?\d+$").unwrap()
    });
    re.is_match(stem.trim())
}

/// Palavras que o usuário pode dar a qualquer foto: nunca viram regra de categoria.
const NOMES_SEM_REGRA: [&str; 14] = [
    "foto",
    "imagem",
    "pix",
    "recibo",
    "comprovante",
    "compra",
    "pago",
    "print",
    "nota",
    "cupom",
    "pagamento",
    "boleto",
    "fatura",
    "arquivo",
];

/// Chave para reconhecer a mesma foto pelo nome que o usuário deu a ela: minúsculas sem acento, sem
/// " pago" nem cópia numerada "(2)" no fim. Número solto fica (Apto 101 e Apto 202 são nomes
/// diferentes). Nome genérico do celular, palavra genérica ou curto demais não tem chave.
pub fn chave_do_nome(stem: &str) -> Option<String> {
    if eh_nome_generico(stem) {
        return None;
    }
    let base = crate::scanner::normalizacao::sem_acento(stem).replace(['_', '-'], " ");
    let mut s = base.split_whitespace().collect::<Vec<_>>().join(" ");
    loop {
        let sem_pago = s.strip_suffix(" pago").unwrap_or(&s).to_string();
        let sem_copia = match sem_pago.rfind(" (") {
            Some(i) if sem_pago.ends_with(')') => {
                let dentro = &sem_pago[i + 2..sem_pago.len() - 1];
                if !dentro.is_empty() && dentro.chars().all(|c| c.is_ascii_digit()) {
                    sem_pago[..i].to_string()
                } else {
                    sem_pago
                }
            }
            _ => sem_pago,
        };
        if sem_copia == s {
            break;
        }
        s = sem_copia;
    }
    (s.chars().count() >= 2 && !NOMES_SEM_REGRA.contains(&s.as_str())).then_some(s)
}

/// Tira caracteres proibidos no Windows, controles, separadores e `..`;
/// sem ponto/espaço no fim nem nome reservado (`CON` vira `CON_`);
/// corta em 80 caracteres. Vazio vira "Comprovante".
pub fn sanitizar(nome: &str) -> String {
    let mut s: String = nome.chars().filter(|c| !proibido(*c)).collect();
    while s.contains("..") {
        s = s.replace("..", "");
    }
    let s = s.trim().trim_matches('.').trim();
    if s.is_empty() {
        return "Comprovante".to_string();
    }
    // O Windows trata `CON.txt` como o dispositivo: o sublinhado vai logo após a cabeça.
    let (cabeca, resto) = s.split_at(s.find('.').unwrap_or(s.len()));
    let s = if eh_reservado(cabeca) { format!("{cabeca}_{resto}") } else { s.to_string() };
    let cortado: String = s.chars().take(MAX_NOME).collect();
    let cortado = cortado.trim_end_matches(['.', ' ']);
    if cortado.is_empty() {
        "Comprovante".to_string()
    } else {
        cortado.to_string()
    }
}

fn ja_tem_pago(nome: &str) -> bool {
    sem_acento(nome).to_lowercase().split_whitespace().any(|t| t == "pago" || t == "paga")
}

/// O que o usuário digitou vale; nome genérico usa o destinatário (ou
/// "Comprovante"). Sempre termina em " pago" sem repetir.
pub fn nome_base(stem_digitado: &str, destinatario_exibicao: Option<&str>) -> String {
    let base = if eh_nome_generico(stem_digitado) {
        destinatario_exibicao.map(sanitizar).unwrap_or_else(|| "Comprovante".to_string())
    } else {
        sanitizar(stem_digitado)
    };
    if ja_tem_pago(&base) {
        return base;
    }
    let sufixo = " pago";
    let corte = MAX_NOME - sufixo.len();
    let base: String = base.chars().take(corte).collect();
    format!("{}{sufixo}", base.trim_end())
}

/// Nome para a tela e para o arquivo quando o OCR é a única fonte:
/// sem domínio e com iniciais maiúsculas quando veio tudo em caixa alta.
/// Sigla de até 3 letras sem minúscula (`EXA`) fica como veio.
pub fn exibicao_do_destinatario(ocr: &str) -> String {
    let mut s = ocr
        .split('*')
        .next()
        .unwrap_or("")
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '|' | ':' | '-' | '–' | '—' | '•' | '·' | '_' | '>'))
        .to_string();
    for dominio in [".com.br", ".COM.BR", ".com", ".COM"] {
        s = s.replace(dominio, "");
    }
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().any(|c| c.is_lowercase()) {
        return s;
    }
    let letras = s.chars().filter(|c| c.is_alphabetic()).count();
    if (1..=3).contains(&letras) && s.chars().all(|c| c.is_alphabetic()) {
        return s;
    }
    s.split(' ')
        .map(|p| {
            let mut cs = p.chars();
            match cs.next() {
                Some(f) => f.to_uppercase().collect::<String>() + &cs.as_str().to_lowercase(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Um token longo (>= 10 caracteres) usa poucas letras distintas? Lixo de OCR
/// num trecho ilegível (`ededededodode`, `edodededdedoded`) sai só de 3 ou 4
/// letras repetidas sem padrão fixo de bloco; nome de verdade, mesmo longo
/// (`restaurantes`), usa muito mais letras diferentes.
fn token_com_poucas_letras_distintas(token: &str) -> bool {
    let chars: Vec<char> = token.chars().collect();
    let len = chars.len();
    if len < 10 {
        return false;
    }
    let distintos: std::collections::HashSet<char> = chars.into_iter().collect();
    distintos.len() <= 5
}

/// Um token longo (>= 10 caracteres) tem repetição excessiva de um n-grama curto (2 a 4 caracteres)?
/// Sintoma clássico de leitura corrompida de OCR em trecho com ruído gráfico.
fn token_dominado_por_ngram_repetido(token: &str) -> bool {
    let chars: Vec<char> = token.chars().collect();
    let len = chars.len();
    if len < 10 {
        return false;
    }
    for g in 2..=4 {
        for deslocamento in 0..g {
            if deslocamento + g > len {
                continue;
            }
            let mut contagens: std::collections::HashMap<&[char], usize> = std::collections::HashMap::new();
            let mut i = deslocamento;
            while i + g <= len {
                let bloco = &chars[i..i + g];
                *contagens.entry(bloco).or_default() += 1;
                i += g;
            }
            if let Some(&maior_contagem) = contagens.values().max() {
                if maior_contagem * g * 10 >= len * 7 {
                    return true;
                }
            }
        }
    }
    false
}

/// O texto lido pelo OCR serve como nome de destinatário? Recusa lixo de
/// leitura (`Tac eee dede dede dede dd E A`): sem palavra de 3 letras seguidas,
/// com pouca letra, com palavra repetida 3 vezes ou com maioria de palavras
/// de até 3 caracteres. Sigla sozinha (`EXA`) passa.
pub fn parece_nome(ocr: &str) -> bool {
    let texto = ocr.split('*').next().unwrap_or("");
    let palavras: Vec<String> = texto
        .split_whitespace()
        .map(|p| p.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase())
        .filter(|p| !p.is_empty())
        .collect();
    let sem_espaco = texto.chars().filter(|c| !c.is_whitespace()).count();
    let letras = texto.chars().filter(|c| c.is_alphabetic()).count();
    let tem_palavra_de_3_letras = texto.split(|c: char| !c.is_alphabetic()).any(|trecho| trecho.chars().count() >= 3);
    if !tem_palavra_de_3_letras || letras * 10 < sem_espaco * 6 {
        return false;
    }
    let curtas = palavras.iter().filter(|p| p.chars().count() <= 3).count();
    if palavras.len() >= 5 && curtas * 2 > palavras.len() {
        return false;
    }
    let repete_3_vezes = palavras.iter().any(|p| palavras.iter().filter(|q| *q == p).count() >= 3);
    if palavras.len() >= 4 && repete_3_vezes {
        return false;
    }
    if palavras.iter().any(|p| token_dominado_por_ngram_repetido(p) || token_com_poucas_letras_distintas(p)) {
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chave_tira_dominio_asterisco_acento_e_documento() {
        assert_eq!(chave_destinatario("IFOOD.COM *AGENCIA DE RESTAURANTES"), "ifood");
        assert_eq!(chave_destinatario("  Padaria   Pão Quente  "), "padaria pao quente");
        assert_eq!(chave_destinatario("Loja X 12345678000199"), "loja x");
        assert_eq!(chave_destinatario("Site.com.br"), "site");
        assert_eq!(chave_destinatario("PESSOA S. EXEMPLO"), "pessoa s exemplo");
    }

    #[test]
    fn nomes_genericos_do_celular() {
        for n in ["IMG-20261010-WA0094", "Screenshot_20261010-202512", "PXL_20261010_1", "20261010_202512", "img_1"] {
            assert!(eh_nome_generico(n), "{n}");
        }
        for n in ["iFood", "Mercado do bairro", "Ovo"] {
            assert!(!eh_nome_generico(n), "{n}");
        }
    }

    #[test]
    fn nome_digitado_vale_e_ganha_pago_sem_repetir() {
        assert_eq!(nome_base("iFood", Some("Ifood")), "iFood pago");
        assert_eq!(nome_base("Ovo pago", None), "Ovo pago");
        assert_eq!(nome_base("Pizza paga", None), "Pizza paga");
    }

    #[test]
    fn nome_generico_usa_o_destinatario_ou_comprovante() {
        assert_eq!(nome_base("IMG-20261010-WA0094", Some("Ifood")), "Ifood pago");
        assert_eq!(nome_base("IMG-20261010-WA0094", None), "Comprovante pago");
    }

    #[test]
    fn sigla_curta_do_destinatario_fica_em_maiusculas() {
        assert_eq!(nome_base("IMG-20261010-WA0094", Some(&exibicao_do_destinatario("EXA"))), "EXA pago");
    }

    #[test]
    fn sanitiza_caracteres_proibidos_e_travessia() {
        assert_eq!(sanitizar(r"..\..\x"), "x");
        assert_eq!(sanitizar("a<b>c:d\"e/f\\g|h?i*j"), "abcdefghij");
        assert_eq!(sanitizar("   ...  "), "Comprovante");
        assert_eq!(sanitizar(&"a".repeat(200)).chars().count(), 80);
    }

    #[test]
    fn sanitiza_toda_a_lista_de_proibidos_e_controles() {
        for c in CARACTERES_PROIBIDOS {
            assert_eq!(sanitizar(&format!("a{c}b")), "ab", "{c:?}");
        }
        assert_eq!(sanitizar("a\u{0}b\tc\nd"), "abcd");
    }

    #[test]
    fn sanitiza_ponto_e_espaco_no_fim_inclusive_apos_o_corte() {
        assert_eq!(sanitizar("Mercado. . "), "Mercado");
        assert_eq!(sanitizar("Mercado ."), "Mercado");
        assert_eq!(sanitizar(&format!("{}.b", "a".repeat(79))), "a".repeat(79));
        assert_eq!(sanitizar(&format!("{} b", "a".repeat(79))), "a".repeat(79));
    }

    #[test]
    fn sanitiza_nomes_reservados_do_windows() {
        for r in ["CON", "prn", "Aux", "NUL", "COM1", "com9", "LPT1", "lpt9", " con "] {
            let s = sanitizar(r);
            assert!(!eh_reservado(s.split('.').next().unwrap()), "{r} -> {s}");
            assert!(s.starts_with(r.trim()), "{r} -> {s}");
        }
        assert_eq!(sanitizar("CON"), "CON_");
        assert_eq!(sanitizar("nul.txt"), "nul_.txt");
        assert_eq!(sanitizar(&format!("CON.{}", "x".repeat(100))).chars().count(), 80);
        // Parecido, mas não reservado.
        assert_eq!(sanitizar("Console"), "Console");
        assert_eq!(sanitizar("COM10"), "COM10");
        assert_eq!(sanitizar("COM"), "COM");
    }

    #[test]
    fn nome_seguro_recusa_o_que_o_windows_nao_aceita() {
        for ok in ["Mercado", "Água e luz", "a.b", "COM10", "Console"] {
            assert!(eh_nome_seguro(ok), "{ok}");
        }
        for ruim in [
            "", ".", "..", "a.", "a ", "a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "a\u{7}b",
            "CON", "nul", "Lpt3.txt",
        ] {
            assert!(!eh_nome_seguro(ruim), "{ruim:?}");
        }
    }

    #[test]
    fn exibicao_vira_titulo_sem_dominio() {
        assert_eq!(exibicao_do_destinatario("IFOOD.COM"), "Ifood");
        assert_eq!(exibicao_do_destinatario("Padaria Pão Quente Ltda"), "Padaria Pão Quente Ltda");
        assert_eq!(exibicao_do_destinatario("MERCADO FICTICIO LTDA"), "Mercado Ficticio Ltda");
    }

    #[test]
    fn ocr_com_lixo_nao_parece_nome() {
        for lixo in [
            "Tac eee dede dede dede dd E A",
            "",
            "   ",
            "A E",
            "Ab Cd",
            "12 3456 78 9",
            "Loja 12345 678 9",
            "Xyz abc qw er ty ui op",
            "Mercado Mercado Mercado Mercado",
            "Jefferson xyxyxyxyxyxy xy yxyxyxyxyxyx",
            "JEFFERSON ededededodode ded edodededdedoded",
        ] {
            assert!(!parece_nome(lixo), "{lixo:?}");
        }
    }

    #[test]
    fn ocr_com_ngram_repetido_nao_parece_nome() {
        assert!(!parece_nome("Jefferson xyxyxyxyxyxy xy yxyxyxyxyxyx"));
    }

    /// Caso de OCR com poucas letras distintas (diálogo "Para confirmar" da
    /// Caixa de entrada): o teste anterior (n-grama perfeitamente periódico)
    /// não cobria este caso real, cuja cobertura de bloco fica em ~61% e
    /// ~40% — abaixo do limiar de 70% do n-grama sozinho. A causa real é
    /// poucas letras distintas num token longo (3 letras em 13 e em 15
    /// caracteres), por isso `token_com_poucas_letras_distintas` existe.
    #[test]
    fn ocr_com_texto_real_do_bug_nao_parece_nome() {
        assert!(!parece_nome("JEFFERSON ededededodode ded edodededdedoded"));
    }

    #[test]
    fn ocr_com_nome_de_verdade_parece_nome() {
        for nome in [
            "IFOOD.COM *AGENCIA DE RESTAURANTES",
            "Padaria Pão Quente Ltda",
            "MERCADO FICTICIO LTDA",
            "PESSOA S. EXEMPLO",
            "Ana Exemplo",
            "Zé da Silva",
            "EXA",
            "99 Food",
            "Cidade Exemplo Comercio de Roupas Ltda",
        ] {
            assert!(parece_nome(nome), "{nome:?}");
        }
    }

    #[test]
    fn exibicao_mantem_sigla_de_ate_3_letras() {
        assert_eq!(exibicao_do_destinatario("EXA"), "EXA");
        assert_eq!(exibicao_do_destinatario("ABCD"), "Abcd");
    }

    #[test]
    fn exibicao_remove_ruido_ocr_nas_bordas_preservando_hifen_interno() {
        assert_eq!(
            exibicao_do_destinatario("| AMAZON SERVICOS DE VAREJO DO BRASIL LTDA"),
            "Amazon Servicos De Varejo Do Brasil Ltda"
        );
        assert_eq!(exibicao_do_destinatario(" - Coca-Cola : "), "Coca-Cola");
    }

    #[test]
    fn chave_do_nome_ignora_pago_e_copia_numerada_mas_nao_numero_solto() {
        assert_eq!(chave_do_nome("Combustivel pago").as_deref(), Some("combustivel"));
        assert_eq!(chave_do_nome("Combustivel (2)").as_deref(), Some("combustivel"));
        assert_eq!(chave_do_nome("Combustível").as_deref(), Some("combustivel"));
        assert_eq!(chave_do_nome("Apto 101").as_deref(), Some("apto 101"));
        assert_ne!(chave_do_nome("Apto 101"), chave_do_nome("Apto 202"));
        assert_eq!(chave_do_nome("Foto"), None);
        assert_eq!(chave_do_nome("IMG-2026"), None);
        assert_eq!(chave_do_nome("conta ()").as_deref(), Some("conta ()"));
    }
}
