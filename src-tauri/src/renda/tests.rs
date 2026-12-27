#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
//! Receitas extras e renda do mês (J2, item 2). Valores fictícios, nenhum dado real.

use sqlx::SqlitePool;

use super::tipos::{BaseRenda, LinhaReceitaExtraDto, RendaDoMesDto, TipoReceitaExtra};
use super::{
    desfazer_extra_no_banco, listar_extras_no_banco, registrar_extra_no_banco, renda_do_ano_no_banco, renda_do_mes,
};
use crate::contrato_teste::assert_contrato;
use crate::proventos::erro::CodigoErroProventos;
use crate::proventos::tipos::OrigemProvento;

async fn pool_migrado() -> SqlitePool {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect("sqlite::memory:")
        .await
        .expect("pool sqlite em memória deve abrir");
    sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
    pool
}

async fn guardar_contracheque(pool: &SqlitePool, ano: &str, mes: &str, centavos: i64) {
    crate::proventos::confirmar_no_banco(
        pool,
        ano.to_string(),
        mes.to_string(),
        centavos,
        OrigemProvento::Holerite,
        Some(format!("C:/fixture/holerite_{ano}_{mes}.pdf")),
        Some("c".repeat(64)),
    )
    .await
    .expect("contracheque fictício deve ser guardado");
}

async fn definir_prevista(pool: &SqlitePool, centavos: i64) {
    sqlx::query("INSERT OR REPLACE INTO orcamento_receita (id, valor_centavos) VALUES (1, ?)")
        .bind(centavos)
        .execute(pool)
        .await
        .expect("receita prevista fictícia");
}

async fn extra(pool: &SqlitePool, data: &str, centavos: i64) -> LinhaReceitaExtraDto {
    registrar_extra_no_banco(pool, data, centavos, "Bico de teste", TipoReceitaExtra::Freelance)
        .await
        .expect("extra fictícia deve ser registrada")
}

// ---- combinar_renda (função pura extraída no J2 2b) ----

#[test]
fn combinar_renda_aplica_regras_puras() {
    // 1. Mês atual/futuro com contracheque e prevista: base é Contracheque
    let r1 = super::combinar_renda("2026", "06", Some(500_000), 20_000, Some(400_000), None, true);
    assert_eq!(r1.base, BaseRenda::Contracheque);
    assert_eq!(r1.total_centavos, Some(520_000));
    assert_eq!(r1.contracheque_centavos, Some(500_000));
    assert_eq!(r1.extras_centavos, 20_000);
    assert_eq!(r1.prevista_centavos, Some(400_000));

    // 2. Mês atual/futuro sem contracheque: base é Prevista
    let r2 = super::combinar_renda("2026", "07", None, 10_000, Some(400_000), None, true);
    assert_eq!(r2.base, BaseRenda::Prevista);
    assert_eq!(r2.total_centavos, Some(410_000));
    assert_eq!(r2.prevista_centavos, Some(400_000));

    // 3. Mês passado sem contracheque: mes_atual_ou_futuro=false anula prevista, total é None mesmo com extras
    let r3 = super::combinar_renda("2026", "05", None, 15_000, Some(400_000), None, false);
    assert_eq!(r3.base, BaseRenda::Nenhuma);
    assert_eq!(r3.total_centavos, None);
    assert_eq!(r3.prevista_centavos, None);
    assert_eq!(r3.extras_centavos, 15_000);

    // 4. Mês atual/futuro sem contracheque e sem prevista
    let r4 = super::combinar_renda("2026", "08", None, 0, None, None, true);
    assert_eq!(r4.base, BaseRenda::Nenhuma);
    assert_eq!(r4.total_centavos, None);
    assert_eq!(r4.prevista_centavos, None);
}

// ---- contrato ----

#[test]
fn dtos_tem_exatamente_as_chaves_do_contrato() {
    assert_contrato(
        &LinhaReceitaExtraDto {
            id: 1,
            data_recebimento: "2026-03-10".into(),
            valor_centavos: 10_000,
            descricao: "Bico".into(),
            tipo: TipoReceitaExtra::Venda,
            criado_em: "2026-03-10T09:00:00.000Z".into(),
        },
        &["id", "dataRecebimento", "valorCentavos", "descricao", "tipo", "criadoEm"],
    );
    assert_contrato(
        &RendaDoMesDto {
            ano: "2026".into(),
            mes: "03".into(),
            contracheque_centavos: Some(1),
            extras_centavos: 2,
            prevista_centavos: None,
            base: BaseRenda::Contracheque,
            total_centavos: Some(3),
            renda_extra_centavos: 4,
        },
        &[
            "ano",
            "mes",
            "contrachequeCentavos",
            "extrasCentavos",
            "previstaCentavos",
            "base",
            "totalCentavos",
            "rendaExtraCentavos",
        ],
    );
}

#[test]
fn tipo_e_base_serializam_em_snake_case() {
    assert_eq!(serde_json::to_value(TipoReceitaExtra::Freelance).unwrap(), "freelance");
    assert_eq!(serde_json::to_value(TipoReceitaExtra::Venda).unwrap(), "venda");
    assert_eq!(serde_json::to_value(TipoReceitaExtra::Outro).unwrap(), "outro");
    assert_eq!(serde_json::to_value(BaseRenda::Contracheque).unwrap(), "contracheque");
    assert_eq!(serde_json::to_value(BaseRenda::UltimoContracheque).unwrap(), "ultimo_contracheque");
    assert_eq!(serde_json::to_value(BaseRenda::Prevista).unwrap(), "prevista");
    assert_eq!(serde_json::to_value(BaseRenda::Nenhuma).unwrap(), "nenhuma");
}

// ---- registrar / listar / desfazer ----

#[tokio::test]
async fn registrar_grava_e_devolve_a_linha() {
    let pool = pool_migrado().await;
    let linha = registrar_extra_no_banco(&pool, "2026-03-10", 25_000, "  Venda na OLX  ", TipoReceitaExtra::Venda)
        .await
        .unwrap();
    assert!(linha.id > 0);
    assert_eq!(linha.data_recebimento, "2026-03-10");
    assert_eq!(linha.valor_centavos, 25_000);
    assert_eq!(linha.descricao, "Venda na OLX");
    assert_eq!(linha.tipo, TipoReceitaExtra::Venda);
    assert!(!linha.criado_em.is_empty());
}

#[tokio::test]
async fn registrar_recusa_dado_invalido_com_receita_extra_invalida() {
    let pool = pool_migrado().await;
    let casos: [(&str, i64, &str); 7] = [
        ("2026-13-01", 100, "Mês 13"),
        ("2026-02-30", 100, "Dia 30 de fevereiro"),
        ("10/03/2026", 100, "Formato brasileiro"),
        ("2026-03-10", 0, "Valor zero"),
        ("2026-03-10", -5, "Valor negativo"),
        ("2026-03-10", 100, "   "),
        ("2026-03-10", 100, &"x".repeat(81)),
    ];
    for (data, valor, descricao) in casos {
        let erro = registrar_extra_no_banco(&pool, data, valor, descricao, TipoReceitaExtra::Outro)
            .await
            .expect_err(&format!("{data} {valor} {descricao:?} deveria ser recusado"));
        assert_eq!(erro.codigo, CodigoErroProventos::ReceitaExtraInvalida, "{data} {valor}");
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM receitas_extras").fetch_one(&pool).await.unwrap();
    assert_eq!(n, 0, "nada recusado pode ter sido gravado");
}

#[tokio::test]
async fn listar_devolve_so_as_ativas_do_ano_em_ordem_de_data() {
    let pool = pool_migrado().await;
    extra(&pool, "2026-05-02", 3_000).await;
    let desfeita = extra(&pool, "2026-04-01", 2_000).await;
    extra(&pool, "2026-01-15", 1_000).await;
    extra(&pool, "2025-12-31", 9_000).await;
    desfazer_extra_no_banco(&pool, desfeita.id).await.unwrap();

    let lista = listar_extras_no_banco(&pool, "2026").await.unwrap();
    let datas: Vec<&str> = lista.iter().map(|l| l.data_recebimento.as_str()).collect();
    assert_eq!(datas, ["2026-01-15", "2026-05-02"]);
}

#[tokio::test]
async fn listar_recusa_ano_malformado() {
    let pool = pool_migrado().await;
    let erro = listar_extras_no_banco(&pool, "26").await.expect_err("ano de 2 dígitos");
    assert_eq!(erro.codigo, CodigoErroProventos::Interno);
}

#[tokio::test]
async fn desfazer_tira_da_lista_e_repetir_nao_da_erro() {
    let pool = pool_migrado().await;
    let linha = extra(&pool, "2026-03-10", 5_000).await;
    desfazer_extra_no_banco(&pool, linha.id).await.unwrap();
    assert!(listar_extras_no_banco(&pool, "2026").await.unwrap().is_empty());
    desfazer_extra_no_banco(&pool, linha.id).await.expect("desfazer de novo é inofensivo");
    desfazer_extra_no_banco(&pool, 9_999).await.expect("id inexistente é inofensivo");
}

// ---- renda do mês ----

#[tokio::test]
async fn mes_com_contracheque_usa_o_liquido_do_contracheque_mais_extras() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "03", 500_000).await;
    definir_prevista(&pool, 400_000).await;
    extra(&pool, "2026-03-20", 30_000).await;

    let r = renda_do_mes(&pool, "2026", "03", "2026", "03").await.unwrap();
    assert_eq!(r.base, BaseRenda::Contracheque);
    assert_eq!(r.contracheque_centavos, Some(500_000));
    assert_eq!(r.extras_centavos, 30_000);
    assert_eq!(r.prevista_centavos, Some(400_000));
    assert_eq!(r.total_centavos, Some(530_000));
}

#[tokio::test]
async fn mes_sem_contracheque_do_mes_atual_usa_a_prevista() {
    let pool = pool_migrado().await;
    definir_prevista(&pool, 400_000).await;
    extra(&pool, "2026-03-05", 10_000).await;

    let r = renda_do_mes(&pool, "2026", "03", "2026", "03").await.unwrap();
    assert_eq!(r.base, BaseRenda::Prevista);
    assert_eq!(r.contracheque_centavos, None);
    assert_eq!(r.prevista_centavos, Some(400_000));
    assert_eq!(r.total_centavos, Some(410_000));
}

#[tokio::test]
async fn mes_futuro_sem_contracheque_tambem_usa_a_prevista() {
    let pool = pool_migrado().await;
    definir_prevista(&pool, 400_000).await;
    let r = renda_do_mes(&pool, "2026", "11", "2026", "03").await.unwrap();
    assert_eq!(r.base, BaseRenda::Prevista);
    assert_eq!(r.total_centavos, Some(400_000));
}

#[tokio::test]
async fn mes_passado_sem_contracheque_nao_tem_receita_mesmo_com_extras() {
    let pool = pool_migrado().await;
    definir_prevista(&pool, 400_000).await;
    extra(&pool, "2026-01-10", 10_000).await;

    let r = renda_do_mes(&pool, "2026", "01", "2026", "03").await.unwrap();
    assert_eq!(r.base, BaseRenda::Nenhuma);
    assert_eq!(r.prevista_centavos, None, "prevista só vale do mês atual em diante");
    assert_eq!(r.extras_centavos, 10_000, "as extras aparecem à parte");
    assert_eq!(r.total_centavos, None, "sem salário conhecido o saldo enganaria");
}

#[tokio::test]
async fn mes_de_ano_anterior_e_passado_mesmo_com_mes_numerico_maior() {
    let pool = pool_migrado().await;
    definir_prevista(&pool, 400_000).await;
    let r = renda_do_mes(&pool, "2025", "12", "2026", "03").await.unwrap();
    assert_eq!(r.base, BaseRenda::Nenhuma);
}

#[tokio::test]
async fn prevista_zero_ou_ausente_conta_como_sem_prevista() {
    let pool = pool_migrado().await;
    let ausente = renda_do_mes(&pool, "2026", "03", "2026", "03").await.unwrap();
    assert_eq!(ausente.base, BaseRenda::Nenhuma);
    assert_eq!(ausente.prevista_centavos, None);

    definir_prevista(&pool, 0).await;
    let zero = renda_do_mes(&pool, "2026", "03", "2026", "03").await.unwrap();
    assert_eq!(zero.base, BaseRenda::Nenhuma);
    assert_eq!(zero.total_centavos, None);
}

#[tokio::test]
async fn contracheque_desfeito_nao_conta_e_extra_desfeita_sai_da_soma() {
    let pool = pool_migrado().await;
    definir_prevista(&pool, 400_000).await;
    let linha = crate::proventos::confirmar_no_banco(
        &pool,
        "2026".into(),
        "03".into(),
        500_000,
        OrigemProvento::Holerite,
        Some("C:/fixture/holerite_2026_03.pdf".into()),
        Some("c".repeat(64)),
    )
    .await
    .unwrap();
    crate::proventos::desfazer_no_banco(&pool, linha.id).await.unwrap();
    let e = extra(&pool, "2026-03-09", 7_000).await;
    desfazer_extra_no_banco(&pool, e.id).await.unwrap();

    let r = renda_do_mes(&pool, "2026", "03", "2026", "03").await.unwrap();
    assert_eq!(r.base, BaseRenda::Prevista);
    assert_eq!(r.contracheque_centavos, None);
    assert_eq!(r.extras_centavos, 0);
    assert_eq!(r.total_centavos, Some(400_000));
}

#[tokio::test]
async fn extras_de_outro_mes_ou_ano_nao_entram() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "03", 500_000).await;
    extra(&pool, "2026-02-28", 1_000).await;
    extra(&pool, "2026-04-01", 2_000).await;
    extra(&pool, "2025-03-15", 4_000).await;
    extra(&pool, "2026-03-01", 8_000).await;
    extra(&pool, "2026-03-31", 16_000).await;

    let r = renda_do_mes(&pool, "2026", "03", "2026", "03").await.unwrap();
    assert_eq!(r.extras_centavos, 24_000);
}

// ---- renda do ano ----

#[tokio::test]
async fn renda_do_ano_devolve_os_12_meses_em_ordem() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "01", 500_000).await;
    guardar_contracheque(&pool, "2026", "02", 510_000).await;
    definir_prevista(&pool, 400_000).await;
    extra(&pool, "2026-02-14", 20_000).await;

    let ano = renda_do_ano_no_banco(&pool, "2026", "2026", "04").await.unwrap();
    assert_eq!(ano.len(), 12);
    let meses: Vec<&str> = ano.iter().map(|m| m.mes.as_str()).collect();
    assert_eq!(meses, ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"]);
    assert!(ano.iter().all(|m| m.ano == "2026"));

    let bases: Vec<BaseRenda> = ano.iter().map(|m| m.base).collect();
    assert_eq!(bases[0], BaseRenda::Contracheque);
    assert_eq!(bases[1], BaseRenda::Contracheque);
    assert_eq!(bases[2], BaseRenda::Nenhuma, "março passou sem contracheque");
    assert_eq!(bases[3], BaseRenda::Prevista, "abril é o mês atual");
    assert_eq!(bases[11], BaseRenda::Prevista);
    assert_eq!(ano[1].total_centavos, Some(530_000));
}

#[tokio::test]
async fn renda_do_ano_recusa_ano_malformado() {
    let pool = pool_migrado().await;
    let erro = renda_do_ano_no_banco(&pool, "abcd", "2026", "04").await.expect_err("ano com letras");
    assert_eq!(erro.codigo, CodigoErroProventos::Interno);
}

#[tokio::test]
async fn renda_do_ano_igual_a_doze_meses() {
    let pool = pool_migrado().await;

    // 1. Contracheques ativos em alguns meses (passado, atual, futuro)
    guardar_contracheque(&pool, "2026", "01", 500_000).await;
    guardar_contracheque(&pool, "2026", "06", 520_000).await;
    guardar_contracheque(&pool, "2026", "10", 540_000).await;

    // 2. Um contracheque desfeito (março)
    let contracheque_desfazer = crate::proventos::confirmar_no_banco(
        &pool,
        "2026".into(),
        "03".into(),
        480_000,
        OrigemProvento::Holerite,
        Some("C:/fixture/holerite_2026_03.pdf".into()),
        Some("c".repeat(64)),
    )
    .await
    .unwrap();
    crate::proventos::desfazer_no_banco(&pool, contracheque_desfazer.id).await.unwrap();

    // 3. Extras em meses com e sem contracheque
    extra(&pool, "2026-01-15", 15_000).await;
    extra(&pool, "2026-06-05", 22_000).await;
    extra(&pool, "2026-02-10", 30_000).await;
    extra(&pool, "2026-08-20", 18_000).await;

    // 4. Uma extra desfeita (em abril)
    let extra_desfazer = extra(&pool, "2026-04-12", 99_000).await;
    desfazer_extra_no_banco(&pool, extra_desfazer.id).await.unwrap();

    // 5. Uma extra de outro ano (2025)
    extra(&pool, "2025-06-15", 40_000).await;

    // 6. orcamento_receita com valor
    definir_prevista(&pool, 450_000).await;

    // 7. hoje no meio do ano (2026-06: passados 01-05, atual 06, futuros 07-12)
    let hoje_ano = "2026";
    let hoje_mes = "06";

    let do_ano = renda_do_ano_no_banco(&pool, "2026", hoje_ano, hoje_mes).await.unwrap();

    let mut doze_meses = Vec::with_capacity(12);
    for numero in 1..=12 {
        let mes = format!("{numero:02}");
        doze_meses.push(renda_do_mes(&pool, "2026", &mes, hoje_ano, hoje_mes).await.unwrap());
    }

    assert_eq!(do_ano.len(), 12);
    assert_eq!(doze_meses.len(), 12);

    for i in 0..12 {
        assert_eq!(do_ano[i].ano, doze_meses[i].ano, "ano no mês {}", i + 1);
        assert_eq!(do_ano[i].mes, doze_meses[i].mes, "mês no índice {}", i);
        assert_eq!(do_ano[i].contracheque_centavos, doze_meses[i].contracheque_centavos, "contracheque_centavos no mês {}", i + 1);
        assert_eq!(do_ano[i].extras_centavos, doze_meses[i].extras_centavos, "extras_centavos no mês {}", i + 1);
        assert_eq!(do_ano[i].prevista_centavos, doze_meses[i].prevista_centavos, "prevista_centavos no mês {}", i + 1);
        assert_eq!(do_ano[i].base, doze_meses[i].base, "base no mês {}", i + 1);
        assert_eq!(do_ano[i].total_centavos, doze_meses[i].total_centavos, "total_centavos no mês {}", i + 1);
    }

    assert_eq!(do_ano, doze_meses);
}

#[tokio::test]
async fn renda_do_ano_com_prevista_zero_nao_cria_base_prevista() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "07", 500_000).await;
    extra(&pool, "2026-09-10", 12_000).await;
    definir_prevista(&pool, 0).await;

    let do_ano = renda_do_ano_no_banco(&pool, "2026", "2026", "06").await.unwrap();

    for (indice, mes) in do_ano.iter().enumerate() {
        let doze = renda_do_mes(&pool, "2026", &mes.mes, "2026", "06").await.unwrap();
        assert_eq!(*mes, doze, "mês {}", indice + 1);
        assert_ne!(mes.base, BaseRenda::Prevista, "mês {}", indice + 1);
    }
}

// ---- mês sem contracheque: vale a informação mais nova entre o último contracheque e a prevista digitada ----

async fn datar_contracheque(pool: &SqlitePool, ano: &str, mes: &str, confirmado_em: &str) {
    sqlx::query("UPDATE proventos_historico SET confirmado_em = ? WHERE ano = ? AND mes = ? AND desfeito_em IS NULL")
        .bind(confirmado_em)
        .bind(ano)
        .bind(mes)
        .execute(pool)
        .await
        .expect("data fictícia do contracheque");
}

/// Regressão (10/11/2026): novembro sem contracheque usava a prevista digitada em outubro, de antes do aumento,
/// e ignorava o contracheque de outubro, guardado depois dela.
#[tokio::test]
async fn mes_atual_sem_contracheque_usa_o_ultimo_contracheque_guardado_depois_da_prevista() {
    let pool = pool_migrado().await;
    definir_prevista(&pool, 500_000).await;
    guardar_contracheque(&pool, "2026", "09", 900_000).await;
    guardar_contracheque(&pool, "2026", "10", 1_000_000).await;
    datar_contracheque(&pool, "2026", "09", "2099-01-01T00:00:00.000Z").await;
    datar_contracheque(&pool, "2026", "10", "2099-01-01T00:00:00.000Z").await;
    extra(&pool, "2026-11-06", 30_000).await;

    let ano = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(ano[10].contracheque_centavos, None, "novembro não tem contracheque");
    assert_eq!(ano[10].base, BaseRenda::UltimoContracheque);
    assert_eq!(ano[10].total_centavos, Some(1_030_000), "último contracheque (outubro) mais a extra");
    assert_eq!(ano[11].total_centavos, Some(1_000_000), "dezembro também estima pelo último contracheque");
    assert_eq!(ano[10], renda_do_mes(&pool, "2026", "11", "2026", "11").await.unwrap());

    let seguinte = renda_do_ano_no_banco(&pool, "2027", "2026", "11").await.unwrap();
    assert_eq!(seguinte[0].total_centavos, Some(1_000_000), "janeiro do ano seguinte enxerga o contracheque de 2026");
}

#[tokio::test]
async fn prevista_digitada_depois_do_ultimo_contracheque_vence() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "10", 1_000_000).await;
    datar_contracheque(&pool, "2026", "10", "2000-01-01T00:00:00.000Z").await;
    definir_prevista(&pool, 1_200_000).await;

    let ano = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(ano[10].base, BaseRenda::Prevista);
    assert_eq!(ano[10].total_centavos, Some(1_200_000));
    assert_eq!(ano[10], renda_do_mes(&pool, "2026", "11", "2026", "11").await.unwrap());
}

#[tokio::test]
async fn ultimo_contracheque_nao_inventa_receita_em_mes_passado_nem_conta_contracheque_desfeito() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "08", 800_000).await;
    guardar_contracheque(&pool, "2026", "10", 1_000_000).await;
    let outubro = crate::proventos::listar_no_banco(&pool, Some("2026".to_string()))
        .await
        .unwrap()
        .into_iter()
        .find(|l| l.mes == "10")
        .unwrap();
    crate::proventos::desfazer_no_banco(&pool, outubro.id).await.unwrap();

    let ano = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(ano[8].base, BaseRenda::Nenhuma, "setembro passou sem contracheque");
    assert_eq!(ano[8].total_centavos, None);
    assert_eq!(ano[10].total_centavos, Some(800_000), "outubro desfeito: vale agosto");
}

/// Regressão (10/11/2026): só a aba Orçamentos somava a renda extra; Visão Geral e capacidade de aporte
/// liam `renda_do_ano`, que não a trazia.
#[tokio::test]
async fn renda_do_ano_traz_a_renda_extra_ativa_de_cada_mes() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "11", 1_000_000).await;
    crate::renda_extra::adicionar_manual_no_banco(&pool, "2026", "11", 30_000, "Estorno fictício").await.unwrap();
    crate::renda_extra::adicionar_manual_no_banco(&pool, "2026", "11", 20_000, "Bico fictício").await.unwrap();
    let desfeita = crate::renda_extra::adicionar_manual_no_banco(&pool, "2026", "11", 99_000, "Engano").await.unwrap();
    crate::renda_extra::desfazer_no_banco(&pool, desfeita.id).await.unwrap();
    crate::renda_extra::adicionar_manual_no_banco(&pool, "2025", "11", 77_000, "Outro ano").await.unwrap();

    let ano = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(ano[10].renda_extra_centavos, 50_000);
    assert_eq!(ano[10].total_centavos, Some(1_000_000), "o total continua sem a renda extra; a tela soma");
    assert_eq!(ano[9].renda_extra_centavos, 0);
    assert_eq!(ano[10], renda_do_mes(&pool, "2026", "11", "2026", "11").await.unwrap());
}

#[tokio::test]
async fn regravar_mesmo_valor_da_prevista_vence_o_ultimo_contracheque() {
    let pool = pool_migrado().await;
    crate::orcamento::salvar_receita(&pool, Some(500_000)).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    guardar_contracheque(&pool, "2026", "10", 1_000_000).await;

    let antes = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(antes[10].base, BaseRenda::UltimoContracheque);
    assert_eq!(antes[10].total_centavos, Some(1_000_000));

    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::orcamento::salvar_receita(&pool, Some(500_000)).await.unwrap();

    let depois = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(depois[10].base, BaseRenda::Prevista);
    assert_eq!(depois[10].total_centavos, Some(500_000));
    assert_eq!(depois[10], renda_do_mes(&pool, "2026", "11", "2026", "11").await.unwrap());
}

#[tokio::test]
async fn desfazer_edicao_sobre_ultimo_contracheque_restaura_o_ultimo_contracheque() {
    let pool = pool_migrado().await;
    crate::orcamento::salvar_receita(&pool, Some(500_000)).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    guardar_contracheque(&pool, "2026", "10", 1_000_000).await;

    let antes = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(antes[10].base, BaseRenda::UltimoContracheque);
    assert_eq!(antes[10].total_centavos, Some(1_000_000));

    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::orcamento::salvar_receita(&pool, Some(1_200_000)).await.unwrap();
    let editado = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(editado[10].base, BaseRenda::Prevista);
    assert_eq!(editado[10].total_centavos, Some(1_200_000));

    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::orcamento::salvar_receita_com_opcoes(&pool, Some(500_000), true).await.unwrap();

    let desfeito = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(desfeito[10].base, BaseRenda::UltimoContracheque);
    assert_eq!(desfeito[10].total_centavos, Some(1_000_000));
    assert_eq!(desfeito[10], renda_do_mes(&pool, "2026", "11", "2026", "11").await.unwrap());
}

#[tokio::test]
async fn desfazer_edicao_quando_prevista_ja_vencia_mantem_a_prevista_anterior() {
    let pool = pool_migrado().await;
    guardar_contracheque(&pool, "2026", "10", 1_000_000).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::orcamento::salvar_receita(&pool, Some(500_000)).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::orcamento::salvar_receita(&pool, Some(1_200_000)).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    crate::orcamento::salvar_receita_com_opcoes(&pool, Some(500_000), true).await.unwrap();

    let desfeito = renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(desfeito[10].base, BaseRenda::Prevista);
    assert_eq!(desfeito[10].total_centavos, Some(500_000));
    assert_eq!(desfeito[10], renda_do_mes(&pool, "2026", "11", "2026", "11").await.unwrap());
}
