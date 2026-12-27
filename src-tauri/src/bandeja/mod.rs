use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;

const ID_ABRIR: &str = "abrir";
const ID_SAIR: &str = "sair";

fn abrir_janela(app: &AppHandle) {
    crate::janela::mostrar(app);
    crate::janela::vigiar_abertura(app);
}

/// Passo 15 do plano de migração: menu de contexto (Abrir/Sair), clique
/// simples pra restaurar a janela, e fechar-para-bandeja (ver
/// `janela::interceptar_fechamento`, ligado logo depois desta função no
/// `.setup()` de lib.rs). Mesma UX do app antigo (`bandeja.js`): botão X
/// nunca encerra o processo, só o item "Sair" daqui.
///
/// Nunca `panic!`/`unwrap()` aqui: um ícone padrão ausente ou corrompido não
/// pode derrubar o boot do app (`.setup()` em lib.rs), só deixar a bandeja
/// sem ícone customizado.
pub fn criar(app: &AppHandle) -> tauri::Result<()> {
    let abrir = MenuItem::with_id(app, ID_ABRIR, "Abrir Planejador de Contas", true, None::<&str>)?;
    let separador = PredefinedMenuItem::separator(app)?;
    let sair = MenuItem::with_id(app, ID_SAIR, "Sair", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&abrir, &separador, &sair])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Planejador de Contas")
        .menu(&menu)
        // Convenção do Windows: clique simples abre; o menu (botão direito)
        // já é o caminho pra "Sair", não precisa nascer junto do esquerdo.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            ID_ABRIR => abrir_janela(app),
            ID_SAIR => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                abrir_janela(tray.app_handle());
            }
        });
    match app.default_window_icon() {
        Some(icone) => builder = builder.icon(icone.clone()),
        None => tracing::warn!("ícone padrão do app ausente — bandeja criada sem ícone"),
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn bandeja_aciona_vigiar_abertura_ao_abrir_janela_pelo_menu_e_clique_esquerdo() {
        let codigo = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        assert!(
            codigo.contains("crate::janela::vigiar_abertura"),
            "bandeja deve acionar janela::vigiar_abertura ao abrir a janela"
        );
        let ocorrencias_abrir = codigo.matches("abrir_janela(").count();
        assert!(
            ocorrencias_abrir >= 2,
            "ID_ABRIR e clique esquerdo na bandeja devem usar o mesmo caminho abrir_janela() com vigiar_abertura"
        );
    }
}
