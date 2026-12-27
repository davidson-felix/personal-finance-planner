pub mod atalhos;
pub mod instancia_unica;
pub mod snap;
pub mod vigia_thread;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::caminhos::{gravar_config, ler_config};
use crate::db::Db;

/// Traz a janela principal de volta — usado pelo clique simples na bandeja,
/// pelo evento de nova instância (duplo-clique no atalho) e pelo menu de contexto.
/// `unminimize` primeiro porque `show()` sozinho não desminimiza no Windows.
/// O ciclo com `set_always_on_top` fura as restrições de Foreground Lock do Windows
/// garantindo que a janela venha imediatamente para o primeiro plano visual.
pub fn mostrar(app: &AppHandle) {
    if let Some(janela) = app.get_webview_window("main") {
        let _ = janela.unminimize();
        let _ = janela.show();
        let _ = janela.set_always_on_top(true);
        let _ = janela.set_focus();
        let _ = janela.set_always_on_top(false);
    }
}

/// Sinal de vida do front: vira `true` no primeiro `apm_boot` (React montado).
static FRONT_VIVO: AtomicBool = AtomicBool::new(false);
/// Impede vigias concorrentes enquanto o front ainda não respondeu.
static VIGIA_EM_ANDAMENTO: AtomicBool = AtomicBool::new(false);
/// Folga para cold start lento (main→setup já chegou a 6 s com disco frio).
const PRAZO_FRONT: Duration = Duration::from_secs(45);
const MENSAGEM_FALHA_WEBVIEW: &str = "O Planejador não conseguiu exibir a janela: o componente WebView2 do Windows falhou ao abrir.\n\nO app vai fechar para não ficar preso na bandeja. Abra de novo pelo atalho; se continuar, reinicie o computador.";

pub fn marcar_front_vivo() {
    FRONT_VIVO.store(true, Ordering::Relaxed);
}

fn abertura_falhou(front_vivo: bool, janela_existe: bool) -> bool {
    !front_vivo || !janela_existe
}

fn reservar_vigia_em(front_vivo: &AtomicBool, em_andamento: &AtomicBool) -> bool {
    if front_vivo.load(Ordering::Relaxed) {
        return false;
    }
    em_andamento.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok()
}

fn reservar_vigia() -> bool {
    reservar_vigia_em(&FRONT_VIVO, &VIGIA_EM_ANDAMENTO)
}

/// Vigia da abertura: se o WebView2 morrer (runtime 155.0.4283.24 travava em
/// `msedge.dll`), a janela some mas o processo fica vivo na bandeja segurando
/// a instância única — o atalho só "pisca". Sem sinal do front no prazo, avisa
/// e encerra, liberando a próxima abertura. Chamado ao mostrar a janela no boot
/// e a cada nova instância; depois do primeiro sinal, é no-op.
pub fn vigiar_abertura(app: &AppHandle) {
    if !reservar_vigia() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PRAZO_FRONT).await;
        let janela_existe = app.get_webview_window("main").is_some();
        if !abertura_falhou(FRONT_VIVO.load(Ordering::Relaxed), janela_existe) {
            VIGIA_EM_ANDAMENTO.store(false, Ordering::SeqCst);
            return;
        }
        tracing::error!(janela_existe, "front não deu sinal em {PRAZO_FRONT:?}: WebView2 morto, encerrando");
        let para_sair = app.clone();
        app.dialog()
            .message(MENSAGEM_FALHA_WEBVIEW)
            .title("Planejador de Contas")
            .kind(MessageDialogKind::Error)
            .show(move |_| para_sair.exit(1));
    });
}

/// Ouvido por `src/hooks/useTravaGuard.ts` («Travar ao ir para a bandeja», Proteção).
pub(crate) const EVENTO_NA_BANDEJA: &str = "janela:na-bandeja";

/// Passo 15: fechar a janela (botão X, Alt+F4) só esconde — o app precisa
/// continuar rodando em segundo plano (mesmo motivo do app antigo: quem faz
/// isso valer a pena são os avisos/vigias que ainda rodam sem janela
/// aberta). "Sair" de verdade só existe pelo menu da bandeja, que chama
/// `app.exit()` diretamente — isso nunca dispara `CloseRequested`, então não
/// precisa de uma válvula tipo `saidaPermitida` do app antigo.
pub fn interceptar_fechamento(app: &AppHandle) {
    if let Some(janela) = app.get_webview_window("main") {
        let janela_para_esconder = janela.clone();
        janela.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = janela_para_esconder.hide();
                // O front decide se trava (`useTravaGuard`): ele já tem o PIN e a opção da Proteção em cache.
                if let Err(erro) = janela_para_esconder.emit(EVENTO_NA_BANDEJA, ()) {
                    tracing::warn!("aviso de janela na bandeja não emitido: {erro}");
                }
            }
        });
    }
}

/// Tema do ícone da janela e da bandeja. Contrato IPC estrito: o front só
/// manda e recebe `"ouro"` (padrão), `"barras"`, `"escovado"`, `"silver"` ou `"copper"`
/// (com suporte a aliases `"prata"`/`"monogram"` e `"cobre"`/`"prism"`); outro texto é recusado na
/// desserialização, antes de chegar aqui.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemaIcone {
    #[default]
    Ouro,
    Barras,
    Escovado,
    #[serde(alias = "monogram", alias = "prata")]
    Silver,
    #[serde(alias = "prism", alias = "cobre")]
    Copper,
}

impl TemaIcone {
    fn como_texto(self) -> &'static str {
        match self {
            TemaIcone::Ouro => "ouro",
            TemaIcone::Barras => "barras",
            TemaIcone::Escovado => "escovado",
            TemaIcone::Silver => "silver",
            TemaIcone::Copper => "copper",
        }
    }

    /// Valor gravado em `app_config`; texto desconhecido (de versões
    /// antigas) cai no padrão em vez de travar o boot.
    fn do_texto_gravado(texto: &str) -> Self {
        match texto {
            "barras" => TemaIcone::Barras,
            "escovado" => TemaIcone::Escovado,
            "silver" | "prata" | "monogram" => TemaIcone::Silver,
            "copper" | "cobre" | "prism" => TemaIcone::Copper,
            _ => TemaIcone::Ouro,
        }
    }
}

/// `.ico` do tema para os atalhos do Windows: nome próprio por tema (invalida
/// o cache de ícones do Explorer sem reiniciá-lo) e bytes embutidos no exe.
fn ico_do_tema(tema: TemaIcone) -> (&'static str, &'static [u8]) {
    match tema {
        TemaIcone::Ouro => ("icon-ouro.ico", include_bytes!("../../icons/icon-ouro.ico").as_slice()),
        TemaIcone::Barras => ("icon-barras.ico", include_bytes!("../../icons/icon-barras.ico").as_slice()),
        TemaIcone::Escovado => ("icon-escovado.ico", include_bytes!("../../icons/icon-escovado.ico").as_slice()),
        TemaIcone::Silver => ("icon-silver.ico", include_bytes!("../../icons/icon-silver.ico").as_slice()),
        TemaIcone::Copper => ("icon-copper.ico", include_bytes!("../../icons/icon-copper.ico").as_slice()),
    }
}

fn icones_do_tema(tema: TemaIcone) -> (&'static [u8], &'static [u8]) {
    match tema {
        TemaIcone::Ouro => (
            include_bytes!("../../icons/icon-ouro.png").as_slice(),
            include_bytes!("../../icons/icon-ouro-tray.png").as_slice(),
        ),
        TemaIcone::Barras => (
            include_bytes!("../../icons/icon-barras.png").as_slice(),
            include_bytes!("../../icons/icon-barras-tray.png").as_slice(),
        ),
        TemaIcone::Escovado => (
            include_bytes!("../../icons/icon-escovado.png").as_slice(),
            include_bytes!("../../icons/icon-escovado-tray.png").as_slice(),
        ),
        TemaIcone::Copper => (
            include_bytes!("../../icons/icon-copper.png").as_slice(),
            include_bytes!("../../icons/icon-copper-tray.png").as_slice(),
        ),
        TemaIcone::Silver => (
            include_bytes!("../../icons/icon-silver.png").as_slice(),
            include_bytes!("../../icons/icon-silver-tray.png").as_slice(),
        ),
    }
}

/// Troca o ícone da janela principal e da bandeja para o tema pedido.
/// Chamado tanto pelo comando `set_app_icon_theme` (troca em tempo real,
/// disparada pela UI) quanto no `.setup()` do app, pra aplicar o tema
/// salvo antes da janela aparecer na tela.
pub fn aplicar_tema(app: &AppHandle, tema: TemaIcone) -> Result<(), String> {
    let (bytes_janela, bytes_bandeja) = icones_do_tema(tema);

    let icone_janela =
        tauri::image::Image::from_bytes(bytes_janela).map_err(|e| format!("ícone da janela inválido: {e}"))?;
    if let Some(janela) = app.get_webview_window("main") {
        janela.set_icon(icone_janela).map_err(|e| e.to_string())?;
    }

    let icone_bandeja =
        tauri::image::Image::from_bytes(bytes_bandeja).map_err(|e| format!("ícone da bandeja inválido: {e}"))?;
    if let Some(bandeja) = app.tray_by_id("main-tray") {
        if let Err(e) = bandeja.set_icon(Some(icone_bandeja)) {
            tracing::warn!("falha ao atualizar ícone da bandeja: {e}");
        }
    }

    Ok(())
}

/// Lê `icon_theme` de `app_config` — `Ouro` quando a chave nunca foi
/// definida (mesmo padrão de `seguranca_read`/`orcamento_read`: ausência de
/// linha vira o valor-padrão, nunca erro).
pub async fn tema_salvo(pool: &SqlitePool) -> Result<TemaIcone, String> {
    Ok(ler_config(pool, "icon_theme").await?.map(|t| TemaIcone::do_texto_gravado(&t)).unwrap_or_default())
}

#[tauri::command]
pub async fn set_app_icon_theme(app: AppHandle, db: State<'_, Db>, theme: TemaIcone) -> Result<(), String> {
    aplicar_tema(&app, theme)?;
    gravar_config(&db.0, "icon_theme", theme.como_texto()).await?;
    atalhos::atualizar_em_segundo_plano(theme);
    Ok(())
}

#[tauri::command]
pub async fn icon_theme_read(db: State<'_, Db>) -> Result<TemaIcone, String> {
    tema_salvo(&db.0).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[test]
    fn abertura_falhou_so_quando_o_front_nao_deu_sinal_ou_a_janela_sumiu() {
        assert!(!abertura_falhou(true, true));
        assert!(abertura_falhou(false, true), "WebView2 morto antes do React montar");
        assert!(abertura_falhou(true, false), "janela principal destruída");
        assert!(abertura_falhou(false, false));
    }

    #[test]
    fn reservar_vigia_impede_duas_vigias_simultaneas_enquanto_front_nao_responde() {
        let front = AtomicBool::new(false);
        let em_andamento = AtomicBool::new(false);
        assert!(reservar_vigia_em(&front, &em_andamento));
        assert!(!reservar_vigia_em(&front, &em_andamento));

        assert!(reservar_vigia());
        assert!(!reservar_vigia());
        VIGIA_EM_ANDAMENTO.store(false, Ordering::SeqCst);
    }

    #[test]
    fn reservar_vigia_ignora_quando_front_ja_esta_vivo() {
        let front = AtomicBool::new(true);
        let em_andamento = AtomicBool::new(false);
        assert!(!reservar_vigia_em(&front, &em_andamento));
        assert!(!em_andamento.load(Ordering::SeqCst));
    }

    #[test]
    fn tema_icone_serializa_em_minusculas_e_recusa_texto_desconhecido() {
        assert_eq!(serde_json::to_value(TemaIcone::Ouro).unwrap(), "ouro");
        assert_eq!(serde_json::to_value(TemaIcone::Copper).unwrap(), "copper");
        assert_eq!(serde_json::to_value(TemaIcone::Silver).unwrap(), "silver");
        assert_eq!(serde_json::from_str::<TemaIcone>("\"ouro\"").unwrap(), TemaIcone::Ouro);
        assert_eq!(serde_json::to_value(TemaIcone::Barras).unwrap(), "barras");
        assert_eq!(serde_json::to_value(TemaIcone::Escovado).unwrap(), "escovado");
        assert_eq!(serde_json::from_str::<TemaIcone>("\"barras\"").unwrap(), TemaIcone::Barras);
        assert_eq!(serde_json::from_str::<TemaIcone>("\"escovado\"").unwrap(), TemaIcone::Escovado);
        assert_eq!(serde_json::from_str::<TemaIcone>("\"silver\"").unwrap(), TemaIcone::Silver);
        assert_eq!(serde_json::from_str::<TemaIcone>("\"copper\"").unwrap(), TemaIcone::Copper);
        assert_eq!(serde_json::from_str::<TemaIcone>("\"monogram\"").unwrap(), TemaIcone::Silver);
        assert_eq!(serde_json::from_str::<TemaIcone>("\"prism\"").unwrap(), TemaIcone::Copper);
        assert!(serde_json::from_str::<TemaIcone>("\"lixo\"").is_err());
    }

    #[tokio::test]
    async fn tema_salvo_sem_configuracao_devolve_ouro() {
        let pool = pool_migrado().await;
        assert_eq!(tema_salvo(&pool).await.unwrap(), TemaIcone::Ouro);
    }

    #[tokio::test]
    async fn tema_salvo_preserva_silver_gravado_antes_do_ouro_existir() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "icon_theme", "silver").await.unwrap();
        assert_eq!(tema_salvo(&pool).await.unwrap(), TemaIcone::Silver);
        gravar_config(&pool, "icon_theme", "monogram").await.unwrap();
        assert_eq!(tema_salvo(&pool).await.unwrap(), TemaIcone::Silver);
    }

    #[test]
    fn icones_de_cada_tema_sao_imagens_validas_e_o_ico_tem_assinatura() {
        for tema in [TemaIcone::Ouro, TemaIcone::Barras, TemaIcone::Escovado, TemaIcone::Silver, TemaIcone::Copper] {
            let (janela, bandeja) = icones_do_tema(tema);
            assert!(tauri::image::Image::from_bytes(janela).is_ok(), "{tema:?}: ícone da janela");
            assert!(tauri::image::Image::from_bytes(bandeja).is_ok(), "{tema:?}: ícone da bandeja");
            let (nome, ico) = ico_do_tema(tema);
            assert!(nome.ends_with(".ico"));
            assert_eq!(&ico[..4], &[0, 0, 1, 0], "{tema:?}: assinatura ICO");
        }
        assert_eq!(ico_do_tema(TemaIcone::Ouro).0, "icon-ouro.ico");
        assert_eq!(ico_do_tema(TemaIcone::Barras).0, "icon-barras.ico");
        assert_eq!(ico_do_tema(TemaIcone::Escovado).0, "icon-escovado.ico");
        assert_eq!(ico_do_tema(TemaIcone::Silver).0, "icon-silver.ico");
        assert_eq!(ico_do_tema(TemaIcone::Copper).0, "icon-copper.ico");
    }

    #[tokio::test]
    async fn tema_salvo_devolve_o_que_foi_gravado() {
        let pool = pool_migrado().await;
        for tema in [TemaIcone::Ouro, TemaIcone::Barras, TemaIcone::Escovado, TemaIcone::Silver] {
            gravar_config(&pool, "icon_theme", tema.como_texto()).await.unwrap();
            assert_eq!(tema_salvo(&pool).await.unwrap(), tema);
        }
        gravar_config(&pool, "icon_theme", "copper").await.unwrap();
        assert_eq!(tema_salvo(&pool).await.unwrap(), TemaIcone::Copper);
    }

    #[tokio::test]
    async fn tema_salvo_normaliza_valor_invalido_gravado_no_passado() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "icon_theme", "algo-que-nao-existe-mais").await.unwrap();
        assert_eq!(tema_salvo(&pool).await.unwrap(), TemaIcone::Ouro);
    }

    #[test]
    fn manifesto_tauri_define_janela_principal_invisivel_no_boot() {
        let conf_str = include_str!("../../tauri.conf.json");
        let conf: serde_json::Value = serde_json::from_str(conf_str).expect("tauri.conf.json valido");
        let windows = conf["app"]["windows"].as_array().expect("array de windows");
        let main_win = &windows[0];
        assert_eq!(
            main_win["visible"].as_bool(),
            Some(false),
            "A janela principal deve iniciar com visible: false para evitar flash no autostart/bandeja"
        );
    }
}
