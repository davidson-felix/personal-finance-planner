//! Evolução patrimonial: a leitura ao vivo dos históricos append-only
//! (`portfolio_ativos_log`, `portfolio_cotacoes`, `taxas_cambio`). A tela do
//! dia a dia lê o estado operacional; este módulo reconstrói o passado.

use serde::Serialize;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

use super::aplicar_micros;
use crate::db::Db;

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PontoEvolucao {
    pub data: String,
    pub valor_centavos_brl: i64,
}

type VersaoLogs = (i64, i64, i64);

/// A série é imutável depois de calculada: o cache e cada resposta dividem o
/// mesmo `Arc` em vez de copiar o vetor (uma `String` por dia) a cada abertura.
pub type SerieEvolucao = Arc<Vec<PontoEvolucao>>;

#[derive(Default)]
pub struct CacheEvolucao {
    ultimo: tokio::sync::Mutex<Option<(VersaoLogs, SerieEvolucao)>>,
    #[cfg(test)]
    calculos: std::sync::atomic::AtomicUsize,
}

#[cfg(test)]
impl CacheEvolucao {
    pub fn calculos(&self) -> usize {
        self.calculos.load(std::sync::atomic::Ordering::SeqCst)
    }
}

async fn versao_dos_logs(pool: &SqlitePool) -> Result<VersaoLogs, String> {
    sqlx::query_as(
        "SELECT (SELECT COALESCE(MAX(id), 0) FROM portfolio_ativos_log), \
                (SELECT COALESCE(MAX(id), 0) FROM portfolio_cotacoes), \
                (SELECT COALESCE(MAX(id), 0) FROM taxas_cambio)",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())
}

/// O `Mutex` fica preso durante o cálculo de propósito: duas chamadas
/// simultâneas viram uma só (a segunda espera e reaproveita).
pub(crate) async fn evolucao_com_cache(pool: &SqlitePool, cache: &CacheEvolucao) -> Result<SerieEvolucao, String> {
    let versao = versao_dos_logs(pool).await?;
    let mut guarda = cache.ultimo.lock().await;
    if let Some((v, pontos)) = guarda.as_ref() {
        if *v == versao {
            return Ok(Arc::clone(pontos));
        }
    }
    let pontos = Arc::new(evolucao_patrimonial_logic(pool).await?);
    #[cfg(test)]
    cache.calculos.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    *guarda = Some((versao, Arc::clone(&pontos)));
    Ok(pontos)
}

/// Uma versão de posição do log (0012). `vigente_de` é o instante em que
/// passa a valer: o de registro, exceto no `snapshot_inicial` — o estado
/// anterior à 0012, que vale desde a criação do ativo (mesma regra de
/// `vw_carteira_posicao_competencia`).
#[derive(sqlx::FromRow)]
struct VersaoPosicao {
    ativo_id: String,
    operacao: String,
    ticker: String,
    moeda: String,
    quantidade_micros: i64,
    vigente_de: String,
}

/// `true` se `instante` cai depois do fim do dia `dia` (`AAAA-MM-DD`).
fn depois_do_dia(instante: &str, dia: &str) -> bool {
    instante.get(..10).unwrap_or(instante) > dia
}

fn calcular_pontos(
    versoes: &[VersaoPosicao],
    cotacoes: &[(String, String, String, i64)],
    taxas: &[(String, i64)],
) -> Vec<PontoEvolucao> {
    // Dia calendário (`YYYY-MM-DD`) de cada cotação. Já sai ordenado porque
    // `cotacoes` está ordenado pelo timestamp completo; `dedup` basta pro DISTINCT.
    let mut datas: Vec<&str> =
        cotacoes.iter().map(|(_, _, data_hora, _)| data_hora.get(..10).unwrap_or(data_hora.as_str())).collect();
    datas.dedup();

    let mut carteira: HashMap<&str, &VersaoPosicao> = HashMap::new();
    let mut ultimo_preco: HashMap<(&str, &str), i64> = HashMap::new();
    let mut ultima_taxa: Option<i64> = None;
    let (mut proxima_versao, mut proxima_cotacao, mut proxima_taxa) = (0, 0, 0);
    let mut pontos = Vec::new();

    for data in datas {
        while let Some(versao) = versoes.get(proxima_versao) {
            if depois_do_dia(&versao.vigente_de, data) {
                break;
            }
            if versao.operacao == "delete" {
                carteira.remove(versao.ativo_id.as_str());
            } else {
                carteira.insert(versao.ativo_id.as_str(), versao);
            }
            proxima_versao += 1;
        }
        while let Some((ticker, moeda, data_hora, preco)) = cotacoes.get(proxima_cotacao) {
            if depois_do_dia(data_hora, data) {
                break;
            }
            ultimo_preco.insert((ticker.as_str(), moeda.as_str()), *preco);
            proxima_cotacao += 1;
        }
        while let Some((data_hora, taxa)) = taxas.get(proxima_taxa) {
            if depois_do_dia(data_hora, data) {
                break;
            }
            ultima_taxa = Some(*taxa);
            proxima_taxa += 1;
        }

        let mut total = 0i64;
        let mut algum_valor = false;
        for posicao in carteira.values() {
            let Some(&preco) = ultimo_preco.get(&(posicao.ticker.as_str(), posicao.moeda.as_str())) else {
                continue;
            };
            let valor = aplicar_micros(preco, posicao.quantidade_micros);
            let valor_brl = match (posicao.moeda.as_str(), ultima_taxa) {
                ("USD", Some(taxa)) => aplicar_micros(valor, taxa),
                ("USD", None) => continue,
                _ => valor,
            };
            total = total.saturating_add(valor_brl);
            algum_valor = true;
        }

        if algum_valor {
            pontos.push(PontoEvolucao { data: data.to_string(), valor_centavos_brl: total });
        }
    }

    pontos
}

/// Log de cotações em ordem cronológica. Compartilhada com o guardião de
/// `EXPLAIN` em `db::tests` (índice `idx_portfolio_cotacoes_cronologico`).
pub(crate) const SQL_COTACOES_CRONOLOGICAS: &str = "SELECT ticker, moeda, data_hora_consulta, preco_centavos \
     FROM portfolio_cotacoes ORDER BY data_hora_consulta, id";

/// PTAX em ordem cronológica (índice `idx_taxas_cambio_par_data`).
pub(crate) const SQL_TAXAS_USD_BRL: &str = "SELECT data_hora, taxa_micros FROM taxas_cambio \
     WHERE moeda_origem = 'USD' AND moeda_destino = 'BRL' ORDER BY data_hora, id";

/// Reconstrói o valor total da carteira (BRL) em cada dia que teve pelo
/// menos uma cotação registrada. Cada ativo entra com a quantidade vigente
/// no fim daquele dia (`portfolio_ativos_log`), não com a de hoje: comprar
/// mais não infla o passado, e o que foi vendido continua no dia em que
/// ainda estava na carteira. O preço é o último conhecido até o dia, casado
/// por ticker **e** moeda, como `listar_logic`; em USD, × PTAX vigente.
/// Ativo USD antes da primeira PTAX fica de fora do dia (dólar nunca é
/// somado como real); dia sem nenhum valor some da série, em vez de virar um
/// ponto fabricado em R$ 0,00.
pub(crate) async fn evolucao_patrimonial_logic(pool: &SqlitePool) -> Result<Vec<PontoEvolucao>, String> {
    let versoes: Vec<VersaoPosicao> = sqlx::query_as(
        "SELECT ativo_id, operacao, ticker, moeda, quantidade_micros, \
                CASE operacao WHEN 'snapshot_inicial' THEN ativo_criado_em ELSE registrado_em END AS vigente_de \
         FROM portfolio_ativos_log ORDER BY vigente_de, id",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if versoes.is_empty() {
        return Ok(Vec::new());
    }

    let cotacoes: Vec<(String, String, String, i64)> =
        sqlx::query_as(SQL_COTACOES_CRONOLOGICAS).fetch_all(pool).await.map_err(|e| e.to_string())?;

    let taxas: Vec<(String, i64)> =
        sqlx::query_as(SQL_TAXAS_USD_BRL).fetch_all(pool).await.map_err(|e| e.to_string())?;

    crate::concorrencia::bloqueante_com_vaga(move || calcular_pontos(&versoes, &cotacoes, &taxas)).await
}

#[tauri::command]
pub async fn portfolio_evolucao_patrimonial(
    db: State<'_, Db>,
    cache: State<'_, CacheEvolucao>,
) -> Result<SerieEvolucao, String> {
    evolucao_com_cache(&db.0, &cache).await
}

#[cfg(test)]
mod tests {
    use super::super::teste::{cotar, pool_migrado, taxa};
    use super::super::MICRO;
    use super::*;

    /// Versão de posição com instante controlado — `criar_logic` registraria "agora".
    async fn versao(pool: &SqlitePool, ativo: &str, operacao: &str, ticker: &str, moeda: &str, qtd: i64, quando: &str) {
        sqlx::query(
            "INSERT INTO portfolio_ativos_log (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, \
             preco_medio_centavos, ativo_criado_em, registrado_em) VALUES (?, ?, 'acao', ?, ?, ?, 1000, ?, ?)",
        )
        .bind(ativo)
        .bind(operacao)
        .bind(ticker)
        .bind(moeda)
        .bind(qtd * MICRO)
        .bind(quando)
        .bind(quando)
        .execute(pool)
        .await
        .expect("versão de teste deve gravar");
    }

    fn ponto(data: &str, valor_centavos_brl: i64) -> PontoEvolucao {
        PontoEvolucao { data: data.to_string(), valor_centavos_brl }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn evolucao_calcula_na_vaga_sem_prender_a_runtime() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(evolucao_patrimonial_logic(&pool)).await;
        let terminou = std::time::Instant::now();

        assert_eq!(res.expect("evolução não deve falhar").len(), 1);
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante o cálculo: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn sem_historico_de_posicao_devolve_lista_vazia() {
        let pool = pool_migrado().await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;
        assert!(evolucao_patrimonial_logic(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn sem_nenhuma_cotacao_ainda_devolve_lista_vazia() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        assert!(evolucao_patrimonial_logic(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn um_ponto_por_dia_com_cotacao_multiplicado_pela_quantidade() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 3500, "BRL", "2026-01-11T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        assert_eq!(pontos, vec![ponto("2026-01-10", 300_000), ponto("2026-01-11", 350_000)]);
    }

    #[tokio::test]
    async fn usa_a_quantidade_vigente_em_cada_dia_nao_a_de_hoje() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a1", "update", "PETR4", "BRL", 300, "2026-01-11T09:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-11T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        // A compra de 01-11 não infla 01-10.
        assert_eq!(pontos, vec![ponto("2026-01-10", 100_000), ponto("2026-01-11", 300_000)]);
    }

    #[tokio::test]
    async fn posicao_vendida_continua_nos_dias_em_que_estava_na_carteira() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a2", "insert", "VALE3", "BRL", 10, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a1", "delete", "PETR4", "BRL", 100, "2026-01-11T09:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "VALE3", 5000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "VALE3", 5000, "BRL", "2026-01-11T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        assert_eq!(pontos, vec![ponto("2026-01-10", 150_000), ponto("2026-01-11", 50_000)]);
    }

    #[tokio::test]
    async fn snapshot_inicial_vale_desde_a_criacao_do_ativo() {
        let pool = pool_migrado().await;
        // Estado anterior à 0012: registrado na migração, criado em janeiro.
        sqlx::query(
            "INSERT INTO portfolio_ativos_log (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, \
             preco_medio_centavos, ativo_criado_em, registrado_em) \
             VALUES ('a1', 'snapshot_inicial', 'acao', 'PETR4', 'BRL', 100000000, 1000, \
                     '2026-01-05T00:00:00.000Z', '2026-09-01T00:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .expect("snapshot de teste deve gravar");
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-04T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        // 01-04 é antes da criação: sem ponto. 01-10 já usa o snapshot.
        assert_eq!(pontos, vec![ponto("2026-01-10", 100_000)]);
    }

    #[tokio::test]
    async fn preco_em_outra_moeda_nao_e_usado_por_ativo_de_mesmo_codigo() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "XYZ", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "XYZ", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "XYZ", 9999, "USD", "2026-01-11T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        assert_eq!(pontos, vec![ponto("2026-01-10", 300_000), ponto("2026-01-11", 300_000)]);
    }

    #[tokio::test]
    async fn converte_usd_pela_ptax_vigente_em_cada_dia() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "AAPL", "USD", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "AAPL", 20_000, "USD", "2026-01-10T12:00:00.000Z").await; // US$ 200,00
        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await; // 5,00
        cotar(&pool, "AAPL", 20_000, "USD", "2026-01-11T12:00:00.000Z").await;
        taxa(&pool, 6_000_000, "2026-01-11T12:00:00.000Z").await; // 6,00

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        // 100 × US$ 200 = US$ 20.000 → ×5 = R$ 100.000 no dia 10; ×6 = R$ 120.000 no dia 11.
        assert_eq!(pontos, vec![ponto("2026-01-10", 10_000_000), ponto("2026-01-11", 12_000_000)]);
    }

    #[tokio::test]
    async fn ativo_usd_antes_da_primeira_ptax_fica_fora_do_dia() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "AAPL", "USD", 100, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a2", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "AAPL", 20_000, "USD", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        assert_eq!(pontos, vec![ponto("2026-01-10", 300_000)]);
    }

    #[tokio::test]
    async fn usa_a_cotacao_mais_recente_conhecida_ate_cada_dia_nao_a_de_hoje() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;
        // Sem cotação nova em 01-11: o dia herda a de 01-10, não fica sem ponto.
        cotar(&pool, "OUTRO-TICKER-QUALQUER", 100, "BRL", "2026-01-11T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 9000, "BRL", "2026-01-12T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();

        let dia_11 =
            pontos.iter().find(|p| p.data == "2026-01-11").expect("01-11 deve ter ponto (herda cotação de 01-10)");
        assert_eq!(dia_11.valor_centavos_brl, 300_000);
    }

    #[tokio::test]
    async fn segunda_chamada_sem_novo_registro_reaproveita_o_calculo() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;
        let cache = CacheEvolucao::default();

        let a = evolucao_com_cache(&pool, &cache).await.unwrap();
        let b = evolucao_com_cache(&pool, &cache).await.unwrap();

        assert_eq!(a, b);
        assert_eq!(cache.calculos(), 1, "a segunda chamada não recalcula");
        assert!(Arc::ptr_eq(&a, &b), "acerto do cache devolve a mesma série, sem copiar o vetor");
    }

    #[tokio::test]
    async fn novo_registro_no_log_invalida_o_cache() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 3000, "BRL", "2026-01-10T12:00:00.000Z").await;
        let cache = CacheEvolucao::default();
        let antes = evolucao_com_cache(&pool, &cache).await.unwrap();

        cotar(&pool, "PETR4", 4000, "BRL", "2026-01-11T12:00:00.000Z").await;
        let depois = evolucao_com_cache(&pool, &cache).await.unwrap();

        assert_eq!(antes.len(), 1);
        assert_eq!(depois.len(), 2);
        assert_eq!(cache.calculos(), 2);
    }

    struct Lcg(u64);
    impl Lcg {
        fn new(seed: u64) -> Self {
            Self(seed)
        }
        fn next_u64(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            self.0
        }
        fn next_range(&mut self, min: i64, max: i64) -> i64 {
            let diff = (max - min + 1) as u64;
            min + (self.next_u64() % diff) as i64
        }
    }

    fn oraculo_ingenuo(
        versoes: &[VersaoPosicao],
        cotacoes: &[(String, String, String, i64)],
        taxas: &[(String, i64)],
    ) -> Vec<PontoEvolucao> {
        let mut datas: Vec<&str> = cotacoes.iter().map(|(_, _, dt, _)| dt.get(..10).unwrap_or(dt.as_str())).collect();
        datas.dedup();

        let mut pontos = Vec::new();

        for data in datas {
            let mut carteira: HashMap<&str, &VersaoPosicao> = HashMap::new();
            for v in versoes {
                if !depois_do_dia(&v.vigente_de, data) {
                    if v.operacao == "delete" {
                        carteira.remove(v.ativo_id.as_str());
                    } else {
                        carteira.insert(v.ativo_id.as_str(), v);
                    }
                }
            }

            let mut ultima_taxa: Option<i64> = None;
            for (dt, taxa) in taxas {
                if !depois_do_dia(dt, data) {
                    ultima_taxa = Some(*taxa);
                }
            }

            let mut total = 0i64;
            let mut algum_valor = false;
            for pos in carteira.values() {
                let mut ultimo_preco: Option<i64> = None;
                for (ticker, moeda, dt, preco) in cotacoes {
                    if ticker == &pos.ticker && moeda == &pos.moeda && !depois_do_dia(dt, data) {
                        ultimo_preco = Some(*preco);
                    }
                }

                if let Some(preco) = ultimo_preco {
                    let valor = aplicar_micros(preco, pos.quantidade_micros);
                    let valor_brl = match (pos.moeda.as_str(), ultima_taxa) {
                        ("USD", Some(t)) => aplicar_micros(valor, t),
                        ("USD", None) => continue,
                        _ => valor,
                    };
                    total = total.saturating_add(valor_brl);
                    algum_valor = true;
                }
            }

            if algum_valor {
                pontos.push(PontoEvolucao { data: data.to_string(), valor_centavos_brl: total });
            }
        }

        pontos
    }

    #[test]
    fn evolucao_propriedade_bate_com_oraculo_ingenuo_semente_20261019() {
        let mut lcg = Lcg::new(20261019);
        let candidatos = [("a1", "XYZ", "BRL"), ("a2", "XYZ", "USD"), ("a3", "AAPL", "USD"), ("a4", "PETR4", "BRL")];

        for _ in 0..150 {
            let num_ativos = lcg.next_range(1, 4) as usize;
            let ativos_caso = &candidatos[..num_ativos];

            let num_versoes = lcg.next_range(1, 8) as usize;
            let mut versoes = Vec::new();
            for _ in 0..num_versoes {
                let idx_ativo = lcg.next_range(0, (num_ativos - 1) as i64) as usize;
                let (id, ticker, moeda) = ativos_caso[idx_ativo];
                let dia = lcg.next_range(1, 10);
                let operacao = if lcg.next_range(0, 4) == 0 { "delete" } else { "insert" };
                let qtd = lcg.next_range(1, 100);
                versoes.push(VersaoPosicao {
                    ativo_id: id.to_string(),
                    operacao: operacao.to_string(),
                    ticker: ticker.to_string(),
                    moeda: moeda.to_string(),
                    quantidade_micros: qtd * MICRO,
                    vigente_de: format!("2026-01-{dia:02}T10:00:00.000Z"),
                });
            }
            versoes.sort_by(|a, b| a.vigente_de.cmp(&b.vigente_de));

            let num_cotacoes = lcg.next_range(1, 15) as usize;
            let mut cotacoes = Vec::new();
            for _ in 0..num_cotacoes {
                let idx_ativo = lcg.next_range(0, (num_ativos - 1) as i64) as usize;
                let (_, ticker, moeda) = ativos_caso[idx_ativo];
                let dia = lcg.next_range(1, 10);
                let preco = lcg.next_range(1000, 50000);
                cotacoes.push((
                    ticker.to_string(),
                    moeda.to_string(),
                    format!("2026-01-{dia:02}T12:00:00.000Z"),
                    preco,
                ));
            }
            cotacoes.sort_by(|a, b| a.2.cmp(&b.2));

            let tem_ptax = lcg.next_range(0, 1) == 1;
            let mut taxas = Vec::new();
            if tem_ptax {
                let num_taxas = lcg.next_range(1, 8) as usize;
                for _ in 0..num_taxas {
                    let dia = lcg.next_range(1, 10);
                    let taxa_val = lcg.next_range(5_000_000, 6_000_000);
                    taxas.push((format!("2026-01-{dia:02}T12:00:00.000Z"), taxa_val));
                }
                taxas.sort_by(|a, b| a.0.cmp(&b.0));
            }

            let calculado = calcular_pontos(&versoes, &cotacoes, &taxas);
            let esperado = oraculo_ingenuo(&versoes, &cotacoes, &taxas);
            assert_eq!(calculado, esperado);

            for w in calculado.windows(2) {
                assert!(w[0].data < w[1].data, "datas fora de ordem: {} >= {}", w[0].data, w[1].data);
            }
            for p in &calculado {
                assert!(cotacoes.iter().any(|(_, _, dt, _)| dt.starts_with(&p.data)));
            }

            let mut cotacoes_fantasma = cotacoes.clone();
            cotacoes_fantasma.push((
                "TICKER_FANTASMA".to_string(),
                "BRL".to_string(),
                "2026-01-05T12:00:00.000Z".to_string(),
                12345,
            ));
            cotacoes_fantasma.sort_by(|a, b| a.2.cmp(&b.2));
            let com_fantasma = calcular_pontos(&versoes, &cotacoes_fantasma, &taxas);
            for p in &calculado {
                let p_fantasma = com_fantasma.iter().find(|pf| pf.data == p.data).unwrap();
                assert_eq!(p.valor_centavos_brl, p_fantasma.valor_centavos_brl);
            }
        }
    }

    #[tokio::test]
    async fn cotacoes_no_inicio_e_fim_do_dia_ficam_no_proprio_dia() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 2000, "BRL", "2026-01-10T23:59:59.999Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();
        assert_eq!(pontos.len(), 1);
        assert_eq!(pontos[0], ponto("2026-01-10", 200_000));
    }

    #[tokio::test]
    async fn versao_de_posicao_em_bordas_de_hora() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a1", "update", "PETR4", "BRL", 200, "2026-01-10T23:59:59.999Z").await;
        versao(&pool, "a1", "update", "PETR4", "BRL", 300, "2026-01-11T00:00:00.000Z").await;

        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-11T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();
        assert_eq!(pontos, vec![ponto("2026-01-10", 200_000), ponto("2026-01-11", 300_000)]);
    }

    #[tokio::test]
    async fn desempate_no_mesmo_instante_pelo_maior_id() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a2", "insert", "AAPL", "USD", 10, "2026-01-01T00:00:00.000Z").await;

        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "PETR4", 2000, "BRL", "2026-01-10T12:00:00.000Z").await;

        cotar(&pool, "AAPL", 100, "USD", "2026-01-10T12:00:00.000Z").await;
        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await;
        taxa(&pool, 6_000_000, "2026-01-10T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();
        assert_eq!(pontos, vec![ponto("2026-01-10", 206_000)]);
    }

    #[tokio::test]
    async fn ptax_unica_no_meio_da_serie_inclui_usd_somente_a_partir_dela() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        versao(&pool, "a2", "insert", "AAPL", "USD", 10, "2026-01-01T00:00:00.000Z").await;

        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;
        cotar(&pool, "AAPL", 10_000, "USD", "2026-01-10T12:00:00.000Z").await;

        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-11T12:00:00.000Z").await;
        cotar(&pool, "AAPL", 10_000, "USD", "2026-01-11T12:00:00.000Z").await;
        taxa(&pool, 5_000_000, "2026-01-11T12:00:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();
        assert_eq!(pontos, vec![ponto("2026-01-10", 100_000), ponto("2026-01-11", 600_000)]);
    }

    #[test]
    fn valor_em_i64_max_satura_sem_panico() {
        let versoes = [
            VersaoPosicao {
                ativo_id: "a1".to_string(),
                operacao: "insert".to_string(),
                ticker: "X".to_string(),
                moeda: "BRL".to_string(),
                quantidade_micros: 1_000_000,
                vigente_de: "2026-01-01T00:00:00.000Z".to_string(),
            },
            VersaoPosicao {
                ativo_id: "a2".to_string(),
                operacao: "insert".to_string(),
                ticker: "Y".to_string(),
                moeda: "BRL".to_string(),
                quantidade_micros: 1_000_000,
                vigente_de: "2026-01-01T00:00:00.000Z".to_string(),
            },
        ];
        let cotacoes = [
            ("X".to_string(), "BRL".to_string(), "2026-01-10T12:00:00.000Z".to_string(), i64::MAX),
            ("Y".to_string(), "BRL".to_string(), "2026-01-10T12:00:00.000Z".to_string(), i64::MAX),
        ];
        let taxas = [];
        let pontos = calcular_pontos(&versoes, &cotacoes, &taxas);
        assert_eq!(pontos.len(), 1);
        assert_eq!(pontos[0].valor_centavos_brl, i64::MAX);
    }

    #[tokio::test]
    async fn invalidacao_do_cache_especifica_por_tabela() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;

        let cache = CacheEvolucao::default();
        evolucao_com_cache(&pool, &cache).await.unwrap();
        assert_eq!(cache.calculos(), 1);

        taxa(&pool, 5_000_000, "2026-01-10T12:00:00.000Z").await;
        evolucao_com_cache(&pool, &cache).await.unwrap();
        assert_eq!(cache.calculos(), 2);

        versao(&pool, "a1", "update", "PETR4", "BRL", 200, "2026-01-11T12:00:00.000Z").await;
        evolucao_com_cache(&pool, &cache).await.unwrap();
        assert_eq!(cache.calculos(), 3);
    }

    #[tokio::test]
    async fn duas_chamadas_simultaneas_calculam_uma_vez() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-10T12:00:00.000Z").await;

        let cache = CacheEvolucao::default();
        let (res1, res2) = tokio::join!(evolucao_com_cache(&pool, &cache), evolucao_com_cache(&pool, &cache),);

        assert_eq!(res1.unwrap(), res2.unwrap());
        assert_eq!(cache.calculos(), 1);
    }

    #[tokio::test]
    async fn cotacao_as_0230z_cai_no_dia_utc_decisao_d4() {
        let pool = pool_migrado().await;
        versao(&pool, "a1", "insert", "PETR4", "BRL", 100, "2026-01-01T00:00:00.000Z").await;
        // 23h30 em São Paulo no dia 10 é 02:30Z do dia 11.
        // Decisão D4: a data_hora_consulta é gravada em UTC (Z) e a evolução usa os 10 primeiros caracteres (dia UTC).
        cotar(&pool, "PETR4", 1000, "BRL", "2026-01-11T02:30:00.000Z").await;

        let pontos = evolucao_patrimonial_logic(&pool).await.unwrap();
        assert_eq!(pontos, vec![ponto("2026-01-11", 100_000)]);
    }
}
