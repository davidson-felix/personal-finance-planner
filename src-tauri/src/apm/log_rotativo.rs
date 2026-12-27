//! Escritor do `perf.log` com rotação por tamanho, 100% local.
//!
//! O `fmt` do tracing-subscriber formata cada evento num buffer e entrega a
//! linha inteira num único `write_all` — então a rotação acontece sempre em
//! fronteira de linha. Quando a próxima linha estouraria o limite, o arquivo
//! atual vira `perf.log.1` (substituindo a geração anterior) e um `perf.log`
//! vazio é aberto: o arquivo ativo nunca passa do limite e o disco nunca
//! guarda mais que duas gerações.

use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct LogRotativo {
    caminho: PathBuf,
    limite_bytes: u64,
    estado: Mutex<Estado>,
}

struct Estado {
    arquivo: File,
    tamanho: u64,
}

impl LogRotativo {
    /// Abre (ou cria) o log em modo append, criando a pasta se faltar.
    pub fn abrir(caminho: PathBuf, limite_bytes: u64) -> io::Result<Self> {
        if let Some(pasta) = caminho.parent() {
            fs::create_dir_all(pasta)?;
        }
        let arquivo = abrir_anexando(&caminho)?;
        let tamanho = arquivo.metadata()?.len();
        Ok(Self { caminho, limite_bytes, estado: Mutex::new(Estado { arquivo, tamanho }) })
    }

    fn gravar(&self, linha: &[u8]) -> io::Result<()> {
        // Envenenamento só acontece se outra thread deu panic no meio de um
        // write — o estado continua válido (no máximo uma linha truncada).
        let mut estado = self.estado.lock().unwrap_or_else(|e| e.into_inner());
        let tamanho_linha = linha.len() as u64;
        if estado.tamanho > 0 && estado.tamanho + tamanho_linha > self.limite_bytes {
            self.rotacionar(&mut estado)?;
        }
        estado.arquivo.write_all(linha)?;
        estado.tamanho += tamanho_linha;
        Ok(())
    }

    fn rotacionar(&self, estado: &mut Estado) -> io::Result<()> {
        // No Windows o std abre com FILE_SHARE_DELETE, então renomear o
        // arquivo ainda aberto funciona. Se o `.1` estiver travado por outro
        // programa (um editor aberto nele), o limite vale mais que o histórico:
        // trunca o ativo em vez de crescer sem teto.
        if fs::rename(&self.caminho, caminho_anterior(&self.caminho)).is_ok() {
            estado.arquivo = abrir_anexando(&self.caminho)?;
        } else {
            estado.arquivo.set_len(0)?;
        }
        estado.tamanho = 0;
        Ok(())
    }
}

/// Dono único: a thread de escrita do `perf.log` (`apm::escritor_nao_bloqueante`).
impl Write for LogRotativo {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        Write::write(&mut &*self, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Write::flush(&mut &*self)
    }
}

impl Write for &LogRotativo {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.gravar(buf)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        let mut estado = self.estado.lock().unwrap_or_else(|e| e.into_inner());
        estado.arquivo.flush()
    }
}

fn abrir_anexando(caminho: &Path) -> io::Result<File> {
    OpenOptions::new().create(true).append(true).open(caminho)
}

/// `perf.log` → `perf.log.1`.
fn caminho_anterior(caminho: &Path) -> PathBuf {
    let mut nome = OsString::from(caminho.as_os_str());
    nome.push(".1");
    PathBuf::from(nome)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ler(caminho: &Path) -> String {
        fs::read_to_string(caminho).unwrap_or_default()
    }

    #[test]
    fn cria_a_pasta_e_anexa_linhas_abaixo_do_limite() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("logs").join("perf.log");
        let log = LogRotativo::abrir(caminho.clone(), 1024).unwrap();

        (&log).write_all(b"linha 1\n").unwrap();
        (&log).write_all(b"linha 2\n").unwrap();

        assert_eq!(ler(&caminho), "linha 1\nlinha 2\n");
        assert!(!caminho_anterior(&caminho).exists());
    }

    #[test]
    fn dono_unico_escreve_e_rotaciona_como_a_referencia() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("perf.log");
        let mut log = LogRotativo::abrir(caminho.clone(), 20).unwrap();

        log.write_all(b"aaaaaaaaa\n").unwrap();
        log.write_all(b"bbbbbbbbb\n").unwrap();
        log.write_all(b"ccccccccc\n").unwrap(); // 30 > 20 — rotaciona antes
        log.flush().unwrap();

        assert_eq!(ler(&caminho), "ccccccccc\n");
        assert_eq!(ler(&caminho_anterior(&caminho)), "aaaaaaaaa\nbbbbbbbbb\n");
    }

    #[test]
    fn rotaciona_para_ponto_1_quando_a_proxima_linha_estouraria_o_limite() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("perf.log");
        let log = LogRotativo::abrir(caminho.clone(), 20).unwrap();

        (&log).write_all(b"aaaaaaaaa\n").unwrap(); // 10 bytes
        (&log).write_all(b"bbbbbbbbb\n").unwrap(); // 20 bytes — ainda cabe
        (&log).write_all(b"ccccccccc\n").unwrap(); // 30 > 20 — rotaciona antes

        assert_eq!(ler(&caminho_anterior(&caminho)), "aaaaaaaaa\nbbbbbbbbb\n");
        assert_eq!(ler(&caminho), "ccccccccc\n");
    }

    #[test]
    fn segunda_rotacao_substitui_a_geracao_anterior() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("perf.log");
        let log = LogRotativo::abrir(caminho.clone(), 10).unwrap();

        for linha in [b"primeira\n", b"segunda.\n", b"terceira\n"] {
            (&log).write_all(linha).unwrap();
        }

        assert_eq!(ler(&caminho_anterior(&caminho)), "segunda.\n");
        assert_eq!(ler(&caminho), "terceira\n");
    }

    #[test]
    fn ao_reabrir_conta_o_tamanho_que_ja_estava_no_disco() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("perf.log");
        fs::write(&caminho, b"sessao anterior\n").unwrap(); // 16 bytes

        let log = LogRotativo::abrir(caminho.clone(), 20).unwrap();
        (&log).write_all(b"nova\n").unwrap(); // 21 > 20 — rotaciona

        assert_eq!(ler(&caminho_anterior(&caminho)), "sessao anterior\n");
        assert_eq!(ler(&caminho), "nova\n");
    }

    #[test]
    fn linha_maior_que_o_limite_em_arquivo_vazio_e_gravada_sem_rotacionar() {
        let dir = tempfile::tempdir().unwrap();
        let caminho = dir.path().join("perf.log");
        let log = LogRotativo::abrir(caminho.clone(), 4).unwrap();

        (&log).write_all(b"linha longa\n").unwrap();

        assert_eq!(ler(&caminho), "linha longa\n");
        assert!(!caminho_anterior(&caminho).exists());
    }
}
