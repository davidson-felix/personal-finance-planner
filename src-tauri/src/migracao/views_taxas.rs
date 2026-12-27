//! Testes da tabela `taxas_referencia` e da view `vw_taxas_referencia`
//! (`migrations/0017_taxas_referencia.sql`): as regras que o banco garante
//! sozinho, mesmo para quem grava por fora do app. O caminho Rust
//! (proveniência, duplicata ignorada) é testado em `taxas_referencia::registro`.

#[cfg(test)]
mod tests {
    use crate::portfolio::teste::pool_migrado;

    const URL: &str = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.195/dados?formato=json";

    async fn inserir(
        pool: &sqlx::SqlitePool,
        serie: &str,
        data: &str,
        valor_json: &str,
        url: &str,
    ) -> Result<(), sqlx::Error> {
        // O valor entra como JSON para o teste mandar inteiro, real ou texto.
        sqlx::query(
            "INSERT INTO taxas_referencia (serie, codigo_sgs, data_referencia, valor_micro_pct, fonte_url, obtido_em)              VALUES (?, 195, ?, json_extract(?, '$'), ?, '2026-09-27T12:00:00.000Z')",
        )
        .bind(serie)
        .bind(data)
        .bind(valor_json)
        .bind(url)
        .execute(pool)
        .await
        .map(|_| ())
    }

    #[tokio::test]
    async fn taxas_sao_append_only() {
        let pool = pool_migrado().await;
        inserir(&pool, "poupanca", "2026-09-24", "665400", URL).await.unwrap();
        let atualizar = sqlx::query("UPDATE taxas_referencia SET valor_micro_pct = 1").execute(&pool).await;
        let apagar = sqlx::query("DELETE FROM taxas_referencia").execute(&pool).await;
        for erro in [atualizar.expect_err("UPDATE"), apagar.expect_err("DELETE")] {
            assert!(erro.to_string().contains("append-only"), "{erro}");
        }
    }

    #[tokio::test]
    async fn valor_so_inteiro_e_data_serie_e_url_validas() {
        let pool = pool_migrado().await;
        for (serie, data, valor, url) in [
            ("poupanca", "2026-09-24", "0.6654", URL),
            ("poupanca", "2026-09-24", "\"0,6654\"", URL),
            ("poupanca", "2026-09-24", "-1", URL),
            ("poupanca", "2026-02-31", "665400", URL),
            ("ipca", "2026-09-24", "665400", URL),
            ("poupanca", "2026-09-24", "665400", "https://exemplo.com/sgs"),
        ] {
            assert!(inserir(&pool, serie, data, valor, url).await.is_err(), "{serie} {data} {valor} {url}");
        }
    }

    #[tokio::test]
    async fn mesma_serie_e_data_nao_duplica() {
        let pool = pool_migrado().await;
        inserir(&pool, "poupanca", "2026-09-24", "665400", URL).await.unwrap();
        assert!(inserir(&pool, "poupanca", "2026-09-24", "665400", URL).await.is_err());
        let (linhas, texto): (i64, String) =
            sqlx::query_as("SELECT COUNT(*), MAX(valor_pct_texto) FROM vw_taxas_referencia")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!((linhas, texto.as_str()), (1, "0.665400"));
    }
}
