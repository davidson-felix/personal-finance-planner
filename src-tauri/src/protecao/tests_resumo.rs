//! T-R1…T-R11 do P12 §4.7. A carteira dos testes é sintética (PETR4, IVVB11, valores redondos); o dublê só
//! existe na fronteira: variáveis de ambiente e disco, para a trava de pasta sincronizada.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, TimeZone, Utc};
use serde_json::{json, Value};

use super::*;
use crate::portfolio::ativos::{criar_logic, NovoPortfolioAtivo};
use crate::portfolio::teste::cotar;
use crate::protecao::apoio_de_teste::{parametros, pool_migrado, UM_POR_VEZ};
use crate::protecao::contrato::{AlternarCamadaRequisicao, CamadaProtecaoId};
use crate::protecao::pastas::{AmbienteReal, SistemaReal};
use crate::protecao::status::montar_status;
use crate::protecao::{alternar_camada, ProtecaoState};
use crate::seguranca::{definir_seguranca, SegurancaDefinir, Senha};

const MICRO: i64 = 1_000_000;

fn agora() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 10, 16, 12, 0, 0).single().unwrap_or_default()
}

fn posicao(tipo: &str, valor: i64) -> (String, Option<i64>) {
    (tipo.to_string(), Some(valor))
}

async fn ativo_com_valor(pool: &SqlitePool, tipo: &str, ticker: &str, valor_centavos: i64) {
    let novo = NovoPortfolioAtivo {
        tipo: tipo.into(),
        ticker: ticker.into(),
        ticker_global: None,
        quantidade_micros: MICRO,
        preco_medio_centavos: valor_centavos,
        moeda: "BRL".into(),
    };
    criar_logic(pool, novo).await.expect("ativo de teste deve gravar");
    cotar(pool, &ticker.to_uppercase(), valor_centavos, "BRL", "2026-10-01T10:00:00.000Z").await;
}

async fn carteira_sintetica(pool: &SqlitePool) {
    ativo_com_valor(pool, "acao", "PETR4", 600_000).await;
    ativo_com_valor(pool, "fii", "XPLG11", 300_000).await;
    ativo_com_valor(pool, "etf_global", "IVVB11", 100_000).await;
}

struct SemNuvem;
impl pastas::Ambiente for SemNuvem {
    fn var(&self, _nome: &str) -> Option<String> {
        None
    }
}

struct SemDisco;
impl pastas::Sistema for SemDisco {
    fn ler(&self, _caminho: &Path, _teto: u64) -> Option<Vec<u8>> {
        None
    }
    fn existe_pasta(&self, _caminho: &Path) -> bool {
        false
    }
    fn canonicalizar(&self, _caminho: &Path) -> Option<PathBuf> {
        None
    }
}

struct OneDriveFalso(HashMap<&'static str, String>);
impl pastas::Ambiente for OneDriveFalso {
    fn var(&self, nome: &str) -> Option<String> {
        self.0.get(nome).cloned()
    }
}

async fn gravar_em(pool: &SqlitePool, pasta: &Path) -> Result<ResumoIAResultadoDto, ProtecaoErro> {
    gravar(pool, pasta, Arc::new(SemNuvem), Arc::new(SemDisco), agora()).await
}

fn chaves_de(valor: &Value) -> Vec<String> {
    let mut chaves: Vec<String> = valor.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
    chaves.sort();
    chaves
}

#[tokio::test]
async fn resumo_tem_exatamente_as_chaves_do_p6_e_nenhuma_outra() {
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;

    let resumo = previa(&pool, agora()).await.unwrap();

    let json = serde_json::to_value(&resumo).unwrap();
    let esperado: Value =
        serde_json::from_str(include_str!("../../tests/fixtures/protecao/resumo-ia-esperado.json")).unwrap();
    assert_eq!(json, esperado);
    assert_eq!(
        chaves_de(&json),
        ["geradoEm", "metasProgresso", "patrimonioTotalCentavosBrl", "porClasse", "porDestino"]
    );
    for classe in json["porClasse"].as_array().unwrap() {
        assert_eq!(chaves_de(classe), ["classe", "percentualBp", "totalCentavosBrl"]);
    }
}

#[tokio::test]
async fn resumo_nao_contem_ticker_nome_de_conta_cpf_nem_cnpj() {
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;

    let texto = serde_json::to_string(&previa(&pool, agora()).await.unwrap()).unwrap();

    for proibido in ["PETR4", "XPLG11", "IVVB11", "Itaú", "Corrente"] {
        assert!(!texto.contains(proibido), "{proibido} vazou no resumo");
    }
    let cpf = regex::Regex::new(r"\d{3}\.\d{3}\.\d{3}-\d{2}").unwrap();
    let cnpj = regex::Regex::new(r"\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}").unwrap();
    assert!(!cpf.is_match(&texto) && !cnpj.is_match(&texto));
}

#[test]
fn soma_das_classes_fecha_com_o_patrimonio_total() {
    // Semente fixa (xorshift) para as 200 carteiras serem as mesmas em toda rodada.
    let mut estado: u64 = 0x2545_F491_4F6C_DD1D;
    let mut proximo = move || {
        estado ^= estado << 13;
        estado ^= estado >> 7;
        estado ^= estado << 17;
        estado
    };
    let tipos = ["acao", "fii", "tesouro_direto", "bdr", "cripto", "etf_us", "desconhecido"];
    for _ in 0..200 {
        let quantidade = (proximo() % 12) as usize;
        let posicoes: Vec<(String, Option<i64>)> = (0..quantidade)
            .map(|_| {
                let tipo = tipos[(proximo() % tipos.len() as u64) as usize];
                let valor = (proximo() % 5_000_000_000) as i64;
                (tipo.to_string(), if proximo() % 9 == 0 { None } else { Some(valor) })
            })
            .collect();

        let (total, classes) = agregar_por_classe(&posicoes).unwrap();

        assert_eq!(classes.iter().map(|c| c.total_centavos_brl).sum::<i64>(), total);
        assert!(classes.is_empty() || classes.iter().map(|c| c.percentual_bp).sum::<i64>() == BP_TOTAL);
    }
}

#[test]
fn percentuais_em_pontos_base_somam_10000_com_rateio_do_resto() {
    let (_, classes) =
        agregar_por_classe(&[posicao("acao", 100), posicao("fii", 100), posicao("cripto", 100)]).unwrap();

    let bps: Vec<i64> = classes.iter().map(|c| c.percentual_bp).collect();
    assert_eq!(bps, [3333, 3333, 3334]);
    assert_eq!(ratear_bp(&[5, 3, 2], 10), [5000, 3000, 2000]);
    assert_eq!(ratear_bp(&[1, 2], 3).iter().sum::<i64>(), BP_TOTAL);
}

#[tokio::test]
async fn carteira_vazia_gera_resumo_zerado_sem_dividir_por_zero() {
    let pool = pool_migrado(1).await;

    let resumo = previa(&pool, agora()).await.unwrap();

    assert_eq!(resumo.patrimonio_total_centavos_brl, 0);
    assert!(resumo.por_classe.is_empty() && resumo.por_destino.is_empty() && resumo.metas_progresso.is_empty());
}

#[test]
fn posicao_sem_cotacao_ou_sem_classe_fica_de_fora_e_nao_vira_zero_na_lista() {
    let (total, classes) =
        agregar_por_classe(&[("acao".into(), None), posicao("inventado", 500), posicao("acao", 0), posicao("fii", 70)])
            .unwrap();

    assert_eq!(total, 70);
    assert_eq!(classes.len(), 1);
    assert_eq!(classes[0].classe, "FIIs");
    assert_eq!(classes[0].percentual_bp, BP_TOTAL);
}

#[test]
fn soma_que_passa_do_teto_do_dominio_devolve_erro_sem_overflow() {
    let no_teto = agregar_por_classe(&[posicao("acao", TETO_CENTAVOS)]);
    assert_eq!(no_teto.unwrap().0, TETO_CENTAVOS);

    let acima = agregar_por_classe(&[posicao("acao", TETO_CENTAVOS), posicao("fii", 1)]).unwrap_err();
    assert_eq!(acima.codigo, "ERRO_INTERNO");

    let estouro = agregar_por_classe(&[posicao("acao", i64::MAX), posicao("fii", i64::MAX)]).unwrap_err();
    assert_eq!(estouro.codigo, "ERRO_INTERNO");
}

#[test]
fn campo_alheio_a_lista_e_recusado_em_qualquer_nivel() {
    let bom = json!({
        "geradoEm": "x", "patrimonioTotalCentavosBrl": 1,
        "porClasse": [{"classe": "FIIs", "totalCentavosBrl": 1, "percentualBp": 10000}],
        "porDestino": [{"destino": "d", "totalCentavosBrl": 1}],
        "metasProgresso": [{"metaId": "1", "metaNome": "n", "valorAtualCentavos": 1, "valorAlvoCentavos": 2, "percentualConcluidoBp": 5000}],
    });
    assert!(conferir_chaves(&bom).is_ok());

    for (caminho, extra) in
        [("", "ticker"), ("/porClasse/0", "ticker"), ("/porDestino/0", "conta"), ("/metasProgresso/0", "cpf")]
    {
        let mut ruim = bom.clone();
        ruim.pointer_mut(if caminho.is_empty() { "" } else { caminho }).unwrap()[extra] = json!("PETR4");
        let erro = conferir_chaves(&ruim).unwrap_err();
        assert_eq!(erro.codigo, "RESUMO_CAMPOS_PROIBIDOS", "{caminho}");
    }
    assert_eq!(conferir_chaves(&json!([])).unwrap_err().codigo, "RESUMO_CAMPOS_PROIBIDOS");
}

#[tokio::test]
async fn resumo_fica_fora_de_pasta_sincronizada() {
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let ambiente = OneDriveFalso(HashMap::from([("OneDrive", r"C:\Perfis\Teste\OneDrive".to_string())]));
    let pasta = PathBuf::from(r"C:\Perfis\Teste\OneDrive\Dados");

    let erro = gravar(&pool, &pasta, Arc::new(ambiente), Arc::new(SemDisco), agora()).await.unwrap_err();

    assert_eq!(erro.codigo, "PASTA_SINCRONIZADA_ALERTA");
    assert_eq!(caminho_gravado(&pool).await.unwrap(), None);
    let ativa: i64 =
        sqlx::query_scalar("SELECT resumo_ia_ativo FROM protecao_config").fetch_one(&pool).await.unwrap();
    assert_eq!(ativa, 0);
}

#[tokio::test]
async fn gravar_liga_a_camada_escreve_o_arquivo_e_registra_so_o_codigo() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let pasta = tempfile::tempdir().unwrap();

    let resultado = gravar_em(&pool, pasta.path()).await.unwrap();

    let arquivo = pasta.path().join(NOME_ARQUIVO);
    assert!(resultado.sucesso);
    assert_eq!(resultado.caminho_arquivo, arquivo.to_string_lossy());
    assert_eq!(resultado.tamanho_bytes, std::fs::metadata(&arquivo).unwrap().len());
    let status = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
    assert!(status.resumo_ia.ativo);
    assert_eq!(status.resumo_ia.caminho_arquivo.as_deref(), Some(resultado.caminho_arquivo.as_str()));
    let eventos: Vec<(String, String, Option<String>)> =
        sqlx::query_as("SELECT camada, acao, detalhes FROM protecao_log WHERE camada = 'resumoIA' ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(eventos.iter().any(|(_, a, d)| a == "configurar" && d.as_deref() == Some("resumo_gravado")));
    assert!(eventos.iter().all(|(_, _, d)| d.as_deref().is_none_or(|t| !t.contains('/') && !t.contains('\\'))));
}

#[tokio::test]
async fn previa_e_arquivo_gravado_tem_o_mesmo_conteudo() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let pasta = tempfile::tempdir().unwrap();

    let mostrada = serde_json::to_value(previa(&pool, agora()).await.unwrap()).unwrap();
    gravar_em(&pool, pasta.path()).await.unwrap();

    let gravado: Value = serde_json::from_slice(&std::fs::read(pasta.path().join(NOME_ARQUIVO)).unwrap()).unwrap();
    assert_eq!(gravado, mostrada);
}

#[tokio::test]
async fn gravacao_e_atomica_e_falha_ao_gravar_nao_deixa_tmp() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let pasta = tempfile::tempdir().unwrap();
    gravar_em(&pool, pasta.path()).await.unwrap();
    let antes = std::fs::read(pasta.path().join(NOME_ARQUIVO)).unwrap();

    // Pasta inexistente: a gravação falha antes de trocar qualquer coisa.
    let erro = gravar_em(&pool, &pasta.path().join("nao_existe")).await.unwrap_err();

    assert_eq!(erro.codigo, "ERRO_INTERNO");
    assert_eq!(std::fs::read(pasta.path().join(NOME_ARQUIVO)).unwrap(), antes);
    let sobras: Vec<_> = std::fs::read_dir(pasta.path())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(sobras.is_empty());
    // O caminho gravado no banco continua o do primeiro arquivo.
    assert_eq!(caminho_gravado(&pool).await.unwrap().as_deref(), pasta.path().join(NOME_ARQUIVO).to_str());
}

#[tokio::test]
async fn desligar_apaga_o_arquivo_e_grava_resumo_apagado() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let pasta = tempfile::tempdir().unwrap();
    gravar_em(&pool, pasta.path()).await.unwrap();

    desligar(&pool, agora()).await.unwrap();

    assert!(!pasta.path().join(NOME_ARQUIVO).exists());
    assert_eq!(caminho_gravado(&pool).await.unwrap(), None);
    let apagados: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM protecao_log WHERE camada = 'resumoIA' AND detalhes = 'resumo_apagado'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(apagados, 1);
    // Arquivo já ausente na hora de apagar não é erro, e camada desligada não faz nada.
    desligar(&pool, agora()).await.unwrap();
}

#[tokio::test]
async fn desligar_com_arquivo_ja_apagado_a_mao_nao_e_erro() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    let pasta = tempfile::tempdir().unwrap();
    gravar_em(&pool, pasta.path()).await.unwrap();
    std::fs::remove_file(pasta.path().join(NOME_ARQUIVO)).unwrap();

    desligar(&pool, agora()).await.unwrap();

    assert_eq!(caminho_gravado(&pool).await.unwrap(), None);
}

#[tokio::test]
async fn desligar_so_apaga_arquivo_com_o_nome_do_resumo() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    let pasta = tempfile::tempdir().unwrap();
    let alheio = pasta.path().join("planejador.db");
    std::fs::write(&alheio, b"banco").unwrap();
    // Banco adulterado: o caminho guardado aponta para outro arquivo.
    sqlx::query("UPDATE protecao_config SET resumo_ia_caminho = ?, resumo_ia_ativo = 1")
        .bind(alheio.to_string_lossy().as_ref())
        .execute(&pool)
        .await
        .unwrap();

    desligar(&pool, agora()).await.unwrap();

    assert!(alheio.exists());
    assert_eq!(caminho_gravado(&pool).await.unwrap(), None);
}

#[tokio::test]
async fn desligar_pela_camada_pede_pin_e_ligar_pela_camada_e_recusado() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(5).await;
    let dados = SegurancaDefinir { senha_nova: Senha::de("1234"), senha_atual: None };
    definir_seguranca(&pool, dados, &parametros(std::time::Duration::ZERO)).await.unwrap();
    let pasta = tempfile::tempdir().unwrap();
    gravar_em(&pool, pasta.path()).await.unwrap();
    let estado = ProtecaoState::default();
    let pedido = |ativar: bool, pin: Option<&str>| AlternarCamadaRequisicao {
        camada: CamadaProtecaoId::ResumoIA,
        ativar,
        pin: pin.map(Senha::de),
    };
    let sem_espera = parametros(std::time::Duration::ZERO);

    let ligar = alternar_camada(
        &pool,
        &estado,
        &crate::protecao::captura::SemJanela,
        pedido(true, Some("1234")),
        &sem_espera,
        agora(),
    )
    .await;
    let sem_pin = alternar_camada(
        &pool,
        &estado,
        &crate::protecao::captura::SemJanela,
        pedido(false, None),
        &sem_espera,
        agora(),
    )
    .await;
    assert_eq!(ligar.unwrap_err().codigo, "ARGUMENTO_INVALIDO");
    assert_eq!(sem_pin.unwrap_err().codigo, "PIN_OBRIGATORIO");
    assert!(pasta.path().join(NOME_ARQUIVO).exists());

    let status = alternar_camada(
        &pool,
        &estado,
        &crate::protecao::captura::SemJanela,
        pedido(false, Some("1234")),
        &sem_espera,
        agora(),
    )
    .await
    .unwrap();

    assert!(!status.resumo_ia.ativo && status.resumo_ia.caminho_arquivo.is_none());
    assert!(!pasta.path().join(NOME_ARQUIVO).exists());
}

#[test]
fn ambiente_e_disco_reais_existem_para_o_comando() {
    // O comando monta estes dois; o teste só garante que o par continua satisfazendo os traits do módulo.
    let _: (Arc<dyn pastas::Ambiente>, Arc<dyn pastas::Sistema>) = (Arc::new(AmbienteReal), Arc::new(SistemaReal));
}

#[tokio::test]
async fn atualizar_com_falha_no_log_nao_apaga_o_arquivo_que_ja_estava_ligado() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let pasta = tempfile::tempdir().unwrap();
    gravar_em(&pool, pasta.path()).await.unwrap();
    let arquivo = pasta.path().join(NOME_ARQUIVO);
    assert!(arquivo.exists());

    // O log some: o `UPDATE` da camada dispara o gatilho que o escreve e a transação inteira falha.
    sqlx::query("DROP TABLE protecao_log").execute(&pool).await.unwrap();
    let erro = gravar_em(&pool, pasta.path()).await.unwrap_err();

    assert_eq!(erro.codigo, "ERRO_INTERNO");
    assert!(arquivo.exists(), "a camada continua ligada: o arquivo que ela aponta não pode sumir");
}

#[tokio::test]
async fn primeira_gravacao_com_falha_no_log_nao_deixa_arquivo_solto() {
    let _vez = UM_POR_VEZ.lock().await;
    let pool = pool_migrado(1).await;
    carteira_sintetica(&pool).await;
    let pasta = tempfile::tempdir().unwrap();
    sqlx::query("DROP TABLE protecao_log").execute(&pool).await.unwrap();

    assert!(gravar_em(&pool, pasta.path()).await.is_err());

    assert!(!pasta.path().join(NOME_ARQUIVO).exists(), "camada desligada: nada de arquivo órfão");
}
