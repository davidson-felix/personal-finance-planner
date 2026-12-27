//! Lê a planilha de Movimentação da B3 (xlsx) e devolve as linhas cruas.
//! Fino de propósito: a regra mora em `normalizar`.

#[cfg(test)]
use std::path::Path;

#[cfg(test)]
use calamine::{open_workbook_auto, Data, DataType, Reader};

#[cfg(test)]
use super::normalizar::{validar_cabecalho, LinhaBruta, ERRO_NAO_E_B3};

#[cfg(test)]
fn texto(celula: &Data) -> String {
    match celula {
        Data::DateTime(_) | Data::DateTimeIso(_) => {
            celula.as_date().map(|d| d.format("%d/%m/%Y").to_string()).unwrap_or_default()
        }
        outra => outra.to_string().trim().to_string(),
    }
}

/// Número de uma célula. Texto com vírgula é tratado como pt-BR ("1.234,56").
#[cfg(test)]
fn numero(celula: &Data) -> Option<f64> {
    match celula {
        Data::Float(f) => Some(*f),
        Data::Int(i) => Some(*i as f64),
        Data::String(s) if s.contains(',') => s.trim().replace('.', "").replace(',', ".").parse().ok(),
        Data::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

#[cfg(test)]
pub fn ler_xlsx(caminho: &Path) -> Result<Vec<LinhaBruta>, String> {
    let mut planilha = open_workbook_auto(caminho).map_err(|e| format!("Não foi possível abrir a planilha: {e}"))?;
    let faixa = planilha
        .worksheet_range_at(0)
        .ok_or_else(|| ERRO_NAO_E_B3.to_string())?
        .map_err(|e| format!("Não foi possível ler a planilha: {e}"))?;

    let mut linhas = faixa.rows();
    let cabecalho: Vec<String> = linhas.next().ok_or_else(|| ERRO_NAO_E_B3.to_string())?.iter().map(texto).collect();
    validar_cabecalho(&cabecalho)?;

    linhas
        .enumerate()
        .filter(|(_, celulas)| celulas.iter().any(|c| !matches!(c, Data::Empty)))
        .map(|(i, c)| {
            let numero_linha = i + 2;
            let celula = |indice: usize| c.get(indice).unwrap_or(&Data::Empty);
            Ok(LinhaBruta {
                entrada_saida: texto(celula(0)),
                data: texto(celula(1)),
                movimentacao: texto(celula(2)),
                produto: texto(celula(3)),
                instituicao: texto(celula(4)),
                quantidade: numero(celula(5)).ok_or_else(|| format!("linha {numero_linha}: quantidade inválida"))?,
                preco_unitario: texto(celula(6)),
                valor: numero(celula(7)).ok_or_else(|| format!("linha {numero_linha}: valor inválido"))?,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_ficticia.xlsx")
    }

    fn fixture_vazia() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_vazia.xlsx")
    }

    fn fixture_so_cabecalho() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_so_cabecalho.xlsx")
    }

    #[test]
    fn planilha_vazia_recusa_com_erro_nao_e_b3() {
        // Planilha sem nenhuma linha ativa o ramo de cabeçalho ausente e recusa como arquivo não-B3.
        let erro = ler_xlsx(&fixture_vazia()).unwrap_err();
        assert_eq!(erro, ERRO_NAO_E_B3);
    }

    #[test]
    fn planilha_so_com_cabecalho_devolve_vetor_vazio() {
        // Planilha com cabeçalho B3 válido mas sem movimentações é aceita com zero linhas.
        let linhas = ler_xlsx(&fixture_so_cabecalho()).unwrap();
        assert!(linhas.is_empty());
    }

    #[test]
    fn le_as_6_linhas_da_fixture() {
        let linhas = ler_xlsx(&fixture()).unwrap();
        assert_eq!(linhas.len(), 6);
        assert_eq!(linhas[0].data, "02/03/2026");
        assert_eq!(linhas[0].quantidade, 0.5);
        assert_eq!(linhas[0].valor, 400.0);
        assert_eq!(linhas[2].movimentacao, "RESGATE ANTECIPADO/");
    }

    #[test]
    fn arquivo_que_nao_e_planilha_vira_erro_legivel() {
        let dir = std::env::temp_dir().join(format!("b3-leitor-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let falso = dir.join("falso.xlsx");
        std::fs::write(&falso, b"isto nao e um xlsx").unwrap();
        let erro = ler_xlsx(&falso).unwrap_err();
        assert!(erro.starts_with("Não foi possível abrir a planilha"), "{erro}");
    }

    #[test]
    fn numero_em_texto_pt_br_tambem_vale() {
        assert_eq!(numero(&Data::String("1.234,56".into())), Some(1234.56));
        assert_eq!(numero(&Data::String("0.25".into())), Some(0.25));
        assert_eq!(numero(&Data::Int(5)), Some(5.0));
        assert_eq!(numero(&Data::Empty), None);
    }
}
