//! Linhas cruas da planilha de Movimentação da B3 → movimentações do livro.
//! Puro. Quantidade e valor viram inteiros aqui, uma vez só.

use std::collections::HashMap;

use chrono::NaiveDate;
use sha2::{Digest, Sha256};

use crate::portfolio::lotes::Evento;

pub const CABECALHO: [&str; 8] = [
    "Entrada/Saída",
    "Data",
    "Movimentação",
    "Produto",
    "Instituição",
    "Quantidade",
    "Preço unitário",
    "Valor da Operação",
];
pub const ERRO_NAO_E_B3: &str = "Este arquivo não parece a Movimentação da B3";
const PREFIXOS_RENDA_FIXA: [&str; 7] = ["CDB", "LCI", "LCA", "LC", "DEB", "CRI", "CRA"];
/// Teto da quantidade em micros: o mesmo de `portfolio::ativos::QUANTIDADE_MAX_MICROS` vezes 100,
/// porque o CDB vem em centavos de cota (R$124 mil = 12,4 milhões de cotas).
const TETO_MICROS: f64 = 1e17;

#[derive(Debug, Clone, PartialEq)]
pub struct LinhaBruta {
    pub entrada_saida: String,
    pub data: String,
    pub movimentacao: String,
    pub produto: String,
    pub instituicao: String,
    pub quantidade: f64,
    pub preco_unitario: String,
    pub valor: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClasseB3 {
    Tesouro,
    RendaFixa,
    RendaVariavel,
}

impl ClasseB3 {
    pub fn como_texto(self) -> &'static str {
        match self {
            ClasseB3::Tesouro => "tesouro",
            ClasseB3::RendaFixa => "renda_fixa",
            ClasseB3::RendaVariavel => "renda_variavel",
        }
    }

    pub fn de_texto(texto: &str) -> Option<ClasseB3> {
        [ClasseB3::Tesouro, ClasseB3::RendaFixa, ClasseB3::RendaVariavel].into_iter().find(|c| c.como_texto() == texto)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MovimentacaoNova {
    pub data: NaiveDate,
    pub sentido: &'static str,
    pub evento: Evento,
    pub movimento_b3: Option<String>,
    pub produto_b3: String,
    pub instituicao: Option<String>,
    pub ativo_chave: String,
    pub classe_b3: ClasseB3,
    pub quantidade_micros: i64,
    pub valor_centavos: i64,
    pub preco_unitario_texto: Option<String>,
    pub linha_arquivo: Option<i64>,
    pub hash_linha: String,
}

/// Maiúsculas, sem acento, sem espaço nas pontas e sem a `/` final que a B3
/// põe em alguns resgates ("RESGATE ANTECIPADO/").
pub fn dobrar(texto: &str) -> String {
    let maiusculo: String = texto
        .trim()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'Á' | 'À' | 'Â' | 'Ã' | 'Ä' => 'A',
            'é' | 'è' | 'ê' | 'É' | 'È' | 'Ê' => 'E',
            'í' | 'Í' => 'I',
            'ó' | 'ô' | 'õ' | 'Ó' | 'Ô' | 'Õ' => 'O',
            'ú' | 'ü' | 'Ú' | 'Ü' => 'U',
            'ç' | 'Ç' => 'C',
            outro => outro.to_ascii_uppercase(),
        })
        .collect();
    maiusculo.trim_end_matches('/').trim().to_string()
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn validar_cabecalho(cabecalho: &[String]) -> Result<(), String> {
    let confere = cabecalho.len() == CABECALHO.len()
        && cabecalho.iter().zip(CABECALHO).all(|(lido, esperado)| dobrar(lido) == dobrar(esperado));
    if confere {
        Ok(())
    } else {
        Err(ERRO_NAO_E_B3.to_string())
    }
}

pub fn evento_de(movimentacao: &str) -> Evento {
    match dobrar(movimentacao).as_str() {
        "COMPRA" | "APLICACAO" => Evento::Compra,
        "RESGATE ANTECIPADO" | "RESGATE" | "VENDA" => Evento::Resgate,
        "VENCIMENTO" => Evento::Vencimento,
        "AMORTIZACAO" => Evento::Amortizacao,
        "PAGAMENTO DE JUROS" | "JUROS" => Evento::Juros,
        _ => Evento::Desconhecido,
    }
}

pub fn chave_e_classe(produto: &str) -> (String, ClasseB3) {
    let dobrado = dobrar(produto);
    if dobrado.starts_with("TESOURO ") {
        return (dobrado, ClasseB3::Tesouro);
    }
    let partes: Vec<&str> = dobrado.split(" - ").map(str::trim).collect();
    match partes.as_slice() {
        [tipo, codigo, ..] if PREFIXOS_RENDA_FIXA.contains(tipo) && !codigo.is_empty() => {
            (format!("{tipo}:{codigo}"), ClasseB3::RendaFixa)
        }
        [ticker, ..] => (ticker.split_whitespace().next().unwrap_or(ticker).to_string(), ClasseB3::RendaVariavel),
        [] => (dobrado, ClasseB3::RendaVariavel),
    }
}

fn inteiro(valor: f64, escala: f64) -> Option<i64> {
    let escalado = (valor * escala).round();
    (valor.is_finite() && valor >= 0.0 && escalado <= TETO_MICROS).then_some(escalado as i64)
}

pub fn normalizar(linhas: &[LinhaBruta]) -> Result<Vec<MovimentacaoNova>, String> {
    let mut ocorrencias: HashMap<String, u32> = HashMap::new();
    linhas
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let numero = i as i64 + 2; // a linha 1 é o cabeçalho
            let sentido = match dobrar(&l.entrada_saida).as_str() {
                "CREDITO" => "credito",
                "DEBITO" => "debito",
                outro => return Err(format!("linha {numero}: Entrada/Saída inesperada ({outro})")),
            };
            let data = NaiveDate::parse_from_str(l.data.trim(), "%d/%m/%Y")
                .map_err(|_| format!("linha {numero}: data inválida ({})", l.data))?;
            let quantidade_micros =
                inteiro(l.quantidade, 1e6).ok_or_else(|| format!("linha {numero}: quantidade inválida"))?;
            let valor_centavos = inteiro(l.valor, 100.0).ok_or_else(|| format!("linha {numero}: valor inválido"))?;
            let (ativo_chave, classe_b3) = chave_e_classe(&l.produto);

            let base = format!(
                "{data}|{sentido}|{}|{}|{}|{quantidade_micros}|{valor_centavos}",
                l.movimentacao.trim(),
                l.produto.trim(),
                l.instituicao.trim()
            );
            let ocorrencia = ocorrencias.entry(base.clone()).or_insert(0);
            *ocorrencia += 1;

            Ok(MovimentacaoNova {
                data,
                sentido,
                evento: evento_de(&l.movimentacao),
                movimento_b3: Some(l.movimentacao.trim().to_string()),
                produto_b3: l.produto.trim().to_string(),
                instituicao: Some(l.instituicao.trim().to_string()).filter(|s| !s.is_empty()),
                ativo_chave,
                classe_b3,
                quantidade_micros,
                valor_centavos,
                preco_unitario_texto: Some(l.preco_unitario.trim().to_string()).filter(|s| !s.is_empty()),
                linha_arquivo: Some(numero),
                hash_linha: sha256_hex(format!("{base}|{ocorrencia}").as_bytes()),
            })
        })
        .collect()
}

pub fn abertura_manual(
    ativo_chave: &str,
    produto_b3: &str,
    classe_b3: ClasseB3,
    data: NaiveDate,
    quantidade_micros: i64,
    valor_centavos: i64,
) -> MovimentacaoNova {
    MovimentacaoNova {
        data,
        sentido: "credito",
        evento: Evento::Abertura,
        movimento_b3: None,
        produto_b3: produto_b3.to_string(),
        instituicao: None,
        ativo_chave: ativo_chave.to_string(),
        classe_b3,
        quantidade_micros,
        valor_centavos,
        preco_unitario_texto: None,
        linha_arquivo: None,
        hash_linha: sha256_hex(format!("manual|{ativo_chave}|{data}|{quantidade_micros}|{valor_centavos}").as_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linha(es: &str, data: &str, mov: &str, prod: &str, q: f64, preco: &str, v: f64) -> LinhaBruta {
        LinhaBruta {
            entrada_saida: es.into(),
            data: data.into(),
            movimentacao: mov.into(),
            produto: prod.into(),
            instituicao: "CORRETORA EXEMPLO".into(),
            quantidade: q,
            preco_unitario: preco.into(),
            valor: v,
        }
    }

    #[test]
    fn os_7_textos_de_movimento_da_planilha_exemplo() {
        assert_eq!(evento_de("Compra"), Evento::Compra);
        assert_eq!(evento_de("APLICAÇÃO"), Evento::Compra);
        assert_eq!(evento_de("RESGATE ANTECIPADO"), Evento::Resgate);
        assert_eq!(evento_de("RESGATE ANTECIPADO/"), Evento::Resgate);
        assert_eq!(evento_de("VENCIMENTO"), Evento::Vencimento);
        assert_eq!(evento_de("AMORTIZAÇÃO"), Evento::Amortizacao);
        assert_eq!(evento_de("PAGAMENTO DE JUROS"), Evento::Juros);
        assert_eq!(evento_de("Venda"), Evento::Resgate);
        assert_eq!(evento_de("BONIFICAÇÃO EM ATIVOS"), Evento::Desconhecido);
    }

    #[test]
    fn dobrar_ignora_acento_caixa_e_barra_final() {
        assert_eq!(dobrar("  Aplicação/ "), "APLICACAO");
        assert_eq!(dobrar("Crédito"), "CREDITO");
    }

    #[test]
    fn chave_e_classe_por_produto() {
        assert_eq!(chave_e_classe("Tesouro IPCA+ 2050"), ("TESOURO IPCA+ 2050".into(), ClasseB3::Tesouro));
        assert_eq!(
            chave_e_classe("CDB - CDBFICT001 - BANCO EXEMPLO S.A."),
            ("CDB:CDBFICT001".into(), ClasseB3::RendaFixa)
        );
        assert_eq!(chave_e_classe("CDB - CDBFICT001"), ("CDB:CDBFICT001".into(), ClasseB3::RendaFixa));
        assert_eq!(
            chave_e_classe("DEB - CSNA10 - COMPANHIA SIDERURGICA NACIONAL"),
            ("DEB:CSNA10".into(), ClasseB3::RendaFixa)
        );
        assert_eq!(
            chave_e_classe("LCI - LCIFICT001 - BARI COMPANHIA HIPOTECARIA"),
            ("LCI:LCIFICT001".into(), ClasseB3::RendaFixa)
        );
        assert_eq!(
            chave_e_classe("PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS"),
            ("PETR4".into(), ClasseB3::RendaVariavel)
        );
    }

    #[test]
    fn quantidade_e_valor_viram_inteiros_uma_vez() {
        let m = normalizar(&[
            linha("Credito", "06/10/2026", "Compra", "Tesouro IPCA+ 2050", 0.25, "1111.41", 277.85),
            linha("Credito", "05/10/2026", "APLICAÇÃO", "CDB - CDBFICT001", 100_000.0, "0.01", 1_000.0),
        ])
        .unwrap();
        assert_eq!(m[0].quantidade_micros, 250_000);
        assert_eq!(m[0].valor_centavos, 27_785);
        assert_eq!(m[0].sentido, "credito");
        assert_eq!(m[0].linha_arquivo, Some(2));
        assert_eq!(m[1].quantidade_micros, 100_000_000_000, "CDB vem em centavos de cota");
        assert_eq!(m[1].valor_centavos, 100_000);
    }

    #[test]
    fn linhas_identicas_no_mesmo_arquivo_tem_hashes_diferentes_e_estaveis() {
        let l = linha(
            "Debito",
            "10/06/2025",
            "RESGATE ANTECIPADO/",
            "CDB - CDBFICT002 - BANCO EXEMPLO S/A",
            5000.0,
            "0.01000000",
            50.00,
        );
        let a = normalizar(&[l.clone(), l.clone()]).unwrap();
        assert_ne!(a[0].hash_linha, a[1].hash_linha);
        let b = normalizar(&[l.clone(), l]).unwrap();
        assert_eq!(a[0].hash_linha, b[0].hash_linha, "mesmo arquivo de novo = mesmos hashes");
    }

    #[test]
    fn cabecalho_errado_recusa_com_a_mensagem_da_spec() {
        let ok: Vec<String> = CABECALHO.iter().map(|c| c.to_string()).collect();
        assert!(validar_cabecalho(&ok).is_ok());
        let mut errado = ok.clone();
        errado[2] = "Evento".into();
        assert_eq!(validar_cabecalho(&errado).unwrap_err(), ERRO_NAO_E_B3);
        assert_eq!(validar_cabecalho(&ok[..7]).unwrap_err(), ERRO_NAO_E_B3);
    }

    #[test]
    fn data_ou_sentido_invalido_aponta_a_linha() {
        let e =
            normalizar(&[linha("Credito", "2026-10-06", "Compra", "Tesouro IPCA+ 2050", 1.0, "1", 1.0)]).unwrap_err();
        assert!(e.contains("linha 2"), "{e}");
        let e =
            normalizar(&[linha("Talvez", "06/10/2026", "Compra", "Tesouro IPCA+ 2050", 1.0, "1", 1.0)]).unwrap_err();
        assert!(e.contains("linha 2"), "{e}");
        let e =
            normalizar(&[linha("Credito", "06/10/2026", "Compra", "Tesouro IPCA+ 2050", -1.0, "1", 1.0)]).unwrap_err();
        assert!(e.contains("linha 2"), "{e}");
    }

    #[test]
    fn abertura_manual_tem_origem_propria_e_hash_estavel() {
        let data = NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let a = abertura_manual("CDB:X", "CDB - X", ClasseB3::RendaFixa, data, 1_000_000, 100);
        assert_eq!(a.evento, Evento::Abertura);
        assert_eq!(a.linha_arquivo, None);
        assert_eq!(
            a.hash_linha,
            abertura_manual("CDB:X", "CDB - X", ClasseB3::RendaFixa, data, 1_000_000, 100).hash_linha
        );
    }

    // Trava que ticker em minúsculas gera ativo_chave em maiúsculas com classe de renda variável.
    #[test]
    fn ticker_em_minusculas_vira_chave_em_maiusculas() {
        assert_eq!(
            chave_e_classe("petr4 - petroleo brasileiro s.a. petrobras"),
            ("PETR4".into(), ClasseB3::RendaVariavel)
        );
        assert_eq!(chave_e_classe("vale3 - vale s.a."), ("VALE3".into(), ClasseB3::RendaVariavel));
    }

    // Trava que a classe decorre exclusivamente do primeiro prefixo e não de ocorrências do ticker no nome.
    #[test]
    fn tipo_de_ativo_vem_do_primeiro_trecho_e_nao_de_substring_do_nome() {
        assert_eq!(chave_e_classe("LIGT3 - LIGHT S.A."), ("LIGT3".into(), ClasseB3::RendaVariavel));
        assert_eq!(chave_e_classe("LIG - LIGT3 - LIGHT S.A."), ("LIG".into(), ClasseB3::RendaVariavel));
        assert_eq!(chave_e_classe("LCA4 - EMPRESA"), ("LCA4".into(), ClasseB3::RendaVariavel));
        assert_eq!(chave_e_classe("CDBX - CODIGO1"), ("CDBX".into(), ClasseB3::RendaVariavel));
        assert_eq!(chave_e_classe("CDB - LIGT3 - BANCO"), ("CDB:LIGT3".into(), ClasseB3::RendaFixa));
    }

    // Trava que normalizar gera chave maiúscula e classe correta mantendo produto_b3 exatamente como veio na linha.
    #[test]
    fn normalizar_preserva_produto_b3_original_e_coloca_chave_em_maiusculas() {
        let m = normalizar(&[linha("Credito", "06/10/2026", "Compra", "petr4 - petrobras", 100.0, "35.50", 3550.0)])
            .unwrap();
        assert_eq!(m[0].ativo_chave, "PETR4");
        assert_eq!(m[0].classe_b3, ClasseB3::RendaVariavel);
        assert_eq!(m[0].produto_b3, "petr4 - petrobras");
    }
}
