//! Janela do gráfico do Conversor (`TendenciaDoPar`): 30 dias, 6 meses,
//! 1 ano ou tudo, sempre contada em **dias corridos** a partir da data mais
//! recente da série.
//!
//! A AwesomeAPI `daily/30` devolve as 30 últimas cotações, não 30 dias:
//! no cache real, o złoty veio de 2025-02-27 a 2026-09-23 (achado C7 de
//!. Por isso o corte é por data, aqui,
//! antes de a série sair pelo IPC.
//!
//! Além de 30 dias a série vem do banco (`vw_conversor_cotacao_diaria`,
//! migration 0014) unida ao cache JSON do dia — com o banco vazio, o cache
//! sozinho continua servindo os 30 dias. Nenhum ponto é inventado: se o
//! histórico começa depois do início da janela, a resposta diz desde quando
//! há dado (`historico_desde`) e a tela avisa.

use std::collections::BTreeMap;

use chrono::{Duration, Months, NaiveDate};
use serde::Deserialize;
use sqlx::SqlitePool;

use super::fontes::DIAS_HISTORICO;
use super::PontoCambio;

/// Folga entre o início da janela e o primeiro ponto antes de dizer que o
/// histórico não cobre o período: fim de semana e feriado emendado no
/// começo da janela não são "falta de histórico".
const FOLGA_COBERTURA_DIAS: i64 = 7;

/// Teto de linhas lidas do banco por moeda (~55 anos de dias úteis):
/// nenhuma consulta sem limite. Ficam as mais recentes.
const MAX_PONTOS_BANCO: i64 = 20_000;

const FORMATO_DATA: &str = "%Y-%m-%d";

/// Período pedido pela tela. Ausente no IPC = 30 dias (o padrão da tela).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
pub enum Periodo {
    #[default]
    #[serde(rename = "30d")]
    Dias30,
    #[serde(rename = "6m")]
    Meses6,
    #[serde(rename = "1a")]
    Ano1,
    #[serde(rename = "tudo")]
    Tudo,
}

impl Periodo {
    /// Primeiro dia da janela que termina em `ultima`; `None` = sem corte.
    fn inicio(self, ultima: NaiveDate) -> Option<NaiveDate> {
        match self {
            Self::Dias30 => ultima.checked_sub_signed(Duration::days(DIAS_HISTORICO)),
            Self::Meses6 => ultima.checked_sub_months(Months::new(6)),
            Self::Ano1 => ultima.checked_sub_months(Months::new(12)),
            Self::Tudo => None,
        }
    }
}

/// A série já cortada e, quando o histórico começa depois do início da
/// janela, a data do primeiro ponto (`AAAA-MM-DD`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Janela {
    pub pontos: Vec<PontoCambio>,
    pub historico_desde: Option<String>,
}

fn data_do(ponto: &PontoCambio) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(&ponto.data, FORMATO_DATA).ok()
}

/// Une banco e cache num ponto por dia, do mais antigo ao mais recente. No
/// mesmo dia vence o banco — é o fechamento gravado, o mesmo que a view
/// expõe; o cache só acrescenta o que o banco ainda não tem (o dia de hoje,
/// ou tudo, com o banco vazio). Data ilegível fica de fora.
pub(super) fn unir(banco: Vec<PontoCambio>, cache: &[PontoCambio]) -> Vec<PontoCambio> {
    let mut por_dia: BTreeMap<NaiveDate, i64> =
        cache.iter().filter_map(|p| Some((data_do(p)?, p.taxa_brl_nanos))).collect();
    por_dia.extend(banco.iter().filter_map(|p| Some((data_do(p)?, p.taxa_brl_nanos))));
    por_dia
        .into_iter()
        .map(|(data, taxa_brl_nanos)| PontoCambio { data: data.format(FORMATO_DATA).to_string(), taxa_brl_nanos })
        .collect()
}

/// Corta a série (ordenada por data) à janela do período, contada da data
/// mais recente. `historico_desde` só vem quando **nenhum** ponto antecede
/// o início da janela (com a folga): série esparsa que cobre o período — o
/// złoty — não é "histórico curto".
pub(super) fn recortar(pontos: Vec<PontoCambio>, periodo: Periodo) -> Janela {
    let (Some(primeira), Some(ultima)) = (pontos.first().and_then(data_do), pontos.last().and_then(data_do)) else {
        return Janela { pontos, historico_desde: None };
    };
    let Some(inicio) = periodo.inicio(ultima) else {
        return Janela { pontos, historico_desde: None };
    };
    let historico_desde =
        ((primeira - inicio).num_days() > FOLGA_COBERTURA_DIAS).then(|| primeira.format(FORMATO_DATA).to_string());
    let pontos = pontos.into_iter().filter(|p| data_do(p).is_some_and(|d| d >= inicio)).collect();
    Janela { pontos, historico_desde }
}

/// Última data gravada da moeda (`COVERING INDEX`, O(log n)).
pub(crate) const SQL_ULTIMA_DATA: &str = "SELECT MAX(data) FROM conversor_cotacoes WHERE moeda = ?";

/// Último dia gravado antes do corte: o ponto de âncora. Sem ele a janela
/// do banco perderia a prova de que a série começa antes do período
/// (`historico_desde` só aparece quando **nenhum** ponto antecede a janela).
pub(crate) const SQL_DATA_ANCORA: &str =
    "SELECT COALESCE(MAX(data), '0000-01-01') FROM conversor_cotacoes WHERE moeda = ? AND data < ?";

/// A view usa janelas por `moeda, data`: com `data >= ?` o SQLite empurra o
/// corte para dentro dela e lê só o intervalo, não a história inteira.
pub(crate) const SQL_COTACAO_DIARIA_DESDE: &str = "SELECT data, taxa_brl_nanos FROM vw_conversor_cotacao_diaria      WHERE moeda = ? AND data >= ? ORDER BY data DESC LIMIT ?";

/// Menor texto de data possível: `data >= SEM_CORTE` lê tudo.
const SEM_CORTE: &str = "0000-01-01";

/// De onde ler no banco: a âncora da janela do período. A janela cobre
/// sempre pelo menos o que `recortar` usa — o fim da série unida (banco +
/// cache) nunca é anterior ao último dia do banco — mais a folga de
/// cobertura. `Tudo`, moeda sem dados ou data ilegível leem tudo.
async fn data_de_corte(pool: &SqlitePool, moeda: &str, periodo: Periodo) -> Result<String, String> {
    let erro = |e: sqlx::Error| format!("ler o histórico de câmbio de {moeda} no banco: {e}");
    if periodo == Periodo::Tudo {
        return Ok(SEM_CORTE.to_string());
    }
    let ultima: Option<String> = sqlx::query_scalar(SQL_ULTIMA_DATA).bind(moeda).fetch_one(pool).await.map_err(erro)?;
    let inicio = ultima
        .and_then(|data| NaiveDate::parse_from_str(&data, FORMATO_DATA).ok())
        .and_then(|ultima| periodo.inicio(ultima))
        .and_then(|inicio| inicio.checked_sub_signed(Duration::days(FOLGA_COBERTURA_DIAS)));
    let Some(inicio) = inicio else { return Ok(SEM_CORTE.to_string()) };
    sqlx::query_scalar(SQL_DATA_ANCORA)
        .bind(moeda)
        .bind(inicio.format(FORMATO_DATA).to_string())
        .fetch_one(pool)
        .await
        .map_err(erro)
}

/// A série diária de uma moeda gravada no banco (uma linha por dia, a
/// fonte escolhida pela view), da mais antiga à mais recente, a partir da
/// janela do período.
pub(super) async fn ler_banco(pool: &SqlitePool, moeda: &str, periodo: Periodo) -> Result<Vec<PontoCambio>, String> {
    let corte = data_de_corte(pool, moeda, periodo).await?;
    let mut pontos: Vec<PontoCambio> = sqlx::query_as(SQL_COTACAO_DIARIA_DESDE)
        .bind(moeda)
        .bind(corte)
        .bind(MAX_PONTOS_BANCO)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("ler o histórico de câmbio de {moeda} no banco: {e}"))?;
    pontos.reverse();
    Ok(pontos)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversor::registro::registrar_rodada;
    use crate::conversor::SeriesPorMoeda;
    use crate::portfolio::teste::pool_migrado;

    fn ponto(data: &str, taxa_brl_nanos: i64) -> PontoCambio {
        PontoCambio { data: data.into(), taxa_brl_nanos }
    }

    fn datas(pontos: &[PontoCambio]) -> Vec<&str> {
        pontos.iter().map(|p| p.data.as_str()).collect()
    }

    #[test]
    fn serie_esparsa_da_awesomeapi_e_cortada_a_30_dias_corridos() {
        // Forma do złoty no cache real: 30 cotações espalhadas por 19 meses.
        let serie = vec![
            ponto("2025-02-27", 1_300_000_000),
            ponto("2025-11-10", 1_310_000_000),
            ponto("2026-08-23", 1_320_000_000),
            ponto("2026-08-24", 1_330_000_000),
            ponto("2026-09-10", 1_335_000_000),
            ponto("2026-09-23", 1_340_460_000),
        ];
        let janela = recortar(serie, Periodo::Dias30);
        assert_eq!(datas(&janela.pontos), ["2026-08-24", "2026-09-10", "2026-09-23"]);
        assert_eq!(janela.historico_desde, None, "há ponto antes da janela: o período está coberto, só esparso");
    }

    #[test]
    fn periodos_longos_cortam_por_mes_de_calendario_e_tudo_nao_corta() {
        let serie =
            vec![ponto("2025-03-24", 1), ponto("2025-09-25", 2), ponto("2026-03-25", 3), ponto("2026-09-25", 4)];
        assert_eq!(datas(&recortar(serie.clone(), Periodo::Meses6).pontos), ["2026-03-25", "2026-09-25"]);
        assert_eq!(datas(&recortar(serie.clone(), Periodo::Ano1).pontos), ["2025-09-25", "2026-03-25", "2026-09-25"]);
        assert_eq!(recortar(serie.clone(), Periodo::Tudo).pontos, serie);
    }

    #[test]
    fn historico_mais_curto_que_o_periodo_diz_desde_quando_e_nao_inventa_ponto() {
        let serie = vec![ponto("2026-08-26", 5_000_000_000), ponto("2026-09-25", 5_100_000_000)];
        let janela = recortar(serie.clone(), Periodo::Ano1);
        assert_eq!(janela.pontos, serie);
        assert_eq!(janela.historico_desde.as_deref(), Some("2026-08-26"));
    }

    #[test]
    fn fim_de_semana_no_inicio_da_janela_nao_e_historico_curto() {
        // Janela de 30 dias a partir de 2026-09-25 começa em 2026-08-26; a
        // PTAX só tem dia útil, e 3 dias de atraso ficam dentro da folga.
        let janela = recortar(vec![ponto("2026-08-29", 1), ponto("2026-09-25", 2)], Periodo::Dias30);
        assert_eq!(janela.historico_desde, None);
    }

    #[test]
    fn serie_vazia_continua_vazia() {
        assert_eq!(recortar(Vec::new(), Periodo::Ano1), Janela { pontos: Vec::new(), historico_desde: None });
    }

    #[test]
    fn unir_prefere_o_banco_no_mesmo_dia_e_ordena() {
        let banco = vec![ponto("2026-09-23", 10), ponto("2026-09-24", 11)];
        let cache = [ponto("2026-09-25", 22), ponto("2026-09-24", 99), ponto("lixo", 1)];
        assert_eq!(
            unir(banco, &cache),
            vec![ponto("2026-09-23", 10), ponto("2026-09-24", 11), ponto("2026-09-25", 22)]
        );
    }

    #[tokio::test]
    async fn ler_banco_devolve_a_serie_da_view_em_ordem_crescente() {
        let pool = pool_migrado().await;
        let mut series = SeriesPorMoeda::new();
        series.insert("USD".into(), vec![ponto("2026-09-24", 5_300_000_000), ponto("2026-01-05", 5_900_000_000)]);
        series.insert("EUR".into(), vec![ponto("2026-09-24", 6_000_000_000)]);
        let hoje = NaiveDate::from_ymd_opt(2026, 9, 25).unwrap();
        registrar_rodada(&pool, &series, hoje, "2026-09-25T12:00:00.000Z").await.unwrap();

        let usd = ler_banco(&pool, "USD", Periodo::Tudo).await.unwrap();
        assert_eq!(usd, vec![ponto("2026-01-05", 5_900_000_000), ponto("2026-09-24", 5_300_000_000)]);
        assert!(ler_banco(&pool, "ARS", Periodo::Dias30).await.unwrap().is_empty());
    }

    fn dias_a_partir(inicio: &str, dias: &[i64]) -> Vec<PontoCambio> {
        let base = NaiveDate::parse_from_str(inicio, FORMATO_DATA).unwrap();
        dias.iter()
            .map(|d| ponto(&(base + Duration::days(*d)).format(FORMATO_DATA).to_string(), 5_000_000_000 + d))
            .collect()
    }

    async fn gravar_serie(pool: &SqlitePool, pontos: Vec<PontoCambio>) {
        let series = SeriesPorMoeda::from([("USD".to_string(), pontos)]);
        let hoje = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        registrar_rodada(pool, &series, hoje, "2026-12-31T12:00:00.000Z").await.unwrap();
    }

    #[tokio::test]
    async fn ler_banco_so_traz_a_janela_do_periodo_mais_o_ponto_de_ancora() {
        let pool = pool_migrado().await;
        let todos: Vec<i64> = (0..400).collect();
        gravar_serie(&pool, dias_a_partir("2025-11-01", &todos)).await;

        let tudo = ler_banco(&pool, "USD", Periodo::Tudo).await.unwrap();
        assert_eq!(tudo.len(), 400, "tudo = sem corte");
        let trinta = ler_banco(&pool, "USD", Periodo::Dias30).await.unwrap();
        assert!(trinta.len() < 50, "30 dias não pode ler a história inteira: {}", trinta.len());
        assert_eq!(trinta.last(), tudo.last());
        let ordenada = trinta.windows(2).all(|par| par[0].data < par[1].data);
        assert!(ordenada, "da mais antiga à mais recente");
    }

    /// Cortar no banco não pode mudar a resposta da tela: para qualquer
    /// período, `recortar(unir(...))` dá o mesmo com o banco inteiro e com a
    /// janela — pontos, e `historico_desde` (série densa, esparsa, curta, e
    /// cache mais novo que o banco).
    #[tokio::test]
    async fn janela_no_banco_nao_muda_o_recorte_nem_o_historico_desde() {
        let densa: Vec<i64> = (0..400).collect();
        let esparsa = vec![0, 40, 330, 390];
        let curta: Vec<i64> = (370..400).collect();
        let cache_novo = dias_a_partir("2025-11-01", &[399, 402, 405]);
        for (nome, dias) in [("densa", densa), ("esparsa", esparsa), ("curta", curta)] {
            for cache in [Vec::new(), cache_novo.clone()] {
                let pool = pool_migrado().await;
                gravar_serie(&pool, dias_a_partir("2025-11-01", &dias)).await;
                for periodo in [Periodo::Dias30, Periodo::Meses6, Periodo::Ano1, Periodo::Tudo] {
                    let com_corte = recortar(unir(ler_banco(&pool, "USD", periodo).await.unwrap(), &cache), periodo);
                    let inteiro =
                        recortar(unir(ler_banco(&pool, "USD", Periodo::Tudo).await.unwrap(), &cache), periodo);
                    assert_eq!(com_corte, inteiro, "{nome} / {periodo:?} / cache {}", cache.len());
                }
            }
        }
    }
}
