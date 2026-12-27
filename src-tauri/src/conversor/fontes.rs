//! As duas fontes de câmbio do conversor, cada uma devolvendo a série
//! diária dos últimos dias (a mais recente por último). Uma chamada por
//! moeda traz a cotação atual e o histórico do gráfico juntos.
//!
//! Taxas lidas como texto (`RawValue` na PTAX, string na AwesomeAPI) e
//! convertidas por `decimal_para_inteiro` — nunca por `f64`.

use std::collections::BTreeMap;
use std::time::Duration;

use chrono::{Local, NaiveDate, TimeZone};
use serde::Deserialize;
use serde_json::value::RawValue;

use super::PontoCambio;
use crate::portfolio::decimal::decimal_para_inteiro;

const TIMEOUT: Duration = Duration::from_secs(15);

/// Casas da taxa: BRL × 10⁹. A rupia indonésia vale ~R$ 0,0003 — em micros
/// sobrariam só 3 dígitos significativos.
const CASAS_TAXA: u32 = 9;

/// Dias de histórico pedidos a cada fonte (o gráfico do conversor).
pub(super) const DIAS_HISTORICO: i64 = 30;

async fn baixar(client: &reqwest::Client, url: &str, fonte: &str, moeda: &str) -> Result<String, String> {
    tokio::time::timeout(TIMEOUT, client.get(url).send())
        .await
        .map_err(|_| format!("tempo esgotado consultando {fonte} ({moeda})"))?
        .map_err(|e| format!("falha ao consultar {fonte} ({moeda}): {e}"))?
        .text()
        .await
        .map_err(|e| format!("falha ao ler resposta de {fonte} ({moeda}): {e}"))
}

// ------------------------------------------------------------------ PTAX (Banco Central)

#[derive(Deserialize)]
struct PtaxBoletim {
    #[serde(rename = "cotacaoVenda")]
    cotacao_venda: Box<RawValue>,
    #[serde(rename = "dataHoraCotacao")]
    data_hora: String,
    #[serde(rename = "tipoBoletim")]
    tipo_boletim: String,
}

#[derive(Deserialize)]
struct PtaxResposta {
    value: Vec<PtaxBoletim>,
}

fn url_ptax(moeda: &str, inicio: NaiveDate, fim: NaiveDate) -> String {
    let data = |d: NaiveDate| d.format("%m-%d-%Y").to_string();
    format!(
        "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)?@moeda='{moeda}'&@dataInicial='{}'&@dataFinalCotacao='{}'&$format=json",
        data(inicio),
        data(fim)
    )
}

/// Um ponto por dia: o boletim "Fechamento PTAX" (cotação oficial do dia);
/// sem ele — dia ainda em curso —, o último boletim do dia, que é cotação
/// real, só que provisória. Boletim com taxa ilegível ou ≤ 0 é ignorado.
fn serie_ptax(corpo: &str) -> Result<Vec<PontoCambio>, String> {
    let resposta: PtaxResposta =
        serde_json::from_str(corpo).map_err(|e| format!("resposta inesperada do PTAX: {e}"))?;
    let mut por_dia: BTreeMap<String, (bool, i64)> = BTreeMap::new();
    for boletim in &resposta.value {
        let Some(data) = boletim.data_hora.get(..10) else { continue };
        let Some(taxa) = decimal_para_inteiro(boletim.cotacao_venda.get(), CASAS_TAXA, '.').filter(|t| *t > 0) else {
            continue;
        };
        let fechamento = boletim.tipo_boletim == "Fechamento PTAX";
        // Os boletins chegam em ordem de horário: o último do dia vence,
        // mas nenhum substitui um fechamento já visto.
        match por_dia.get(data) {
            Some((true, _)) => {}
            _ => {
                por_dia.insert(data.to_string(), (fechamento, taxa));
            }
        }
    }
    Ok(por_dia.into_iter().map(|(data, (_, taxa_brl_nanos))| PontoCambio { data, taxa_brl_nanos }).collect())
}

pub(super) async fn buscar_ptax(client: &reqwest::Client, moeda: &str) -> Result<Vec<PontoCambio>, String> {
    let hoje = Local::now().date_naive();
    let url = url_ptax(moeda, hoje - chrono::Duration::days(DIAS_HISTORICO), hoje);
    serie_ptax(&baixar(client, &url, "o PTAX", moeda).await?)
}

// ------------------------------------------------------------------ AwesomeAPI

#[derive(Deserialize)]
struct AwesomeDia {
    bid: String,
    timestamp: String,
}

/// `/json/daily/XXX-BRL/N` devolve um item por dia, o mais recente primeiro
/// (o primeiro pode ser o intradiário de hoje). Um código que a API não
/// conhece responde `{"status":404,...}` em vez de lista — erro, nunca um
/// valor fabricado.
fn serie_awesomeapi(corpo: &str) -> Result<Vec<PontoCambio>, String> {
    let dias: Vec<AwesomeDia> =
        serde_json::from_str(corpo).map_err(|e| format!("resposta inesperada da AwesomeAPI: {e}"))?;
    let mut por_dia: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for dia in &dias {
        let (Ok(segundos), Some(taxa)) =
            (dia.timestamp.parse::<i64>(), decimal_para_inteiro(&dia.bid, CASAS_TAXA, '.').filter(|t| *t > 0))
        else {
            continue;
        };
        let Some(momento) = Local.timestamp_opt(segundos, 0).single() else { continue };
        let data = momento.date_naive().format("%Y-%m-%d").to_string();
        // Dois itens no mesmo dia: fica o de horário mais recente.
        if por_dia.get(&data).is_none_or(|(visto, _)| segundos > *visto) {
            por_dia.insert(data, (segundos, taxa));
        }
    }
    Ok(por_dia.into_iter().map(|(data, (_, taxa_brl_nanos))| PontoCambio { data, taxa_brl_nanos }).collect())
}

/// Uma moeda por chamada, de propósito: um lote com vários pares quebra a
/// resposta inteira se um só código não existir (testado ao vivo).
pub(super) async fn buscar_awesomeapi(client: &reqwest::Client, moeda: &str) -> Result<Vec<PontoCambio>, String> {
    let url = format!("https://economia.awesomeapi.com.br/json/daily/{moeda}-BRL/{DIAS_HISTORICO}");
    serie_awesomeapi(&baixar(client, &url, "a AwesomeAPI", moeda).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ptax_prefere_o_fechamento_e_le_a_taxa_sem_float() {
        let corpo = r#"{"value":[
            {"cotacaoVenda":5.14470,"dataHoraCotacao":"2026-09-18 10:02:17.05","tipoBoletim":"Abertura"},
            {"cotacaoVenda":5.15960,"dataHoraCotacao":"2026-09-18 13:10:13.77","tipoBoletim":"Fechamento PTAX"},
            {"cotacaoVenda":5.20000,"dataHoraCotacao":"2026-09-19 10:00:00.00","tipoBoletim":"Abertura"},
            {"cotacaoVenda":5.21000,"dataHoraCotacao":"2026-09-19 11:00:00.00","tipoBoletim":"Intermediário"}
        ]}"#;
        let serie = serie_ptax(corpo).unwrap();
        assert_eq!(
            serie,
            vec![
                PontoCambio { data: "2026-09-18".into(), taxa_brl_nanos: 5_159_600_000 },
                PontoCambio { data: "2026-09-19".into(), taxa_brl_nanos: 5_210_000_000 },
            ]
        );
    }

    #[test]
    fn ptax_vazio_devolve_serie_vazia_e_json_invalido_e_erro() {
        assert!(serie_ptax(r#"{"value":[]}"#).unwrap().is_empty());
        assert!(serie_ptax("não é json").is_err());
    }

    #[test]
    fn awesomeapi_ordena_por_data_e_guarda_oito_casas() {
        let corpo = r#"[
            {"code":"ARS","bid":"0.00340781","timestamp":"1790337861"},
            {"bid":"0.0034161","timestamp":"1790294353"},
            {"bid":"0.00340704","timestamp":"1790207957"}
        ]"#;
        let serie = serie_awesomeapi(corpo).unwrap();
        assert_eq!(serie.len(), 3);
        assert!(serie.windows(2).all(|par| par[0].data < par[1].data));
        assert_eq!(serie.last().map(|p| p.taxa_brl_nanos), Some(3_407_810));
    }

    #[test]
    fn awesomeapi_moeda_desconhecida_e_erro_e_nao_zero() {
        let corpo = r#"{"status":404,"code":"CoinNotExists","message":"moeda nao encontrada ZZZQ-BRL"}"#;
        assert!(serie_awesomeapi(corpo).is_err());
    }

    #[test]
    fn awesomeapi_ignora_item_com_taxa_ilegivel_ou_zero() {
        let corpo = r#"[{"bid":"abc","timestamp":"1790337861"},{"bid":"0","timestamp":"1790294353"}]"#;
        assert!(serie_awesomeapi(corpo).unwrap().is_empty());
    }

    #[test]
    fn golden_ptax_real_e_corrompido() {
        use chrono::Datelike;

        const CORPO_PTAX: &str = include_str!("../../tests/fixtures/fontes/ptax-usd.json");
        let serie = serie_ptax(CORPO_PTAX).unwrap();
        assert_eq!(serie.len(), 23);

        // Um ponto por dia útil.
        for ponto in &serie {
            let data = NaiveDate::parse_from_str(&ponto.data, "%Y-%m-%d").unwrap();
            assert!(data.weekday().number_from_monday() <= 5, "data não é dia útil: {}", ponto.data);
        }

        // Datas crescentes e sem repetir.
        assert!(serie.windows(2).all(|w| w[0].data < w[1].data));

        // Em 3 dias escolhidos a taxa é a cotacaoVenda do fechamento.
        assert_eq!(serie.iter().find(|p| p.data == "2026-09-09").unwrap().taxa_brl_nanos, 5_097_900_000);
        assert_eq!(serie.iter().find(|p| p.data == "2026-09-25").unwrap().taxa_brl_nanos, 5_199_100_000);
        assert_eq!(serie.iter().find(|p| p.data == "2026-10-09").unwrap().taxa_brl_nanos, 4_989_200_000);

        // Resposta cortada na metade devolve Err com o nome da fonte.
        let mut meio = CORPO_PTAX.len() / 2;
        while !CORPO_PTAX.is_char_boundary(meio) {
            meio += 1;
        }
        let err = serie_ptax(&CORPO_PTAX[..meio]).unwrap_err();
        assert!(err.contains("PTAX"), "{err}");

        // PTAX com cotacaoVenda em texto e dataHoraCotacao curta ignora só o boletim ruim.
        let corpo_ruim = r#"{"value":[
            {"cotacaoVenda":"5.1","dataHoraCotacao":"2026-10-09 10:00:00.00","tipoBoletim":"Abertura"},
            {"cotacaoVenda":5.2,"dataHoraCotacao":"2026","tipoBoletim":"Intermediário"},
            {"cotacaoVenda":5.3,"dataHoraCotacao":"2026-10-09 13:00:00.00","tipoBoletim":"Fechamento"}
        ]}"#;
        let serie_ruim = serie_ptax(corpo_ruim).unwrap();
        assert_eq!(serie_ruim, vec![PontoCambio { data: "2026-10-09".into(), taxa_brl_nanos: 5_300_000_000 }]);
    }

    #[test]
    fn golden_awesomeapi_real_e_corrompido() {
        const CORPO_AWESOME: &str = include_str!("../../tests/fixtures/fontes/awesomeapi-ars.json");
        let serie = serie_awesomeapi(CORPO_AWESOME).unwrap();
        assert!(!serie.is_empty());

        // Datas crescentes e sem repetir.
        assert!(serie.windows(2).all(|w| w[0].data < w[1].data));

        // Toda taxa > 0.
        assert!(serie.iter().all(|p| p.taxa_brl_nanos > 0));

        // Último ponto = bid do item mais recente (timestamp 1791581066 -> 0.00329142).
        assert_eq!(serie.last().unwrap().taxa_brl_nanos, 3_291_420);

        // Resposta cortada na metade devolve Err com o nome da fonte.
        let mut meio = CORPO_AWESOME.len() / 2;
        while !CORPO_AWESOME.is_char_boundary(meio) {
            meio += 1;
        }
        let err = serie_awesomeapi(&CORPO_AWESOME[..meio]).unwrap_err();
        assert!(err.contains("AwesomeAPI"), "{err}");
    }

    #[test]
    fn awesomeapi_com_dois_itens_no_mesmo_dia_mantem_o_mais_recente() {
        use chrono::{TimeZone, Utc};

        let t1 = Utc.with_ymd_and_hms(2026, 10, 9, 15, 0, 0).unwrap().timestamp();
        let t2 = Utc.with_ymd_and_hms(2026, 10, 9, 16, 0, 0).unwrap().timestamp();
        let corpo = format!(
            r#"[
                {{"bid":"0.00400000","timestamp":"{t2}"}},
                {{"bid":"0.00300000","timestamp":"{t1}"}}
            ]"#
        );
        let serie = serie_awesomeapi(&corpo).unwrap();
        assert_eq!(serie.len(), 1);
        assert_eq!(serie[0].taxa_brl_nanos, 4_000_000);
    }

    #[test]
    fn ptax_com_fechamento_seguido_de_intermediario_no_mesmo_dia_mantem_fechamento() {
        let corpo = r#"{"value":[
            {"cotacaoVenda":5.15000,"dataHoraCotacao":"2026-09-18 13:10:13.77","tipoBoletim":"Fechamento PTAX"},
            {"cotacaoVenda":5.20000,"dataHoraCotacao":"2026-09-18 14:00:00.00","tipoBoletim":"Intermediário"}
        ]}"#;
        let serie = serie_ptax(corpo).unwrap();
        assert_eq!(serie, vec![PontoCambio { data: "2026-09-18".into(), taxa_brl_nanos: 5_150_000_000 }]);
    }
}
