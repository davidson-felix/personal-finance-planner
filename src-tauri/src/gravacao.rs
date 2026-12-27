//! Gravação atômica em disco compartilhada por caches e exportações.
//!
//! Grava em um arquivo `.tmp` ao lado do destino, descarrega buffers no disco
//! (`sync_all`) e renomeia sobre o arquivo final. Quedas no meio da gravação
//! nunca deixam o arquivo de destino corrompido ou cortado.

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

/// Grava bytes em um arquivo de forma atômica criando um `.tmp` ao lado,
/// sincronizando com o disco (`sync_all`) e renomeando sobre o destino.
/// Em caso de falha, qualquer `.tmp` residual é removido.
pub fn gravar_atomico(caminho: &Path, conteudo: &[u8]) -> std::io::Result<()> {
    let mut nome_tmp = caminho
        .file_name()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "caminho sem nome de arquivo"))?
        .to_os_string();
    nome_tmp.push(".tmp");
    let tmp = caminho.with_file_name(nome_tmp);

    let gravar = || -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(conteudo)?;
        f.sync_all()?;
        fs::rename(&tmp, caminho)
    };

    if let Err(e) = gravar() {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn substitui_sem_deixar_tmp() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("documento.txt");
        let tmp = dir.path().join("documento.txt.tmp");

        gravar_atomico(&caminho, b"versao 1").unwrap();
        assert_eq!(fs::read_to_string(&caminho).unwrap(), "versao 1");
        assert!(!tmp.exists(), "tmp nao pode sobrar apos sucesso");

        gravar_atomico(&caminho, b"versao 2").unwrap();
        assert_eq!(fs::read_to_string(&caminho).unwrap(), "versao 2");
        assert!(!tmp.exists(), "tmp nao pode sobrar apos substituicao");
    }

    #[test]
    fn falha_no_rename_mantem_o_arquivo_antigo() {
        let dir = tempfile::tempdir().unwrap();
        let pasta_destino = dir.path().join("pasta_destino");
        fs::create_dir_all(&pasta_destino).unwrap();
        let arquivo_interno = pasta_destino.join("teste.txt");
        fs::write(&arquivo_interno, b"conteudo intacto").unwrap();

        let tmp = dir.path().join("pasta_destino.tmp");

        // Tenta gravar sobre um diretório existente (o rename falha)
        let res = gravar_atomico(&pasta_destino, b"novo conteudo");
        assert!(res.is_err(), "gravar sobre pasta deve falhar");

        assert!(pasta_destino.is_dir(), "pasta destino deve continuar intacta");
        assert_eq!(fs::read_to_string(&arquivo_interno).unwrap(), "conteudo intacto");
        assert!(!tmp.exists(), "tmp deve ser removido apos falha no rename");
    }
}
