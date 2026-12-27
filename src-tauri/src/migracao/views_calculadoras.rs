//! Testes da camada analítica da Aba Calculadoras (`migrations/0014_calculadoras_analitico.sql`):
//! o log append-only de câmbio do Conversor (`conversor_cotacoes`), a
//! gravação de uma rodada de rede nele (`conversor::registro`) e as views de
//! cotação diária, fechamento mensal e premissas da Independência
//! Financeira. Nenhum caminho ao vivo lê daqui —.

#[cfg(test)]
mod tests {
    use crate::calculadoras::{calculadora_independencia, IndependenciaEntrada};
    use crate::conversor::registro::{registrar_rodada, RodadaRegistrada};
    use crate::conversor::{PontoCambio, SeriesPorMoeda, NOME_PTAX};
    use crate::portfolio::teste::{cotar, pool_migrado};
    use chrono::NaiveDate;
    use sqlx::SqlitePool;

    /// competencia, abertura, fechamento, mínima, máxima, média, variação, pregões
    type LinhaFechamento = (String, i64, i64, i64, i64, i64, Option<i64>, i64);
    /// competencia, gasto do mês, média 12m, meses na média, patrimônio
    type LinhaPremissa = (String, Option<i64>, Option<i64>, i64, Option<i64>);

    const OBTIDO_EM: &str = "2026-09-26T12:00:00.000Z";

    // Macros só aceitam literal: `concat!` mantém o SQL fixo em compilação,
    // como exige `seguranca::guardioes::toda_query_sqlx_usa_sql_literal_com_bind`.
    macro_rules! executar {
        ($pool:expr, $sql:literal) => {
            sqlx::query(concat!($sql)).execute($pool).await.unwrap_or_else(|e| panic!("{}: {e}", $sql))
        };
    }

    macro_rules! recusa {
        ($pool:expr, $sql:literal, $motivo:expr) => {{
            let erro = sqlx::query(concat!($sql)).execute($pool).await.expect_err($sql);
            assert!(erro.to_string().contains($motivo), "{}: {erro}", $sql);
        }};
    }

    macro_rules! nao_inteiros {
        ($pool:expr, $sql:literal) => {{
            let n: i64 = sqlx::query_scalar(concat!($sql)).fetch_one($pool).await.expect($sql);
            assert_eq!(n, 0, "{}", $sql);
        }};
    }

    async fn cotacao(pool: &SqlitePool, moeda: &str, data: &str, taxa_brl_nanos: i64, fonte: &str, obtido_em: &str) {
        sqlx::query(
            "INSERT INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em) \
             VALUES (?, ?, ?, ?, 'https://x', ?)",
        )
        .bind(moeda)
        .bind(data)
        .bind(taxa_brl_nanos)
        .bind(fonte)
        .bind(obtido_em)
        .execute(pool)
        .await
        .expect("cotação de teste deve gravar");
    }

    async fn conta(pool: &SqlitePool, nome: &str, ano: &str, mes: &str, valor_centavos: Option<i64>) {
        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos) \
             VALUES (?, 'Casa', ?, ?, ?)",
        )
        .bind(nome)
        .bind(ano)
        .bind(mes)
        .bind(valor_centavos)
        .execute(pool)
        .await
        .expect("conta de teste deve gravar");
    }

    fn serie(pontos: &[(&str, i64)]) -> Vec<PontoCambio> {
        pontos.iter().map(|(data, taxa)| PontoCambio { data: (*data).into(), taxa_brl_nanos: *taxa }).collect()
    }

    fn dia(texto: &str) -> NaiveDate {
        NaiveDate::parse_from_str(texto, "%Y-%m-%d").expect("data de teste válida")
    }

    #[tokio::test]
    async fn cotacao_com_taxa_nao_inteira_moeda_ou_data_suja_e_recusada() {
        let pool = pool_migrado().await;
        for taxa in [5.4321_f64, 0.0, -5.0] {
            let erro = sqlx::query(
                "INSERT INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em)                  VALUES ('USD', '2026-09-25', ?, 'PTAX', 'https://x', '2026-09-26T12:00:00.000Z')",
            )
            .bind(taxa)
            .execute(&pool)
            .await
            .expect_err("taxa não inteira ou ≤ 0 deve ser recusada");
            assert!(erro.to_string().contains("CHECK"), "{taxa}: {erro}");
        }
        let sujas = [
            ("usd", "2026-09-25", "PTAX", OBTIDO_EM),
            ("USDT", "2026-09-25", "PTAX", OBTIDO_EM),
            ("USD", "2026-9-25", "PTAX", OBTIDO_EM),
            ("USD", "2026-02-30", "PTAX", OBTIDO_EM),
            ("USD", "2026-13-01", "PTAX", OBTIDO_EM),
            ("USD", "2026-09-25", "  ", OBTIDO_EM),
            ("USD", "2026-09-25", "PTAX", "2026-09-26 12:00:00"),
        ];
        for (moeda, data, fonte, obtido_em) in sujas {
            let erro = sqlx::query(
                "INSERT INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em)                  VALUES (?, ?, 1, ?, 'https://x', ?)",
            )
            .bind(moeda)
            .bind(data)
            .bind(fonte)
            .bind(obtido_em)
            .execute(&pool)
            .await
            .expect_err("linha suja deve ser recusada");
            assert!(erro.to_string().contains("CHECK"), "{moeda} {data} {fonte:?} {obtido_em}: {erro}");
        }
        let linhas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conversor_cotacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(linhas, 0);
    }

    #[tokio::test]
    async fn cotacoes_do_conversor_sao_append_only_e_nao_duplicam() {
        let pool = pool_migrado().await;
        cotacao(&pool, "USD", "2026-09-25", 5_432_100_000, NOME_PTAX, OBTIDO_EM).await;

        recusa!(&pool, "UPDATE conversor_cotacoes SET taxa_brl_nanos = 1", "append-only");
        recusa!(&pool, "DELETE FROM conversor_cotacoes", "append-only");
        recusa!(
            &pool,
            "INSERT INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em) \
             VALUES ('USD', '2026-09-25', 9, 'Banco Central do Brasil (PTAX)', 'https://x', '2026-09-27T00:00:00Z')",
            "UNIQUE"
        );
        executar!(
            &pool,
            "INSERT OR IGNORE INTO conversor_cotacoes (moeda, data, taxa_brl_nanos, fonte_nome, fonte_url, obtido_em) \
             VALUES ('USD', '2026-09-25', 9, 'Banco Central do Brasil (PTAX)', 'https://x', '2026-09-27T00:00:00Z')"
        );

        let taxas: Vec<i64> =
            sqlx::query_scalar("SELECT taxa_brl_nanos FROM conversor_cotacoes").fetch_all(&pool).await.unwrap();
        assert_eq!(taxas, vec![5_432_100_000], "a primeira leitura do dia fica; a repetida é ignorada");
    }

    #[tokio::test]
    async fn rodada_grava_so_dias_fechados_e_repetir_a_rodada_nao_duplica() {
        let pool = pool_migrado().await;
        let mut series = SeriesPorMoeda::new();
        series.insert(
            "USD".into(),
            serie(&[("2026-09-24", 5_300_000_000), ("2026-09-25", 5_400_000_000), ("2026-09-26", 5_410_000_000)]),
        );
        series.insert("ARS".into(), serie(&[("2026-09-24", 3_407_810), ("2026-09-25", 3_416_100)]));
        series.insert("XYZ".into(), serie(&[("2026-09-25", 1)]));
        let hoje = dia("2026-09-26");

        let primeira = registrar_rodada(&pool, &series, hoje, OBTIDO_EM).await.unwrap();
        let segunda = registrar_rodada(&pool, &series, hoje, "2026-09-26T15:00:00.000Z").await.unwrap();

        assert_eq!(primeira, RodadaRegistrada { novas: 4, repetidas: 0, recusadas: 0 });
        assert_eq!(segunda, RodadaRegistrada { novas: 0, repetidas: 4, recusadas: 0 }, "INSERT idempotente");
        let gravadas: Vec<(String, String, String, String)> =
            sqlx::query_as("SELECT moeda, data, fonte_nome, obtido_em FROM conversor_cotacoes ORDER BY moeda, data")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(gravadas.len(), 4, "hoje (provisório) e moeda sem fonte ficam de fora: {gravadas:?}");
        assert!(gravadas.iter().all(|g| g.1.as_str() < "2026-09-26" && g.3 == OBTIDO_EM));
        assert_eq!(gravadas[2].2, NOME_PTAX, "USD vem da PTAX");
        assert_eq!(gravadas[0].2, "AwesomeAPI (câmbio)", "ARS vem da AwesomeAPI");
    }

    #[tokio::test]
    async fn ponto_recusado_pela_tabela_nao_derruba_o_resto_da_rodada() {
        let pool = pool_migrado().await;
        let mut series = SeriesPorMoeda::new();
        series.insert("EUR".into(), serie(&[("2026-09-24", 0), ("2026-09-25", 6_000_000_000)]));

        let rodada = registrar_rodada(&pool, &series, dia("2026-09-26"), OBTIDO_EM).await.unwrap();

        assert_eq!(rodada, RodadaRegistrada { novas: 1, repetidas: 0, recusadas: 1 });
    }

    #[tokio::test]
    async fn cotacao_diaria_prefere_a_ptax_e_depois_a_leitura_mais_recente() {
        let pool = pool_migrado().await;
        cotacao(&pool, "USD", "2026-09-24", 5_300_000_000, NOME_PTAX, "2026-09-25T10:00:00.000Z").await;
        cotacao(&pool, "USD", "2026-09-24", 5_310_000_000, "Outra", "2026-09-25T11:00:00.000Z").await;
        cotacao(&pool, "USD", "2026-09-25", 5_400_000_000, "Fonte A", "2026-09-26T10:00:00.000Z").await;
        cotacao(&pool, "USD", "2026-09-25", 5_410_000_000, "Fonte B", "2026-09-26T11:00:00.000Z").await;

        let linhas: Vec<(String, i64, String, i64, String, i64, i64)> = sqlx::query_as(
            "SELECT data, taxa_brl_nanos, fonte_nome, fontes, competencia, ano, mes \
             FROM vw_conversor_cotacao_diaria ORDER BY data",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(
            linhas,
            vec![
                ("2026-09-24".into(), 5_300_000_000, NOME_PTAX.into(), 2, "2026-09-01".into(), 2026, 9),
                ("2026-09-25".into(), 5_410_000_000, "Fonte B".into(), 2, "2026-09-01".into(), 2026, 9),
            ]
        );
    }

    async fn cenario_cambio(pool: &SqlitePool) {
        for (data, taxa) in
            [("2026-01-31", 5_100_000_000), ("2026-01-02", 5_000_000_000), ("2026-01-15", 5_300_000_000)]
        {
            cotacao(pool, "USD", data, taxa, NOME_PTAX, OBTIDO_EM).await;
        }
        cotacao(pool, "USD", "2026-02-02", 5_200_000_000, NOME_PTAX, OBTIDO_EM).await;
        cotacao(pool, "ARS", "2026-01-05", 3_407_810, "AwesomeAPI (câmbio)", OBTIDO_EM).await;
        cotacao(pool, "ARS", "2026-01-06", 3_400_000, "AwesomeAPI (câmbio)", OBTIDO_EM).await;
    }

    async fn fechamentos(pool: &SqlitePool, moeda: &str) -> Vec<LinhaFechamento> {
        sqlx::query_as(
            "SELECT competencia, abertura_nanos, fechamento_nanos, minima_nanos, maxima_nanos, media_nanos,              variacao_bp, pregoes FROM vw_conversor_fechamento_mensal WHERE moeda = ? ORDER BY competencia",
        )
        .bind(moeda)
        .fetch_all(pool)
        .await
        .expect("fechamento mensal deve responder")
    }

    #[tokio::test]
    async fn fechamento_mensal_calcula_abertura_fechamento_extremos_e_media() {
        let pool = pool_migrado().await;
        cenario_cambio(&pool).await;

        let usd = fechamentos(&pool, "USD").await;

        let (bi, jan, fev) = (1_000_000_000_i64, "2026-01-01", "2026-02-01");
        assert_eq!(usd[0], (jan.into(), 5 * bi, 5_100_000_000, 5 * bi, 5_300_000_000, 5_133_333_333, Some(200), 3));
        assert_eq!(
            usd[1],
            (fev.into(), 5_200_000_000, 5_200_000_000, 5_200_000_000, 5_200_000_000, 5_200_000_000, Some(0), 1)
        );
        let (primeira, ultima, fonte): (String, String, String) = sqlx::query_as(
            "SELECT primeira_data, ultima_data, fonte_nome FROM vw_conversor_fechamento_mensal              WHERE moeda = 'USD' AND competencia = '2026-01-01'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!((primeira.as_str(), ultima.as_str(), fonte.as_str()), ("2026-01-02", "2026-01-31", NOME_PTAX));
    }

    #[tokio::test]
    async fn variacao_mensal_negativa_e_truncada_para_zero() {
        let pool = pool_migrado().await;
        cenario_cambio(&pool).await;

        let ars = fechamentos(&pool, "ARS").await;

        assert_eq!(
            ars,
            vec![("2026-01-01".into(), 3_407_810, 3_400_000, 3_400_000, 3_407_810, 3_403_905, Some(-22), 2)],
            "−7810 × 10000 / 3407810 = −22,9 bp → −22"
        );
    }

    #[tokio::test]
    async fn colunas_numericas_das_views_de_cambio_sao_inteiras() {
        let pool = pool_migrado().await;
        cenario_cambio(&pool).await;

        nao_inteiros!(
            &pool,
            "SELECT COUNT(*) FROM vw_conversor_fechamento_mensal WHERE typeof(ano) <> 'integer'              OR typeof(mes) <> 'integer' OR typeof(abertura_nanos) <> 'integer'              OR typeof(fechamento_nanos) <> 'integer' OR typeof(minima_nanos) <> 'integer'              OR typeof(maxima_nanos) <> 'integer' OR typeof(media_nanos) <> 'integer'              OR typeof(variacao_bp) <> 'integer' OR typeof(pregoes) <> 'integer'"
        );
        nao_inteiros!(
            &pool,
            "SELECT COUNT(*) FROM vw_conversor_cotacao_diaria WHERE typeof(taxa_brl_nanos) <> 'integer'              OR typeof(ano) <> 'integer' OR typeof(mes) <> 'integer' OR typeof(fontes) <> 'integer'"
        );
    }

    /// Gastos em jan/24, jun/24, jan/25, fev/25 (mais um mês só com conta sem
    /// valor, que não conta); carteira de jan/25 a mar/25.
    async fn cenario_premissas(pool: &SqlitePool) {
        conta(pool, "Luz", "2024", "JAN", Some(10_000)).await;
        conta(pool, "Luz", "2024", "JUN", Some(20_101)).await;
        conta(pool, "Agua", "2024", "JUN", Some(100)).await;
        conta(pool, "Luz", "2024", "SET", None).await;
        conta(pool, "Luz", "2025", "JAN", Some(30_000)).await;
        conta(pool, "Luz", "2025", "FEV", Some(40_000)).await;
        sqlx::query(
            "INSERT INTO portfolio_ativos_log (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, \
             preco_medio_centavos, ativo_criado_em, registrado_em) \
             VALUES ('a1', 'insert', 'acao', 'PETR4', 'BRL', 10000000, 1000, \
             '2025-01-10T00:00:00.000Z', '2025-01-10T00:00:00.000Z')",
        )
        .execute(pool)
        .await
        .expect("versão de ativo de teste deve gravar");
        cotar(pool, "PETR4", 153_700, "BRL", "2025-01-20T00:00:00.000Z").await;
        cotar(pool, "PETR4", 160_000, "BRL", "2025-03-20T00:00:00.000Z").await;
    }

    #[tokio::test]
    async fn premissas_usam_janela_de_12_meses_e_arredondam_como_a_tela() {
        let pool = pool_migrado().await;
        cenario_premissas(&pool).await;

        let linhas: Vec<LinhaPremissa> = sqlx::query_as(
            "SELECT competencia, gasto_mensal_centavos, gasto_medio_12m_centavos, meses_na_media, patrimonio_centavos \
             FROM vw_calculadora_premissas_mensal ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(
            linhas,
            vec![
                ("2024-01-01".into(), Some(10_000), Some(10_000), 1, None),
                ("2024-06-01".into(), Some(20_201), Some(15_101), 2, None),
                ("2025-01-01".into(), Some(30_000), Some(25_101), 2, Some(1_537_000)),
                ("2025-02-01".into(), Some(40_000), Some(30_067), 3, Some(1_537_000)),
                ("2025-03-01".into(), None, Some(30_067), 3, Some(1_600_000)),
            ],
            "jun/24: (10000+20201)/2 = 15100,5 → 15101 (Math.round); jan/25 já não vê jan/24; \
             set/24 só com conta sem valor não é mês de R$ 0; mar/25 sem gasto herda a janela"
        );
        let sem_patrimonio: (Option<i64>, Option<i64>, Option<i64>) = sqlx::query_as(
            "SELECT patrimonio_parcial, independencia_bp, renda_passiva_centavos \
             FROM vw_calculadora_premissas_mensal WHERE competencia = '2024-01-01'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(sem_patrimonio, (None, None, None), "sem carteira no mês: NULL, nunca 0");
    }

    #[tokio::test]
    async fn premissas_batem_com_a_calculadora_de_independencia_em_inteiros() {
        let pool = pool_migrado().await;
        cenario_premissas(&pool).await;

        let linhas: Vec<(i64, i64, i64, i64, i64, i64)> = sqlx::query_as(
            "SELECT gasto_medio_12m_centavos, patrimonio_centavos, taxa_retirada_bp, numero_magico_centavos, \
             independencia_bp, renda_passiva_centavos FROM vw_calculadora_premissas_mensal \
             WHERE patrimonio_centavos IS NOT NULL ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(linhas.len(), 3);

        for (gasto, patrimonio, retirada, magico, independencia, renda) in linhas {
            assert_eq!(retirada, 400, "padrão da tela: 4% a.a.");
            let entrada = IndependenciaEntrada {
                gasto_mensal_centavos: gasto,
                patrimonio_atual_centavos: patrimonio,
                aporte_mensal_centavos: 0,
                taxa_anual_bp: 0,
                taxa_retirada_bp: retirada,
            };
            let tela = calculadora_independencia(entrada).await.unwrap();
            assert_eq!(magico, tela.numero_magico_centavos);
            assert_eq!(renda, tela.renda_passiva_atual_centavos);
            assert_eq!(independencia.min(10_000), tela.percentual_atual_bp, "a tela limita a 100%");
        }
        nao_inteiros!(
            &pool,
            "SELECT COUNT(*) FROM vw_calculadora_premissas_mensal WHERE typeof(ano) <> 'integer' \
             OR typeof(mes) <> 'integer' OR typeof(meses_na_media) <> 'integer' \
             OR typeof(taxa_retirada_bp) <> 'integer' \
             OR typeof(gasto_mensal_centavos) NOT IN ('integer','null') \
             OR typeof(gasto_medio_12m_centavos) NOT IN ('integer','null') \
             OR typeof(patrimonio_centavos) NOT IN ('integer','null') \
             OR typeof(patrimonio_parcial) NOT IN ('integer','null') \
             OR typeof(numero_magico_centavos) NOT IN ('integer','null') \
             OR typeof(independencia_bp) NOT IN ('integer','null') \
             OR typeof(renda_passiva_centavos) NOT IN ('integer','null')"
        );
    }
}
