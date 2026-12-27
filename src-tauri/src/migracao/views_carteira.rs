//! Testes da camada analítica da Aba Carteira (`migrations/0012_carteira_analitico.sql`):
//! ticker canônico, logs de mercado append-only, trilha de posições e de
//! alocação-alvo, e as views de posição, patrimônio e alocação por
//! competência. Nenhum caminho ao vivo lê daqui —.

#[cfg(test)]
mod tests {
    use crate::portfolio::ativos::{
        atualizar_logic, criar_logic, remover_logic, NovoPortfolioAtivo, PortfolioAtivoPatch,
    };
    use crate::portfolio::listar_logic;
    use crate::portfolio::metas::{classe_por_tipo, salvar_metas_logic, MetaAlocacao};
    use crate::portfolio::teste::{cotar, pool_migrado, taxa};
    use sqlx::SqlitePool;

    /// competencia, custo, valor, aporte líquido, ganho do mês
    type LinhaPatrimonio = (String, i64, i64, Option<i64>, Option<i64>);
    /// competencia, percentual, alvo, desvio (bp), meta retroativa
    type LinhaAlocacao = (String, Option<i64>, Option<i64>, Option<i64>, bool);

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

    async fn versao_ativo(
        pool: &SqlitePool,
        id: &str,
        operacao: &str,
        tipo: &str,
        ticker: &str,
        qtd: i64,
        quando: &str,
    ) {
        sqlx::query(
            "INSERT INTO portfolio_ativos_log (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, \
             preco_medio_centavos, ativo_criado_em, registrado_em) \
             VALUES (?, ?, ?, ?, 'BRL', ?, 1000, '2025-01-10T00:00:00.000Z', ?)",
        )
        .bind(id)
        .bind(operacao)
        .bind(tipo)
        .bind(ticker)
        .bind(qtd)
        .bind(quando)
        .execute(pool)
        .await
        .expect("inserir versão de ativo no log não deve falhar");
    }

    /// PETR4: 10 cotas em jan, 20 a partir de mar, removida em mai.
    async fn trilha_petr4(pool: &SqlitePool) {
        versao_ativo(pool, "a1", "insert", "acao", "PETR4", 10_000_000, "2025-01-10T00:00:00.000Z").await;
        versao_ativo(pool, "a1", "update", "acao", "PETR4", 20_000_000, "2025-03-05T00:00:00.000Z").await;
        versao_ativo(pool, "a1", "delete", "acao", "PETR4", 20_000_000, "2025-05-02T00:00:00.000Z").await;
        cotar(pool, "PETR4", 1_500, "BRL", "2025-01-20T00:00:00.000Z").await;
        cotar(pool, "PETR4", 1_600, "BRL", "2025-03-20T00:00:00.000Z").await;
        cotar(pool, "OUTRO", 100, "BRL", "2025-06-10T00:00:00.000Z").await;
    }

    async fn id_do_ticker(pool: &SqlitePool, ticker: &str) -> String {
        sqlx::query_scalar("SELECT id FROM portfolio_ativos WHERE ticker = ?")
            .bind(ticker)
            .fetch_one(pool)
            .await
            .expect("ativo recém-criado deve existir")
    }

    fn novo(
        tipo: &str,
        ticker: &str,
        quantidade_micros: i64,
        preco_medio_centavos: i64,
        moeda: &str,
    ) -> NovoPortfolioAtivo {
        NovoPortfolioAtivo {
            tipo: tipo.into(),
            ticker: ticker.into(),
            ticker_global: None,
            quantidade_micros,
            preco_medio_centavos,
            moeda: moeda.into(),
        }
    }

    #[tokio::test]
    async fn ticker_sujo_e_recusado_e_logs_de_mercado_sao_append_only() {
        let pool = pool_migrado().await;
        recusa!(
            &pool,
            "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, moeda) \
             VALUES ('x', 'acao', ' PETR4', 1, 'BRL')",
            "ticker vazio ou com espaço"
        );
        cotar(&pool, "PETR4", 1_000, "BRL", "2025-01-01T00:00:00.000Z").await;
        taxa(&pool, 5_000_000, "2025-01-01T00:00:00.000Z").await;
        recusa!(&pool, "UPDATE portfolio_cotacoes SET preco_centavos = 1", "append-only");
        recusa!(&pool, "DELETE FROM portfolio_cotacoes", "append-only");
        recusa!(&pool, "UPDATE taxas_cambio SET taxa_micros = 1", "append-only");
        recusa!(&pool, "DELETE FROM taxas_cambio", "append-only");
        recusa!(&pool, "DELETE FROM portfolio_metas_log", "append-only");
        recusa!(
            &pool,
            "INSERT INTO portfolio_metas_log (classe, operacao, alvo_bp) VALUES ('FIIs', 'update', 12.5)",
            "CHECK"
        );
    }

    #[tokio::test]
    async fn dim_tipo_ativo_repete_classe_por_tipo() {
        let pool = pool_migrado().await;
        let linhas: Vec<(String, String)> =
            sqlx::query_as("SELECT tipo, classe FROM vw_dim_tipo_ativo").fetch_all(&pool).await.unwrap();
        assert_eq!(linhas.len(), 8);
        for (tipo, classe) in linhas {
            assert_eq!(classe_por_tipo(&tipo), Some(classe.as_str()), "{tipo}");
        }
    }

    #[tokio::test]
    async fn criar_editar_e_remover_ativo_gera_trilha_sem_registrar_so_atualizado_em() {
        let pool = pool_migrado().await;
        criar_logic(&pool, novo("acao", "petr4", 10_000_000, 3_000, "BRL")).await.unwrap();
        let id = id_do_ticker(&pool, "PETR4").await;
        let sem_mudanca = PortfolioAtivoPatch { quantidade_micros: None, preco_medio_centavos: None };
        atualizar_logic(&pool, &id, sem_mudanca).await.unwrap();
        let mais_cotas = PortfolioAtivoPatch { quantidade_micros: Some(15_000_000), preco_medio_centavos: None };
        atualizar_logic(&pool, &id, mais_cotas).await.unwrap();
        remover_logic(&pool, &id).await.unwrap();

        let versoes: Vec<(String, Option<i64>, Option<String>)> = sqlx::query_as(
            "SELECT operacao, quantidade_micros, vigente_ate FROM vw_carteira_ativos_versoes \
             WHERE ativo_id = ? ORDER BY log_id",
        )
        .bind(&id)
        .fetch_all(&pool)
        .await
        .unwrap();
        let operacoes: Vec<&str> = versoes.iter().map(|v| v.0.as_str()).collect();
        assert_eq!(operacoes, ["insert", "update", "delete"]);
        assert_eq!(versoes[1].1, Some(15_000_000));
        assert_eq!(versoes[2].1, None, "delete encerra a vigência sem valor");
        assert!(versoes[0].2.is_some() && versoes[2].2.is_none());
        recusa!(&pool, "UPDATE portfolio_ativos_log SET quantidade_micros = 1", "append-only");

        let metas =
            [("Renda Fixa", 5_000), ("Ações BR", 2_000), ("FIIs", 2_000), ("Internacional", 1_000), ("Cripto", 0)]
                .map(|(classe, alvo_bp)| MetaAlocacao { classe: classe.into(), alvo_bp });
        let salvo = salvar_metas_logic(&pool, &metas, None).await.unwrap();
        assert!(salvo.ok);
        let trilha: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT classe, operacao, alvo_bp FROM portfolio_metas_log WHERE operacao <> 'snapshot_inicial'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(trilha.len(), 2, "só as classes que mudaram viram versão: {trilha:?}");
    }

    #[tokio::test]
    async fn posicao_competencia_usa_a_quantidade_vigente_no_fim_de_cada_mes() {
        let pool = pool_migrado().await;
        trilha_petr4(&pool).await;
        let linhas: Vec<(String, i64, Option<i64>, bool, bool)> = sqlx::query_as(
            "SELECT competencia, quantidade_micros, valor_brl_centavos, preco_defasado, posicao_retroativa \
             FROM vw_carteira_posicao_competencia WHERE ticker = 'PETR4' ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            linhas,
            vec![
                ("2025-01-01".into(), 10_000_000, Some(15_000), false, false),
                ("2025-02-01".into(), 10_000_000, Some(15_000), true, false),
                ("2025-03-01".into(), 20_000_000, Some(32_000), false, false),
                ("2025-04-01".into(), 20_000_000, Some(32_000), true, false),
            ],
            "removida em mai: some de mai em diante, sem apagar o passado"
        );
    }

    #[tokio::test]
    async fn patrimonio_mensal_separa_aporte_de_ganho() {
        let pool = pool_migrado().await;
        trilha_petr4(&pool).await;
        let linhas: Vec<LinhaPatrimonio> = sqlx::query_as(
            "SELECT competencia, custo_brl_centavos, valor_brl_centavos, aporte_liquido_centavos, ganho_mes_centavos \
             FROM vw_carteira_patrimonio_mensal WHERE competencia <= '2025-03-01' ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            linhas,
            vec![
                ("2025-01-01".into(), 10_000, 15_000, None, None),
                ("2025-02-01".into(), 10_000, 15_000, Some(0), Some(0)),
                ("2025-03-01".into(), 20_000, 32_000, Some(10_000), Some(7_000)),
            ],
            "os R$ 100 comprados em mar são aporte, só R$ 70 são ganho"
        );
        let meses: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM vw_carteira_patrimonio_mensal").fetch_one(&pool).await.unwrap();
        assert_eq!(meses, 6, "jan a jun contínuos, inclusive os meses sem posição");
        nao_inteiros!(
            &pool,
            "SELECT COUNT(*) FROM vw_carteira_patrimonio_mensal WHERE typeof(custo_brl_centavos) <> 'integer' \
             OR typeof(valor_brl_centavos) <> 'integer' OR typeof(ganho_mes_centavos) NOT IN ('integer','null')"
        );
    }

    #[tokio::test]
    async fn venda_pelo_preco_do_fechamento_nao_vira_prejuizo_no_mes() {
        let pool = pool_migrado().await;
        trilha_petr4(&pool).await;
        // A remoção de mai foi uma venda das 20 cotas a R$ 16,00 (o fechamento de abr).
        executar!(
            &pool,
            "INSERT INTO portfolio_vendas (ativo_id, tipo, ticker, moeda, quantidade_micros, preco_venda_centavos, \
             preco_medio_centavos, valor_venda_centavos, custo_baixado_centavos, zerou_posicao, vendido_em) \
             VALUES ('a1', 'acao', 'PETR4', 'BRL', 20000000, 1600, 1000, 32000, 20000, 1, '2025-05-02T00:00:00.000Z')"
        );

        let maio: (i64, i64, i64, Option<i64>, Option<i64>) = sqlx::query_as(
            "SELECT vendas_brl_centavos, resultado_realizado_centavos, custo_brl_centavos, \
             aporte_liquido_centavos, ganho_mes_centavos \
             FROM vw_carteira_patrimonio_mensal WHERE competencia = '2025-05-01'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            maio,
            (32_000, 12_000, 0, Some(-32_000), Some(0)),
            "sai o valor da venda (R$ 320), o ganho de R$ 120 fica realizado e o mês não perde nada"
        );
        let (classe, resultado): (String, i64) = sqlx::query_as(
            "SELECT classe, resultado_realizado_brl_centavos FROM vw_carteira_vendas WHERE competencia = '2025-05-01'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!((classe.as_str(), resultado), ("Ações BR", 12_000));
        recusa!(&pool, "DELETE FROM portfolio_vendas", "append-only");
    }

    #[tokio::test]
    async fn ativo_usd_fracionario_bate_com_listar_logic_em_inteiros() {
        let pool = pool_migrado().await;
        criar_logic(&pool, novo("acao_us", "AAPL", 1_234_567, 17_333, "USD")).await.unwrap();
        criar_logic(&pool, novo("fii", "HGLG11", 3_000_000, 15_999, "BRL")).await.unwrap();
        cotar(&pool, "AAPL", 19_999, "USD", "2025-01-20T00:00:00.000Z").await;
        cotar(&pool, "HGLG11", 16_101, "BRL", "2025-01-20T00:00:00.000Z").await;
        taxa(&pool, 5_432_101, "2025-01-20T00:00:00.000Z").await;

        for posicao in listar_logic(&pool).await.unwrap() {
            let (valor, resultado): (Option<i64>, Option<i64>) = sqlx::query_as(
                "SELECT valor_atual_brl_centavos, resultado_brl_centavos FROM vw_carteira_posicao_atual \
                 WHERE ativo_id = ?",
            )
            .bind(&posicao.id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(valor, posicao.valor_atual_centavos_brl, "{}", posicao.ticker);
            assert_eq!(resultado, posicao.lucro_prejuizo_centavos_brl, "{}", posicao.ticker);
            assert!(valor.is_some());

            let no_ultimo_mes: Option<i64> = sqlx::query_scalar(
                "SELECT valor_brl_centavos FROM vw_carteira_posicao_competencia WHERE ativo_id = ? \
                 ORDER BY competencia DESC LIMIT 1",
            )
            .bind(&posicao.id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(no_ultimo_mes, posicao.valor_atual_centavos_brl, "{}", posicao.ticker);
        }
        nao_inteiros!(
            &pool,
            "SELECT COUNT(*) FROM vw_carteira_posicao_atual WHERE typeof(custo_brl_centavos) <> 'integer' \
             OR typeof(valor_atual_brl_centavos) <> 'integer' OR typeof(resultado_brl_centavos) <> 'integer'"
        );
    }

    #[tokio::test]
    async fn alocacao_mensal_usa_a_meta_vigente_e_marca_retroativa() {
        let pool = pool_migrado().await;
        versao_ativo(&pool, "a1", "insert", "acao", "ITUB4", 1_000_000, "2025-01-10T00:00:00.000Z").await;
        versao_ativo(&pool, "a2", "insert", "fii", "HGLG11", 1_000_000, "2025-01-10T00:00:00.000Z").await;
        cotar(&pool, "ITUB4", 3_000, "BRL", "2025-01-15T00:00:00.000Z").await;
        cotar(&pool, "HGLG11", 1_000, "BRL", "2025-01-15T00:00:00.000Z").await;
        cotar(&pool, "HGLG11", 1_000, "BRL", "2025-02-15T00:00:00.000Z").await;
        executar!(
            &pool,
            "INSERT INTO portfolio_metas_log (classe, operacao, alvo_bp, registrado_em) \
             VALUES ('Ações BR', 'update', 5000, '2025-02-10T00:00:00.000Z')"
        );

        let linhas: Vec<LinhaAlocacao> = sqlx::query_as(
            "SELECT competencia, percentual_bp, alvo_bp, desvio_bp, meta_retroativa FROM vw_carteira_alocacao_mensal \
             WHERE classe = 'Ações BR' ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            linhas,
            vec![
                ("2025-01-01".into(), Some(7_500), Some(3_000), Some(4_500), true),
                ("2025-02-01".into(), Some(7_500), Some(5_000), Some(2_500), false),
            ],
            "jan usa o snapshot da migração (retroativo); fev usa a versão de 10/02"
        );
        let classes: i64 = sqlx::query_scalar("SELECT COUNT(DISTINCT classe) FROM vw_carteira_alocacao_mensal")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(classes, 5, "toda classe com meta entra, mesmo sem posição");
    }
}
