//! Provas dos comandos do item 1: ordem PIN → trava → gravação, recusa das camadas sem comando próprio e
//! as duas regras de concorrência do P10 (R-C1: nenhuma conexão presa; R-C2: as travas não se aninham).

use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use sqlx::SqlitePool;

use super::apoio_de_teste::{parametros, pool_migrado, UM_POR_VEZ};
use super::captura::SemJanela;
use super::contrato::{AlternarCamadaRequisicao, CamadaProtecaoId, InatividadeConfigDto, ProtecaoStatusDto};
use super::status::montar_status;
use super::{alternar_camada, definir_inatividade, ProtecaoState, OPERACAO_PESADA};
use crate::seguranca::{definir_seguranca, Parametros, SegurancaDefinir, Senha};

fn agora() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 10, 15, 12, 0, 0).single().unwrap_or_default()
}

fn sem_espera() -> Parametros {
    parametros(Duration::ZERO)
}

fn pedido(camada: CamadaProtecaoId, ativar: bool, pin: Option<&str>) -> AlternarCamadaRequisicao {
    AlternarCamadaRequisicao { camada, ativar, pin: pin.map(Senha::de) }
}

async fn com_pin(pin: &str) -> SqlitePool {
    let pool = pool_migrado(5).await;
    let dados = SegurancaDefinir { senha_nova: Senha::de(pin), senha_atual: None };
    definir_seguranca(&pool, dados, &sem_espera()).await.expect("PIN de teste deve gravar");
    pool
}

async fn alternar(
    pool: &SqlitePool,
    camada: CamadaProtecaoId,
    ativar: bool,
    pin: Option<&str>,
) -> Result<ProtecaoStatusDto, &'static str> {
    alternar_camada(pool, &ProtecaoState::default(), &SemJanela, pedido(camada, ativar, pin), &sem_espera(), agora())
        .await
        .map_err(|erro| erro.codigo)
}

async fn linhas_de_log(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM protecao_log").fetch_one(pool).await.unwrap()
}

#[tokio::test]
async fn ligar_nunca_pede_pin_e_o_status_ja_volta_com_a_camada_ligada() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(5).await;

    let status = alternar(&pool, CamadaProtecaoId::DiscoProtegido, true, None).await.unwrap();

    assert!(status.disco_protegido.ativo);
    assert!(status.disco_protegido.declarado_em.is_some(), "a data vem do log, não de coluna");
    assert_eq!(status.camadas_ligadas, 2);
}

#[tokio::test]
async fn desligar_sem_pin_configurado_devolve_pin_nao_configurado() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(5).await;

    let erro = alternar(&pool, CamadaProtecaoId::PastasSeguras, false, Some("1234")).await.unwrap_err();

    assert_eq!(erro, "PIN_NAO_CONFIGURADO");
    assert!(montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap().pastas_seguras.ativo);
}

#[tokio::test]
async fn desligar_sem_pin_no_pedido_devolve_pin_obrigatorio_e_nada_muda() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;
    let antes = linhas_de_log(&pool).await;

    let erro = alternar(&pool, CamadaProtecaoId::PastasSeguras, false, None).await.unwrap_err();

    assert_eq!(erro, "PIN_OBRIGATORIO");
    assert_eq!(linhas_de_log(&pool).await, antes);
    assert!(montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap().pastas_seguras.ativo);
}

#[tokio::test]
async fn pin_errado_nao_desliga_e_nao_deixa_rastro_no_log() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;
    let antes = linhas_de_log(&pool).await;

    let erro = alternar(&pool, CamadaProtecaoId::PastasSeguras, false, Some("9999")).await.unwrap_err();

    assert_eq!(erro, "PIN_INCORRETO");
    assert_eq!(linhas_de_log(&pool).await, antes);
    let detalhes: Vec<String> = sqlx::query_scalar("SELECT detalhes FROM protecao_log").fetch_all(&pool).await.unwrap();
    assert!(detalhes.iter().all(|d| !d.contains("9999") && !d.contains("1234")));
}

#[tokio::test]
async fn pin_certo_desliga_e_o_gatilho_registra() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;

    let status = alternar(&pool, CamadaProtecaoId::PastasSeguras, false, Some("1234")).await.unwrap();

    assert!(!status.pastas_seguras.ativo);
    assert_eq!(status.camadas_ligadas, 0);
    let ultima: (String, String) = sqlx::query_as(
        "SELECT acao, detalhes FROM protecao_log WHERE camada = 'pastasSeguras' ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ultima, ("desligar".to_owned(), "desligada".to_owned()));
}

#[tokio::test]
async fn desfazer_e_ligar_de_novo_sem_pin() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;
    alternar(&pool, CamadaProtecaoId::ModoPrivacidade, true, None).await.unwrap();
    alternar(&pool, CamadaProtecaoId::ModoPrivacidade, false, Some("1234")).await.unwrap();

    let status = alternar(&pool, CamadaProtecaoId::ModoPrivacidade, true, None).await.unwrap();

    assert!(status.modo_privacidade.ativo);
}

#[tokio::test]
async fn camadas_sem_comando_proprio_recusam_ligar_e_desligar_sem_gravar() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;
    let antes = linhas_de_log(&pool).await;

    // Captura (item 3) e resumo (item 10, ver `tests_resumo.rs`) saíram desta lista: têm efeito e comando próprios.
    for camada in [CamadaProtecaoId::BancoCifrado, CamadaProtecaoId::BackupCifrado] {
        for ativar in [true, false] {
            let erro = alternar(&pool, camada, ativar, Some("1234")).await.unwrap_err();
            assert_eq!(erro, "ARGUMENTO_INVALIDO", "{camada:?} ativar={ativar}");
        }
    }

    assert_eq!(linhas_de_log(&pool).await, antes);
}

#[tokio::test]
async fn camada_desconhecida_nao_desserializa() {
    let json = r#"{"camada":"camadaInventada","ativar":true}"#;

    assert!(serde_json::from_str::<AlternarCamadaRequisicao>(json).is_err());
}

#[tokio::test]
async fn pin_do_pedido_nunca_aparece_no_debug() {
    let json = r#"{"camada":"discoProtegido","ativar":false,"pin":"1234"}"#;
    let requisicao: AlternarCamadaRequisicao = serde_json::from_str(json).unwrap();

    let texto = format!("{:?}", requisicao.pin);

    assert!(!texto.contains("1234"), "{texto}");
}

#[tokio::test]
async fn pool_de_uma_conexao_aguenta_4_alternar_e_1_status_em_paralelo() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    let estado = ProtecaoState::default();
    let parametros = sem_espera();
    let clique = |camada, ativar| {
        alternar_camada(&pool, &estado, &SemJanela, pedido(camada, ativar, None), &parametros, agora())
    };

    let tudo = async {
        tokio::join!(
            clique(CamadaProtecaoId::DiscoProtegido, true),
            clique(CamadaProtecaoId::ModoPrivacidade, true),
            clique(CamadaProtecaoId::DiscoProtegido, true),
            clique(CamadaProtecaoId::ModoPrivacidade, true),
            montar_status(&pool, &estado, agora()),
        )
    };

    let (a, b, c, d, status) = tokio::time::timeout(Duration::from_secs(5), tudo)
        .await
        .expect("alguém ficou segurando a única conexão do pool (R-C1)");
    assert!([a, b, c, d].iter().all(Result::is_ok));
    assert_eq!(status.unwrap().total_camadas, 8);
}

#[tokio::test]
async fn operacao_pesada_presa_nao_impede_status_nem_alternar() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(5).await;
    let estado = ProtecaoState::default();
    let _pesada = OPERACAO_PESADA.lock().await;

    let resposta = tokio::time::timeout(Duration::from_secs(2), async {
        let alternou = alternar_camada(
            &pool,
            &estado,
            &SemJanela,
            pedido(CamadaProtecaoId::DiscoProtegido, true, None),
            &sem_espera(),
            agora(),
        )
        .await;
        let status = montar_status(&pool, &estado, agora()).await;
        (alternou, status)
    })
    .await
    .expect("status e alternar esperaram a operação pesada (R-C2)");

    assert!(resposta.0.is_ok() && resposta.1.is_ok());
}

fn minutos(minutos: i64, bandeja: bool) -> InatividadeConfigDto {
    InatividadeConfigDto { minutos, travar_na_bandeja: bandeja }
}

#[tokio::test]
async fn inatividade_aceita_1_5_e_15_minutos_e_recusa_o_resto() {
    let pool = com_pin("1234").await;

    for invalido in [0, 2, 7, 14, 16, 30, -1, -5, 1440] {
        let erro =
            definir_inatividade(&pool, &ProtecaoState::default(), minutos(invalido, false), agora()).await.unwrap_err();
        assert_eq!(erro.codigo, "ARGUMENTO_INVALIDO", "{invalido}");
    }
    let intacto: i64 =
        sqlx::query_scalar("SELECT minutos_auto_trava FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
    assert_eq!(intacto, 15, "pedido recusado não grava nada");
    for valido in [1, 5, 15] {
        let status =
            definir_inatividade(&pool, &ProtecaoState::default(), minutos(valido, false), agora()).await.unwrap();
        assert_eq!(status.bloqueio_inatividade.minutos, valido);
        let gravado: i64 =
            sqlx::query_scalar("SELECT minutos_auto_trava FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
        assert_eq!(gravado, valido, "o tempo mora na seguranca (R7 do P7), não em protecao_config");
    }
}

#[tokio::test]
async fn inatividade_desligada_nao_apaga_o_pin_nem_o_bloqueio_ao_abrir() {
    let pool = com_pin("1234").await;
    definir_inatividade(&pool, &ProtecaoState::default(), minutos(5, true), agora()).await.unwrap();
    alternar(&pool, CamadaProtecaoId::BloqueioInatividade, true, None).await.unwrap();

    let status = alternar(&pool, CamadaProtecaoId::BloqueioInatividade, false, Some("1234")).await.unwrap();

    assert!(!status.bloqueio_inatividade.ativo);
    let (ativo, minutos_gravados): (i64, i64) =
        sqlx::query_as("SELECT ativo, minutos_auto_trava FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
    assert_eq!(ativo, 1, "o PIN continua pedido ao abrir o app");
    assert_eq!(minutos_gravados, 5, "religar volta ao tempo escolhido");
}

#[tokio::test]
async fn ligar_a_camada_de_inatividade_sem_pin_e_recusado_e_nada_e_gravado() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(5).await;
    let antes = linhas_de_log(&pool).await;

    let erro = alternar(&pool, CamadaProtecaoId::BloqueioInatividade, true, None).await.unwrap_err();

    assert_eq!(erro, "PIN_NAO_CONFIGURADO", "sem PIN não há o que travar");
    assert_eq!(linhas_de_log(&pool).await, antes);
    let status = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
    assert!(!status.bloqueio_inatividade.ativo);
}

#[tokio::test]
async fn placar_nao_conta_a_inatividade_enquanto_o_pin_estiver_desligado() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;
    let ligada = alternar(&pool, CamadaProtecaoId::BloqueioInatividade, true, None).await.unwrap();
    assert!(ligada.bloqueio_inatividade.ativo);
    assert_eq!(ligada.camadas_ligadas, 2);

    // O PIN foi desligado depois: o flag continua gravado, mas nada trava, então não conta.
    sqlx::query("UPDATE seguranca SET ativo = 0 WHERE id = 1").execute(&pool).await.unwrap();
    let sem_pin = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
    assert!(!sem_pin.bloqueio_inatividade.ativo);
    assert_eq!(sem_pin.camadas_ligadas, 1);

    // Religou o PIN: a escolha que a pessoa já tinha feito volta a valer.
    sqlx::query("UPDATE seguranca SET ativo = 1 WHERE id = 1").execute(&pool).await.unwrap();
    let de_volta = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
    assert!(de_volta.bloqueio_inatividade.ativo);
    assert_eq!(de_volta.camadas_ligadas, 2);
}

#[tokio::test]
async fn inatividade_sem_pin_configurado_devolve_pin_nao_configurado() {
    let pool = pool_migrado(5).await;

    let erro = definir_inatividade(&pool, &ProtecaoState::default(), minutos(5, true), agora()).await.unwrap_err();

    assert_eq!(erro.codigo, "PIN_NAO_CONFIGURADO");
}

#[tokio::test]
async fn inatividade_grava_o_tempo_na_seguranca_e_a_bandeja_na_config() {
    let pool = com_pin("1234").await;

    let status = definir_inatividade(&pool, &ProtecaoState::default(), minutos(5, true), agora()).await.unwrap();

    assert_eq!(status.bloqueio_inatividade.minutos, 5);
    assert!(status.bloqueio_inatividade.travar_na_bandeja);
    let gravado: i64 =
        sqlx::query_scalar("SELECT minutos_auto_trava FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
    assert_eq!(gravado, 5, "o app já trava por este valor");
    let evento: String = sqlx::query_scalar(
        "SELECT detalhes FROM protecao_log WHERE camada = 'bloqueioInatividade' AND acao = 'configurar'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(evento, "travar_bandeja_ligado");
}

mod privacidade {
    use super::*;
    use crate::protecao::contrato::PrivacidadeConfigDto;
    use crate::protecao::definir_privacidade;

    async fn definir(pool: &SqlitePool, sempre: bool) -> Result<ProtecaoStatusDto, &'static str> {
        let dados = PrivacidadeConfigDto { sempre_abrir_oculto: sempre };
        definir_privacidade(pool, &ProtecaoState::default(), dados, agora()).await.map_err(|erro| erro.codigo)
    }

    #[tokio::test]
    async fn sempre_oculto_liga_com_a_camada_ligada_e_o_status_ja_volta_assim() {
        let pool = pool_migrado(5).await;
        alternar(&pool, CamadaProtecaoId::ModoPrivacidade, true, None).await.unwrap();

        let status = definir(&pool, true).await.unwrap();

        assert!(status.modo_privacidade.ativo);
        assert!(status.modo_privacidade.sempre_abrir_oculto);
    }

    #[tokio::test]
    async fn sempre_oculto_com_a_camada_desligada_e_recusado_sem_gravar() {
        let pool = pool_migrado(5).await;
        let antes = linhas_de_log(&pool).await;

        assert_eq!(definir(&pool, true).await.unwrap_err(), "ARGUMENTO_INVALIDO");
        assert_eq!(linhas_de_log(&pool).await, antes);
    }

    #[tokio::test]
    async fn desligar_a_camada_apaga_o_sempre_oculto_em_vez_de_quebrar_no_check() {
        let _um = UM_POR_VEZ.lock().await;
        let pool = com_pin("1234").await;
        alternar(&pool, CamadaProtecaoId::ModoPrivacidade, true, None).await.unwrap();
        definir(&pool, true).await.unwrap();

        let status = alternar(&pool, CamadaProtecaoId::ModoPrivacidade, false, Some("1234")).await.unwrap();

        assert!(!status.modo_privacidade.ativo);
        assert!(!status.modo_privacidade.sempre_abrir_oculto);
    }

    #[tokio::test]
    async fn desligar_o_sempre_oculto_nao_pede_pin_e_deixa_a_camada_ligada() {
        let pool = pool_migrado(5).await;
        alternar(&pool, CamadaProtecaoId::ModoPrivacidade, true, None).await.unwrap();
        definir(&pool, true).await.unwrap();

        let status = definir(&pool, false).await.unwrap();

        assert!(status.modo_privacidade.ativo);
        assert!(!status.modo_privacidade.sempre_abrir_oculto);
    }

    #[tokio::test]
    async fn o_log_guarda_so_o_codigo_da_mudanca() {
        let pool = pool_migrado(5).await;
        alternar(&pool, CamadaProtecaoId::ModoPrivacidade, true, None).await.unwrap();
        definir(&pool, true).await.unwrap();

        let ultimo: (String, String) = sqlx::query_as(
            "SELECT acao, detalhes FROM protecao_log WHERE camada = 'modoPrivacidade' ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ultimo, ("configurar".to_owned(), "sempre_oculto_ligado".to_owned()));
    }
}

// T-D7: a autodeclaração do disco é a alternância genérica; a data vem do log (R3), não de coluna.
#[tokio::test]
async fn autodeclarar_disco_grava_o_evento_e_desmarcar_grava_o_oposto() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;

    let declarado = alternar(&pool, CamadaProtecaoId::DiscoProtegido, true, None).await.unwrap();
    let desmarcado = alternar(&pool, CamadaProtecaoId::DiscoProtegido, false, Some("1234")).await.unwrap();

    assert!(declarado.disco_protegido.ativo);
    assert!(declarado.disco_protegido.declarado_em.is_some());
    assert!(!desmarcado.disco_protegido.ativo);
    assert_eq!(desmarcado.disco_protegido.declarado_em, None, "desmarcado não mostra data antiga");
    let eventos: Vec<(String, String)> = sqlx::query_as(
        "SELECT acao, detalhes FROM protecao_log WHERE camada = 'discoProtegido' AND acao IN ('ligar','desligar') ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(eventos, [("ligar".to_owned(), "ligada".to_owned()), ("desligar".to_owned(), "desligada".to_owned())]);
}

/// T-A6: o freio de força bruta é uma fila — duas tentativas erradas ao mesmo tempo levam 2 × a espera.
#[tokio::test]
async fn tentativas_erradas_em_paralelo_esperam_uma_depois_da_outra() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;
    let espera = Duration::from_millis(300);
    let freio = parametros(espera);
    let estado = ProtecaoState::default();
    let errado = || pedido(CamadaProtecaoId::DiscoProtegido, false, Some("0000"));

    let inicio = std::time::Instant::now();
    let (a, b) = tokio::join!(
        alternar_camada(&pool, &estado, &SemJanela, errado(), &freio, agora()),
        alternar_camada(&pool, &estado, &SemJanela, errado(), &freio, agora()),
    );
    let gasto = inicio.elapsed();

    assert_eq!(a.unwrap_err().codigo, "PIN_INCORRETO");
    assert_eq!(b.unwrap_err().codigo, "PIN_INCORRETO");
    assert!(gasto >= espera * 2, "as duas tentativas não esperaram em fila: {gasto:?}");
}

/// T-A8: repetir o estado que a camada já tem não escreve no log.
#[tokio::test]
async fn ligar_camada_ja_ligada_e_desligar_camada_ja_desligada_nao_geram_log() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = com_pin("1234").await;

    alternar(&pool, CamadaProtecaoId::DiscoProtegido, true, None).await.unwrap();
    let depois_de_ligar = linhas_de_log(&pool).await;
    alternar(&pool, CamadaProtecaoId::DiscoProtegido, true, None).await.unwrap();
    assert_eq!(linhas_de_log(&pool).await, depois_de_ligar, "ligar de novo gravou no log");

    alternar(&pool, CamadaProtecaoId::DiscoProtegido, false, Some("1234")).await.unwrap();
    let depois_de_desligar = linhas_de_log(&pool).await;
    assert!(depois_de_desligar > depois_de_ligar, "desligar de verdade tem de registrar");
    alternar(&pool, CamadaProtecaoId::DiscoProtegido, false, Some("1234")).await.unwrap();
    assert_eq!(linhas_de_log(&pool).await, depois_de_desligar, "desligar de novo gravou no log");
}
