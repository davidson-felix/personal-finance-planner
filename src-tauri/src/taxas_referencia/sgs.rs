//! Leitura das séries do SGS (Sistema Gerenciador de Séries Temporais do
//! Banco Central), API pública sem chave:
//! `https://api.bcb.gov.br/dados/serie/bcdata.sgs.{n}/dados?formato=json&dataInicial=dd/mm/aaaa&dataFinal=dd/mm/aaaa`.
//!
//! Formato conferido ao vivo em 27/09/2026: lista de `{"data":"24/09/2026",
//! "valor":"13.65"}` (a 195 traz também `dataFim`, ignorado). O `valor` vem
//! como **texto** e vira inteiro em milionésimos de ponto percentual sem
//! passar por `f64`. A ordem da lista não é garantida (`ultimos/N` da 4389
//! vem do mais novo para o mais velho; a 432, ao contrário), então o valor
//! vigente é o de **maior data até hoje**, nunca "o último da lista". A 432
//! projeta a meta para datas futuras (até a próxima reunião do Copom): a
//! janela termina em hoje para essas não entrarem.

use std::time::Duration;

use chrono::NaiveDate;
use serde::Deserialize;

use super::Serie;

const TIMEOUT: Duration = Duration::from_secs(15);

/// Dias corridos pedidos antes de hoje: cobre um feriado prolongado e ainda
/// deixa ver quando o valor mais recente ficou para trás (desatualizado).
const DIAS_JANELA: i64 = 15;

/// Casas decimais aceitas no percentual: a unidade `micro_pct` (1e-6 %).
const CASAS_MICRO_PCT: usize = 6;
const MICRO_POR_PONTO_PERCENTUAL: i64 = 1_000_000;

/// Um valor publicado: data de referência e taxa em milionésimos de ponto percentual.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PontoSgs {
    pub data: NaiveDate,
    pub valor_micro_pct: i64,
}

/// O que uma consulta devolveu, com a URL exata que foi lida.
#[derive(Debug, Clone)]
pub(super) struct LeituraSgs {
    pub serie: Serie,
    pub url: String,
    pub pontos: Vec<PontoSgs>,
}

impl LeituraSgs {
    /// Valor vigente: a maior data até `hoje`.
    pub(super) fn mais_recente(&self, hoje: NaiveDate) -> Option<PontoSgs> {
        self.pontos.iter().filter(|p| p.data <= hoje).max_by_key(|p| p.data).copied()
    }
}

#[derive(Deserialize)]
struct PontoBruto {
    data: String,
    valor: String,
}

pub(super) fn url(codigo_sgs: i64, inicio: NaiveDate, fim: NaiveDate) -> String {
    let data = |d: NaiveDate| d.format("%d/%m/%Y").to_string();
    format!(
        "https://api.bcb.gov.br/dados/serie/bcdata.sgs.{codigo_sgs}/dados?formato=json&dataInicial={}&dataFinal={}",
        data(inicio),
        data(fim)
    )
}

/// "13.65" ou "13,65" → 13_650_000. Recusa sinal, separador de milhar, texto
/// vazio e mais de 6 casas — valor que não cabe exato não é arredondado.
fn valor_micro_pct(texto: &str) -> Result<i64, String> {
    let texto = texto.trim();
    let (inteira, fracao) = texto.split_once(['.', ',']).unwrap_or((texto, ""));
    let so_digitos = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if inteira.is_empty() || !so_digitos(inteira) || !so_digitos(fracao) || fracao.len() > CASAS_MICRO_PCT {
        return Err(format!("valor ilegível: {texto:?}"));
    }
    let fracao = format!("{fracao:0<CASAS_MICRO_PCT$}");
    let parte = |s: &str| s.parse::<i64>().map_err(|_| format!("valor fora da escala: {texto:?}"));
    parte(inteira)?
        .checked_mul(MICRO_POR_PONTO_PERCENTUAL)
        .and_then(|v| v.checked_add(parte(&fracao).ok()?))
        .ok_or_else(|| format!("valor fora da escala: {texto:?}"))
}

fn ponto(bruto: &PontoBruto) -> Result<PontoSgs, String> {
    let data = NaiveDate::parse_from_str(bruto.data.trim(), "%d/%m/%Y")
        .map_err(|_| format!("data ilegível: {:?}", bruto.data))?;
    Ok(PontoSgs { data, valor_micro_pct: valor_micro_pct(&bruto.valor)? })
}

/// Corpo da resposta → pontos válidos. Ponto ilegível é descartado com
/// aviso; resposta que não é a lista esperada, ou sem nenhum ponto válido,
/// é erro — a série fica indisponível, nunca zero.
pub(super) fn interpretar(serie: Serie, corpo: &str) -> Result<Vec<PontoSgs>, String> {
    let codigo = serie.codigo_sgs();
    let brutos: Vec<PontoBruto> =
        serde_json::from_str(corpo).map_err(|e| format!("SGS {codigo}: resposta inesperada ({e})"))?;
    let pontos: Vec<PontoSgs> = brutos
        .iter()
        .filter_map(|b| ponto(b).inspect_err(|e| tracing::warn!("SGS {codigo}: ponto descartado, {e}")).ok())
        .collect();
    if pontos.is_empty() {
        return Err(format!("SGS {codigo}: nenhum valor válido na resposta"));
    }
    Ok(pontos)
}

/// Consulta a série na janela `[hoje − DIAS_JANELA, hoje]`.
pub(super) async fn buscar(client: &reqwest::Client, serie: Serie, hoje: NaiveDate) -> Result<LeituraSgs, String> {
    let codigo = serie.codigo_sgs();
    let url = url(codigo, hoje - chrono::Duration::days(DIAS_JANELA), hoje);
    let resposta = tokio::time::timeout(TIMEOUT, client.get(&url).send())
        .await
        .map_err(|_| format!("tempo esgotado consultando o SGS {codigo}"))?
        .map_err(|e| format!("falha ao consultar o SGS {codigo}: {e}"))?
        .error_for_status()
        .map_err(|e| format!("SGS {codigo} respondeu com erro: {e}"))?;
    let corpo = resposta.text().await.map_err(|e| format!("falha ao ler o SGS {codigo}: {e}"))?;
    Ok(LeituraSgs { serie, pontos: interpretar(serie, &corpo)?, url })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dia(texto: &str) -> NaiveDate {
        NaiveDate::parse_from_str(texto, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn valor_em_texto_com_ponto_ou_virgula_vira_inteiro_exato() {
        assert_eq!(valor_micro_pct("13.65"), Ok(13_650_000));
        assert_eq!(valor_micro_pct("13,65"), Ok(13_650_000));
        assert_eq!(valor_micro_pct("0.6654"), Ok(665_400));
        assert_eq!(valor_micro_pct(" 14 "), Ok(14_000_000));
        assert_eq!(valor_micro_pct("0.050788"), Ok(50_788));
    }

    #[test]
    fn valor_malformado_ou_com_casas_demais_e_recusado_e_nao_arredondado() {
        for texto in ["", " ", "-0.5", "1.2.3", "13.6543210", "abc", "1e2", "1.000,50", ".5", "NaN"] {
            assert!(valor_micro_pct(texto).is_err(), "{texto:?} deveria ser recusado");
        }
    }

    #[test]
    fn resposta_real_da_4389_e_lida_e_o_vigente_e_a_maior_data() {
        // Trecho de `ultimos/3` da 4389 em 27/09/2026 (mais novo primeiro).
        let corpo = r#"[{"data":"24/09/2026","valor":"13.65"},{"data":"23/09/2026","valor":"13.65"},{"data":"22/09/2026","valor":"13.90"}]"#;
        let pontos = interpretar(Serie::Cdi, corpo).unwrap();
        let leitura = LeituraSgs { serie: Serie::Cdi, url: String::new(), pontos };
        let vigente = leitura.mais_recente(dia("2026-09-27")).unwrap();
        assert_eq!((vigente.data, vigente.valor_micro_pct), (dia("2026-09-24"), 13_650_000));
    }

    #[test]
    fn poupanca_traz_data_fim_e_meta_futura_da_selic_fica_de_fora() {
        let poupanca = r#"[{"data":"23/09/2026","dataFim":"23/10/2026","valor":"0.6669"},{"data":"24/09/2026","dataFim":"24/10/2026","valor":"0.6654"}]"#;
        assert_eq!(interpretar(Serie::Poupanca, poupanca).unwrap()[1].valor_micro_pct, 665_400);

        let selic = r#"[{"data":"27/09/2026","valor":"13.75"},{"data":"04/11/2026","valor":"13.75"}]"#;
        let leitura = LeituraSgs {
            serie: Serie::SelicMeta,
            url: String::new(),
            pontos: interpretar(Serie::SelicMeta, selic).unwrap(),
        };
        assert_eq!(leitura.mais_recente(dia("2026-09-27")).map(|p| p.data), Some(dia("2026-09-27")));
    }

    #[test]
    fn resposta_vazia_ou_malformada_deixa_a_serie_indisponivel() {
        for corpo in [
            "[]",
            "",
            "{\"error\":\"endpoint not found!\"}",
            "<html>erro</html>",
            r#"[{"data":"24/09/2026","valor":13.65}]"#,
        ] {
            assert!(interpretar(Serie::Cdi, corpo).is_err(), "{corpo:?}");
        }
        let so_lixo = r#"[{"data":"31/02/2026","valor":"13.65"},{"data":"24/09/2026","valor":""}]"#;
        assert!(interpretar(Serie::Cdi, so_lixo).is_err(), "nenhum ponto válido não vira zero");
    }

    #[test]
    fn ponto_ilegivel_e_descartado_e_os_demais_seguem() {
        let corpo = r#"[{"data":"23/09/2026","valor":"x"},{"data":"24/09/2026","valor":"13.65"}]"#;
        assert_eq!(interpretar(Serie::Cdi, corpo).unwrap().len(), 1);
    }

    #[test]
    fn url_pede_a_janela_ate_hoje_no_formato_do_sgs() {
        assert_eq!(
            url(4389, dia("2026-09-12"), dia("2026-09-27")),
            "https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados?formato=json&dataInicial=12/09/2026&dataFinal=27/09/2026"
        );
    }

    #[test]
    fn propriedade_valor_micro_pct_vai_e_volta_com_varias_casas() {
        use crate::calculadoras::sorteio::Sorteio;

        let mut s = Sorteio::novo(42);
        for _ in 0..300 {
            let inteira = s.entre(0, 100);
            let casas = s.entre(0, 6) as u32;
            let max_frac = 10_i64.pow(casas);
            let frac_val = if casas == 0 { 0 } else { s.entre(0, max_frac - 1) };
            let micro_pct = inteira * 1_000_000 + frac_val * 10_i64.pow(6 - casas);

            let zeros_extras = s.entre(0, (6 - casas) as i64) as usize;
            let zeros = "0".repeat(zeros_extras);

            let texto_base = if casas == 0 {
                if zeros_extras == 0 {
                    format!("{inteira}")
                } else {
                    format!("{inteira}.{zeros}")
                }
            } else {
                let frac_str = format!("{:0width$}{zeros}", frac_val, width = casas as usize);
                format!("{inteira}.{frac_str}")
            };

            assert_eq!(valor_micro_pct(&texto_base), Ok(micro_pct), "ponto: {texto_base}");
            let virgula = texto_base.replace('.', ",");
            assert_eq!(valor_micro_pct(&virgula), Ok(micro_pct), "vírgula: {virgula}");
        }
    }

    #[test]
    fn caracterizar_treze_ponto_e_estouro_da_escala() {
        assert_eq!(valor_micro_pct("13."), Ok(13_000_000));
        let gigante = format!("{}0", i64::MAX / 1_000_000);
        let err = valor_micro_pct(&gigante).unwrap_err();
        assert!(err.contains("fora da escala"), "{err}");
    }

    #[test]
    fn mais_recente_so_com_datas_depois_de_hoje_devolve_none() {
        let leitura = LeituraSgs {
            serie: Serie::Cdi,
            url: String::new(),
            pontos: vec![
                PontoSgs { data: dia("2026-10-15"), valor_micro_pct: 13_650_000 },
                PontoSgs { data: dia("2026-10-20"), valor_micro_pct: 13_650_000 },
            ],
        };
        assert_eq!(leitura.mais_recente(dia("2026-10-10")), None);
    }

    #[test]
    fn golden_sgs_real_e_corrompido() {
        const CORPO_4389: &str = include_str!("../../tests/fixtures/fontes/sgs-4389.json");
        const CORPO_195: &str = include_str!("../../tests/fixtures/fontes/sgs-195.json");
        const CORPO_432: &str = include_str!("../../tests/fixtures/fontes/sgs-432.json");

        // Interpretar lê todos os pontos.
        let p_4389 = interpretar(Serie::Cdi, CORPO_4389).unwrap();
        assert_eq!(p_4389.len(), 11);
        let p_195 = interpretar(Serie::Poupanca, CORPO_195).unwrap();
        assert_eq!(p_195.len(), 13);
        let p_432 = interpretar(Serie::SelicMeta, CORPO_432).unwrap();
        assert_eq!(p_432.len(), 16);

        // mais_recente(2026-10-09) é a maior data de cada arquivo.
        let l_4389 = LeituraSgs { serie: Serie::Cdi, url: String::new(), pontos: p_4389.clone() };
        assert_eq!(l_4389.mais_recente(dia("2026-10-09")).unwrap().data, p_4389.iter().map(|p| p.data).max().unwrap());
        let l_195 = LeituraSgs { serie: Serie::Poupanca, url: String::new(), pontos: p_195.clone() };
        assert_eq!(l_195.mais_recente(dia("2026-10-09")).unwrap().data, p_195.iter().map(|p| p.data).max().unwrap());
        let l_432 = LeituraSgs { serie: Serie::SelicMeta, url: String::new(), pontos: p_432.clone() };
        assert_eq!(l_432.mais_recente(dia("2026-10-09")).unwrap().data, p_432.iter().map(|p| p.data).max().unwrap());

        // Cada um dos 3 arquivos cortado na metade devolve Err com o nome da fonte.
        for (serie, corpo) in [(Serie::Cdi, CORPO_4389), (Serie::Poupanca, CORPO_195), (Serie::SelicMeta, CORPO_432)] {
            let mut meio = corpo.len() / 2;
            while !corpo.is_char_boundary(meio) {
                meio += 1;
            }
            let err = interpretar(serie, &corpo[..meio]).unwrap_err();
            assert!(err.contains("SGS"), "{err}");
        }
    }

    #[test]
    fn valor_micro_pct_formatos_da_focus_e_recusas() {
        assert_eq!(valor_micro_pct("4.9255"), Ok(4_925_500));
        assert_eq!(valor_micro_pct("5"), Ok(5_000_000));
        assert_eq!(valor_micro_pct("0"), Ok(0));
        assert_eq!(valor_micro_pct("0.000001"), Ok(1));
        assert!(valor_micro_pct("0.0000001").is_err());
        assert!(valor_micro_pct("+5").is_err());
        assert!(valor_micro_pct("\u{0663}").is_err());
        assert!(valor_micro_pct("1_000").is_err());
    }

    #[test]
    fn interpretar_com_mesma_data_duplicada_no_corpo_devolve_ambas() {
        let corpo = r#"[{"data":"24/09/2026","valor":"13.65"},{"data":"24/09/2026","valor":"13.70"}]"#;
        let pontos = interpretar(Serie::Cdi, corpo).unwrap();
        assert_eq!(pontos.len(), 2);
        assert_eq!(pontos[0].data, dia("2026-09-24"));
        assert_eq!(pontos[0].valor_micro_pct, 13_650_000);
        assert_eq!(pontos[1].data, dia("2026-09-24"));
        assert_eq!(pontos[1].valor_micro_pct, 13_700_000);
    }

    #[test]
    fn interpretar_corpo_vazio_continua_devolvendo_erro() {
        let erro = interpretar(Serie::Cdi, "[]").unwrap_err();
        assert_eq!(erro, "SGS 4389: nenhum valor válido na resposta");
    }

    #[test]
    fn url_com_ano_bissexto_e_janela_de_dez_anos() {
        let fim = dia("2028-02-29");
        let inicio = fim - chrono::Duration::days(3650);
        assert_eq!(inicio, dia("2018-03-03"));
        let esperada = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados?formato=json&dataInicial=03/03/2018&dataFinal=29/02/2028";
        assert_eq!(url(4389, inicio, fim), esperada);
    }
}
