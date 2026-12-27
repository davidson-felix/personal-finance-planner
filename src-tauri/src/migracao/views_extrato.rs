//! Testes da camada analítica da Aba Extrato (`migrations/0010_extrato_analitico.sql`):
//! centavos inteiros, trilha append-only e views por competência. Nenhum
//! caminho ao vivo lê daqui —.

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

    async fn inserir_avulso(pool: &SqlitePool, id: &str, categoria: &str, valor: i64, mes: &str) {
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, '2025', ?, 'teste', '2025-03-10T12:00:00Z')",
        )
        .bind(id)
        .bind(categoria)
        .bind(valor)
        .bind(mes)
        .execute(pool)
        .await
        .expect("inserir avulso não deve falhar");
    }

    #[tokio::test]
    async fn tabelas_do_extrato_recusam_centavos_fracionarios() {
        let pool = pool_migrado().await;

        let motivo = "centavos precisam ser inteiros";
        recusa!(&pool, "INSERT INTO conta_overrides (id, valor_centavos) VALUES ('luz|2025-03', 10.5)", motivo);
        recusa!(
            &pool,
            "INSERT INTO lancamentos_avulsos (id, valor_centavos, ano, mes, criado_em) \
             VALUES ('avulso:x', 99.9, '2025', 'MAR', '2025-03-01')",
            motivo
        );
        recusa!(
            &pool,
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, \
             schema_extrator, arquivo) VALUES ('2025/contas/mar/a.pdf', 1.25, 'alta', 1, 1, 'a.pdf')",
            motivo
        );
    }

    #[tokio::test]
    async fn override_gera_trilha_append_only_que_recusa_edicao() {
        let pool = pool_migrado().await;
        executar!(&pool, "INSERT INTO conta_overrides (id, valor_centavos) VALUES ('luz|2025-03', 15000)");
        executar!(
            &pool,
            "INSERT INTO conta_overrides (id, status) VALUES ('luz|2025-03', 'pago') \
             ON CONFLICT(id) DO UPDATE SET status = excluded.status"
        );

        let trilha: Vec<(String, Option<i64>, Option<String>)> = sqlx::query_as(
            "SELECT operacao, valor_centavos, status FROM conta_overrides_log WHERE conta_id = 'luz|2025-03' ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(
            trilha,
            vec![("insert".into(), Some(15000), None), ("update".into(), Some(15000), Some("pago".into()))]
        );
        recusa!(&pool, "UPDATE conta_overrides_log SET status = NULL", "append-only");
        recusa!(&pool, "DELETE FROM conta_overrides_log", "append-only");
    }

    #[tokio::test]
    async fn remover_avulso_fica_registrado_no_log() {
        let pool = pool_migrado().await;
        inserir_avulso(&pool, "avulso:1", "Lazer", 5000, "MAR").await;
        executar!(&pool, "DELETE FROM lancamentos_avulsos WHERE id = 'avulso:1'");

        let operacoes: Vec<(String, i64)> = sqlx::query_as(
            "SELECT operacao, valor_centavos FROM lancamentos_avulsos_log WHERE avulso_id = 'avulso:1' ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(operacoes, vec![("insert".into(), 5000), ("delete".into(), 5000)]);
    }

    #[tokio::test]
    async fn vw_extrato_ajustes_le_competencia_e_parcela_do_id() {
        let pool = pool_migrado().await;
        inserir_avulso(&pool, "avulso:1", "Lazer", 5000, "ABR").await;
        executar!(
            &pool,
            "INSERT INTO conta_overrides (id, valor_centavos, status) VALUES \
             ('luz|2025-03', 15000, ' Pago '), ('carro|2025-11|p3', 90000, NULL), \
             ('outros:pix-ana|2024-12', 100, NULL), ('avulso:1', 6000, 'pago'), \
             ('avulso:sumiu', 10, NULL), ('nao-classificado|x.pdf', 1, NULL)"
        );

        type Linha = (String, String, Option<String>, Option<String>, Option<i64>, i64, Option<i64>);
        let linhas: Vec<Linha> = sqlx::query_as(
            "SELECT conta_id, tipo, entidade_chave, competencia, parcela, pago, avulso_existe \
             FROM vw_extrato_ajustes ORDER BY conta_id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        let esperado: Vec<Linha> = vec![
            ("avulso:1".into(), "avulso".into(), None, Some("2025-04-01".into()), None, 1, Some(1)),
            ("avulso:sumiu".into(), "avulso".into(), None, None, None, 0, Some(0)),
            (
                "carro|2025-11|p3".into(),
                "conta".into(),
                Some("carro".into()),
                Some("2025-11-01".into()),
                Some(3),
                0,
                None,
            ),
            ("luz|2025-03".into(), "conta".into(), Some("luz".into()), Some("2025-03-01".into()), None, 1, None),
            ("nao-classificado|x.pdf".into(), "nao_classificado".into(), None, None, None, 0, None),
            ("outros:pix-ana|2024-12".into(), "outros".into(), None, Some("2024-12-01".into()), None, 0, None),
        ];
        assert_eq!(linhas, esperado);
    }

    #[tokio::test]
    async fn vw_avulsos_mensais_soma_valor_ajustado_em_centavos_inteiros() {
        let pool = pool_migrado().await;
        inserir_avulso(&pool, "avulso:1", "Lazer", 5000, "MAR").await;
        inserir_avulso(&pool, "avulso:2", "Lazer", 2500, "MAR").await;
        inserir_avulso(&pool, "avulso:3", "Saúde", 1000, "MAR").await;
        executar!(&pool, "INSERT INTO conta_overrides (id, valor_centavos) VALUES ('avulso:2', 3000)");

        let linhas: Vec<(String, String, i64, i64, String)> = sqlx::query_as(
            "SELECT competencia, categoria, lancamentos, total_centavos, typeof(total_centavos) \
             FROM vw_avulsos_mensais ORDER BY categoria",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(
            linhas,
            vec![
                ("2025-03-01".into(), "Lazer".into(), 2, 8000, "integer".into()),
                ("2025-03-01".into(), "Saúde".into(), 1, 1000, "integer".into()),
            ]
        );
    }

    #[tokio::test]
    async fn vw_extracao_qualidade_mensal_conta_confianca_por_competencia() {
        let pool = pool_migrado().await;
        executar!(
            &pool,
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, \
             schema_extrator, arquivo) VALUES \
             ('2025/contas/mar/a.pdf', 100, 'alta', 1, 1, 'a.pdf'), \
             ('2025/contas/mar/b.pdf', NULL, 'nenhuma', 1, 1, 'b.pdf'), \
             ('2025/contas/abr/c.pdf', 300, 'baixa', 1, 1, 'c.pdf'), \
             ('solto/d.pdf', 400, 'alta', 1, 1, 'd.pdf')"
        );

        let linhas: Vec<(String, i64, i64, i64, i64, i64)> = sqlx::query_as(
            "SELECT competencia, arquivos, confianca_alta, confianca_baixa, confianca_nenhuma, sem_valor \
             FROM vw_extracao_qualidade_mensal ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(linhas, vec![("2025-03-01".into(), 2, 1, 0, 1, 1), ("2025-04-01".into(), 1, 0, 1, 0, 0)]);
    }

    #[tokio::test]
    async fn vw_status_pagamento_mensal_separa_pagas_de_pendentes() {
        let pool = pool_migrado().await;
        executar!(
            &pool,
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, \
             valor_centavos, status) VALUES \
             ('Luz', 'Casa', '2025', 'MAR', 15000, 'pago'), \
             ('Água', 'Casa', '2025', 'MAR', 8000, NULL), \
             ('Gás', 'Casa', '2025', 'MAR', NULL, NULL)"
        );

        let linha: (String, i64, i64, i64, i64, i64, i64, String) = sqlx::query_as(
            "SELECT competencia, contas, pagas, pendentes, sem_valor, total_centavos, pago_centavos, \
             typeof(pago_centavos) FROM vw_status_pagamento_mensal",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(linha, ("2025-03-01".into(), 3, 1, 2, 1, 23000, 15000, "integer".into()));
    }
}
