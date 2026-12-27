#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
//! Contracheque de pagamento do ano (L6): soma da decomposição lida pelo extrator. Valores fictícios, nenhum dado real.

use sqlx::SqlitePool;

use super::contracheque::contracheque_do_ano_no_banco;
use super::tipos::{ContrachequeDoAnoDto, MesDoContrachequeDto, MesForaDoContrachequeDto, MotivoMesFora, RubricaDoContrachequeDto};
use crate::contrato_teste::assert_contrato;
use crate::proventos::tipos::OrigemProvento;

const HASH: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const PASTA: &str = "proventos/contracheques de pagamento";

async fn pool_migrado() -> SqlitePool {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect("sqlite::memory:")
        .await
        .expect("pool sqlite em memória deve abrir");
    sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
    pool
}

fn decomposicao(bruto: Option<i64>, descontos: Option<i64>, categorias: [i64; 4]) -> String {
    let campo = |v: Option<i64>| v.map_or("null".to_string(), |n| n.to_string());
    format!(
        r#"{{"brutoCentavos":{},"descontosCentavos":{},"saudeCentavos":{},"emprestimoCentavos":{},
        "previdenciaCentavos":{},"impostoCentavos":{},
        "rubricas":[{{"nome":"PLANO DE SAUDE","categoria":"saude","valorCentavos":{}}}]}}"#,
        campo(bruto),
        campo(descontos),
        categorias[0],
        categorias[1],
        categorias[2],
        categorias[3],
        categorias[0],
    )
}

/// Decomposição que fecha: bruto 10.000,00 − descontos 3.000,00 = líquido 7.000,00, e as quatro categorias somam os descontos.
fn decomposicao_que_fecha() -> String {
    decomposicao(Some(1_000_000), Some(300_000), [40_000, 60_000, 100_000, 100_000])
}

/// Contracheque guardado com arquivo (origem `holerite`), como a Caixa de entrada grava.
async fn guardar_holerite(pool: &SqlitePool, mes: &str, liquido: i64) {
    crate::proventos::confirmar_no_banco(
        pool,
        "2026".into(),
        mes.into(),
        liquido,
        OrigemProvento::Holerite,
        Some(format!("C:/fixture/holerite_2026_{mes}.pdf")),
        Some(HASH.into()),
    )
    .await
    .expect("contracheque fictício deve ser guardado");
}

async fn guardar_manual(pool: &SqlitePool, mes: &str, liquido: i64) {
    sqlx::query(
        "INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem) VALUES ('2026', ?, ?, 'manual')",
    )
    .bind(mes)
    .bind(liquido)
    .execute(pool)
    .await
    .expect("contracheque manual fictício deve ser guardado");
}

/// Linha do cache do extrator, como o schema 15 grava.
async fn ler_arquivo(pool: &SqlitePool, arquivo: &str, mes: &str, liquido: i64, json: Option<&str>) {
    sqlx::query(
        "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, \
         arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
         VALUES (?, NULL, 'alta', 1, 15, ?, ?, ?, '2026', ?)",
    )
    .bind(format!("{PASTA}/{arquivo}"))
    .bind(arquivo)
    .bind(liquido)
    .bind(mes)
    .bind(json)
    .execute(pool)
    .await
    .expect("leitura fictícia do extrator");
}

async fn mes_que_fecha(pool: &SqlitePool, mes: &str) {
    guardar_holerite(pool, mes, 700_000).await;
    ler_arquivo(pool, &format!("holerite_2026_{mes}.pdf"), mes, 700_000, Some(&decomposicao_que_fecha())).await;
}

async fn do_ano(pool: &SqlitePool) -> ContrachequeDoAnoDto {
    contracheque_do_ano_no_banco(pool, "2026").await.expect("contracheque do ano")
}

fn fora(mes: &str, motivo: MotivoMesFora) -> MesForaDoContrachequeDto {
    MesForaDoContrachequeDto { mes: mes.into(), motivo }
}

#[tokio::test]
async fn soma_um_mes_com_decomposicao_e_leva_as_rubricas() {
    let pool = pool_migrado().await;
    mes_que_fecha(&pool, "05").await;

    let dto = do_ano(&pool).await;

    assert_eq!(
        dto.meses,
        vec![MesDoContrachequeDto {
            mes: "05".into(),
            bruto_centavos: 1_000_000,
            descontos_centavos: 300_000,
            liquido_centavos: 700_000,
            saude_centavos: 40_000,
            emprestimo_centavos: 60_000,
            previdencia_centavos: 100_000,
            imposto_centavos: 100_000,
            outros_centavos: 0,
            rubricas: vec![RubricaDoContrachequeDto {
                nome: "PLANO DE SAUDE".into(),
                categoria: "saude".into(),
                valor_centavos: 40_000
            }],
        }]
    );
    assert!(dto.meses_fora.is_empty());
}

#[tokio::test]
async fn devolve_os_meses_em_ordem_do_calendario() {
    let pool = pool_migrado().await;
    mes_que_fecha(&pool, "11").await;
    mes_que_fecha(&pool, "02").await;

    let meses: Vec<String> = do_ano(&pool).await.meses.into_iter().map(|m| m.mes).collect();

    assert_eq!(meses, ["02", "11"]);
}

#[tokio::test]
async fn outros_descontos_e_o_que_sobra_depois_das_quatro_categorias() {
    let pool = pool_migrado().await;
    guardar_holerite(&pool, "03", 550_000).await;
    let json = decomposicao(Some(1_000_000), Some(450_000), [30_000, 100_000, 150_000, 100_000]);
    ler_arquivo(&pool, "holerite_2026_03.pdf", "03", 550_000, Some(&json)).await;

    let dto = do_ano(&pool).await;

    assert_eq!(dto.meses.len(), 1);
    assert_eq!(dto.meses[0].outros_centavos, 70_000);
}

#[tokio::test]
async fn contracheque_sem_decomposicao_fica_fora_e_e_contado_como_sem_leitura() {
    let pool = pool_migrado().await;
    mes_que_fecha(&pool, "05").await;
    guardar_holerite(&pool, "04", 700_000).await;
    ler_arquivo(&pool, "holerite_2026_04.pdf", "04", 700_000, None).await;

    let dto = do_ano(&pool).await;

    assert_eq!(dto.meses.iter().map(|m| m.mes.as_str()).collect::<Vec<_>>(), ["05"]);
    assert_eq!(dto.meses_fora, vec![fora("04", MotivoMesFora::SemLeitura)]);
}

#[tokio::test]
async fn mes_guardado_sem_arquivo_lido_vai_para_sem_leitura() {
    let pool = pool_migrado().await;
    guardar_manual(&pool, "01", 500_000).await; // digitado à mão
    guardar_holerite(&pool, "02", 500_000).await; // arquivo nunca lido

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert_eq!(dto.meses_fora, vec![fora("01", MotivoMesFora::SemLeitura), fora("02", MotivoMesFora::SemLeitura)]);
}

#[tokio::test]
async fn mes_sem_contracheque_guardado_nao_aparece_nem_como_fora() {
    let pool = pool_migrado().await;
    ler_arquivo(&pool, "holerite_2026_06.pdf", "06", 700_000, Some(&decomposicao_que_fecha())).await;

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert!(dto.meses_fora.is_empty());
}

#[tokio::test]
async fn bruto_ou_descontos_nao_lidos_contam_como_sem_leitura() {
    let pool = pool_migrado().await;
    guardar_holerite(&pool, "07", 700_000).await;
    let json = decomposicao(None, Some(300_000), [30_000, 100_000, 150_000, 100_000]);
    ler_arquivo(&pool, "holerite_2026_07.pdf", "07", 700_000, Some(&json)).await;

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert_eq!(dto.meses_fora, vec![fora("07", MotivoMesFora::SemLeitura)]);
}

#[tokio::test]
async fn json_que_nao_e_objeto_conta_como_sem_leitura() {
    let pool = pool_migrado().await;
    guardar_holerite(&pool, "08", 700_000).await;
    ler_arquivo(&pool, "holerite_2026_08.pdf", "08", 700_000, Some("[]")).await;

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert_eq!(dto.meses_fora, vec![fora("08", MotivoMesFora::SemLeitura)]);
}

#[tokio::test]
async fn conta_que_nao_fecha_fica_fora_como_nao_confere() {
    let pool = pool_migrado().await;
    // bruto − descontos = 674.950, mas o contracheque guardado diz 600.000.
    guardar_holerite(&pool, "09", 650_000).await;
    ler_arquivo(&pool, "holerite_2026_09.pdf", "09", 650_000, Some(&decomposicao_que_fecha())).await;
    // categorias (700.000) maiores que os descontos (525.050): «outros» seria negativo.
    guardar_holerite(&pool, "10", 700_000).await;
    let json = decomposicao(Some(1_000_000), Some(300_000), [300_000, 100_000, 150_000, 150_000]);
    ler_arquivo(&pool, "holerite_2026_10.pdf", "10", 700_000, Some(&json)).await;

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert_eq!(dto.meses_fora, vec![fora("09", MotivoMesFora::NaoConfere), fora("10", MotivoMesFora::NaoConfere)]);
}

#[tokio::test]
async fn copia_do_mesmo_contracheque_conta_uma_vez() {
    let pool = pool_migrado().await;
    guardar_holerite(&pool, "05", 700_000).await;
    let json = decomposicao_que_fecha();
    ler_arquivo(&pool, "holerite_2026_05.pdf", "05", 700_000, Some(&json)).await;
    ler_arquivo(&pool, "holerite_2026_05 (1).pdf", "05", 700_000, Some(&json)).await;

    let dto = do_ano(&pool).await;

    assert_eq!(dto.meses.len(), 1);
    assert_eq!(dto.meses[0].bruto_centavos, 1_000_000);
    assert_eq!(dto.meses[0].rubricas.len(), 1);
}

#[tokio::test]
async fn leitura_com_liquido_diferente_do_guardado_nao_e_juntada() {
    let pool = pool_migrado().await;
    guardar_holerite(&pool, "05", 700_000).await;
    ler_arquivo(&pool, "holerite_2026_05.pdf", "05", 650_000, Some(&decomposicao_que_fecha())).await;

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert_eq!(dto.meses_fora, vec![fora("05", MotivoMesFora::SemLeitura)]);
}

#[tokio::test]
async fn contracheque_desfeito_nao_entra() {
    let pool = pool_migrado().await;
    mes_que_fecha(&pool, "05").await;
    let id: i64 = sqlx::query_scalar("SELECT id FROM proventos_historico WHERE mes = '05' AND desfeito_em IS NULL")
        .fetch_one(&pool)
        .await
        .expect("id do contracheque");
    crate::proventos::desfazer_no_banco(&pool, id).await.expect("desfazer");

    let dto = do_ano(&pool).await;

    assert!(dto.meses.is_empty());
    assert!(dto.meses_fora.is_empty());
}

#[tokio::test]
async fn outro_ano_nao_entra() {
    let pool = pool_migrado().await;
    mes_que_fecha(&pool, "05").await;

    let dto = contracheque_do_ano_no_banco(&pool, "2025").await.expect("contracheque de 2025");

    assert!(dto.meses.is_empty());
    assert!(dto.meses_fora.is_empty());
}

#[tokio::test]
async fn ano_malformado_e_recusado() {
    let pool = pool_migrado().await;
    for ano in ["", "26", "2026-05", "abcd", "2026'; DROP TABLE valores_extraidos;--"] {
        assert!(contracheque_do_ano_no_banco(&pool, ano).await.is_err(), "ano {ano:?} deveria ser recusado");
    }
}

#[test]
fn dtos_tem_exatamente_as_chaves_do_contrato() {
    let mes = || MesDoContrachequeDto {
        mes: "05".into(),
        bruto_centavos: 3,
        descontos_centavos: 1,
        liquido_centavos: 2,
        saude_centavos: 0,
        emprestimo_centavos: 0,
        previdencia_centavos: 0,
        imposto_centavos: 0,
        outros_centavos: 1,
        rubricas: vec![RubricaDoContrachequeDto { nome: "X".into(), categoria: "saude".into(), valor_centavos: 1 }],
    };
    assert_contrato(
        &ContrachequeDoAnoDto { meses: vec![mes()], meses_fora: vec![fora("04", MotivoMesFora::SemLeitura)] },
        &["meses", "mesesFora"],
    );
    assert_contrato(
        &mes(),
        &[
            "mes",
            "brutoCentavos",
            "descontosCentavos",
            "liquidoCentavos",
            "saudeCentavos",
            "emprestimoCentavos",
            "previdenciaCentavos",
            "impostoCentavos",
            "outrosCentavos",
            "rubricas",
        ],
    );
    assert_contrato(
        &RubricaDoContrachequeDto { nome: "X".into(), categoria: "saude".into(), valor_centavos: 1 },
        &["nome", "categoria", "valorCentavos"],
    );
    assert_contrato(&fora("04", MotivoMesFora::NaoConfere), &["mes", "motivo"]);
    assert_eq!(serde_json::to_value(MotivoMesFora::SemLeitura).unwrap(), "sem_leitura");
    assert_eq!(serde_json::to_value(MotivoMesFora::NaoConfere).unwrap(), "nao_confere");
}
