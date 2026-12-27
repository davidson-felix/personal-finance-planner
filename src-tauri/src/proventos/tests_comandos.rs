#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use sqlx::SqlitePool;

use super::erro::CodigoErroProventos;
use super::tipos::{ItemLoteHolerite, OrigemProvento};
use super::{confirmar_lote_no_banco, confirmar_no_banco, desfazer_lote_no_banco, desfazer_no_banco, listar_no_banco};

async fn pool_migrado() -> SqlitePool {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect("sqlite::memory:")
        .await
        .expect("pool sqlite em memória deve abrir");
    sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
    pool
}

fn hash_ficticio() -> String {
    "c".repeat(64)
}

#[tokio::test]
async fn confirmar_grava_e_devolve_dto_certo() {
    let pool = pool_migrado().await;
    let dto = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "01".to_string(),
        550_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".to_string()),
        Some(hash_ficticio()),
    )
    .await
    .expect("confirmação deve ter sucesso");

    assert!(dto.id > 0);
    assert_eq!(dto.ano, "2026");
    assert_eq!(dto.mes, "01");
    assert_eq!(dto.valor_liquido_centavos, 550_000);
    assert_eq!(dto.origem, OrigemProvento::Holerite);
    assert_eq!(dto.caminho_documento.as_deref(), Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf"));
    assert_eq!(dto.hash_sha256.as_deref(), Some(hash_ficticio().as_str()));
    assert!(!dto.confirmado_em.is_empty());
    assert!(dto.desfeito_em.is_none());
}

#[tokio::test]
async fn confirmar_mesmo_mes_ano_ativo_duas_vezes_retorna_mes_ja_confirmado() {
    let pool = pool_migrado().await;
    confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "01".to_string(),
        550_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".to_string()),
        Some(hash_ficticio()),
    )
    .await
    .expect("primeira confirmação deve passar");

    let duplicado = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "01".to_string(),
        600_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-jan-dup.pdf".to_string()),
        None,
    )
    .await;

    assert!(duplicado.is_err());
    let erro = duplicado.unwrap_err();
    assert_eq!(erro.codigo, CodigoErroProventos::MesJaConfirmado);
}

#[tokio::test]
async fn desfazer_libera_o_mes_e_mantem_linha_desfeita_no_listar() {
    let pool = pool_migrado().await;
    let dto1 = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "02".to_string(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-fev.pdf".to_string()),
        Some(hash_ficticio()),
    )
    .await
    .expect("primeira confirmação deve passar");

    desfazer_no_banco(&pool, dto1.id).await.expect("desfazer deve ter sucesso");

    let dto2 = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "02".to_string(),
        520_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-fev-novo.pdf".to_string()),
        None,
    )
    .await
    .expect("segunda confirmação após desfazer deve passar");

    assert_ne!(dto1.id, dto2.id);

    let linhas = listar_no_banco(&pool, Some("2026".to_string())).await.expect("listar deve ter sucesso");
    assert_eq!(linhas.len(), 2);
    assert_eq!(linhas[0].id, dto1.id);
    assert!(linhas[0].desfeito_em.is_some());
    assert_eq!(linhas[1].id, dto2.id);
    assert!(linhas[1].desfeito_em.is_none());
}

#[tokio::test]
async fn listar_com_ano_filtra_sem_ano_devolve_tudo_ordenado() {
    let pool = pool_migrado().await;

    confirmar_no_banco(
        &pool,
        "2025".to_string(),
        "12".to_string(),
        480_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-2025-12.pdf".to_string()),
        None,
    )
    .await
    .unwrap();

    confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "03".to_string(),
        530_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-2026-03.pdf".to_string()),
        None,
    )
    .await
    .unwrap();

    confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "01".to_string(),
        510_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-2026-01.pdf".to_string()),
        None,
    )
    .await
    .unwrap();

    let linhas_2026 = listar_no_banco(&pool, Some("2026".to_string())).await.expect("listar 2026 deve ter sucesso");
    assert_eq!(linhas_2026.len(), 2);
    assert_eq!(linhas_2026[0].mes, "01");
    assert_eq!(linhas_2026[1].mes, "03");

    let todas = listar_no_banco(&pool, None).await.expect("listar geral deve ter sucesso");
    assert_eq!(todas.len(), 3);
    assert_eq!(todas[0].ano, "2025");
    assert_eq!(todas[0].mes, "12");
    assert_eq!(todas[1].ano, "2026");
    assert_eq!(todas[1].mes, "01");
    assert_eq!(todas[2].ano, "2026");
    assert_eq!(todas[2].mes, "03");
}

#[tokio::test]
async fn holerite_sem_documento_ou_valor_zero_retorna_erro_banco() {
    let pool = pool_migrado().await;

    // holerite sem caminho e sem hash viola CHECK
    let err_sem_doc =
        confirmar_no_banco(&pool, "2026".to_string(), "04".to_string(), 500_000, OrigemProvento::Holerite, None, None)
            .await;
    assert!(err_sem_doc.is_err());
    assert_eq!(err_sem_doc.unwrap_err().codigo, CodigoErroProventos::Banco);

    // valor zero viola CHECK
    let err_zero = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "04".to_string(),
        0,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-abr.pdf".to_string()),
        None,
    )
    .await;
    assert!(err_zero.is_err());
    assert_eq!(err_zero.unwrap_err().codigo, CodigoErroProventos::Banco);

    // valor negativo viola CHECK
    let err_negativo = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "04".to_string(),
        -500,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-abr.pdf".to_string()),
        None,
    )
    .await;
    assert!(err_negativo.is_err());
    assert_eq!(err_negativo.unwrap_err().codigo, CodigoErroProventos::Banco);
}

#[tokio::test]
async fn ano_ou_mes_invalido_retorna_erro_interno() {
    let pool = pool_migrado().await;

    let err_ano = confirmar_no_banco(
        &pool,
        "26".to_string(),
        "01".to_string(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".to_string()),
        None,
    )
    .await;
    assert!(err_ano.is_err());
    assert_eq!(err_ano.unwrap_err().codigo, CodigoErroProventos::Interno);

    let err_mes = confirmar_no_banco(
        &pool,
        "2026".to_string(),
        "13".to_string(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-13.pdf".to_string()),
        None,
    )
    .await;
    assert!(err_mes.is_err());
    assert_eq!(err_mes.unwrap_err().codigo, CodigoErroProventos::Interno);
}

#[tokio::test]
async fn lote_guarda_todos_os_itens_validos() {
    let pool = pool_migrado().await;
    let itens = vec![
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "01".into(),
            valor_centavos: 500_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "02".into(),
            valor_centavos: 520_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-fev.pdf".into()),
        },
    ];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("lote deve ter sucesso");
    assert_eq!(resultado.guardados.len(), 2);
    assert!(resultado.recusados.is_empty());
    assert_eq!(resultado.guardados[0].mes, "01");
    assert_eq!(resultado.guardados[1].mes, "02");

    let linhas = listar_no_banco(&pool, Some("2026".into())).await.expect("listar");
    assert_eq!(linhas.len(), 2);
}

#[tokio::test]
async fn lote_com_mes_ja_guardado_recusa_so_esse_item() {
    let pool = pool_migrado().await;
    confirmar_no_banco(
        &pool,
        "2026".into(),
        "01".into(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".into()),
        Some(hash_ficticio()),
    )
    .await
    .expect("primeiro mês deve passar");

    let itens = vec![
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "01".into(),
            valor_centavos: 510_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-jan-duplicado.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "02".into(),
            valor_centavos: 520_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-fev.pdf".into()),
        },
    ];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("lote deve processar");
    assert_eq!(resultado.guardados.len(), 1);
    assert_eq!(resultado.guardados[0].mes, "02");
    assert_eq!(resultado.recusados.len(), 1);
    assert_eq!(
        resultado.recusados[0].caminho.as_deref(),
        Some("Proventos/Contracheques de Pagamento/holerite-jan-duplicado.pdf")
    );
    assert_eq!(resultado.recusados[0].codigo, CodigoErroProventos::MesJaConfirmado);
}

#[tokio::test]
async fn lote_com_dois_contracheques_do_mesmo_mes_guarda_o_primeiro() {
    let pool = pool_migrado().await;
    let itens = vec![
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "03".into(),
            valor_centavos: 500_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-mar-1.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "03".into(),
            valor_centavos: 510_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-mar-2.pdf".into()),
        },
    ];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("lote deve processar");
    assert_eq!(resultado.guardados.len(), 1);
    assert_eq!(resultado.guardados[0].valor_liquido_centavos, 500_000);
    assert_eq!(resultado.recusados.len(), 1);
    assert_eq!(resultado.recusados[0].caminho.as_deref(), Some("Proventos/Contracheques de Pagamento/holerite-mar-2.pdf"));
    assert_eq!(resultado.recusados[0].codigo, CodigoErroProventos::MesJaConfirmado);
}

#[tokio::test]
async fn lote_com_mes_invalido_ou_valor_zero_recusa_o_item() {
    let pool = pool_migrado().await;
    let itens = vec![
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "04".into(),
            valor_centavos: 500_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-abr.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "99".into(),
            valor_centavos: 500_000,
            caminho: Some("Proventos/Contracheques de Pagamento/mes-invalido.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "05".into(),
            valor_centavos: 0,
            caminho: Some("Proventos/Contracheques de Pagamento/valor-zero.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "06".into(),
            valor_centavos: -100,
            caminho: Some("Proventos/Contracheques de Pagamento/valor-negativo.pdf".into()),
        },
    ];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("lote deve processar");
    assert_eq!(resultado.guardados.len(), 1);
    assert_eq!(resultado.guardados[0].mes, "04");
    assert_eq!(resultado.recusados.len(), 3);
    for recusa in &resultado.recusados {
        assert_eq!(recusa.codigo, CodigoErroProventos::Interno);
    }
}

#[tokio::test]
async fn lote_vazio_nao_grava_nada() {
    let pool = pool_migrado().await;
    let resultado = confirmar_lote_no_banco(&pool, vec![]).await.expect("lote vazio");
    assert!(resultado.guardados.is_empty());
    assert!(resultado.recusados.is_empty());
}

#[tokio::test]
async fn desfazer_lote_marca_todos_e_ignora_id_ja_desfeito() {
    let pool = pool_migrado().await;
    let dto1 = confirmar_no_banco(
        &pool,
        "2026".into(),
        "01".into(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/h1.pdf".into()),
        None,
    )
    .await
    .unwrap();
    let dto2 = confirmar_no_banco(
        &pool,
        "2026".into(),
        "02".into(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/h2.pdf".into()),
        None,
    )
    .await
    .unwrap();
    let dto3 = confirmar_no_banco(
        &pool,
        "2026".into(),
        "03".into(),
        500_000,
        OrigemProvento::Holerite,
        Some("Proventos/Contracheques de Pagamento/h3.pdf".into()),
        None,
    )
    .await
    .unwrap();

    desfazer_no_banco(&pool, dto1.id).await.unwrap();

    desfazer_lote_no_banco(&pool, vec![dto1.id, dto2.id, dto3.id, 999_999])
        .await
        .expect("desfazer lote deve ter sucesso");

    let linhas = listar_no_banco(&pool, Some("2026".into())).await.unwrap();
    assert_eq!(linhas.len(), 3);
    assert!(linhas.iter().all(|l| l.desfeito_em.is_some()));
}

#[tokio::test]
async fn contracheque_guardado_em_lote_sai_da_caixa() {
    let pool = pool_migrado().await;
    let caminho = "Proventos/Contracheques de Pagamento/holerite-lote-caixa.pdf";

    assert!(!crate::caixa_entrada::holerite_ja_confirmado(&pool, caminho).await);

    let itens = vec![ItemLoteHolerite {
        ano: "2026".into(),
        mes: "01".into(),
        valor_centavos: 500_000,
        caminho: Some(caminho.into()),
    }];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("confirmar lote");
    assert_eq!(resultado.guardados.len(), 1);

    assert!(crate::caixa_entrada::holerite_ja_confirmado(&pool, caminho).await);

    desfazer_lote_no_banco(&pool, vec![resultado.guardados[0].id]).await.expect("desfazer lote");
    assert!(!crate::caixa_entrada::holerite_ja_confirmado(&pool, caminho).await);
}

#[tokio::test]
async fn erro_de_banco_no_meio_do_lote_desfaz_os_itens_ja_gravados() {
    let pool = pool_migrado().await;
    // Gatilho só deste teste: o banco recusa a gravação de 2027 com um erro que não é de unicidade.
    sqlx::query(
        "CREATE TRIGGER teste_falha_2027 BEFORE INSERT ON proventos_historico \
         WHEN NEW.ano = '2027' BEGIN SELECT RAISE(ABORT, 'falha simulada'); END",
    )
    .execute(&pool)
    .await
    .expect("gatilho de teste");
    let itens = vec![
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "01".into(),
            valor_centavos: 500_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".into()),
        },
        ItemLoteHolerite {
            ano: "2027".into(),
            mes: "01".into(),
            valor_centavos: 510_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-jan-2027.pdf".into()),
        },
    ];

    let erro = confirmar_lote_no_banco(&pool, itens).await.expect_err("erro de banco derruba o lote");
    assert_eq!(erro.codigo, CodigoErroProventos::Banco);
    let linhas = listar_no_banco(&pool, None).await.expect("listar");
    assert!(linhas.is_empty(), "o item de 2026 não pode ficar gravado: {linhas:?}");
}

#[tokio::test]
async fn lote_com_item_sem_caminho_ou_acima_do_teto_recusa_so_esse_item() {
    let pool = pool_migrado().await;
    let itens = vec![
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "01".into(),
            valor_centavos: 500_000,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".into()),
        },
        ItemLoteHolerite { ano: "2026".into(), mes: "02".into(), valor_centavos: 520_000, caminho: None },
        ItemLoteHolerite {
            ano: "2026".into(),
            mes: "03".into(),
            valor_centavos: 1_000_000_000_001,
            caminho: Some("Proventos/Contracheques de Pagamento/holerite-mar.pdf".into()),
        },
    ];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("item ruim não derruba o lote");
    assert_eq!(resultado.guardados.len(), 1);
    assert_eq!(resultado.guardados[0].mes, "01");
    assert_eq!(resultado.recusados.len(), 2);
    assert!(resultado.recusados.iter().all(|r| r.codigo == CodigoErroProventos::Interno));
}

#[tokio::test]
async fn lote_aceita_sigla_de_mes_em_minusculas() {
    let pool = pool_migrado().await;
    let itens = vec![ItemLoteHolerite {
        ano: "2026".into(),
        mes: "jan".into(),
        valor_centavos: 500_000,
        caminho: Some("Proventos/Contracheques de Pagamento/holerite-jan.pdf".into()),
    }];

    let resultado = confirmar_lote_no_banco(&pool, itens).await.expect("lote deve processar");
    assert!(resultado.recusados.is_empty(), "não deveria recusar: {:?}", resultado.recusados);
    assert_eq!(resultado.guardados.len(), 1);
    assert_eq!(resultado.guardados[0].mes, "01");
}
