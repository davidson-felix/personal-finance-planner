use super::*;
use crate::contrato_teste::assert_contrato;
use crate::portfolio::teste::pool_migrado;
use chrono::TimeZone;

fn http(cache_dir: &Path) -> HttpState {
    HttpState::com_client(reqwest::Client::new(), cache_dir.to_path_buf())
}

/// Cliente que nunca chega à internet: todo pedido passa por um proxy
/// local recusado (porta 9, "discard") e falha na hora.
fn http_sem_rede(cache_dir: &Path) -> HttpState {
    let client = reqwest::Client::builder().proxy(reqwest::Proxy::all("http://127.0.0.1:9").unwrap()).build().unwrap();
    HttpState::com_client(client, cache_dir.to_path_buf())
}

fn instante(texto: &str) -> DateTime<Local> {
    Local.from_local_datetime(&chrono::NaiveDateTime::parse_from_str(texto, "%Y-%m-%d %H:%M").unwrap()).unwrap()
}

fn taxa(codigo: i64, data: &str, valor: i64) -> TaxaReferencia {
    TaxaReferencia {
        codigo_sgs: codigo,
        data_referencia: data.into(),
        valor_micro_pct: valor,
        fonte_nome: format!("{FONTE_NOME} nº {codigo}"),
        fonte_url: sgs::url(
            codigo,
            NaiveDate::from_ymd_opt(2026, 9, 12).unwrap(),
            NaiveDate::from_ymd_opt(2026, 9, 27).unwrap(),
        ),
        desatualizada: false,
    }
}

fn completas(obtido_em: DateTime<Local>) -> TaxasReferencia {
    TaxasReferencia {
        cdi: Some(taxa(4389, "2026-09-24", 13_650_000)),
        poupanca: Some(taxa(195, "2026-09-24", 665_400)),
        obtido_em: obtido_em.to_rfc3339(),
    }
}

#[tokio::test]
async fn cache_de_ate_6_horas_e_lido_sem_ir_a_rede() {
    let tmp = tempfile::tempdir().unwrap();
    gravar_cache(&tmp.path().join(NOME_CACHE), &completas(instante("2026-09-27 08:00")));

    let lidas = obter(&pool_migrado().await, &http_sem_rede(tmp.path()), instante("2026-09-27 13:59")).await;
    assert_eq!(lidas.cdi.map(|t| t.valor_micro_pct), Some(13_650_000));
    assert_eq!(lidas.poupanca.map(|t| t.valor_micro_pct), Some(665_400));
}

#[test]
fn cache_vencido_ou_do_futuro_nao_vale() {
    let tmp = tempfile::tempdir().unwrap();
    let caminho = tmp.path().join(NOME_CACHE);
    gravar_cache(&caminho, &completas(instante("2026-09-27 08:00")));
    assert!(ler_cache(&caminho, instante("2026-09-27 14:00")).is_some(), "6 h exatas ainda valem");
    assert!(ler_cache(&caminho, instante("2026-09-27 14:01")).is_none());
    assert!(ler_cache(&caminho, instante("2026-09-27 07:59")).is_none(), "relógio voltou");
    std::fs::write(&caminho, "lixo").unwrap();
    assert!(ler_cache(&caminho, instante("2026-09-27 09:00")).is_none());
}

#[tokio::test]
async fn sem_rede_e_sem_cache_as_duas_ficam_indisponiveis_e_nada_vira_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let pool = pool_migrado().await;
    let taxas = obter(&pool, &http_sem_rede(tmp.path()), instante("2026-09-27 10:00")).await;
    assert_eq!((taxas.cdi, taxas.poupanca), (None, None), "sem taxa, nunca zero");
    assert!(!tmp.path().join(NOME_CACHE).exists(), "rodada vazia não vira cache");
    let linhas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM taxas_referencia").fetch_one(&pool).await.unwrap();
    assert_eq!(linhas, 0);
}

#[tokio::test]
async fn rodada_incompleta_nao_grava_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let mut so_cdi = completas(instante("2026-09-27 08:00"));
    so_cdi.poupanca = None;
    salvar_se_completa(&http(tmp.path()), &so_cdi).await;
    assert!(!tmp.path().join(NOME_CACHE).exists());
    salvar_se_completa(&http(tmp.path()), &completas(instante("2026-09-27 08:00"))).await;
    assert!(tmp.path().join(NOME_CACHE).exists());
}

#[test]
fn valor_com_mais_de_5_dias_uteis_sai_marcado_como_desatualizado() {
    let taxas = completas(instante("2026-09-27 08:00"));
    let hoje = marcar_desatualizadas(taxas.clone(), NaiveDate::from_ymd_opt(2026, 9, 27).unwrap());
    assert!(!hoje.cdi.unwrap().desatualizada);
    let semana_seguinte = marcar_desatualizadas(taxas, NaiveDate::from_ymd_opt(2026, 10, 2).unwrap());
    assert!(semana_seguinte.cdi.unwrap().desatualizada, "24/09 → 02/10: 6 dias úteis");
    assert!(semana_seguinte.poupanca.unwrap().desatualizada);
}

#[test]
fn taxa_vigente_leva_data_valor_e_url_exata() {
    let leitura = LeituraSgs {
        serie: Serie::Cdi,
        url: "https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados?formato=json&dataInicial=12/09/2026&dataFinal=27/09/2026"
            .into(),
        pontos: sgs::interpretar(Serie::Cdi, r#"[{"data":"23/09/2026","valor":"13.65"},{"data":"24/09/2026","valor":"13.70"}]"#)
            .unwrap(),
    };
    let vigente = taxa_vigente(&leitura, NaiveDate::from_ymd_opt(2026, 9, 27).unwrap()).unwrap();
    assert_eq!(vigente.data_referencia, "2026-09-24");
    assert_eq!(vigente.valor_micro_pct, 13_700_000);
    assert_eq!(vigente.fonte_nome, "Banco Central do Brasil — SGS nº 4389");
    assert_eq!(vigente.fonte_url, leitura.url);
}

#[test]
fn contrato_so_inteiros() {
    assert_contrato(
        &taxa(4389, "2026-09-24", 13_650_000),
        &["codigoSgs", "dataReferencia", "desatualizada", "fonteNome", "fonteUrl", "valorMicroPct"],
    );
    let sem_poupanca = TaxasReferencia { poupanca: None, ..completas(instante("2026-09-27 08:00")) };
    assert_contrato(&sem_poupanca, &["cdi", "obtidoEm", "poupanca"]);
    assert!(serde_json::to_value(&sem_poupanca).unwrap()["poupanca"].is_null());
}

/// Conferência manual contra o SGS de verdade:
/// `cargo test --lib taxas_referencia::tests::sgs_ao_vivo -- --ignored --nocapture`.
#[tokio::test]
#[ignore = "vai à internet"]
async fn sgs_ao_vivo() {
    // Host fora do DNS = queda do Banco Central, não regressão nossa: o portão não pode travar por isso.
    // Host que resolve mas devolve dado ruim continua reprovando abaixo.
    if std::net::ToSocketAddrs::to_socket_addrs("api.bcb.gov.br:443").is_err() {
        eprintln!("sgs_ao_vivo pulado: api.bcb.gov.br não resolve no DNS (queda externa)");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let taxas = obter(&pool_migrado().await, &http(tmp.path()), Local::now()).await;
    println!("{taxas:#?}");
    // Resolve no DNS mas o BCB falhou/devolveu vazio (intermitente): é queda externa, não regressão.
    // O parser em si é coberto pelos testes com JSON fixo acima.
    if taxas.cdi.is_none() && taxas.poupanca.is_none() {
        eprintln!("sgs_ao_vivo pulado: o BCB respondeu sem nenhuma série (queda externa)");
        return;
    }
    assert!(taxas.cdi.is_some() && taxas.poupanca.is_some());
}

#[tokio::test]
async fn leitura_do_cache_passa_pela_vaga_de_trabalho_pesado() {
    let tmp = tempfile::tempdir().unwrap();
    gravar_cache(&tmp.path().join(NOME_CACHE), &completas(instante("2026-09-27 08:00")));
    let pool = pool_migrado().await;

    let presas = crate::concorrencia::ocupar_as_vagas(300).await;
    let lidas = obter(&pool, &http_sem_rede(tmp.path()), instante("2026-09-27 10:00")).await;
    assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser lido com uma vaga em mãos");
    presas.devolver().await;
    assert_eq!(lidas.cdi.map(|t| t.valor_micro_pct), Some(13_650_000));
}

#[tokio::test]
async fn gravar_o_cache_cria_a_pasta_e_passa_pela_vaga() {
    let tmp = tempfile::tempdir().unwrap();
    let pasta = tmp.path().join("ainda").join("nao").join("existe");
    let completas = completas(instante("2026-09-27 08:00"));

    let presas = crate::concorrencia::ocupar_as_vagas(300).await;
    salvar_se_completa(&http_sem_rede(&pasta), &completas).await;
    assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser gravado com uma vaga em mãos");
    presas.devolver().await;

    assert!(ler_cache(&pasta.join(NOME_CACHE), instante("2026-09-27 09:00")).is_some());
}

#[test]
fn marcar_desatualizadas_com_data_ilegivel_marca_desatualizada() {
    for data in ["lixo", "2026-02-30"] {
        let mut t = completas(instante("2026-09-27 08:00"));
        t.cdi.as_mut().unwrap().data_referencia = data.into();
        t.poupanca.as_mut().unwrap().data_referencia = data.into();
        let marcadas = marcar_desatualizadas(t, NaiveDate::from_ymd_opt(2026, 9, 27).unwrap());
        assert!(marcadas.cdi.unwrap().desatualizada, "{data} no CDI");
        assert!(marcadas.poupanca.unwrap().desatualizada, "{data} na poupança");
    }
}
