//! Estado do Syncthing (sincronia dos comprovantes do celular).
//! Só lê a existência do `config.xml` e o snapshot de processos: nenhuma rede,
//! nenhum processo externo disparado pelo app.

use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EstadoSincronia {
    Rodando,
    Parado,
    SemSyncthing,
}

pub(crate) fn estado_sincronia(tem_config: bool, nomes: &[String]) -> EstadoSincronia {
    if !tem_config {
        return EstadoSincronia::SemSyncthing;
    }
    if nomes.iter().any(|n| n.eq_ignore_ascii_case("syncthing.exe")) {
        EstadoSincronia::Rodando
    } else {
        EstadoSincronia::Parado
    }
}

fn tem_config_syncthing() -> bool {
    let Some(local) = std::env::var_os("LOCALAPPDATA") else {
        return false;
    };
    Path::new(&local).join("Syncthing").join("config.xml").is_file()
}

#[tauri::command]
pub async fn caixa_estado_sincronia() -> EstadoSincronia {
    tauri::async_runtime::spawn_blocking(|| {
        let tem_config = tem_config_syncthing();
        let nomes: Vec<String> = crate::apm::memoria::listar_processos().into_iter().map(|p| p.nome).collect();
        estado_sincronia(tem_config, &nomes)
    })
    .await
    .unwrap_or(EstadoSincronia::SemSyncthing)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nomes(lista: &[&str]) -> Vec<String> {
        lista.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn sem_config_e_sem_syncthing_mesmo_com_processo_ativo() {
        assert_eq!(estado_sincronia(false, &nomes(&["syncthing.exe"])), EstadoSincronia::SemSyncthing);
    }

    #[test]
    fn reconhece_syncthing_rodando_ignorando_maiusculas() {
        assert_eq!(estado_sincronia(true, &nomes(&["explorer.exe", "SyncThing.EXE"])), EstadoSincronia::Rodando);
    }

    #[test]
    fn com_config_sem_processo_syncthing_e_parado() {
        assert_eq!(estado_sincronia(true, &nomes(&["tauri-app.exe"])), EstadoSincronia::Parado);
    }

    #[test]
    fn com_config_e_lista_vazia_e_parado() {
        assert_eq!(estado_sincronia(true, &[]), EstadoSincronia::Parado);
    }

    #[test]
    fn serializa_em_camel_case() {
        assert_eq!(serde_json::to_string(&EstadoSincronia::Rodando).unwrap(), "\"rodando\"");
        assert_eq!(serde_json::to_string(&EstadoSincronia::Parado).unwrap(), "\"parado\"");
        assert_eq!(serde_json::to_string(&EstadoSincronia::SemSyncthing).unwrap(), "\"semSyncthing\"");
    }
}
