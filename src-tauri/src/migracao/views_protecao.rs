//! Testes da camada de dados da Proteção (`migrations/0030_protecao.sql`): dimensão das 8 camadas,
//! estado atual em uma linha e histórico append-only. Nenhum caminho ao vivo lê daqui ainda — ver
//!.

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::SqlitePool;

    // Macros só aceitam literal: `concat!` mantém o SQL fixo em compilação,
    // como exige `seguranca::guardioes::toda_query_sqlx_usa_sql_literal_com_bind`.
    macro_rules! recusa {
        ($pool:expr, $sql:literal, $motivo:expr) => {{
            let erro = sqlx::query(concat!($sql)).execute($pool).await.expect_err($sql);
            assert!(erro.to_string().contains($motivo), "{}: {erro}", $sql);
        }};
    }

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        subir(&pool).await;
        pool
    }

    async fn subir(pool: &SqlitePool) {
        sqlx::migrate!("./migrations").run(pool).await.expect("migrations devem rodar sem erro");
    }

    /// Volta o banco ao estado de antes da 0030 (as anteriores ficam registradas e intactas).
    async fn voltar_para_antes_da_protecao(pool: &SqlitePool) {
        crate::db::reverter_migracao_0030(pool).await;
    }

    /// Linhas de cada tabela fora do módulo (e do controle do sqlx), para provar que a 0030 não mexe no resto.
    async fn contagens_do_resto(pool: &SqlitePool) -> Vec<(String, i64)> {
        let tabelas: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' \
             AND name NOT IN ('_sqlx_migrations', 'sqlite_sequence') AND name NOT LIKE 'protecao\\_%' ESCAPE '\\' \
             ORDER BY name",
        )
        .fetch_all(pool)
        .await
        .unwrap();
        let mut contagens = Vec::new();
        for tabela in tabelas {
            let consulta = ["SELECT count(*) FROM \"", &tabela, "\""].concat();
            let linhas: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(consulta)).fetch_one(pool).await.unwrap();
            contagens.push((tabela, linhas));
        }
        contagens
    }

    /// Dados sintéticos em tabelas que existiam antes da 0030 (nada real).
    async fn semear_dados_sinteticos(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 100000), ('Lazer', 20000)",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, moeda) \
             VALUES ('a1', 'acao', 'TESTE3', 10000000, 'BRL')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('chave_de_teste', 'valor_de_teste')")
            .execute(pool)
            .await
            .unwrap();
    }

    async fn flag_de_inatividade(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT inatividade_bloqueio_ativo FROM protecao_config WHERE id = 1")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn sobe_sobre_banco_anonimizado() {
        let pool = pool_migrado().await;
        voltar_para_antes_da_protecao(&pool).await;
        semear_dados_sinteticos(&pool).await;
        let antes = contagens_do_resto(&pool).await;
        assert!(antes.iter().any(|(t, n)| t == "orcamento_metas" && *n == 2), "a semente tem de estar no banco");

        subir(&pool).await;

        assert_eq!(contagens_do_resto(&pool).await, antes, "a 0030 não pode mexer nas tabelas que já existiam");
        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool).await.unwrap();
        assert_eq!(integridade, "ok");
        let orfaos = sqlx::query("PRAGMA foreign_key_check").fetch_all(&pool).await.unwrap();
        assert!(orfaos.is_empty(), "foreign_key_check devolveu {} linha(s)", orfaos.len());
        let versao: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(versao, crate::db::versao_maxima_migrator(), "o banco termina na última migração do código");
    }

    #[tokio::test]
    async fn semeia_as_8_camadas_e_o_estado_inicial_datado() {
        let pool = pool_migrado().await;

        let camadas: Vec<(String, i64)> =
            sqlx::query_as("SELECT id, ordem FROM protecao_camadas ORDER BY ordem").fetch_all(&pool).await.unwrap();
        let ids: Vec<&str> = camadas.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "discoProtegido",
                "pastasSeguras",
                "bancoCifrado",
                "modoPrivacidade",
                "capturaBloqueada",
                "bloqueioInatividade",
                "backupCifrado",
                "resumoIA"
            ]
        );
        assert_eq!(camadas.iter().map(|(_, ordem)| *ordem).collect::<Vec<_>>(), (1..=8).collect::<Vec<_>>());

        let linhas: i64 = sqlx::query_scalar("SELECT count(*) FROM protecao_config").fetch_one(&pool).await.unwrap();
        assert_eq!(linhas, 1);

        // Só as 6 camadas com interruptor no banco ganham linha; a 3 e a 7 vêm do arquivo e do log (R2, R3).
        let inicial: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT camada, acao, detalhes FROM protecao_log WHERE acao = 'estado_inicial' ORDER BY camada",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let esperado: Vec<(&str, &str)> = vec![
            ("bloqueioInatividade", "desligada"),
            ("capturaBloqueada", "desligada"),
            ("discoProtegido", "desligada"),
            ("modoPrivacidade", "desligada"),
            ("pastasSeguras", "ligada"),
            ("resumoIA", "desligada"),
        ];
        let obtido: Vec<(&str, &str)> = inicial.iter().map(|(c, _, d)| (c.as_str(), d.as_str())).collect();
        assert_eq!(obtido, esperado);
        let carimbo_utc: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM protecao_log WHERE registrado_em GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*Z'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(carimbo_utc, 6, "o carimbo é UTC no formato dos outros logs (R4)");
    }

    #[tokio::test]
    async fn semente_preserva_a_trava_por_inatividade() {
        // Sem PIN: o app nunca travou, a semente nasce desligada.
        let pool = pool_migrado().await;
        assert_eq!(flag_de_inatividade(&pool).await, 0);

        // Com PIN ativo: o app já trava hoje, a migração copia o estado (R8).
        voltar_para_antes_da_protecao(&pool).await;
        sqlx::query("INSERT INTO seguranca (id, ativo, salt_hex, hash_hex) VALUES (1, 1, 'aa', 'bb')")
            .execute(&pool)
            .await
            .unwrap();
        subir(&pool).await;
        assert_eq!(flag_de_inatividade(&pool).await, 1);
        let inicial: String = sqlx::query_scalar(
            "SELECT detalhes FROM protecao_log WHERE camada = 'bloqueioInatividade' AND acao = 'estado_inicial'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(inicial, "ligada");

        // PIN existente mas desligado: continua sem trava.
        voltar_para_antes_da_protecao(&pool).await;
        sqlx::query("UPDATE seguranca SET ativo = 0 WHERE id = 1").execute(&pool).await.unwrap();
        subir(&pool).await;
        assert_eq!(flag_de_inatividade(&pool).await, 0);
    }

    /// T-S2: banco que nunca configurou o Bloqueio (tabela `seguranca` vazia): a semente é 0, sem NULL nem erro.
    #[tokio::test]
    async fn semente_sem_nenhuma_linha_em_seguranca_nao_falha() {
        let pool = pool_migrado().await;
        voltar_para_antes_da_protecao(&pool).await;
        sqlx::query("DELETE FROM seguranca").execute(&pool).await.unwrap();

        subir(&pool).await;

        let semente: Option<i64> =
            sqlx::query_scalar("SELECT inatividade_bloqueio_ativo FROM protecao_config WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(semente, Some(0));
    }

    /// T-S3: a migração só lê `seguranca`; salt, hash, iterações e minutos saem iguais.
    #[tokio::test]
    async fn migracao_roda_sobre_banco_com_seguranca_ativa_sem_alterar_hash() {
        let pool = pool_migrado().await;
        voltar_para_antes_da_protecao(&pool).await;
        sqlx::query("DELETE FROM seguranca").execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO seguranca (id, ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava) \
             VALUES (1, 1, 'aabbcc', 'ddeeff', 4321, 7)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let linha = |pool: SqlitePool| async move {
            sqlx::query_as::<_, (i64, String, String, i64, i64)>(
                "SELECT ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava FROM seguranca WHERE id = 1",
            )
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let antes = linha(pool.clone()).await;

        subir(&pool).await;

        assert_eq!(linha(pool.clone()).await, antes);
        assert_eq!(flag_de_inatividade(&pool).await, 1);
    }

    #[tokio::test]
    async fn checks_recusam_estado_impossivel() {
        let pool = pool_migrado().await;
        // Sempre abrir oculto exige o modo privacidade ligado.
        recusa!(&pool, "UPDATE protecao_config SET modo_privacidade_sempre_oculto = 1", "CHECK");
        // Resumo ativo precisa de caminho; caminho de 3 a 260 caracteres.
        recusa!(&pool, "UPDATE protecao_config SET resumo_ia_ativo = 1", "CHECK");
        recusa!(&pool, "UPDATE protecao_config SET resumo_ia_caminho = 'ab'", "CHECK");
        // Flag só aceita 0 ou 1.
        recusa!(&pool, "UPDATE protecao_config SET captura_bloqueada_ativo = 2", "CHECK");
        recusa!(&pool, "UPDATE protecao_config SET disco_protegido_declarado = -1", "CHECK");
        // A configuração é uma linha só.
        recusa!(&pool, "INSERT INTO protecao_config (id) VALUES (2)", "CHECK");
        // A dimensão aceita só os 8 códigos.
        recusa!(&pool, "INSERT INTO protecao_camadas (id, ordem, nome) VALUES ('outra', 9, 'Outra')", "CHECK");
        recusa!(
            &pool,
            "INSERT INTO protecao_camadas (id, ordem, nome) VALUES ('pastasSeguras', 2, 'Repetida')",
            "UNIQUE"
        );
        // O log só referencia camada que existe e ação conhecida.
        recusa!(&pool, "INSERT INTO protecao_log (camada, acao) VALUES ('inexistente', 'ligar')", "FOREIGN KEY");
        recusa!(&pool, "INSERT INTO protecao_log (camada, acao) VALUES ('pastasSeguras', 'apagar')", "CHECK");

        // Estados válidos continuam passando.
        sqlx::query("UPDATE protecao_config SET modo_privacidade_ligado = 1, modo_privacidade_sempre_oculto = 1")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE protecao_config SET resumo_ia_caminho = 'D:\\Resumo\\resumo.json', resumo_ia_ativo = 1",
        )
        .execute(&pool)
        .await
        .unwrap();
    }

    async fn linhas_no_log(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM protecao_log").fetch_one(pool).await.unwrap()
    }

    async fn ultima_linha_do_log(pool: &SqlitePool) -> (String, String, Option<String>) {
        sqlx::query_as("SELECT camada, acao, detalhes FROM protecao_log ORDER BY id DESC LIMIT 1")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// Roda um `UPDATE` e exige exatamente uma linha nova no log, com camada, ação e código esperados.
    macro_rules! gera_uma_linha {
        ($pool:expr, $sql:literal, $camada:expr, $acao:expr, $detalhes:expr) => {{
            let antes = linhas_no_log($pool).await;
            sqlx::query(concat!($sql)).execute($pool).await.unwrap_or_else(|e| panic!("{}: {e}", $sql));
            assert_eq!(linhas_no_log($pool).await, antes + 1, "{}: devia gerar uma linha no log", $sql);
            let (camada, acao, detalhes) = ultima_linha_do_log($pool).await;
            assert_eq!(
                (camada.as_str(), acao.as_str(), detalhes.as_deref()),
                ($camada, $acao, Some($detalhes)),
                "{}",
                $sql
            );
        }};
    }

    macro_rules! nao_gera_linha {
        ($pool:expr, $sql:literal) => {{
            let antes = linhas_no_log($pool).await;
            sqlx::query(concat!($sql)).execute($pool).await.unwrap_or_else(|e| panic!("{}: {e}", $sql));
            assert_eq!(linhas_no_log($pool).await, antes, "{}: não devia gerar linha no log", $sql);
        }};
    }

    #[tokio::test]
    async fn log_e_append_only() {
        let pool = pool_migrado().await;
        recusa!(&pool, "UPDATE protecao_log SET detalhes = 'ligada'", "append-only");
        recusa!(&pool, "DELETE FROM protecao_log", "append-only");
        recusa!(&pool, "DELETE FROM protecao_config", "nunca é apagada");
        assert_eq!(linhas_no_log(&pool).await, 6, "as tentativas recusadas não deixam rastro");
    }

    #[tokio::test]
    async fn detalhes_recusa_digito_espaco_barra_e_maiuscula() {
        let pool = pool_migrado().await;
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'pasta1')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'pasta ok')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'D:/pasta')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'Pasta_ok')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'R$ 10,50')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'sincronização')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', '')",
            "CHECK"
        );
        recusa!(
            &pool,
            "INSERT INTO protecao_log (camada, acao, detalhes) \
             VALUES ('pastasSeguras', 'verificar', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')",
            "CHECK"
        );

        // Código do catálogo, código mínimo e ausência de detalhe passam.
        sqlx::query(
            "INSERT INTO protecao_log (camada, acao, detalhes) \
             VALUES ('pastasSeguras', 'verificar', 'pasta_sincronizada_onedrive')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras', 'verificar', 'x')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO protecao_log (camada, acao) VALUES ('pastasSeguras', 'verificar')")
            .execute(&pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn interruptor_gera_uma_linha_no_log() {
        let pool = pool_migrado().await;
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET disco_protegido_declarado = 1",
            "discoProtegido",
            "ligar",
            "ligada"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET pastas_seguras_ativo = 0",
            "pastasSeguras",
            "desligar",
            "desligada"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET modo_privacidade_ligado = 1",
            "modoPrivacidade",
            "ligar",
            "ligada"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET modo_privacidade_sempre_oculto = 1",
            "modoPrivacidade",
            "configurar",
            "sempre_oculto_ligado"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET captura_bloqueada_ativo = 1",
            "capturaBloqueada",
            "ligar",
            "ligada"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET inatividade_bloqueio_ativo = 1",
            "bloqueioInatividade",
            "ligar",
            "ligada"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET inatividade_travar_bandeja = 1",
            "bloqueioInatividade",
            "configurar",
            "travar_bandeja_ligado"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET resumo_ia_caminho = 'D:\\Resumo\\resumo.json'",
            "resumoIA",
            "configurar",
            "caminho_alterado"
        );
        gera_uma_linha!(&pool, "UPDATE protecao_config SET resumo_ia_ativo = 1", "resumoIA", "ligar", "ligada");

        // E o caminho de volta: cada desligamento também deixa uma linha.
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET modo_privacidade_sempre_oculto = 0",
            "modoPrivacidade",
            "configurar",
            "sempre_oculto_desligado"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET inatividade_travar_bandeja = 0",
            "bloqueioInatividade",
            "configurar",
            "travar_bandeja_desligado"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET resumo_ia_ativo = 0",
            "resumoIA",
            "desligar",
            "desligada"
        );
        gera_uma_linha!(
            &pool,
            "UPDATE protecao_config SET captura_bloqueada_ativo = 0",
            "capturaBloqueada",
            "desligar",
            "desligada"
        );
    }

    #[tokio::test]
    async fn so_atualizado_em_nao_gera_log() {
        let pool = pool_migrado().await;
        nao_gera_linha!(&pool, "UPDATE protecao_config SET atualizado_em = '2026-10-15T12:00:00.000Z'");
        // Repetir o valor que já está lá não é mudança (lição C1 da Carteira).
        nao_gera_linha!(&pool, "UPDATE protecao_config SET captura_bloqueada_ativo = 0, pastas_seguras_ativo = 1");
        nao_gera_linha!(&pool, "UPDATE protecao_config SET resumo_ia_caminho = NULL");
    }

    #[tokio::test]
    async fn desfazer_deixa_duas_linhas() {
        let pool = pool_migrado().await;
        let antes = linhas_no_log(&pool).await;

        sqlx::query("UPDATE protecao_config SET captura_bloqueada_ativo = 1").execute(&pool).await.unwrap();
        sqlx::query("UPDATE protecao_config SET captura_bloqueada_ativo = 0").execute(&pool).await.unwrap();

        let novas: Vec<(String, String)> = sqlx::query_as(
            "SELECT acao, detalhes FROM protecao_log \
             WHERE camada = 'capturaBloqueada' AND acao <> 'estado_inicial' ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(linhas_no_log(&pool).await, antes + 2);
        assert_eq!(
            novas,
            [("ligar".to_string(), "ligada".to_string()), ("desligar".to_string(), "desligada".to_string())]
        );
    }

    async fn registrar(pool: &SqlitePool, camada: &str, acao: &str, detalhes: Option<&str>, quando: &str) {
        sqlx::query("INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) VALUES (?, ?, ?, ?)")
            .bind(camada)
            .bind(acao)
            .bind(detalhes)
            .bind(quando)
            .execute(pool)
            .await
            .expect("linha de teste deve entrar no log");
    }

    #[tokio::test]
    async fn sqlite_aceita_janelas() {
        let pool = pool_migrado().await;
        let versao: String = sqlx::query_scalar("SELECT sqlite_version()").fetch_one(&pool).await.unwrap();
        let partes: Vec<u32> = versao.split('.').map(|p| p.parse().unwrap()).collect();
        assert!((partes[0], partes[1]) >= (3, 25), "LEAD() exige SQLite 3.25 ou mais; este é o {versao}");
    }

    #[tokio::test]
    async fn dim_bate_com_os_8_codigos() {
        let pool = pool_migrado().await;
        let dim: Vec<(String, i64, String)> =
            sqlx::query_as("SELECT camada, ordem, nome FROM vw_dim_protecao_camada ORDER BY ordem")
                .fetch_all(&pool)
                .await
                .unwrap();
        let codigos: Vec<&str> = dim.iter().map(|(c, _, _)| c.as_str()).collect();
        assert_eq!(
            codigos,
            [
                "discoProtegido",
                "pastasSeguras",
                "bancoCifrado",
                "modoPrivacidade",
                "capturaBloqueada",
                "bloqueioInatividade",
                "backupCifrado",
                "resumoIA"
            ]
        );
        assert!(dim.iter().all(|(_, _, nome)| !nome.is_empty()));
    }

    #[tokio::test]
    async fn atual_deriva_datas_do_log_e_esconde_o_caminho() {
        let pool = pool_migrado().await;
        registrar(&pool, "pastasSeguras", "verificar", Some("pasta_ok"), "2026-10-01T10:00:00.000Z").await;
        registrar(&pool, "pastasSeguras", "verificar", Some("pasta_sincronizada_onedrive"), "2026-10-10T10:00:00.000Z")
            .await;
        registrar(&pool, "backupCifrado", "testar", Some("teste_restauracao_ok"), "2026-10-05T09:00:00.000Z").await;
        registrar(&pool, "backupCifrado", "testar", Some("teste_restauracao_falhou"), "2026-10-12T09:00:00.000Z").await;
        registrar(&pool, "resumoIA", "configurar", Some("resumo_gravado"), "2026-10-08T08:00:00.000Z").await;

        let datas = |pool: SqlitePool| async move {
            sqlx::query_as::<_, (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)>(
                "SELECT disco_declarado_em, pastas_verificadas_em, pastas_ultimo_resultado, \
                 backup_cifrado_testado_em, resumo_gravado_em FROM vw_protecao_atual",
            )
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let (disco, pastas, resultado, backup, resumo) = datas(pool.clone()).await;
        assert_eq!(disco, None, "disco não declarado: sem data");
        assert_eq!(pastas.as_deref(), Some("2026-10-10T10:00:00.000Z"));
        assert_eq!(resultado.as_deref(), Some("pasta_sincronizada_onedrive"), "vale a última verificação");
        assert_eq!(backup.as_deref(), Some("2026-10-05T09:00:00.000Z"), "só teste que deu certo conta");
        assert_eq!(resumo.as_deref(), Some("2026-10-08T08:00:00.000Z"));

        // Declarar o disco dá a data do `ligar`; desfazer tira a data.
        sqlx::query("UPDATE protecao_config SET disco_protegido_declarado = 1").execute(&pool).await.unwrap();
        let ligou_em: String = sqlx::query_scalar(
            "SELECT registrado_em FROM protecao_log WHERE camada = 'discoProtegido' AND acao = 'ligar'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(datas(pool.clone()).await.0, Some(ligou_em));
        sqlx::query("UPDATE protecao_config SET disco_protegido_declarado = 0").execute(&pool).await.unwrap();
        assert_eq!(datas(pool.clone()).await.0, None);

        // O caminho do resumo não aparece em coluna nenhuma da view.
        sqlx::query("UPDATE protecao_config SET resumo_ia_caminho = 'D:\\Segredo\\resumo.json'")
            .execute(&pool)
            .await
            .unwrap();
        let colunas: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('vw_protecao_atual')")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert!(colunas.iter().all(|c| !c.contains("caminho")), "colunas: {colunas:?}");
        let linha = sqlx::query("SELECT * FROM vw_protecao_atual").fetch_one(&pool).await.unwrap();
        assert_eq!(sqlx::Row::len(&linha), colunas.len());
        let texto: Vec<Option<String>> =
            (0..colunas.len()).map(|i| sqlx::Row::try_get::<Option<String>, _>(&linha, i).ok().flatten()).collect();
        assert!(texto.iter().flatten().all(|v| !v.contains("Segredo")), "caminho vazou: {texto:?}");
    }

    #[tokio::test]
    async fn versoes_fecham_o_periodo_com_lead() {
        let pool = pool_migrado().await;
        registrar(&pool, "bancoCifrado", "ligar", Some("banco_cifrado_ligado"), "2026-01-10T10:00:00.000Z").await;
        registrar(&pool, "bancoCifrado", "configurar", Some("caminho_alterado"), "2026-02-01T10:00:00.000Z").await;
        registrar(&pool, "bancoCifrado", "desligar", Some("banco_cifrado_desligado"), "2026-03-01T10:00:00.000Z").await;
        registrar(&pool, "bancoCifrado", "ligar", Some("banco_cifrado_ligado"), "2026-05-20T10:00:00.000Z").await;

        let periodos: Vec<(i64, String, Option<String>)> = sqlx::query_as(
            "SELECT ligada, vigente_de, vigente_ate FROM vw_protecao_camadas_versoes \
             WHERE camada = 'bancoCifrado' ORDER BY vigente_de",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            periodos,
            [
                (1, "2026-01-10T10:00:00.000Z".to_string(), Some("2026-03-01T10:00:00.000Z".to_string())),
                (0, "2026-03-01T10:00:00.000Z".to_string(), Some("2026-05-20T10:00:00.000Z".to_string())),
                (1, "2026-05-20T10:00:00.000Z".to_string(), None),
            ],
            "configurar não abre nem fecha período; o último fica vigente (NULL)"
        );

        // Camada que só tem o estado inicial: um período vigente.
        let pastas: Vec<(i64, Option<String>)> = sqlx::query_as(
            "SELECT ligada, vigente_ate FROM vw_protecao_camadas_versoes WHERE camada = 'pastasSeguras'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(pastas, [(1, None)]);
    }

    /// T-V3 (caracterização, decisão de produto em 15/10): a competência é o mês em UTC, como nas outras `vw_*_mensal`.
    /// Um evento às 23h30 de 31/10 em São Paulo (`02:30Z` de 01/11) conta em novembro; a Proteção não abre frente de fuso.
    #[tokio::test]
    async fn evento_as_23h30_de_sao_paulo_no_ultimo_dia_cai_no_mes_seguinte_como_nas_outras_views() {
        let pool = pool_migrado().await;
        registrar(&pool, "pastasSeguras", "verificar", Some("pasta_ok"), "2026-11-01T02:30:00.000Z").await;

        let competencia: String = sqlx::query_scalar(
            "SELECT competencia FROM vw_protecao_eventos_mensal WHERE camada = 'pastasSeguras' AND acao = 'verificar' \
             AND competencia >= '2026-10-01' ORDER BY competencia LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(competencia, "2026-11-01");
    }

    #[tokio::test]
    async fn eventos_mensal_conta_por_competencia() {
        let pool = pool_migrado().await;
        registrar(&pool, "pastasSeguras", "verificar", Some("pasta_ok"), "2026-01-05T10:00:00.000Z").await;
        registrar(&pool, "pastasSeguras", "verificar", Some("pasta_ok"), "2026-01-28T23:59:59.999Z").await;
        registrar(&pool, "pastasSeguras", "verificar", Some("pasta_ok"), "2026-02-01T00:00:00.000Z").await;
        registrar(&pool, "backupCifrado", "testar", Some("teste_restauracao_ok"), "2026-02-14T10:00:00.000Z").await;

        let meses: Vec<(String, i64, i64, String, String, i64)> = sqlx::query_as(
            "SELECT competencia, ano, mes, camada, acao, eventos FROM vw_protecao_eventos_mensal \
             WHERE competencia < '2026-03-01' ORDER BY competencia, camada, acao",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let linha = |c: &str, ano, mes, camada: &str, acao: &str, n| {
            (c.to_string(), ano, mes, camada.to_string(), acao.to_string(), n)
        };
        assert_eq!(
            meses,
            [
                linha("2026-01-01", 2026, 1, "pastasSeguras", "verificar", 2),
                linha("2026-02-01", 2026, 2, "backupCifrado", "testar", 1),
                linha("2026-02-01", 2026, 2, "pastasSeguras", "verificar", 1),
            ]
        );
    }

    #[tokio::test]
    async fn consultas_das_views_usam_o_indice() {
        let pool = pool_migrado().await;
        let linhas = sqlx::query("EXPLAIN QUERY PLAN SELECT * FROM vw_protecao_atual")
            .fetch_all(&pool)
            .await
            .expect("explain deve rodar");
        let detalhes: Vec<String> =
            linhas.iter().map(|l| sqlx::Row::try_get::<String, _>(l, "detail").unwrap()).collect();
        let usam_indice = detalhes.iter().filter(|d| d.contains("idx_protecao_log_camada_acao_registrado")).count();
        assert!(usam_indice >= 5, "as 5 datas derivadas do log devem buscar pelo índice: {detalhes:#?}");
        assert!(
            detalhes.iter().all(|d| !d.contains("SCAN protecao_log")),
            "nenhuma data derivada pode varrer o log inteiro: {detalhes:#?}"
        );
    }

    /// Impressão digital do esquema: tipo, nome e SQL de cada objeto, mais as migrações registradas.
    async fn impressao_do_esquema(pool: &SqlitePool) -> Vec<(String, String, Option<String>)> {
        let mut linhas: Vec<(String, String, Option<String>)> =
            sqlx::query_as("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")
                .fetch_all(pool)
                .await
                .unwrap();
        let migracoes: Vec<i64> =
            sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version").fetch_all(pool).await.unwrap();
        linhas.push(("migracoes".into(), format!("{migracoes:?}"), None));
        linhas
    }

    #[tokio::test]
    async fn sobe_e_desce_sem_mexer_no_resto() {
        let pool = pool_migrado().await;
        voltar_para_antes_da_protecao(&pool).await;
        semear_dados_sinteticos(&pool).await;
        let esquema_antes = impressao_do_esquema(&pool).await;
        let contagens_antes = contagens_do_resto(&pool).await;
        assert!(
            esquema_antes.iter().all(|(_, nome, _)| !nome.contains("protecao")),
            "antes da 0030 não pode haver objeto da Proteção"
        );

        subir(&pool).await;
        assert!(impressao_do_esquema(&pool).await.iter().any(|(_, nome, _)| nome == "protecao_log"));
        voltar_para_antes_da_protecao(&pool).await;

        assert_eq!(impressao_do_esquema(&pool).await, esquema_antes, "subir e descer deixa o esquema idêntico");
        assert_eq!(contagens_do_resto(&pool).await, contagens_antes, "subir e descer não mexe nos dados");
    }

    #[tokio::test]
    async fn migrador_real_gera_backup_pre_migracao_antes_da_protecao() {
        use crate::db::{migrar_com_backup_em, opcoes_conexao, versao_maxima_aplicada};

        let tmp = tempfile::tempdir().unwrap();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&tmp.path().join("planejador.db")))
            .await
            .expect("pool deve abrir");
        subir(&pool).await;
        // O código termina na 0046: para simular o banco de antes da Proteção, sai da 0046 até a 0031.
        let ultima = crate::db::versao_maxima_migrator();
        crate::db::reverter_migracao_0046(&pool).await;
        crate::db::reverter_migracao_0045(&pool).await;
        crate::db::reverter_migracao_0044(&pool).await;
        crate::db::reverter_migracao_0043(&pool).await;
        crate::db::reverter_migracao_0042(&pool).await;
        crate::db::reverter_migracao_0041(&pool).await;
        crate::db::reverter_migracao_0040(&pool).await;
        crate::db::reverter_migracao_0039(&pool).await;
        crate::db::reverter_migracao_0038(&pool).await;
        crate::db::reverter_migracao_0037(&pool).await;
        crate::db::reverter_migracao_0036(&pool).await;
        crate::db::reverter_migracao_0035(&pool).await;
        crate::db::reverter_migracao_0034(&pool).await;
        crate::db::reverter_migracao_0033(&pool).await;
        crate::db::reverter_migracao_0032(&pool).await;
        crate::db::reverter_migracao_0031(&pool).await;
        voltar_para_antes_da_protecao(&pool).await;
        semear_dados_sinteticos(&pool).await;
        assert_eq!(
            versao_maxima_aplicada(&pool).await.unwrap(),
            Some(29),
            "o banco simula a versão anterior à Proteção"
        );

        let pasta = tmp.path().join("backups").join("pre-migracao");
        let agora = chrono::Local::now();
        migrar_com_backup_em(&pool, &pasta, true, agora).await.expect("migração com backup deve suceder");

        let snapshot = pasta.join(crate::backup::nome_backup_pre_migracao(29, ultima, agora));
        assert!(snapshot.exists(), "o snapshot 29→{ultima} tem de existir antes de a 0030 rodar");
        let pool_snap = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opcoes_conexao(&snapshot))
            .await
            .expect("pool do snapshot deve abrir");
        assert_eq!(versao_maxima_aplicada(&pool_snap).await.unwrap(), Some(29), "o snapshot guarda o estado de antes");
        let tabelas_da_protecao: i64 =
            sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name GLOB 'protecao_*'")
                .fetch_one(&pool_snap)
                .await
                .unwrap();
        assert_eq!(tabelas_da_protecao, 0, "o snapshot não tem nada da Proteção");
        let metas: i64 =
            sqlx::query_scalar("SELECT count(*) FROM orcamento_metas").fetch_one(&pool_snap).await.unwrap();
        assert_eq!(metas, 2, "o snapshot leva os dados que já existiam");
        assert_eq!(
            versao_maxima_aplicada(&pool).await.unwrap(),
            Some(ultima),
            "o banco real termina na última migração"
        );
        assert_eq!(flag_de_inatividade(&pool).await, 0, "banco sem PIN semeia a trava por inatividade desligada");
    }

    #[tokio::test]
    async fn migracao_0039_preserva_o_log_antigo_e_liga_o_gatilho_novo() {
        let pool = pool_migrado().await;
        crate::db::reverter_migracao_0046(&pool).await;
        crate::db::reverter_migracao_0045(&pool).await;
        crate::db::reverter_migracao_0044(&pool).await;
        crate::db::reverter_migracao_0043(&pool).await;
        crate::db::reverter_migracao_0042(&pool).await;
        crate::db::reverter_migracao_0041(&pool).await;
        crate::db::reverter_migracao_0040(&pool).await;
        crate::db::reverter_migracao_0039(&pool).await;

        sqlx::query(
            "INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada) \
             VALUES ('snapshot_inicial', 0, 1000, 5, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada) \
             VALUES ('insert', 1, 1000, 5, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();

        subir(&pool).await;

        type LinhaAntigaLog = (String, Option<i64>, Option<i64>, Option<i64>, Option<i64>);
        let antigas: Vec<LinhaAntigaLog> = sqlx::query_as(
            "SELECT operacao, limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada \
             FROM seguranca_log ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            antigas,
            [("snapshot_inicial".to_string(), None, None, None, None), ("insert".to_string(), None, None, None, None),],
            "as 2 linhas antigas continuam com as 4 colunas novas NULL"
        );

        sqlx::query(
            "INSERT INTO seguranca (id, ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava) \
             VALUES (1, 1, 'a', 'b', 1000, 5)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let antes_upd: i64 = sqlx::query_scalar("SELECT count(*) FROM seguranca_log").fetch_one(&pool).await.unwrap();

        sqlx::query("UPDATE seguranca SET limite_ativo = 0 WHERE id = 1").execute(&pool).await.unwrap();

        let depois_upd: i64 = sqlx::query_scalar("SELECT count(*) FROM seguranca_log").fetch_one(&pool).await.unwrap();
        assert_eq!(depois_upd, antes_upd + 1, "o log ganha 1 linha com o UPDATE");

        let ultima: (String, Option<i64>) =
            sqlx::query_as("SELECT operacao, limite_ativo FROM seguranca_log ORDER BY id DESC LIMIT 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(ultima, ("update".to_string(), Some(0)));

        assert_eq!(
            crate::db::versao_maxima_aplicada(&pool).await.unwrap(),
            Some(crate::db::versao_maxima_migrator()),
            "versao_maxima_aplicada volta a ser a versão máxima do migrator"
        );
    }
}
