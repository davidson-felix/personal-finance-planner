//! Camada 1, disco protegido: o app não liga a criptografia do disco, só abre a tela do Windows que liga e guarda
//! a autodeclaração (flag em `protecao_config`, data no `protecao_log`). A URI sai daqui, nunca do renderer, e é
//! aberta pelo `OpenerExt` do lado Rust: a capability do renderer continua só com `https://` (-R5).

use super::erro::{Codigo, ProtecaoErro};

/// A única URI que o app abre fora de `https://`. Lista fechada de um item, comparada byte a byte.
pub const URI_CRIPTOGRAFIA_DO_DISPOSITIVO: &str = "ms-settings:deviceencryption";

/// Quem entrega a URI ao Windows; falso nos testes.
pub trait AbridorDeUri {
    fn abrir(&self, uri: &str) -> Result<(), ()>;
}

/// Recusa tudo que não for exatamente a URI da lista: sem normalizar caixa, espaço, sufixo ou consulta.
pub fn validar_uri(uri: &str) -> Result<&'static str, ProtecaoErro> {
    if uri == URI_CRIPTOGRAFIA_DO_DISPOSITIVO {
        Ok(URI_CRIPTOGRAFIA_DO_DISPOSITIVO)
    } else {
        Err(Codigo::UriEsquemaInvalido.into())
    }
}

/// Valida antes de tocar no abridor; falha ao abrir devolve o mesmo código, cuja mensagem ensina o caminho à mão.
pub fn abrir_configuracao(abridor: &dyn AbridorDeUri, uri: &str) -> Result<(), ProtecaoErro> {
    let uri = validar_uri(uri)?;
    abridor.abrir(uri).map_err(|()| {
        tracing::warn!(origem = "opener", "Windows não abriu a configuração do disco");
        Codigo::UriEsquemaInvalido.into()
    })
}

/// O `open_url` do lado Rust não passa pelo escopo da capability (-R5); a lista fechada acima é a única guarda.
pub struct AbridorDoSistema<'a>(pub &'a tauri::AppHandle);

impl AbridorDeUri for AbridorDoSistema<'_> {
    fn abrir(&self, uri: &str) -> Result<(), ()> {
        use tauri_plugin_opener::OpenerExt;
        self.0.opener().open_url(uri, None::<String>).map_err(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    #[derive(Default)]
    struct AbridorFalso {
        abertas: RefCell<Vec<String>>,
        falhar: bool,
    }

    impl AbridorDeUri for AbridorFalso {
        fn abrir(&self, uri: &str) -> Result<(), ()> {
            self.abertas.borrow_mut().push(uri.to_owned());
            if self.falhar {
                Err(())
            } else {
                Ok(())
            }
        }
    }

    // T-D1 do P12 com os casos do P10 item 6.
    #[test]
    fn so_ms_settings_deviceencryption_e_aceito() {
        assert_eq!(validar_uri("ms-settings:deviceencryption").unwrap(), URI_CRIPTOGRAFIA_DO_DISPOSITIVO);

        let recusadas = [
            "file:///c:/",
            "cmd.exe",
            "cmd:",
            "powershell.exe",
            "http://malicioso.com",
            "https://malicioso.com",
            "ms-settings:privacy",
            "MS-SETTINGS:deviceencryption",
            "ms-settings:DeviceEncryption",
            "ms-settings:deviceencryption ",
            " ms-settings:deviceencryption",
            "ms-settings:deviceencryption?x=1",
            "ms-settings:deviceencryption\0",
            "ms-settings:deviceencrypt1on",
            "ms-settings:",
            "",
        ];
        for uri in recusadas {
            let erro = validar_uri(uri).expect_err(uri);
            assert_eq!(erro.codigo, "URI_ESQUEMA_INVALIDO", "{uri:?}");
        }
    }

    #[test]
    fn uri_diferente_devolve_uri_esquema_invalido_sem_chamar_o_abridor() {
        let abridor = AbridorFalso::default();

        for uri in ["ms-settings:deviceencryption?x=1", "file:///", "cmd:"] {
            let erro = abrir_configuracao(&abridor, uri).unwrap_err();
            assert_eq!(erro.codigo, "URI_ESQUEMA_INVALIDO");
        }

        assert!(abridor.abertas.borrow().is_empty(), "a recusa vem antes do Windows");
    }

    #[test]
    fn abre_a_uri_da_lista_uma_vez() {
        let abridor = AbridorFalso::default();

        abrir_configuracao(&abridor, URI_CRIPTOGRAFIA_DO_DISPOSITIVO).unwrap();

        assert_eq!(*abridor.abertas.borrow(), [URI_CRIPTOGRAFIA_DO_DISPOSITIVO]);
    }

    #[test]
    fn windows_recusando_abrir_devolve_o_caminho_manual() {
        let abridor = AbridorFalso { falhar: true, ..Default::default() };

        let erro = abrir_configuracao(&abridor, URI_CRIPTOGRAFIA_DO_DISPOSITIVO).unwrap_err();

        assert_eq!(erro.codigo, "URI_ESQUEMA_INVALIDO");
        assert!(erro.mensagem.contains("Criptografia de dispositivo"), "{}", erro.mensagem);
    }
}
