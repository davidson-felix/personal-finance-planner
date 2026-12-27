//! Testes das tabelas, restrições e gatilhos do Painel de Metas
//! (`migrations/0028_painel_metas.sql`): `typeof` em dinheiro e percentuais,
//! datas válidas, integridade de posições (destinos e CDB), ciclo único de
//! viagem, imutabilidade de logs e proveniência da viagem.

#[cfg(test)]
mod tests {
    use crate::portfolio::ativos::{criar_logic, remover_logic, NovoPortfolioAtivo};
    use crate::portfolio::teste::pool_migrado;
    use crate::portfolio::vendas::{vender_logic, VendaAtivo};
    use sqlx::SqlitePool;

    async fn inserir_cdb_livro(pool: &SqlitePool, chave: &str, hash: &str) {
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES ('2026-10-01', 'credito', 'compra', 'CDB BANCO TESTE', ?, 'renda_fixa', \
             1000000, 100000, 'manual', ?)",
        )
        .bind(chave)
        .bind(hash)
        .execute(pool)
        .await
        .expect("inserir CDB no livro");
    }

    #[tokio::test]
    async fn typeof_e_faixas_painel_alvos() {
        let pool = pool_migrado().await;
        let invalidos = ["1.5", "\"abc\"", "-1"];

        // casa_alvo_centavos
        for invalido in invalidos {
            let res = sqlx::query("UPDATE painel_alvos SET casa_alvo_centavos = json_extract(?, '$') WHERE id = 1")
                .bind(invalido)
                .execute(&pool)
                .await;
            assert!(res.is_err(), "casa_alvo_centavos deveria recusar {invalido}");
        }
        let valido = sqlx::query("UPDATE painel_alvos SET casa_alvo_centavos = json_extract(?, '$') WHERE id = 1")
            .bind("25000000")
            .execute(&pool)
            .await;
        assert!(valido.is_ok(), "casa_alvo_centavos deveria aceitar valor válido");

        // milhao_meta_centavos
        for invalido in invalidos {
            let res = sqlx::query("UPDATE painel_alvos SET milhao_meta_centavos = json_extract(?, '$') WHERE id = 1")
                .bind(invalido)
                .execute(&pool)
                .await;
            assert!(res.is_err(), "milhao_meta_centavos deveria recusar {invalido}");
        }
        let valido = sqlx::query("UPDATE painel_alvos SET milhao_meta_centavos = json_extract(?, '$') WHERE id = 1")
            .bind("100000000")
            .execute(&pool)
            .await;
        assert!(valido.is_ok(), "milhao_meta_centavos deveria aceitar valor válido");

        // aporte_mensal_centavos
        for invalido in invalidos {
            let res = sqlx::query("UPDATE painel_alvos SET aporte_mensal_centavos = json_extract(?, '$') WHERE id = 1")
                .bind(invalido)
                .execute(&pool)
                .await;
            assert!(res.is_err(), "aporte_mensal_centavos deveria recusar {invalido}");
        }
        let valido = sqlx::query("UPDATE painel_alvos SET aporte_mensal_centavos = json_extract(?, '$') WHERE id = 1")
            .bind("500000")
            .execute(&pool)
            .await;
        assert!(valido.is_ok(), "aporte_mensal_centavos deveria aceitar valor válido");

        // projecao_cdi_bp
        for invalido in invalidos {
            let res = sqlx::query("UPDATE painel_alvos SET projecao_cdi_bp = json_extract(?, '$') WHERE id = 1")
                .bind(invalido)
                .execute(&pool)
                .await;
            assert!(res.is_err(), "projecao_cdi_bp deveria recusar {invalido}");
        }
        let valido = sqlx::query("UPDATE painel_alvos SET projecao_cdi_bp = json_extract(?, '$') WHERE id = 1")
            .bind("10000")
            .execute(&pool)
            .await;
        assert!(valido.is_ok(), "projecao_cdi_bp deveria aceitar valor válido");
    }

    #[tokio::test]
    async fn typeof_e_faixas_painel_viagens() {
        let pool = pool_migrado().await;
        let invalidos = ["1.5", "\"abc\"", "-1"];

        // alvo_centavos
        for invalido in invalidos {
            let res = sqlx::query("UPDATE painel_viagens SET alvo_centavos = json_extract(?, '$') WHERE id = 1")
                .bind(invalido)
                .execute(&pool)
                .await;
            assert!(res.is_err(), "alvo_centavos deveria recusar {invalido}");
        }
        let valido = sqlx::query("UPDATE painel_viagens SET alvo_centavos = json_extract(?, '$') WHERE id = 1")
            .bind("5000000")
            .execute(&pool)
            .await;
        assert!(valido.is_ok(), "alvo_centavos deveria aceitar valor válido");

        // saldo_final_centavos (exige fechada_em NOT NULL conforme CHECK ((fechada_em IS NULL) = (saldo_final_centavos IS NULL)))
        for invalido in invalidos {
            let res = sqlx::query(
                "UPDATE painel_viagens SET aberta_em = '2026-01-01T00:00:00.000Z', fechada_em = '2026-01-02T00:00:00.000Z', saldo_final_centavos = json_extract(?, '$') WHERE id = 1",
            )
            .bind(invalido)
            .execute(&pool)
            .await;
            assert!(res.is_err(), "saldo_final_centavos deveria recusar {invalido}");
        }
        let valido = sqlx::query(
            "UPDATE painel_viagens SET aberta_em = '2026-01-01T00:00:00.000Z', fechada_em = '2026-01-02T00:00:00.000Z', saldo_final_centavos = json_extract(?, '$') WHERE id = 1",
        )
        .bind("1500000")
        .execute(&pool)
        .await;
        assert!(valido.is_ok(), "saldo_final_centavos deveria aceitar valor válido");
    }

    #[tokio::test]
    async fn typeof_e_faixas_painel_posicoes() {
        let pool = pool_migrado().await;
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_posicoes").await;
        let invalidos = ["1.5", "\"abc\"", "-1"];

        // percentual_cdi_bp
        for invalido in invalidos {
            let res = sqlx::query(
                "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
                 VALUES ('livro', 'CDB:TESTE0001', 'reserva', json_extract(?, '$'))",
            )
            .bind(invalido)
            .execute(&pool)
            .await;
            assert!(res.is_err(), "percentual_cdi_bp deveria recusar {invalido}");
        }
        let valido = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', 'reserva', json_extract(?, '$'))",
        )
        .bind("8500")
        .execute(&pool)
        .await;
        assert!(valido.is_ok(), "percentual_cdi_bp deveria aceitar valor válido");
    }

    #[tokio::test]
    async fn data_alvo_recusa_data_impossivel_e_aceita_passada() {
        let pool = pool_migrado().await;

        let data_invalida =
            sqlx::query("UPDATE painel_viagens SET data_alvo = '2026-02-30' WHERE id = 1").execute(&pool).await;
        assert!(data_invalida.is_err(), "2026-02-30 deve ser recusada pelo date(data_alvo) IS data_alvo");

        let data_passada =
            sqlx::query("UPDATE painel_viagens SET data_alvo = '2020-01-15' WHERE id = 1").execute(&pool).await;
        assert!(data_passada.is_ok(), "data passada válida deve ser aceita");

        let data_lida: String =
            sqlx::query_scalar("SELECT data_alvo FROM painel_viagens WHERE id = 1").fetch_one(&pool).await.unwrap();
        assert_eq!(data_lida, "2020-01-15");
    }

    #[tokio::test]
    async fn check_painel_posicoes_destino_e_percentual_cdi() {
        let pool = pool_migrado().await;
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_teste0001").await;

        // Caso 3: destino NULL + percentual_cdi_bp = 8500 com chave CDB:TESTE0001 é válido
        let caso3 = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', NULL, 8500)",
        )
        .execute(&pool)
        .await;
        assert!(caso3.is_ok(), "destino NULL com percentual_cdi_bp deve ser válido");

        // Os dois NULL é recusado
        let ambos_null = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', NULL, NULL)",
        )
        .execute(&pool)
        .await;
        assert!(ambos_null.is_err(), "destino e percentual_cdi_bp ambos NULL deve ser recusado");

        // Caso 4: percentual_cdi_bp com origem = 'ativo' é recusado
        sqlx::query(
            "INSERT INTO portfolio_ativos (id, tipo, ticker, quantidade_micros, preco_medio_centavos, moeda) \
             VALUES ('ativo-1', 'acao', 'PETR4', 1000000, 3000, 'BRL')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let ativo_com_cdi = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('ativo', 'ativo-1', 'milhao', 8500)",
        )
        .execute(&pool)
        .await;
        assert!(ativo_com_cdi.is_err(), "percentual_cdi_bp com origem = 'ativo' deve ser recusado");

        // percentual_cdi_bp com chave que não começa com CDB: é recusado
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES ('2026-10-01', 'credito', 'compra', 'LCI TESTE', 'LCI:TESTE0001', 'renda_fixa', \
             1000000, 100000, 'manual', 'hash_lci_0001')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let lci_com_cdi = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'LCI:TESTE0001', 'reserva', 8500)",
        )
        .execute(&pool)
        .await;
        assert!(lci_com_cdi.is_err(), "percentual_cdi_bp com chave que não começa com CDB: deve ser recusado");

        // LCI sem percentual_cdi_bp é aceita
        let lci_sem_cdi = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'LCI:TESTE0001', 'reserva', NULL)",
        )
        .execute(&pool)
        .await;
        assert!(lci_sem_cdi.is_ok(), "LCI sem percentual_cdi_bp deve ser aceita");
    }

    #[tokio::test]
    async fn indice_unico_de_ciclo_aberto_recusa_segundo_ciclo() {
        let pool = pool_migrado().await;

        // Migração já inseriu o ciclo 1 aberto. O segundo ciclo aberto deve falhar.
        let segundo = sqlx::query("INSERT INTO painel_viagens DEFAULT VALUES").execute(&pool).await;
        let erro = segundo.expect_err("um 2º ciclo aberto e vivo deve falhar");
        assert!(erro.to_string().contains("UNIQUE constraint failed"), "{erro}");
    }

    #[tokio::test]
    async fn viagens_recusa_fechada_anterior_a_aberta() {
        let pool = pool_migrado().await;

        let recusa = sqlx::query(
            "UPDATE painel_viagens \
             SET aberta_em = '2026-10-13T12:00:00.000Z', fechada_em = '2026-10-12T12:00:00.000Z', saldo_final_centavos = 100000 \
             WHERE id = 1",
        )
        .execute(&pool)
        .await;
        assert!(recusa.is_err(), "fechada_em < aberta_em deve ser recusado");

        let aceita = sqlx::query(
            "UPDATE painel_viagens \
             SET aberta_em = '2026-10-13T12:00:00.000Z', fechada_em = '2026-10-13T13:00:00.000Z', saldo_final_centavos = 100000 \
             WHERE id = 1",
        )
        .execute(&pool)
        .await;
        assert!(aceita.is_ok(), "fechada_em >= aberta_em deve ser aceito");
    }

    #[tokio::test]
    async fn painel_alvos_recusa_id_diferente_de_um_e_delete() {
        let pool = pool_migrado().await;

        let id_dois = sqlx::query("INSERT INTO painel_alvos (id) VALUES (2)").execute(&pool).await;
        assert!(id_dois.is_err(), "id = 2 deve ser recusado");

        let apagar = sqlx::query("DELETE FROM painel_alvos WHERE id = 1").execute(&pool).await;
        let erro = apagar.expect_err("DELETE em painel_alvos deve falhar");
        assert!(erro.to_string().contains("painel_alvos tem sempre uma linha"), "{erro}");
    }

    #[tokio::test]
    async fn logs_e_tabelas_recusam_update_e_delete() {
        let pool = pool_migrado().await;
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_logs").await;

        // Inserir registro em painel_posicoes para gerar linha em painel_posicoes_log
        sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', 'reserva', 8500)",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Inserir registro em focus_ipca_12m
        sqlx::query(
            "INSERT INTO focus_ipca_12m (data_referencia, suavizada, base_calculo, mediana_micro_pct, fonte_url, obtido_em) \
             VALUES ('2026-10-02', 1, 0, 4925500, 'https://olinda.bcb.gov.br/olinda/servico/Expectativas', '2026-10-12T12:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 1. painel_alvos_log
        let upd_alvos_log = sqlx::query("UPDATE painel_alvos_log SET operacao = 'update'").execute(&pool).await;
        assert!(upd_alvos_log.unwrap_err().to_string().contains("append-only"));
        let del_alvos_log = sqlx::query("DELETE FROM painel_alvos_log").execute(&pool).await;
        assert!(del_alvos_log.unwrap_err().to_string().contains("append-only"));

        // 2. painel_viagens_log
        let upd_viagens_log = sqlx::query("UPDATE painel_viagens_log SET operacao = 'alvo'").execute(&pool).await;
        assert!(upd_viagens_log.unwrap_err().to_string().contains("append-only"));
        let del_viagens_log = sqlx::query("DELETE FROM painel_viagens_log").execute(&pool).await;
        assert!(del_viagens_log.unwrap_err().to_string().contains("append-only"));

        // 3. painel_posicoes_log
        let upd_posicoes_log = sqlx::query("UPDATE painel_posicoes_log SET operacao = 'update'").execute(&pool).await;
        assert!(upd_posicoes_log.unwrap_err().to_string().contains("append-only"));
        let del_posicoes_log = sqlx::query("DELETE FROM painel_posicoes_log").execute(&pool).await;
        assert!(del_posicoes_log.unwrap_err().to_string().contains("append-only"));

        // 4. focus_ipca_12m
        let upd_focus = sqlx::query("UPDATE focus_ipca_12m SET mediana_micro_pct = 5000000").execute(&pool).await;
        assert!(upd_focus.unwrap_err().to_string().contains("append-only"));
        let del_focus = sqlx::query("DELETE FROM focus_ipca_12m").execute(&pool).await;
        assert!(del_focus.unwrap_err().to_string().contains("append-only"));

        // 5. painel_viagens recusa DELETE
        let del_viagens = sqlx::query("DELETE FROM painel_viagens WHERE id = 1").execute(&pool).await;
        let erro_viagens = del_viagens.expect_err("DELETE em painel_viagens deve falhar");
        assert!(erro_viagens.to_string().contains("painel_viagens não apaga"), "{erro_viagens}");
    }

    #[tokio::test]
    async fn painel_alvos_log_ignora_aporte_e_registra_casa_alvo() {
        let pool = pool_migrado().await;

        let contagem_inicial: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM painel_alvos_log").fetch_one(&pool).await.unwrap();
        assert_eq!(contagem_inicial, 1, "apenas snapshot_inicial no log");

        // Atualizar somente aporte_mensal_centavos não gera nova linha no log
        sqlx::query("UPDATE painel_alvos SET aporte_mensal_centavos = 600000 WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        let contagem_apos_aporte: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM painel_alvos_log").fetch_one(&pool).await.unwrap();
        assert_eq!(contagem_apos_aporte, 1, "troca de aporte_mensal não deve gerar linha no log");

        // Atualizar casa_alvo_centavos gera registro no log
        sqlx::query("UPDATE painel_alvos SET casa_alvo_centavos = 25000000 WHERE id = 1").execute(&pool).await.unwrap();

        let (contagem_final, operacao, casa_alvo): (i64, String, Option<i64>) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM painel_alvos_log), operacao, casa_alvo_centavos \
             FROM painel_alvos_log ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(contagem_final, 2, "troca de casa_alvo deve gerar nova linha no log");
        assert_eq!(operacao, "update");
        assert_eq!(casa_alvo, Some(25000000));
    }

    #[tokio::test]
    async fn ciclo_de_vida_viagem_e_ordem_do_desfazer() {
        let pool = pool_migrado().await;

        // 1. Fechar ciclo inicial (com saldo_final_centavos)
        sqlx::query(
            "UPDATE painel_viagens \
             SET aberta_em = '2026-01-01T00:00:00.000Z', \
                 fechada_em = '2026-01-02T00:00:00.000Z', \
                 saldo_final_centavos = 1500000 \
             WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 2. Abrir novo ciclo
        sqlx::query("INSERT INTO painel_viagens DEFAULT VALUES").execute(&pool).await.unwrap();

        // 3. Ordem inversa do desfazer (reabrir anterior antes de excluir o novo):
        // Deve falhar com UNIQUE constraint failed por causa do índice parcial uq_painel_viagens_aberta
        let reabrir_prematuro =
            sqlx::query("UPDATE painel_viagens SET fechada_em = NULL, saldo_final_centavos = NULL WHERE id = 1")
                .execute(&pool)
                .await;
        let erro = reabrir_prematuro.expect_err("reabrir anterior com ciclo novo aberto deve violar índice único");
        assert!(erro.to_string().contains("UNIQUE constraint failed"), "{erro}");

        // 4. Ordem correta do desfazer conforme §Proveniência:
        // (a) UPDATE do ciclo novo com excluido_em
        sqlx::query("UPDATE painel_viagens SET excluido_em = '2026-10-13T11:00:00.000Z' WHERE id = 2")
            .execute(&pool)
            .await
            .unwrap();

        // (b) UPDATE do anterior com fechada_em = NULL, saldo_final_centavos = NULL
        sqlx::query("UPDATE painel_viagens SET fechada_em = NULL, saldo_final_centavos = NULL WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        // 5. Conferir no painel_viagens_log as operações em ordem
        let operacoes: Vec<String> =
            sqlx::query_scalar("SELECT operacao FROM painel_viagens_log ORDER BY id").fetch_all(&pool).await.unwrap();

        assert_eq!(
            operacoes,
            vec!["abertura", "fechamento", "abertura", "exclusao", "reabertura"],
            "operações registradas no log devem seguir o ciclo exato"
        );
    }

    #[tokio::test]
    async fn gatilho_valida_posicao_recusa_inexistente_e_aceita_validas() {
        let pool = pool_migrado().await;

        // 1. origem = 'ativo' com id inexistente
        let r_ativo_inexistente = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', 'ativo-fantasma', 'casa')",
        )
        .execute(&pool)
        .await;
        let err_ativo = r_ativo_inexistente.expect_err("ativo inexistente deve falhar");
        assert!(err_ativo.to_string().contains("posição inexistente"), "{err_ativo}");

        // 2. origem = 'livro' com chave sem movimentação
        let r_livro_inexistente = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('livro', 'CDB:NAO_EXISTE', 'reserva')",
        )
        .execute(&pool)
        .await;
        let err_livro = r_livro_inexistente.expect_err("livro sem movimentação deve falhar");
        assert!(err_livro.to_string().contains("posição inexistente"), "{err_livro}");

        // 3. origem = 'livro' com chave de Tesouro (classe_b3 diferente de 'renda_fixa')
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES ('2026-10-01', 'credito', 'compra', 'Tesouro Selic 2029', 'TESOURO:SELIC2029', 'tesouro', \
             1000000, 100000, 'manual', 'hash_tesouro_01')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let r_livro_tesouro = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('livro', 'TESOURO:SELIC2029', 'reserva')",
        )
        .execute(&pool)
        .await;
        let err_tesouro = r_livro_tesouro.expect_err("chave de tesouro como livro deve falhar");
        assert!(err_tesouro.to_string().contains("posição inexistente"), "{err_tesouro}");

        // 4. Aceita as válidas:
        // (a) ativo válido em portfolio_ativos
        let res_ativo = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "AAAA3".into(),
                ticker_global: None,
                quantidade_micros: 100 * 1_000_000,
                preco_medio_centavos: 3000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();
        let id_ativo = &res_ativo.posicoes[0].id;

        let r_ativo_valido =
            sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'casa')")
                .bind(id_ativo)
                .execute(&pool)
                .await;
        assert!(r_ativo_valido.is_ok(), "ativo existente deve ser aceito");

        // (b) chave de renda fixa válida no livro
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_valido").await;
        let r_livro_valido = sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', 'reserva', 10000)",
        )
        .execute(&pool)
        .await;
        assert!(r_livro_valido.is_ok(), "CDB renda fixa existente deve ser aceito");
    }

    #[tokio::test]
    async fn gatilho_limpa_ativo_ao_remover_e_ao_vender_ate_zerar() {
        let pool = pool_migrado().await;

        // Caso A: remover_logic apaga de painel_posicoes e grava delete no log
        let res_a = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "AAAA3".into(),
                ticker_global: None,
                quantidade_micros: 100 * 1_000_000,
                preco_medio_centavos: 3000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();
        let id_a = &res_a.posicoes[0].id;

        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'casa')")
            .bind(id_a)
            .execute(&pool)
            .await
            .unwrap();

        let rem = remover_logic(&pool, id_a).await.unwrap();
        assert!(rem.ok, "remover_logic deve ter sucesso");

        let qtd_posicoes_a: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM painel_posicoes WHERE origem = 'ativo' AND chave = ?")
                .bind(id_a)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(qtd_posicoes_a, 0, "linha em painel_posicoes deve ter sumido");

        let ops_a: Vec<String> = sqlx::query_scalar(
            "SELECT operacao FROM painel_posicoes_log WHERE origem = 'ativo' AND chave = ? ORDER BY id",
        )
        .bind(id_a)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(ops_a, vec!["insert", "delete"], "log deve conter insert e delete");

        // Caso B: vender_logic vendendo tudo até zero (zerou = true) apaga painel_posicoes e grava delete no log
        let res_b = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "BBBB11".into(),
                ticker_global: None,
                quantidade_micros: 50 * 1_000_000,
                preco_medio_centavos: 2000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();
        let id_b = &res_b.posicoes[0].id;

        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'casa')")
            .bind(id_b)
            .execute(&pool)
            .await
            .unwrap();

        let venda_total =
            VendaAtivo { quantidade_micros: 50 * 1_000_000, preco_venda_centavos: 2500, vendido_em: None };
        let res_venda_b = vender_logic(&pool, id_b, venda_total).await.unwrap();
        assert!(res_venda_b.ok, "venda total deve ter sucesso");
        assert!(res_venda_b.venda.as_ref().unwrap().zerou_posicao, "venda deve ter zerado posição");

        let qtd_posicoes_b: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM painel_posicoes WHERE origem = 'ativo' AND chave = ?")
                .bind(id_b)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(qtd_posicoes_b, 0, "linha em painel_posicoes deve ter sumido após zerar");

        let ops_b: Vec<String> = sqlx::query_scalar(
            "SELECT operacao FROM painel_posicoes_log WHERE origem = 'ativo' AND chave = ? ORDER BY id",
        )
        .bind(id_b)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(ops_b, vec!["insert", "delete"], "log deve conter insert e delete após zerar");

        // Caso C: venda parcial NÃO apaga a linha
        let res_c = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "CCCC3".into(),
                ticker_global: None,
                quantidade_micros: 100 * 1_000_000,
                preco_medio_centavos: 1000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();
        let id_c = &res_c.posicoes[0].id;

        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'casa')")
            .bind(id_c)
            .execute(&pool)
            .await
            .unwrap();

        let venda_parcial =
            VendaAtivo { quantidade_micros: 40 * 1_000_000, preco_venda_centavos: 1200, vendido_em: None };
        let res_venda_c = vender_logic(&pool, id_c, venda_parcial).await.unwrap();
        assert!(res_venda_c.ok, "venda parcial deve ter sucesso");
        assert!(!res_venda_c.venda.as_ref().unwrap().zerou_posicao, "venda parcial não zera");

        let qtd_posicoes_c: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM painel_posicoes WHERE origem = 'ativo' AND chave = ?")
                .bind(id_c)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(qtd_posicoes_c, 1, "linha em painel_posicoes deve permanecer após venda parcial");

        let ops_c: Vec<String> = sqlx::query_scalar(
            "SELECT operacao FROM painel_posicoes_log WHERE origem = 'ativo' AND chave = ? ORDER BY id",
        )
        .bind(id_c)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(ops_c, vec!["insert"], "log deve conter apenas insert após venda parcial");
    }

    #[tokio::test]
    async fn update_de_origem_ou_chave_em_painel_posicoes_aborta() {
        let pool = pool_migrado().await;
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_imutavel").await;

        sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('livro', 'CDB:TESTE0001', 'reserva')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let upd_chave = sqlx::query("UPDATE painel_posicoes SET chave = 'CDB:TESTE0002' WHERE chave = 'CDB:TESTE0001'")
            .execute(&pool)
            .await;
        let err_chave = upd_chave.expect_err("UPDATE de chave deve abortar");
        assert!(err_chave.to_string().contains("chave primária não pode ser alterada"), "{err_chave}");

        let upd_origem = sqlx::query("UPDATE painel_posicoes SET origem = 'ativo' WHERE chave = 'CDB:TESTE0001'")
            .execute(&pool)
            .await;
        let err_origem = upd_origem.expect_err("UPDATE de origem deve abortar");
        assert!(err_origem.to_string().contains("chave primária não pode ser alterada"), "{err_origem}");
    }

    #[tokio::test]
    async fn soma_saldo_por_destino_iguala_posicao_atual_com_destinos_e_sem_destino() {
        let pool = pool_migrado().await;

        // Criar 3 ativos em BRL
        criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "AAAA3".into(),
                ticker_global: None,
                quantidade_micros: 100 * 1_000_000,
                preco_medio_centavos: 1000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();

        criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "fii".into(),
                ticker: "BBBB11".into(),
                ticker_global: None,
                quantidade_micros: 50 * 1_000_000,
                preco_medio_centavos: 2000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();

        criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "CCCC3".into(),
                ticker_global: None,
                quantidade_micros: 20 * 1_000_000,
                preco_medio_centavos: 3000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();

        let id1: String = sqlx::query_scalar("SELECT id FROM portfolio_ativos WHERE ticker = 'AAAA3'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let id2: String = sqlx::query_scalar("SELECT id FROM portfolio_ativos WHERE ticker = 'BBBB11'")
            .fetch_one(&pool)
            .await
            .unwrap();

        // Cotar os ativos:
        // AAAA3: 1500 centavos -> valor = 100 * 1500 = 150_000 centavos
        // BBBB11: 2500 centavos -> valor = 50 * 2500 = 125_000 centavos
        // CCCC3: 3500 centavos -> valor = 20 * 3500 = 70_000 centavos
        crate::portfolio::teste::cotar(&pool, "AAAA3", 1500, "BRL", "2026-10-13T10:00:00.000Z").await;
        crate::portfolio::teste::cotar(&pool, "BBBB11", 2500, "BRL", "2026-10-13T10:00:00.000Z").await;
        crate::portfolio::teste::cotar(&pool, "CCCC3", 3500, "BRL", "2026-10-13T10:00:00.000Z").await;

        // Destinos:
        // at1 -> "casa"
        // at2 -> "viagem"
        // at3 -> sem registro em painel_posicoes (vira "sem_destino")
        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'casa')")
            .bind(id1)
            .execute(&pool)
            .await
            .unwrap();

        sqlx::query("INSERT INTO painel_posicoes (origem, chave, destino) VALUES ('ativo', ?, 'viagem')")
            .bind(id2)
            .execute(&pool)
            .await
            .unwrap();

        let soma_carteira: i64 =
            sqlx::query_scalar("SELECT SUM(valor_atual_brl_centavos) FROM vw_carteira_posicao_atual")
                .fetch_one(&pool)
                .await
                .unwrap();

        let soma_painel: i64 = sqlx::query_scalar("SELECT SUM(saldo_brl_centavos) FROM vw_painel_saldo_por_destino")
            .fetch_one(&pool)
            .await
            .unwrap();

        assert_eq!(soma_carteira, 345_000);
        assert_eq!(soma_painel, soma_carteira, "soma por destino deve igualar a posição atual");

        let saldo_sem_destino: Option<i64> = sqlx::query_scalar(
            "SELECT saldo_brl_centavos FROM vw_painel_saldo_por_destino WHERE destino = 'sem_destino'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(saldo_sem_destino, Some(70_000));
    }

    /// A view do Painel (0031) lê a view da carteira (0029): este teste prende que a soma por destino
    /// confere com a posição atual, com real, dólar com câmbio, dólar sem câmbio e ativo sem cotação.
    #[tokio::test]
    async fn saldo_por_destino_confere_com_a_posicao_atual_da_carteira_em_qualquer_moeda() {
        let pool = pool_migrado().await;
        for (tipo, ticker, moeda) in [
            ("acao", "AAAA3", "BRL"),
            ("acao_us", "ZZZZ", "USD"),
            ("acao", "SEMCOT3", "BRL"),
            ("etf_us", "YYYY", "USD"),
        ] {
            criar_logic(
                &pool,
                NovoPortfolioAtivo {
                    tipo: tipo.into(),
                    ticker: ticker.into(),
                    ticker_global: None,
                    quantidade_micros: 3 * 1_000_000,
                    preco_medio_centavos: 1000,
                    moeda: moeda.into(),
                },
            )
            .await
            .unwrap();
        }
        crate::portfolio::teste::cotar(&pool, "AAAA3", 1550, "BRL", "2026-10-13T10:00:00.000Z").await;
        crate::portfolio::teste::cotar(&pool, "ZZZZ", 2333, "USD", "2026-10-13T10:00:00.000Z").await;
        crate::portfolio::teste::cotar(&pool, "YYYY", 777, "USD", "2026-10-13T10:00:00.000Z").await;

        async fn conferir(pool: &SqlitePool, cenario: &str) {
            let carteira: (Option<i64>, i64) = sqlx::query_as(
                "SELECT SUM(valor_atual_brl_centavos), COUNT(*) - COUNT(valor_atual_brl_centavos) \
                 FROM vw_carteira_posicao_atual",
            )
            .fetch_one(pool)
            .await
            .unwrap();
            let painel: (Option<i64>, i64) = sqlx::query_as(
                "SELECT SUM(saldo_brl_centavos), COALESCE(SUM(posicoes_sem_valor), 0) FROM vw_painel_saldo_por_destino",
            )
            .fetch_one(pool)
            .await
            .unwrap();
            assert_eq!(painel, carteira, "{cenario}: saldo e ativos sem valor devem bater com a carteira");
        }

        // taxas_cambio só aceita inserção (gatilho da 0012): o cenário sem câmbio vem antes.
        conferir(&pool, "sem câmbio").await;
        crate::portfolio::teste::taxa(&pool, 5_123_456, "2026-10-13T10:00:00.000Z").await;
        conferir(&pool, "com câmbio").await;
    }

    #[tokio::test]
    async fn destino_so_do_livro_entra_no_saldo_por_destino() {
        let pool = pool_migrado().await;
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_reserva").await;

        sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', 'reserva', 10000)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let (posicoes, posicoes_sem_valor, saldo_brl_centavos, livro_marcadas): (i64, i64, Option<i64>, i64) =
            sqlx::query_as(
                "SELECT posicoes, posicoes_sem_valor, saldo_brl_centavos, livro_marcadas \
                 FROM vw_painel_saldo_por_destino WHERE destino = 'reserva'",
            )
            .fetch_one(&pool)
            .await
            .expect("destino reserva deve existir na view vindo do livro");

        assert_eq!(posicoes, 0, "posições de carteira deve ser 0");
        assert_eq!(posicoes_sem_valor, 0, "posições sem valor deve ser 0");
        assert_eq!(saldo_brl_centavos, None, "saldo_brl_centavos deve ser NULL");
        assert_eq!(livro_marcadas, 1, "livro_marcadas deve ser 1");
    }

    #[tokio::test]
    async fn scd2_posicoes_e_alvos_encadeiam_vigencias() {
        let pool = pool_migrado().await;
        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_scd2").await;

        // --- SCD2 de posições ---
        // 1. insert
        sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', 'reserva', 8500)",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 2. update
        sqlx::query("UPDATE painel_posicoes SET destino = 'casa' WHERE origem = 'livro' AND chave = 'CDB:TESTE0001'")
            .execute(&pool)
            .await
            .unwrap();

        // 3. delete
        sqlx::query("DELETE FROM painel_posicoes WHERE origem = 'livro' AND chave = 'CDB:TESTE0001'")
            .execute(&pool)
            .await
            .unwrap();

        type VersaoPos = (String, Option<String>, Option<i64>, String, Option<String>);
        let versoes_pos: Vec<VersaoPos> = sqlx::query_as(
            "SELECT operacao, destino, percentual_cdi_bp, vigente_de, vigente_ate \
             FROM vw_painel_posicoes_versoes WHERE origem = 'livro' AND chave = 'CDB:TESTE0001' \
             ORDER BY log_id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(versoes_pos.len(), 3, "deve ter 3 versões: insert, update, delete");

        // Versão 1: insert
        assert_eq!(versoes_pos[0].0, "insert");
        assert_eq!(versoes_pos[0].1, Some("reserva".to_string()));
        assert_eq!(versoes_pos[0].2, Some(8500));
        assert!(versoes_pos[0].4.is_some(), "vigente_ate do insert deve estar preenchido");

        // Versão 2: update
        assert_eq!(versoes_pos[1].0, "update");
        assert_eq!(versoes_pos[1].1, Some("casa".to_string()));
        assert_eq!(versoes_pos[1].2, Some(8500));
        assert_eq!(
            versoes_pos[0].4.as_ref().unwrap(),
            &versoes_pos[1].3,
            "vigente_ate do insert deve igualar vigente_de do update"
        );
        assert!(versoes_pos[1].4.is_some(), "vigente_ate do update deve estar preenchido");

        // Versão 3: delete encerra com destino NULL e vigente_ate NULL
        assert_eq!(versoes_pos[2].0, "delete");
        assert_eq!(versoes_pos[2].1, None, "delete encerra com destino NULL");
        assert_eq!(versoes_pos[2].2, None, "delete encerra com percentual_cdi_bp NULL");
        assert_eq!(
            versoes_pos[1].4.as_ref().unwrap(),
            &versoes_pos[2].3,
            "vigente_ate do update deve igualar vigente_de do delete"
        );
        assert_eq!(versoes_pos[2].4, None, "última versão tem vigente_ate NULL");

        // --- SCD2 de alvos ---
        sqlx::query("UPDATE painel_alvos SET casa_alvo_centavos = 20000000 WHERE id = 1").execute(&pool).await.unwrap();

        let versoes_alvos: Vec<(String, Option<i64>, String, Option<String>)> = sqlx::query_as(
            "SELECT operacao, casa_alvo_centavos, vigente_de, vigente_ate \
             FROM vw_painel_alvos_versoes ORDER BY log_id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(versoes_alvos.len(), 2, "deve ter snapshot_inicial e update");
        assert_eq!(versoes_alvos[0].0, "snapshot_inicial");
        assert_eq!(versoes_alvos[1].0, "update");
        assert_eq!(versoes_alvos[1].1, Some(20000000));
        assert_eq!(
            versoes_alvos[0].3.as_ref().unwrap(),
            &versoes_alvos[1].2,
            "vigente_ate do snapshot_inicial deve igualar vigente_de do update"
        );
        assert_eq!(versoes_alvos[1].3, None, "última versão de alvos tem vigente_ate NULL");
    }

    #[tokio::test]
    async fn vw_painel_viagens_situacao_para_os_tres_estados() {
        let pool = pool_migrado().await;

        // Estado 1: aberta (ciclo inicial criado na migração)
        let (situacao, fechada_em, saldo, excluido_em): (String, Option<String>, Option<i64>, Option<String>) =
            sqlx::query_as(
                "SELECT situacao, fechada_em, saldo_final_centavos, excluido_em FROM vw_painel_viagens WHERE situacao = 'aberta'",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(situacao, "aberta");
        assert!(fechada_em.is_none());
        assert!(saldo.is_none());
        assert!(excluido_em.is_none());

        // Estado 2: fechada (com fechada_em e saldo)
        sqlx::query(
            "UPDATE painel_viagens \
             SET aberta_em = '2026-01-01T00:00:00.000Z', fechada_em = '2026-01-15T00:00:00.000Z', saldo_final_centavos = 500000 \
             WHERE id = 1",
        )
        .execute(&pool)
        .await
        .unwrap();

        let (situacao, fechada_em, saldo, dias): (String, Option<String>, Option<i64>, i64) = sqlx::query_as(
            "SELECT situacao, fechada_em, saldo_final_centavos, dias FROM vw_painel_viagens WHERE situacao = 'fechada'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(situacao, "fechada");
        assert_eq!(fechada_em, Some("2026-01-15T00:00:00.000Z".to_string()));
        assert_eq!(saldo, Some(500000));
        assert_eq!(dias, 14);

        // Estado 3: desfeita (excluido_em NOT NULL)
        sqlx::query("INSERT INTO painel_viagens DEFAULT VALUES").execute(&pool).await.unwrap();
        sqlx::query("UPDATE painel_viagens SET excluido_em = '2026-10-13T12:00:00.000Z' WHERE id = 2")
            .execute(&pool)
            .await
            .unwrap();

        let (situacao, excluido_em): (String, Option<String>) =
            sqlx::query_as("SELECT situacao, excluido_em FROM vw_painel_viagens WHERE situacao = 'desfeita'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(situacao, "desfeita");
        assert_eq!(excluido_em, Some("2026-10-13T12:00:00.000Z".to_string()));
    }

    #[tokio::test]
    async fn explain_query_plan_consultas_usam_indice_sem_scan_completo() {
        let pool = pool_migrado().await;

        fn conferir_sem_scan_completo(linhas: Vec<(i64, i64, i64, String)>, tabela: &str) {
            let plano = linhas.into_iter().map(|l| l.3).collect::<Vec<_>>().join(" | ");
            assert!(
                plano.contains("SEARCH") || plano.contains("USING INDEX") || plano.contains("USING COVERING INDEX"),
                "plano para {tabela} deve usar índice: {plano}"
            );
            let scan_puro = format!("SCAN {tabela}");
            if plano.contains(&scan_puro) {
                assert!(
                    plano.contains("USING INDEX") || plano.contains("USING COVERING INDEX"),
                    "plano para {tabela} fez SCAN completo sem índice: {plano}"
                );
            }
        }

        // 1. Consulta por (origem, chave) em painel_posicoes_log
        let linhas_pos_log: Vec<(i64, i64, i64, String)> =
            sqlx::query_as("EXPLAIN QUERY PLAN SELECT * FROM painel_posicoes_log WHERE origem = ? AND chave = ?")
                .bind("ativo")
                .bind("teste")
                .fetch_all(&pool)
                .await
                .expect("explain posicoes_log deve rodar");
        conferir_sem_scan_completo(linhas_pos_log, "painel_posicoes_log");

        // 2. Última data da Focus: MAX(data_referencia)
        let linhas_focus_max: Vec<(i64, i64, i64, String)> =
            sqlx::query_as("EXPLAIN QUERY PLAN SELECT MAX(data_referencia) FROM focus_ipca_12m")
                .fetch_all(&pool)
                .await
                .expect("explain focus max deve rodar");
        conferir_sem_scan_completo(linhas_focus_max, "focus_ipca_12m");

        // 3. Última data da Focus: ORDER BY data_referencia DESC LIMIT 1
        let linhas_focus_order: Vec<(i64, i64, i64, String)> = sqlx::query_as(
            "EXPLAIN QUERY PLAN SELECT data_referencia FROM focus_ipca_12m ORDER BY data_referencia DESC LIMIT 1",
        )
        .fetch_all(&pool)
        .await
        .expect("explain focus order deve rodar");
        conferir_sem_scan_completo(linhas_focus_order, "focus_ipca_12m");
    }

    #[tokio::test]
    async fn sobe_sobre_banco_anonimizado() {
        let pool = pool_migrado().await;

        // 1. Reverte para a versão 27 (antes da 0028): primeiro a 0046, a 0045, a 0044, a 0043, a 0042, a 0041, a 0040, a 0039, a 0038, a 0037, a 0036, a 0035, a 0034, a 0033, a 0032, a 0031, a 0030 e a 0029, que vêm por cima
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
        crate::db::reverter_migracao_0030(&pool).await;
        crate::db::reverter_migracao_0029(&pool).await;
        crate::db::reverter_migracao_0028(&pool).await;
        assert_eq!(
            crate::db::versao_maxima_aplicada(&pool).await.unwrap(),
            Some(27),
            "banco deve estar simulando a versão N-1 (27)"
        );

        // 2. Insere dados fictícios (tickers AAAA3/BBBB11, CDB CDB:TESTE0001, valores redondos)
        let _a1 = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "AAAA3".into(),
                ticker_global: None,
                quantidade_micros: 100 * 1_000_000,
                preco_medio_centavos: 1000,
                moeda: "BRL".into(),
            },
        )
        .await
        .expect("criar ativo AAAA3");

        let _a2 = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "fii".into(),
                ticker: "BBBB11".into(),
                ticker_global: None,
                quantidade_micros: 50 * 1_000_000,
                preco_medio_centavos: 2000,
                moeda: "BRL".into(),
            },
        )
        .await
        .expect("criar ativo BBBB11");

        sqlx::query(
            "INSERT INTO portfolio_cotacoes (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('AAAA3', 1200, 'BRL', '2026-10-13T10:00:00Z', 'teste', 'https://teste.local')",
        )
        .execute(&pool)
        .await
        .expect("inserir cotacao AAAA3");

        sqlx::query(
            "INSERT INTO portfolio_cotacoes (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('BBBB11', 2100, 'BRL', '2026-10-13T10:00:00Z', 'teste', 'https://teste.local')",
        )
        .execute(&pool)
        .await
        .expect("inserir cotacao BBBB11");

        sqlx::query(
            "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('AAAA3', 1200, 'BRL', '2026-10-13T10:00:00Z', 'teste', 'https://teste.local')",
        )
        .execute(&pool)
        .await
        .expect("inserir cotacao atual AAAA3");

        sqlx::query(
            "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
             VALUES ('BBBB11', 2100, 'BRL', '2026-10-13T10:00:00Z', 'teste', 'https://teste.local')",
        )
        .execute(&pool)
        .await
        .expect("inserir cotacao atual BBBB11");

        inserir_cdb_livro(&pool, "CDB:TESTE0001", "hash_cdb_teste0001_anonimizado").await;

        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos) \
             VALUES ('Conta Teste', 'Moradia', '2026', 'JAN', 15000)",
        )
        .execute(&pool)
        .await
        .expect("inserir contas_historico");

        sqlx::query(
            "INSERT INTO conta_overrides (id, valor_centavos, status) \
             VALUES ('conta_teste|2026-01', 15000, 'pago')",
        )
        .execute(&pool)
        .await
        .expect("inserir conta_overrides");

        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES ('avulso:teste_anonimizado', 'Alimentação', 5000, '2026', 'JAN', 'Supermercado', '2026-01-10T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .expect("inserir lancamentos_avulsos");

        // 3. Guarda COUNT(*) de toda tabela existente na versão 27
        let prefixo_select = "SELECT COUNT(*) FROM";
        let tabelas_antigas: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_sqlx_migrations' ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .expect("listar tabelas antigas");
        assert!(!tabelas_antigas.is_empty(), "deve haver tabelas no banco");

        let mut contagens_antes = std::collections::BTreeMap::new();
        for tab in &tabelas_antigas {
            let sql = format!("{prefixo_select} {tab}");
            let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .fetch_one(&pool)
                .await
                .unwrap_or_else(|e| panic!("contar {tab} antes: {e}"));
            contagens_antes.insert(tab.clone(), count);
        }

        // 4. Aplica as migrações 0028, 0029 e 0031
        crate::db::migrar(&pool).await.expect("migrar 0028, 0029 e 0031 deve suceder");
        assert_eq!(
            crate::db::versao_maxima_aplicada(&pool).await.unwrap(),
            Some(crate::db::versao_maxima_migrator()),
            "banco deve estar na versão mais recente"
        );

        // 5. Confere que as contagens das tabelas antigas continuam idênticas
        for tab in &tabelas_antigas {
            let sql = format!("{prefixo_select} {tab}");
            let count_depois: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .fetch_one(&pool)
                .await
                .unwrap_or_else(|e| panic!("contar {tab} depois: {e}"));
            assert_eq!(count_depois, contagens_antes[tab], "contagem da tabela {tab} mudou após a migração 0028");
        }

        // 6. Confere integridade e foreign keys
        let integridade: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&pool)
            .await
            .expect("PRAGMA integrity_check deve executar");
        assert_eq!(integridade, "ok", "PRAGMA integrity_check deve ser 'ok'");

        let fk_linhas = sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .expect("PRAGMA foreign_key_check deve executar");
        assert!(fk_linhas.is_empty(), "PRAGMA foreign_key_check deve ser vazio");

        // 7. Confere estado inicial das tabelas do metas
        let alvos_cnt: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM painel_alvos")
            .fetch_one(&pool)
            .await
            .expect("contar painel_alvos");
        assert_eq!(alvos_cnt, 1, "painel_alvos deve ter 1 linha inicial");

        let viagens_cnt: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM painel_viagens")
            .fetch_one(&pool)
            .await
            .expect("contar painel_viagens");
        assert_eq!(viagens_cnt, 1, "painel_viagens deve ter 1 linha inicial");

        let cdi_cnt: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM painel_cdi_cobertura")
            .fetch_one(&pool)
            .await
            .expect("contar painel_cdi_cobertura");
        assert_eq!(cdi_cnt, 1, "painel_cdi_cobertura deve ter 1 linha inicial");

        let operacoes_log: Vec<String> = sqlx::query_scalar("SELECT operacao FROM painel_alvos_log")
            .fetch_all(&pool)
            .await
            .expect("consultar painel_alvos_log");
        assert_eq!(
            operacoes_log,
            vec!["snapshot_inicial".to_string()],
            "painel_alvos_log deve ter 1 linha com operacao = 'snapshot_inicial'"
        );

        // 8. Confere que uma 2ª chamada a migrar não altera nenhuma contagem
        let todas_tabelas: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_sqlx_migrations' ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .expect("listar todas as tabelas");

        let mut contagens_intermediarias = std::collections::BTreeMap::new();
        for tab in &todas_tabelas {
            let sql = format!("{prefixo_select} {tab}");
            let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .fetch_one(&pool)
                .await
                .unwrap_or_else(|e| panic!("contar {tab}: {e}"));
            contagens_intermediarias.insert(tab.clone(), count);
        }

        crate::db::migrar(&pool).await.expect("2ª chamada a migrar deve suceder");

        for tab in &todas_tabelas {
            let sql = format!("{prefixo_select} {tab}");
            let count_segunda: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .fetch_one(&pool)
                .await
                .unwrap_or_else(|e| panic!("contar {tab} após 2ª migracao: {e}"));
            assert_eq!(
                count_segunda, contagens_intermediarias[tab],
                "contagem da tabela {tab} mudou após a 2ª chamada a migrar"
            );
        }
    }
}
