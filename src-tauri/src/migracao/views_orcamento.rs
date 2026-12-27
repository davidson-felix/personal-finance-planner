//! Testes da camada analítica da Aba Orçamentos (`migrations/0011_orcamento_analitico.sql`):
//! categoria canônica, trilha append-only de metas e receita, e as views
//! Orçado × Realizado e Capacidade de Aporte por competência. Nenhum caminho
//! ao vivo lê daqui —.

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::SqlitePool;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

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

    async fn gasto(pool: &SqlitePool, entidade: &str, categoria: &str, mes: &str, valor: i64) {
        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos) \
             VALUES (?, ?, '2025', ?, ?)",
        )
        .bind(entidade)
        .bind(categoria)
        .bind(mes)
        .bind(valor)
        .execute(pool)
        .await
        .expect("inserir gasto no snapshot não deve falhar");
    }

    async fn versao_meta(pool: &SqlitePool, categoria: &str, operacao: &str, valor: i64, quando: &str) {
        sqlx::query(
            "INSERT INTO orcamento_metas_log (categoria, operacao, valor_centavos, registrado_em) VALUES (?, ?, ?, ?)",
        )
        .bind(categoria)
        .bind(operacao)
        .bind(valor)
        .bind(quando)
        .execute(pool)
        .await
        .expect("inserir versão de meta não deve falhar");
    }

    /// (orcado, realizado, status, meta_retroativa) de uma competência × categoria.
    async fn linha(pool: &SqlitePool, competencia: &str, categoria: &str) -> (Option<i64>, i64, String, Option<i64>) {
        sqlx::query_as(
            "SELECT orcado_centavos, realizado_centavos, status, meta_retroativa \
             FROM vw_orcamento_competencia WHERE competencia = ? AND categoria = ?",
        )
        .bind(competencia)
        .bind(categoria)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|e| panic!("{competencia}/{categoria}: {e}"))
    }

    #[tokio::test]
    async fn metas_recusam_categoria_suja_e_logs_recusam_centavos_fracionarios() {
        let pool = pool_migrado().await;

        let motivo = "categoria vazia ou com espaço";
        recusa!(&pool, "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES (' Mercado', 100)", motivo);
        recusa!(&pool, "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('', 100)", motivo);
        executar!(&pool, "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 100)");
        recusa!(&pool, "UPDATE orcamento_metas SET categoria = 'Mercado ' WHERE categoria = 'Mercado'", motivo);

        recusa!(
            &pool,
            "INSERT INTO orcamento_metas_log (categoria, operacao, valor_centavos) VALUES ('Luz', 'insert', 10.5)",
            "CHECK"
        );
        recusa!(&pool, "INSERT INTO orcamento_receita_log (operacao, valor_centavos) VALUES ('insert', -1)", "CHECK");
    }

    #[tokio::test]
    async fn salvar_meta_e_receita_gera_trilha_append_only() {
        let pool = pool_migrado().await;

        executar!(&pool, "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 100000)");
        executar!(&pool, "UPDATE orcamento_metas SET valor_centavos = 100000 WHERE categoria = 'Mercado'");
        executar!(&pool, "UPDATE orcamento_metas SET valor_centavos = 80000 WHERE categoria = 'Mercado'");
        executar!(&pool, "DELETE FROM orcamento_metas WHERE categoria = 'Mercado'");
        let trilha: Vec<(String, i64)> =
            sqlx::query_as("SELECT operacao, valor_centavos FROM orcamento_metas_log ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();
        let esperado = [("insert", 100000), ("update", 80000), ("delete", 80000)];
        assert_eq!(trilha, esperado.map(|(op, v)| (op.to_string(), v)), "regravar o mesmo valor não é versão");

        executar!(&pool, "INSERT INTO orcamento_receita (id, valor_centavos) VALUES (1, 500000)");
        executar!(&pool, "UPDATE orcamento_receita SET valor_centavos = 550000 WHERE id = 1");
        let receitas: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM orcamento_receita_log").fetch_one(&pool).await.unwrap();
        assert_eq!(receitas, 2);

        recusa!(&pool, "UPDATE orcamento_metas_log SET valor_centavos = 1", "append-only");
        recusa!(&pool, "DELETE FROM orcamento_metas_log", "append-only");
        recusa!(&pool, "UPDATE orcamento_receita_log SET valor_centavos = 1", "append-only");
        recusa!(&pool, "DELETE FROM orcamento_receita_log", "append-only");
    }

    #[tokio::test]
    async fn vw_orcamento_competencia_usa_a_meta_vigente_no_fim_de_cada_mes() {
        let pool = pool_migrado().await;
        versao_meta(&pool, "Mercado", "insert", 100000, "2025-02-15T10:00:00.000Z").await;
        versao_meta(&pool, "Mercado", "update", 50000, "2025-03-20T10:00:00.000Z").await;
        gasto(&pool, "Feira", "Mercado", "FEV", 90000).await;
        gasto(&pool, "Feira", "Mercado", "MAR", 30000).await;
        gasto(&pool, "Feira", "Mercado", "ABR", 60000).await;

        assert_eq!(linha(&pool, "2025-02-01", "Mercado").await, (Some(100000), 90000, "alerta".into(), Some(0)));
        assert_eq!(linha(&pool, "2025-03-01", "Mercado").await, (Some(50000), 30000, "ok".into(), Some(0)));
        assert_eq!(linha(&pool, "2025-04-01", "Mercado").await, (Some(50000), 60000, "estourou".into(), Some(0)));
    }

    #[tokio::test]
    async fn meta_anterior_a_trilha_sai_retroativa_e_delete_encerra_a_vigencia() {
        let pool = pool_migrado().await;
        versao_meta(&pool, "Lazer", "snapshot_inicial", 20000, "2025-05-10T10:00:00.000Z").await;
        versao_meta(&pool, "Lazer", "delete", 20000, "2025-06-01T09:00:00.000Z").await;
        gasto(&pool, "Cinema", "Lazer", "JAN", 5000).await;
        gasto(&pool, "Cinema", "Lazer", "JUN", 5000).await;

        assert_eq!(linha(&pool, "2025-01-01", "Lazer").await, (Some(20000), 5000, "ok".into(), Some(1)));
        assert_eq!(linha(&pool, "2025-06-01", "Lazer").await, (None, 5000, "sem".into(), None));
    }

    #[tokio::test]
    async fn status_repete_as_fronteiras_inteiras_de_lib_orcamento() {
        let pool = pool_migrado().await;
        for (categoria, meta) in [("Luz", 10000), ("Agua", 10000), ("Taxas", 0), ("Gas", 5000)] {
            versao_meta(&pool, categoria, "insert", meta, "2025-01-01T00:00:00.000Z").await;
        }
        gasto(&pool, "Enel", "Luz", "MAR", 8000).await;
        gasto(&pool, "Sabesp", "Agua", "MAR", 7999).await;
        gasto(&pool, "Banco", "Taxas", "MAR", 1).await;
        gasto(&pool, "Loja", "", "MAR", 300).await;

        assert_eq!(linha(&pool, "2025-03-01", "Luz").await.2, "alerta", "80% cravado é alerta");
        assert_eq!(linha(&pool, "2025-03-01", "Agua").await.2, "ok", "79,99% é ok");
        assert_eq!(linha(&pool, "2025-03-01", "Taxas").await.2, "estourou", "meta zero com gasto estoura");
        assert_eq!(linha(&pool, "2025-03-01", "Gas").await, (Some(5000), 0, "ok".into(), Some(0)));
        assert_eq!(linha(&pool, "2025-03-01", "Outros").await, (None, 300, "sem".into(), None));

        let tipos: (String, String, String) = sqlx::query_as(
            "SELECT typeof(realizado_centavos), typeof(percentual), typeof(saldo_centavos) \
             FROM vw_orcamento_competencia WHERE categoria = 'Luz'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(tipos, ("integer".into(), "integer".into(), "integer".into()));
    }

    #[tokio::test]
    async fn vw_orcamento_mensal_calcula_capacidade_de_aporte_com_a_receita_do_mes() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO orcamento_receita_log (operacao, valor_centavos, registrado_em) \
             VALUES ('insert', 500000, '2025-01-05T00:00:00.000Z'), ('update', 600000, '2025-03-15T00:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        versao_meta(&pool, "Mercado", "insert", 100000, "2025-01-05T00:00:00.000Z").await;
        gasto(&pool, "Feira", "Mercado", "FEV", 120000).await;
        gasto(&pool, "Enel", "Luz", "FEV", 30000).await;
        gasto(&pool, "Feira", "Mercado", "MAR", 50000).await;

        /// competencia, receita, realizado, capacidade, orcado_total, estouradas, sem_meta
        type LinhaMensal = (String, Option<i64>, i64, Option<i64>, Option<i64>, i64, i64);
        let meses: Vec<LinhaMensal> = sqlx::query_as(
            "SELECT competencia, receita_prevista_centavos, realizado_centavos, capacidade_aporte_centavos, \
                    orcado_total_centavos, categorias_estouradas, categorias_sem_meta \
             FROM vw_orcamento_mensal ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            meses,
            vec![
                ("2025-02-01".into(), Some(500000), 150000, Some(350000), Some(100000), 1, 1),
                ("2025-03-01".into(), Some(600000), 50000, Some(550000), Some(100000), 0, 0),
            ]
        );
    }
}
