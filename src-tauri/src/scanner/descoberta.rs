//! Descoberta de anos/meses/arquivos dentro da raiz de documentos.
//! Porte de `scanner.js:125-188`, incluindo a validação de fronteira que
//! bloqueia travessia de caminho via `ano`/`mes` vindos do frontend.

use crate::scanner::dicionario::Dicionario;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const MESES: [&str; 12] = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];

pub fn mes_num(mes: &str) -> Option<u32> {
    MESES.iter().position(|m| m.eq_ignore_ascii_case(mes)).map(|i| i as u32 + 1)
}

/// Validação de fronteira: só a lista fixa `AAAA` (4 dígitos) é aceita como
/// ano. Porte de `anoValido` (`scanner.js:125-127`).
pub fn ano_valido(ano: &str) -> bool {
    ano.len() == 4 && ano.chars().all(|c| c.is_ascii_digit())
}

/// Só os 12 meses da lista fixa são aceitos, case-insensitive. Porte de
/// `mesValido` (`scanner.js:129-131`).
pub fn mes_valido(mes: &str) -> bool {
    mes_num(mes).is_some()
}

/// Lista as pastas de ano (`AAAA`) que têm uma subpasta `Contas`. Porte de
/// `listarAnos` (`scanner.js:133-141`).
pub fn listar_anos(raiz: &Path) -> Vec<String> {
    let Ok(entradas) = std::fs::read_dir(raiz) else {
        return Vec::new();
    };
    let mut anos: Vec<String> = entradas
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_str().is_some_and(ano_valido) && e.path().join("Contas").is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    anos.sort();
    anos
}

/// Só meses da lista fixa `JAN..DEZ` — filtra de propósito subpastas de
/// `Contas/` que não são meses (arquivos avulsos agrupados por assunto).
/// Porte de `listarMeses` (`scanner.js:149-160`).
pub fn listar_meses(raiz: &Path, ano: &str) -> Vec<String> {
    if !ano_valido(ano) {
        return Vec::new();
    }
    let base = raiz.join(ano).join("Contas");
    let Ok(entradas) = std::fs::read_dir(&base) else {
        return Vec::new();
    };
    let presentes: std::collections::HashSet<String> = entradas
        .filter_map(Result::ok)
        .filter(|e| {
            let nome_upper = e.file_name().to_string_lossy().to_uppercase();
            MESES.contains(&nome_upper.as_str()) && e.path().is_dir()
        })
        .map(|e| e.file_name().to_string_lossy().to_uppercase())
        .collect();
    MESES.iter().filter(|m| presentes.contains(**m)).map(|m| m.to_string()).collect()
}

fn normalizar_nome_pasta(nome: &str) -> String {
    let limpo = crate::scanner::normalizacao::sem_acento(nome).replace(['-', '_'], " ");
    limpo.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Reconhece subpastas de renda extra dentro da pasta do mês (`Contas/<MES>/`),
/// sem acento, sem diferença de maiúsculas, no singular ou plural (`renda extra`, `rendas extras`).
/// Os arquivos dentro dela são lidos pelo módulo `renda_extra`, nunca pelo scanner de despesas.
pub fn pasta_de_renda_extra(nome: &str) -> bool {
    matches!(normalizar_nome_pasta(nome).as_str(), "renda extra" | "rendas extras" | "renda extras" | "rendas extra")
}

/// Reconhece a pasta de receitas do ano (`AAAA/<Receitas>/`), sem diferenciar
/// maiúsculas, no singular ou plural (`receita`, `receitas`).
pub fn pasta_de_receitas(nome: &str) -> bool {
    matches!(normalizar_nome_pasta(nome).as_str(), "receita" | "receitas")
}

/// Lista arquivos candidatos de um mês e de um nível de subpasta dele (a
/// subpasta é a categoria, ver `Arquivo::categoria_pasta`), deduplicados por caminho em
/// minúsculas (o Windows é case-insensitive: `.PDF` e `.pdf` seriam o
/// mesmo arquivo lido duas vezes sem essa dedupe) e filtrados pelo gate de
/// extensão do dicionário. Porte de `listarArquivos` (`scanner.js:170-188`).
///
/// `ano`/`mes` são validados aqui mesmo — são a fronteira de confiança: um
/// `ano = "../../../Windows"` vindo de um comando Tauri não pode sair da
/// raiz de documentos.
pub fn listar_arquivos_com_tamanho(raiz: &Path, ano: &str, mes: &str, dic: &Dicionario) -> Vec<(PathBuf, u64)> {
    if !ano_valido(ano) || !mes_valido(mes) {
        return Vec::new();
    }
    let dir = raiz.join(ano).join("Contas").join(mes.to_uppercase());

    let mut vistos: BTreeMap<String, (PathBuf, u64)> = BTreeMap::new();
    let mut pastas = vec![(dir, true)];
    // A ordem de visita não importa: `vistos` é ordenado e a saída é ordenada.
    while let Some((pasta, eh_mes)) = pastas.pop() {
        let Ok(entradas) = std::fs::read_dir(&pasta) else { continue };
        for entrada in entradas.filter_map(Result::ok) {
            // `entrada.file_type()` vem do FindNextFileW que o read_dir já fez —
            // zero syscall. `caminho.is_file()` faria um stat novo por arquivo, o
            // que sobre OneDrive dobra o custo da varredura do mês.
            let Ok(tipo) = entrada.file_type() else { continue };
            if tipo.is_dir() {
                // Só UM nível: a subpasta do mês é a categoria (caixa de entrada).
                if eh_mes {
                    let nome_subpasta = entrada.file_name().to_string_lossy().into_owned();
                    if !pasta_de_renda_extra(&nome_subpasta) {
                        pastas.push((entrada.path(), false));
                    }
                }
                continue;
            }
            if !tipo.is_file() {
                continue;
            }
            let caminho = entrada.path();
            let Some(ext) = caminho.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())) else {
                continue;
            };
            if !dic.extensoes_aceitas.contains(&ext) {
                continue;
            }
            let tamanho = entrada.metadata().map(|m| m.len()).unwrap_or(0);
            let chave = caminho.to_string_lossy().to_lowercase();
            vistos.entry(chave).or_insert((caminho, tamanho));
        }
    }

    let mut arquivos: Vec<(PathBuf, u64)> = vistos.into_values().collect();
    arquivos.sort_by(|a, b| a.0.cmp(&b.0));
    arquivos
}

pub fn listar_arquivos(raiz: &Path, ano: &str, mes: &str, dic: &Dicionario) -> Vec<PathBuf> {
    listar_arquivos_com_tamanho(raiz, ano, mes, dic).into_iter().map(|(p, _)| p).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn criar_ano_com_contas(base: &Path, ano: &str, meses: &[&str]) {
        for mes in meses {
            fs::create_dir_all(base.join(ano).join("Contas").join(mes)).unwrap();
        }
    }

    #[test]
    fn ano_valido_aceita_so_quatro_digitos() {
        assert!(ano_valido("2025"));
        assert!(!ano_valido("20255"));
        assert!(!ano_valido("abcd"));
    }

    #[test]
    fn mes_valido_aceita_so_a_lista_fixa_case_insensitive() {
        assert!(mes_valido("JAN"));
        assert!(mes_valido("jan"));
        assert!(!mes_valido("NAOEXISTE"));
    }

    #[test]
    fn mes_num_e_mes_valido_sao_consistentes_em_minusculas() {
        assert_eq!(mes_num("jan"), Some(1));
        assert_eq!(mes_num("Out"), Some(10));
        assert_eq!(mes_num("dez"), Some(12));
        assert_eq!(mes_num("NAOEXISTE"), None);
    }

    #[test]
    fn listar_anos_ignora_pastas_sem_subpasta_contas() {
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2024", &["JAN"]);
        fs::create_dir_all(tmp.path().join("Documentos")).unwrap();
        fs::create_dir_all(tmp.path().join("2023")).unwrap(); // sem Contas/

        assert_eq!(listar_anos(tmp.path()), vec!["2024".to_string()]);
    }

    #[test]
    fn listar_meses_ignora_subpastas_que_nao_sao_meses() {
        // Caso real documentado no scanner original: 'Boletos Avulsos' e
        // 'BPs chave' dentro de Contas/ não são meses e devem ser ignoradas.
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("Boletos Avulsos")).unwrap();

        assert_eq!(listar_meses(tmp.path(), "2025"), vec!["DEZ".to_string()]);
    }

    #[test]
    fn regressao_case_insensitivity_do_windows_nao_duplica_arquivo() {
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");
        fs::write(dir.join("Fatura.pdf"), b"a").unwrap();

        let dic = Dicionario::exemplo();
        let arquivos = listar_arquivos(tmp.path(), "2025", "DEZ", &dic);
        assert_eq!(arquivos.len(), 1);
    }

    #[test]
    fn gate_de_extensao_rejeita_video_e_planilha() {
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");
        fs::write(dir.join("Fatura.pdf"), b"a").unwrap();
        fs::write(dir.join("Video.mp4"), b"a").unwrap();
        fs::write(dir.join("Controle.xlsx"), b"a").unwrap();

        let dic = Dicionario::exemplo();
        let arquivos = listar_arquivos(tmp.path(), "2025", "DEZ", &dic);
        assert_eq!(arquivos.len(), 1);
        assert!(arquivos[0].to_string_lossy().ends_with("Fatura.pdf"));
    }

    #[test]
    fn seguranca_travessia_de_caminho_e_bloqueada() {
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");
        fs::write(dir.join("Fatura.pdf"), b"a").unwrap();
        let dic = Dicionario::exemplo();

        let ataques: &[(&str, &str)] = &[
            ("../../../Windows", "System32"),
            ("../..", "JAN"),
            ("2025", "../../.."),
            ("2025", ".."),
            ("20255", "JAN"),
            ("2025", "NAOEXISTE"),
        ];
        for (ano, mes) in ataques {
            assert_eq!(
                listar_arquivos(tmp.path(), ano, mes, &dic).len(),
                0,
                "deveria bloquear ano={ano:?} mes={mes:?}"
            );
        }
        // caso legítimo continua funcionando
        assert!(!listar_arquivos(tmp.path(), "2025", "DEZ", &dic).is_empty());
    }

    #[test]
    fn pasta_inexistente_devolve_lista_vazia_sem_lancar_erro() {
        let dic = Dicionario::exemplo();
        assert!(listar_arquivos(Path::new("Z:/nao/existe"), "2025", "DEZ", &dic).is_empty());
        assert!(listar_meses(Path::new("Z:/nao/existe"), "2025").is_empty());
        assert!(listar_anos(Path::new("Z:/nao/existe")).is_empty());
    }

    #[test]
    fn raiz_inacessivel_devolve_lista_vazia() {
        let raiz_inexistente = Path::new("Z:/caminho/completamente/inexistente/planejador");
        assert!(listar_anos(raiz_inexistente).is_empty());
        assert!(listar_meses(raiz_inexistente, "2026").is_empty());
    }

    #[test]
    fn listar_arquivos_com_tamanho_bate_com_fs_metadata() {
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");

        fs::write(dir.join("zero.pdf"), b"").unwrap();
        fs::write(dir.join("um.pdf"), b"x").unwrap();
        fs::write(dir.join("cinco_mil.pdf"), vec![0u8; 5000]).unwrap();

        let dic = Dicionario::exemplo();
        let arquivos = listar_arquivos_com_tamanho(tmp.path(), "2025", "DEZ", &dic);
        assert_eq!(arquivos.len(), 3);

        for (caminho, tamanho) in &arquivos {
            let esperado = fs::metadata(caminho).unwrap().len();
            assert_eq!(*tamanho, esperado, "tamanho divergente para {:?}", caminho);
        }

        let tamanhos: Vec<u64> = arquivos.into_iter().map(|(_, t)| t).collect();
        assert!(tamanhos.contains(&0));
        assert!(tamanhos.contains(&1));
        assert!(tamanhos.contains(&5000));
    }

    #[test]
    fn lista_um_nivel_de_subpasta_e_ignora_o_segundo() {
        let tmp = tempfile::tempdir().unwrap();
        let mes = tmp.path().join("2026").join("Contas").join("OUT");
        fs::create_dir_all(mes.join("Alimentação").join("Fundo")).unwrap();
        fs::write(mes.join("Luz OUT26.pdf"), b"x").unwrap();
        fs::write(mes.join("Alimentação").join("iFood pago.jpg"), b"x").unwrap();
        fs::write(mes.join("Alimentação").join("Fundo").join("nao.jpg"), b"x").unwrap();
        let nomes: Vec<String> = listar_arquivos(tmp.path(), "2026", "OUT", &Dicionario::exemplo())
            .iter()
            .map(|p| p.strip_prefix(&mes).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        assert_eq!(nomes, vec!["Alimentação/iFood pago.jpg", "Luz OUT26.pdf"]);
    }

    #[test]
    fn pasta_renda_extra_nao_entra_na_lista_de_arquivos_com_tamanho() {
        let tmp = tempfile::tempdir().unwrap();
        let mes = tmp.path().join("2026").join("Contas").join("OUT");
        fs::create_dir_all(mes.join("Renda Extra")).unwrap();
        fs::create_dir_all(mes.join("Mercado")).unwrap();
        fs::write(mes.join("Renda Extra").join("x.pdf"), b"x").unwrap();
        fs::write(mes.join("Mercado").join("compras.pdf"), b"x").unwrap();
        let dic = Dicionario::exemplo();
        let arquivos = listar_arquivos_com_tamanho(tmp.path(), "2026", "OUT", &dic);
        let nomes: Vec<String> =
            arquivos.iter().map(|(p, _)| p.strip_prefix(&mes).unwrap().to_string_lossy().replace('\\', "/")).collect();
        assert!(!nomes.contains(&"Renda Extra/x.pdf".to_string()), "Renda Extra não deve entrar na lista de despesas");
        assert!(nomes.contains(&"Mercado/compras.pdf".to_string()), "Mercado deve continuar presente");
    }

    #[test]
    fn pasta_de_renda_extra_reconhece_variacoes() {
        assert!(pasta_de_renda_extra("Renda Extra"));
        assert!(pasta_de_renda_extra("renda extra"));
        assert!(pasta_de_renda_extra("Rendas Extras"));
        assert!(pasta_de_renda_extra("rendas extras"));
        assert!(pasta_de_renda_extra("Renda-Extra"));
        assert!(pasta_de_renda_extra("Renda_Extra"));
        assert!(pasta_de_renda_extra("  renda extra  "));
        assert!(!pasta_de_renda_extra("Mercado"));
        assert!(!pasta_de_renda_extra("Luz"));
        assert!(!pasta_de_renda_extra("Rendimento"));
    }

    #[test]
    fn pasta_de_receitas_reconhece_variacoes() {
        assert!(pasta_de_receitas("Receitas"));
        assert!(pasta_de_receitas("receitas"));
        assert!(pasta_de_receitas(" Receita "));
        assert!(!pasta_de_receitas("Receitas extras"));
        assert!(!pasta_de_receitas("Contas"));
    }
}
