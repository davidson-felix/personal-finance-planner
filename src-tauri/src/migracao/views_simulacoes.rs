//! Testes da tabela e da view do histórico de simulações das calculadoras
//! (`migrations/0015_calculadora_simulacoes.sql` e a 0016, que acrescenta
//! `fixado_em`/`nome` do "Fixar cenário"): as regras que o banco
//! garante sozinho, mesmo para quem grava por fora do app. O caminho Rust
//! (upsert, retenção, teto) é testado em `calculadoras::historico`.

#[cfg(test)]
mod tests {
    use crate::portfolio::teste::pool_migrado;
    use sqlx::SqlitePool;

    /// competencia, ano, mes, calculadora, simulações, menor, maior, primeira, última
    type LinhaUso = (String, i64, i64, String, i64, i64, i64, String, String);

    const ENTRADA: &str = r#"{"meses":360,"principalCentavos":30000000,"taxaAnualBp":1100}"#;

    async fn inserir(
        pool: &SqlitePool,
        calculadora: &str,
        entrada: &str,
        resultado: &str,
        meses: Option<f64>,
        simulado_em: &str,
    ) -> Result<(), sqlx::Error> {
        // O resultado entra como JSON (`1`, `1.5`, `"abc"`) para o teste mandar inteiro, float ou texto.
        sqlx::query(
            "INSERT INTO calculadora_simulacoes (calculadora, entrada_json, resultado_centavos, resultado_meses, \
             simulado_em) VALUES (?, ?, json_extract(?, '$'), ?, ?)",
        )
        .bind(calculadora)
        .bind(entrada)
        .bind(resultado)
        .bind(meses)
        .bind(simulado_em)
        .execute(pool)
        .await
        .map(|_| ())
    }

    async fn contar(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM calculadora_simulacoes").fetch_one(pool).await.unwrap()
    }

    #[tokio::test]
    async fn linha_suja_e_recusada_pelos_checks() {
        let pool = pool_migrado().await;
        let ok = "2026-09-26T12:00:00.000Z";
        let grande = format!(r#"{{"a":"{}"}}"#, "x".repeat(4_100));
        let casos: Vec<(&str, &str, &str, Option<f64>, &str)> = vec![
            ("conversor", ENTRADA, "1", None, ok),
            ("sac_price", "não é json", "1", None, ok),
            ("sac_price", "[1,2]", "1", None, ok),
            ("sac_price", &grande, "1", None, ok),
            ("sac_price", ENTRADA, "1.5", None, ok),
            ("sac_price", ENTRADA, r#""abc""#, None, ok),
            ("sac_price", ENTRADA, "1", Some(-1.0), ok),
            ("sac_price", ENTRADA, "1", Some(1.5), ok),
            ("sac_price", ENTRADA, "1", None, "2026-09-26 12:00:00"),
        ];
        for (calculadora, entrada, resultado, meses, quando) in casos {
            let erro = inserir(&pool, calculadora, entrada, resultado, meses, quando)
                .await
                .expect_err("linha suja deve ser recusada");
            assert!(erro.to_string().contains("CHECK"), "{calculadora} {resultado} {meses:?} {quando}: {erro}");
        }
        assert_eq!(contar(&pool).await, 0);
    }

    #[tokio::test]
    async fn mesma_entrada_na_mesma_calculadora_e_unica_e_a_tabela_aceita_apagar() {
        let pool = pool_migrado().await;
        inserir(&pool, "sac_price", ENTRADA, "1", None, "2026-09-26T12:00:00.000Z").await.unwrap();
        inserir(&pool, "juros_compostos", ENTRADA, "1", Some(12.0), "2026-09-26T12:00:00.000Z").await.unwrap();

        let erro = inserir(&pool, "sac_price", ENTRADA, "2", None, "2026-09-27T12:00:00.000Z").await.unwrap_err();
        assert!(erro.to_string().contains("UNIQUE"), "{erro}");

        // Não é append-only: a retenção apaga (e "Recentes" deixa apagar).
        sqlx::query("DELETE FROM calculadora_simulacoes WHERE calculadora = 'sac_price'")
            .execute(&pool)
            .await
            .expect("DELETE é permitido: a retenção é a política");
        assert_eq!(contar(&pool).await, 1);
    }

    #[tokio::test]
    async fn view_conta_simulacoes_por_competencia_e_calculadora_so_com_inteiros() {
        let pool = pool_migrado().await;
        inserir(&pool, "sac_price", ENTRADA, "500", None, "2026-08-31T23:59:00.000Z").await.unwrap();
        let outra = r#"{"meses":120,"principalCentavos":1,"taxaAnualBp":1}"#;
        inserir(&pool, "sac_price", outra, "700", None, "2026-09-02T10:00:00.000Z").await.unwrap();
        let terceira = r#"{"meses":12,"principalCentavos":1,"taxaAnualBp":1}"#;
        inserir(&pool, "sac_price", terceira, "-100", None, "2026-09-20T10:00:00.000Z").await.unwrap();

        let linhas: Vec<LinhaUso> = sqlx::query_as(
            "SELECT competencia, ano, mes, calculadora, simulacoes, menor_resultado_centavos, \
             maior_resultado_centavos, primeira_em, ultima_em FROM vw_calculadora_simulacoes ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(
            linhas,
            vec![
                (
                    "2026-08-01".into(),
                    2026,
                    8,
                    "sac_price".into(),
                    1,
                    500,
                    500,
                    "2026-08-31T23:59:00.000Z".into(),
                    "2026-08-31T23:59:00.000Z".into()
                ),
                (
                    "2026-09-01".into(),
                    2026,
                    9,
                    "sac_price".into(),
                    2,
                    -100,
                    700,
                    "2026-09-02T10:00:00.000Z".into(),
                    "2026-09-20T10:00:00.000Z".into()
                ),
            ]
        );
        let nao_inteiros: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM vw_calculadora_simulacoes WHERE typeof(ano) <> 'integer' \
             OR typeof(mes) <> 'integer' OR typeof(simulacoes) <> 'integer' \
             OR typeof(menor_resultado_centavos) <> 'integer' OR typeof(maior_resultado_centavos) <> 'integer'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(nao_inteiros, 0);
    }

    /// Marca a linha como fixada por fora do Rust, como faria um script.
    async fn fixar(pool: &SqlitePool, fixado_em: Option<&str>, nome: Option<&str>) -> Result<(), sqlx::Error> {
        sqlx::query("UPDATE calculadora_simulacoes SET fixado_em = ?, nome = ?")
            .bind(fixado_em)
            .bind(nome)
            .execute(pool)
            .await
            .map(|_| ())
    }

    #[tokio::test]
    async fn fixado_em_e_nome_andam_juntos_e_o_nome_tem_1_a_60_caracteres_aparados() {
        let pool = pool_migrado().await;
        inserir(&pool, "sac_price", ENTRADA, "1", None, "2026-09-26T12:00:00.000Z").await.unwrap();
        let ok = Some("2026-09-26T12:01:00.000Z");
        let longo = "a".repeat(61);
        let casos: Vec<(Option<&str>, Option<&str>)> = vec![
            (ok, None),
            (None, Some("Imóvel")),
            (ok, Some("")),
            (ok, Some(" Imóvel")),
            (ok, Some("Imóvel ")),
            (ok, Some(&longo)),
            (Some("2026-09-26 12:01"), Some("Imóvel")),
        ];
        for (fixado_em, nome) in casos {
            let erro = fixar(&pool, fixado_em, nome).await.expect_err("par inválido deve ser recusado");
            assert!(erro.to_string().contains("CHECK"), "{fixado_em:?} {nome:?}: {erro}");
        }
        let sessenta = "ç".repeat(60);
        fixar(&pool, ok, Some(&sessenta)).await.expect("60 caracteres (não bytes) cabem");
        fixar(&pool, None, None).await.expect("desfixar limpa os dois");
    }

    #[tokio::test]
    async fn view_separa_fixadas_de_recentes() {
        let pool = pool_migrado().await;
        inserir(&pool, "sac_price", ENTRADA, "1", None, "2026-09-02T10:00:00.000Z").await.unwrap();
        fixar(&pool, Some("2026-09-02T10:01:00.000Z"), Some("Imóvel — Banco Exemplo")).await.unwrap();
        let outra = r#"{"meses":12,"principalCentavos":1,"taxaAnualBp":1}"#;
        inserir(&pool, "sac_price", outra, "2", None, "2026-09-20T10:00:00.000Z").await.unwrap();

        let (simulacoes, fixadas, recentes): (i64, i64, i64) = sqlx::query_as(
            "SELECT simulacoes, fixadas, recentes FROM vw_calculadora_simulacoes \
             WHERE competencia = '2026-09-01' AND calculadora = 'sac_price' \
             AND typeof(fixadas) = 'integer' AND typeof(recentes) = 'integer'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!((simulacoes, fixadas, recentes), (2, 1, 1));
    }
}
