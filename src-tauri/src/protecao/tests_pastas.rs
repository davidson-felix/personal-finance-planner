//! T-P1…T- do P12 §4.5 e os cinco do P10 item 5. Dublê só na fronteira: variáveis de ambiente e disco.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Duration, TimeZone, Utc};

use super::*;
use crate::protecao::apoio_de_teste::pool_migrado;

const LOCAL: &str = r"C:\Perfis\Teste\AppData\Local";
const ROAMING: &str = r"C:\Perfis\Teste\AppData\Roaming";
const ONEDRIVE: &str = r"C:\Perfis\Teste\OneDrive";

#[derive(Default)]
struct AmbienteFalso(HashMap<&'static str, String>);

impl AmbienteFalso {
    fn com(mut self, nome: &'static str, valor: &str) -> Self {
        self.0.insert(nome, valor.to_string());
        self
    }
}

impl Ambiente for AmbienteFalso {
    fn var(&self, nome: &str) -> Option<String> {
        self.0.get(nome).cloned()
    }
}

/// Disco de mentira que anota cada chamada: a varredura só pode aparecer lendo.
#[derive(Default)]
struct SistemaFalso {
    arquivos: HashMap<PathBuf, Vec<u8>>,
    pastas: HashSet<PathBuf>,
    canonicos: HashMap<PathBuf, PathBuf>,
    chamadas: Mutex<Vec<&'static str>>,
}

impl SistemaFalso {
    fn arquivo(mut self, caminho: PathBuf, conteudo: &[u8]) -> Self {
        self.arquivos.insert(caminho, conteudo.to_vec());
        self
    }
    fn pasta(mut self, caminho: PathBuf) -> Self {
        self.pastas.insert(caminho);
        self
    }
    fn canonico(mut self, de: &str, para: &str) -> Self {
        self.canonicos.insert(PathBuf::from(de), PathBuf::from(para));
        self
    }
}

impl Sistema for SistemaFalso {
    fn ler(&self, caminho: &Path, teto: u64) -> Option<Vec<u8>> {
        self.chamadas.lock().unwrap().push("ler");
        let conteudo = self.arquivos.get(caminho)?;
        Some(conteudo.iter().take(teto as usize + 1).copied().collect())
    }
    fn existe_pasta(&self, caminho: &Path) -> bool {
        self.chamadas.lock().unwrap().push("existe_pasta");
        self.pastas.contains(caminho)
    }
    fn canonicalizar(&self, caminho: &Path) -> Option<PathBuf> {
        self.chamadas.lock().unwrap().push("canonicalizar");
        self.canonicos.get(caminho).cloned()
    }
}

fn info_dropbox(base: &str) -> PathBuf {
    Path::new(base).join("Dropbox").join("info.json")
}

fn config_syncthing() -> PathBuf {
    Path::new(LOCAL).join("Syncthing").join("config.xml")
}

fn nuvens(ambiente: &AmbienteFalso, sistema: &SistemaFalso, rota: &str) -> Vec<Nuvem> {
    varrer(ambiente, sistema, &[rota.to_string()]).into_iter().map(|a| a.nuvem).collect()
}

fn com_onedrive() -> AmbienteFalso {
    AmbienteFalso::default().com("OneDrive", ONEDRIVE)
}

#[test]
fn banco_dentro_de_pasta_do_onedrive_gera_alerta_com_codigo_onedrive() {
    for variavel in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        let ambiente = AmbienteFalso::default().com(variavel, ONEDRIVE);
        let achados = varrer(&ambiente, &SistemaFalso::default(), &[format!(r"{ONEDRIVE}\app\planejador.db")]);
        assert_eq!(achados.len(), 1, "{variavel}");
        assert_eq!(achados[0].nuvem.codigo(), "pasta_sincronizada_onedrive");
        assert_eq!(achados[0].caminho, format!(r"{ONEDRIVE}\app\planejador.db"));
    }
}

#[test]
fn pasta_irma_com_o_mesmo_prefixo_nao_e_confundida() {
    let sistema = SistemaFalso::default();
    assert!(nuvens(&com_onedrive(), &sistema, r"C:\Perfis\Teste\OneDrive2\dados").is_empty());
    assert!(nuvens(&com_onedrive(), &sistema, r"C:\Perfis\Teste\OneDriveX").is_empty());
    assert_eq!(nuvens(&com_onedrive(), &sistema, ONEDRIVE), vec![Nuvem::OneDrive], "a própria raiz conta como dentro");
}

#[test]
fn comparacao_ignora_caixa_barra_final_e_prefixo_estendido() {
    let sistema = SistemaFalso::default();
    for rota in [r"c:\perfis\TESTE\onedrive\app\", r"\\?\C:\Perfis\Teste\OneDrive\app", "C:/Perfis/Teste/OneDrive/app"]
    {
        assert_eq!(nuvens(&com_onedrive(), &sistema, rota), vec![Nuvem::OneDrive], "{rota}");
    }
    let raiz_estendida = AmbienteFalso::default().com("OneDrive", r"\\?\c:\perfis\teste\onedrive\");
    assert_eq!(nuvens(&raiz_estendida, &sistema, r"C:\Perfis\Teste\OneDrive\app"), vec![Nuvem::OneDrive]);
}

#[test]
fn prefixo_verbatim_nao_esconde_pasta_sincronizada() {
    // `canonicalize` do Windows devolve `\\?\`: a rota canônica tem de continuar casando com a raiz comum.
    let sistema = SistemaFalso::default().canonico(r"D:\atalho\app", r"\\?\C:\Perfis\Teste\OneDrive\app");
    assert_eq!(nuvens(&com_onedrive(), &sistema, r"D:\atalho\app"), vec![Nuvem::OneDrive]);
}

#[test]
fn caminho_com_ponto_ponto_e_resolvido_antes_de_comparar() {
    let sistema = SistemaFalso::default();
    assert_eq!(nuvens(&com_onedrive(), &sistema, r"C:\Perfis\Teste\Docs\..\OneDrive\x"), vec![Nuvem::OneDrive]);
    assert!(nuvens(&com_onedrive(), &sistema, r"C:\Perfis\Teste\OneDrive\..\Docs\x").is_empty());
}

#[test]
fn caminho_com_acento_espaco_e_emoji_funciona() {
    let raiz = "C:\\Usuários\\João da Silva\\OneDrive - Empresa 😀";
    let ambiente = AmbienteFalso::default().com("OneDriveCommercial", raiz);
    let rota = "c:\\USUÁRIOS\\joão da silva\\OneDrive - Empresa 😀\\app";
    assert_eq!(nuvens(&ambiente, &SistemaFalso::default(), rota), vec![Nuvem::OneDrive]);
}

#[test]
fn variavel_vazia_ou_ausente_nao_gera_alerta_falso() {
    let sistema = SistemaFalso::default();
    for valor in ["", "   ", "OneDrive"] {
        let ambiente = AmbienteFalso::default().com("OneDrive", valor);
        assert!(nuvens(&ambiente, &sistema, r"C:\Perfis\Teste\AppData\Roaming\app").is_empty(), "{valor:?}");
    }
    assert!(nuvens(&AmbienteFalso::default(), &sistema, r"C:\qualquer").is_empty());
}

#[test]
fn dropbox_info_json_valido_gera_alerta_e_corrompido_nao_derruba() {
    let pessoal = include_bytes!("../../tests/fixtures/protecao/dropbox-info-pessoal.json");
    let empresa = include_bytes!("../../tests/fixtures/protecao/dropbox-info-empresa.json");
    let ambiente = AmbienteFalso::default().com("APPDATA", ROAMING).com("LOCALAPPDATA", LOCAL);

    for (base, conteudo, fim) in
        [(ROAMING, &pessoal[..], r"\Dropbox"), (LOCAL, &empresa[..], r"\Dropbox (Empresa Ficticia)")]
    {
        let sistema = SistemaFalso::default().arquivo(info_dropbox(base), conteudo);
        let raizes = pastas_de_nuvem(&ambiente, &sistema);
        assert_eq!(raizes.len(), 1);
        assert!(raizes[0].raiz.ends_with(fim), "{}", raizes[0].raiz);
        assert_eq!(nuvens(&ambiente, &sistema, &format!(r"{}\app", raizes[0].raiz)), vec![Nuvem::Dropbox]);
    }

    let corrompidos: [&[u8]; 4] = [
        include_bytes!("../../tests/fixtures/protecao/dropbox-info-vazio.json"),
        include_bytes!("../../tests/fixtures/protecao/dropbox-info-truncado.json"),
        include_bytes!("../../tests/fixtures/protecao/dropbox-info-so-bom.json"),
        include_bytes!("../../tests/fixtures/protecao/dropbox-info-tipo-errado.json"),
    ];
    for conteudo in corrompidos {
        let sistema = SistemaFalso::default().arquivo(info_dropbox(ROAMING), conteudo);
        assert!(pastas_de_nuvem(&ambiente, &sistema).is_empty(), "{}", String::from_utf8_lossy(conteudo));
    }
}

#[test]
fn info_json_corrompido_nao_derruba_a_varredura() {
    // Dropbox ilegível não pode apagar o achado do OneDrive na mesma varredura.
    let ambiente = com_onedrive().com("APPDATA", ROAMING);
    let sistema = SistemaFalso::default().arquivo(info_dropbox(ROAMING), b"{\"personal\": {\"path\": ");
    assert_eq!(nuvens(&ambiente, &sistema, r"C:\Perfis\Teste\OneDrive\app"), vec![Nuvem::OneDrive]);
}

#[test]
fn syncthing_config_xml_valido_gera_alerta_e_xml_corrompido_nao_derruba() {
    let ambiente = AmbienteFalso::default().com("LOCALAPPDATA", LOCAL);
    let valido = include_bytes!("../../tests/fixtures/protecao/syncthing-config.xml");
    let sistema = SistemaFalso::default().arquivo(config_syncthing(), valido);
    let raizes: Vec<String> = pastas_de_nuvem(&ambiente, &sistema).into_iter().map(|p| p.raiz).collect();
    assert_eq!(raizes.len(), 2);
    assert!(raizes[0].ends_with(r"\Sync\Documentos") && raizes[1].ends_with(r"\Sync\Fotos"), "{raizes:?}");
    assert_eq!(nuvens(&ambiente, &sistema, &format!(r"{}\app", raizes[1])), vec![Nuvem::Syncthing]);

    let corrompidos: [&[u8]; 3] = [
        include_bytes!("../../tests/fixtures/protecao/syncthing-config-truncado.xml"),
        include_bytes!("../../tests/fixtures/protecao/syncthing-config-vazio.xml"),
        include_bytes!("../../tests/fixtures/protecao/syncthing-config-entidade-externa.xml"),
    ];
    for conteudo in corrompidos {
        let sistema = SistemaFalso::default().arquivo(config_syncthing(), conteudo);
        assert!(pastas_de_nuvem(&ambiente, &sistema).is_empty(), "{}", String::from_utf8_lossy(conteudo));
        let leituras = sistema.chamadas.lock().unwrap().iter().filter(|c| **c == "ler").count();
        assert!(leituras <= 2, "a entidade externa não abre outro arquivo");
    }
}

#[test]
fn config_xml_gigante_e_ignorado() {
    let ambiente = AmbienteFalso::default().com("LOCALAPPDATA", LOCAL);
    let mut gigante = b"<configuration><folder path=\"C:\\Perfis\\Teste\\Sync\"></folder>".to_vec();
    gigante.resize(TETO_LEITURA as usize + 10, b' ');
    gigante.extend_from_slice(b"</configuration>");
    let sistema = SistemaFalso::default().arquivo(config_syncthing(), &gigante);
    assert!(pastas_de_nuvem(&ambiente, &sistema).is_empty());
}

#[test]
fn google_drive_conta_a_pasta_do_driver_quando_existe() {
    let ambiente = AmbienteFalso::default().com("LOCALAPPDATA", LOCAL);
    let drive = Path::new(LOCAL).join("Google").join("DriveFS");
    let sistema = SistemaFalso::default().pasta(drive.clone());
    let achadas = pastas_de_nuvem(&ambiente, &sistema);
    assert_eq!(achadas, vec![PastaDeNuvem { nuvem: Nuvem::GoogleDrive, raiz: drive.to_string_lossy().into_owned() }]);
    assert!(pastas_de_nuvem(&ambiente, &SistemaFalso::default()).is_empty(), "sem a pasta, sem Drive");
}

#[test]
fn varredura_nao_move_nao_renomeia_e_nao_apaga_nada() {
    let ambiente = com_onedrive().com("APPDATA", ROAMING).com("LOCALAPPDATA", LOCAL);
    let sistema = SistemaFalso::default()
        .arquivo(info_dropbox(ROAMING), include_bytes!("../../tests/fixtures/protecao/dropbox-info-pessoal.json"));
    varrer(&ambiente, &sistema, &[format!(r"{ONEDRIVE}\app"), r"C:\fora".to_string()]);
    let chamadas = sistema.chamadas.lock().unwrap();
    assert!(!chamadas.is_empty());
    assert!(chamadas.iter().all(|c| matches!(*c, "ler" | "existe_pasta" | "canonicalizar")), "{chamadas:?}");
}

#[test]
fn rotas_verificadas_sao_as_do_p6_e_a_nao_configurada_fica_de_fora() {
    let dados = Path::new(ROAMING).join("dev.davidsonfelix.financeplanner");
    let todas = rotas(&dados, Some(r"E:\Copias".to_string()), Some(r"C:\Perfis\Teste\Contas".to_string()));
    assert_eq!(
        todas,
        vec![
            dados.join("planejador.db").to_string_lossy().into_owned(),
            dados.join("backups").to_string_lossy().into_owned(),
            r"E:\Copias".to_string(),
            r"C:\Perfis\Teste\Contas".to_string(),
        ]
    );
    let so_as_fixas = rotas(&dados, None, Some("  ".to_string()));
    assert_eq!(so_as_fixas.len(), 2, "cópia extra e documentos não configurados ficam de fora");
}

fn agora() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 10, 16, 12, 0, 0).unwrap()
}

#[test]
fn vencida_so_apos_24h_com_relogio_injetado() {
    let iso = |t: DateTime<Utc>| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    assert!(varredura_vencida(None, agora()), "nunca verificada");
    assert!(!varredura_vencida(Some(&iso(agora() - Duration::hours(24))), agora()));
    assert!(varredura_vencida(Some(&iso(agora() - Duration::hours(24) - Duration::milliseconds(1))), agora()));
    assert!(varredura_vencida(Some("lixo"), agora()), "data ilegível conta como vencida");
}

#[tokio::test]
async fn log_guarda_so_o_codigo_e_nunca_o_caminho() {
    let pool = pool_migrado(2).await;
    let estado = ProtecaoState::default();
    let rota = format!(r"{ONEDRIVE}\app\planejador.db");

    let status = verificar(
        &pool,
        &estado,
        Arc::new(com_onedrive()),
        Arc::new(SistemaFalso::default()),
        vec![rota.clone(), r"C:\fora\backups".to_string()],
        agora(),
    )
    .await
    .unwrap();

    assert_eq!(status.pastas_seguras.alerta_sincronizacao.as_deref(), Some("pasta_sincronizada_onedrive"));
    assert_eq!(status.pastas_seguras.pastas_afetadas, vec![rota]);
    assert_eq!(status.pastas_seguras.ultima_verificacao.as_deref(), Some("2026-10-16T12:00:00.000Z"));
    let detalhes: Vec<String> =
        sqlx::query_scalar("SELECT detalhes FROM protecao_log WHERE camada = 'pastasSeguras' AND acao = 'verificar'")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(detalhes, vec!["pasta_sincronizada_onedrive"]);

    let limpo = verificar(
        &pool,
        &estado,
        Arc::new(AmbienteFalso::default()),
        Arc::new(SistemaFalso::default()),
        vec![r"C:\fora".to_string()],
        agora() + Duration::minutes(1),
    )
    .await
    .unwrap();
    assert_eq!(limpo.pastas_seguras.alerta_sincronizacao, None);
    assert!(limpo.pastas_seguras.pastas_afetadas.is_empty(), "o caminho velho some da memória");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn varredura_roda_na_vaga() {
    let pool = pool_migrado(2).await;
    let presas = crate::concorrencia::ocupar_as_vagas(150).await;

    verificar(
        &pool,
        &ProtecaoState::default(),
        Arc::new(AmbienteFalso::default()),
        Arc::new(SistemaFalso::default()),
        vec![r"C:\fora".to_string()],
        agora(),
    )
    .await
    .unwrap();

    assert!(std::time::Instant::now() >= presas.liberam_em, "a varredura esperou a vaga");
    presas.devolver().await;
}

#[test]
fn boot_varre_sempre_e_depois_so_quando_vence_e_nunca_com_a_camada_desligada() {
    let recente = "2026-10-16T11:00:00.000Z";
    let velha = "2026-10-15T11:00:00.000Z";
    assert!(deve_varrer(true, true, Some(recente), agora()), "ao abrir o app, varre mesmo com varredura recente");
    assert!(!deve_varrer(false, true, Some(recente), agora()));
    assert!(deve_varrer(false, true, Some(velha), agora()));
    assert!(!deve_varrer(true, false, None, agora()), "camada desligada não varre sozinha");
    assert!(!deve_varrer(false, false, Some(velha), agora()));
}

#[test]
fn banco_em_pasta_do_google_drive_de_qualquer_unidade_gera_alerta() {
    let sistema = SistemaFalso::default();
    let sem_variaveis = AmbienteFalso::default();
    for rota in [
        r"G:\My Drive\app\planejador.db",
        r"G:\Meu Drive\app",
        r"C:\Perfis\Teste\Google Drive\app",
        r"c:\perfis\teste\MY DRIVE",
    ] {
        assert_eq!(nuvens(&sem_variaveis, &sistema, rota), vec![Nuvem::GoogleDrive], "{rota}");
    }
    // O nome tem de ser da pasta inteira, não um pedaço dele.
    assert!(nuvens(&sem_variaveis, &sistema, r"C:\Perfis\Teste\Meu Drive Pessoal\app").is_empty());
    assert!(nuvens(&sem_variaveis, &sistema, r"C:\Perfis\Teste\Drive\app").is_empty());
}
