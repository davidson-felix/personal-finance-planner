//! Um processo `extrator_valores --daemon` e a conversa NDJSON com ele: um
//! pedido JSON por linha no stdin, uma resposta JSON por linha no stdout
//! (contrato, Tarefa 2). Um worker atende
//! um pedido por vez — o Python é single-thread; a concorrência vem de ter
//! vários workers em [`super::pool`].

use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, BufWriter};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};

use super::senhas::SenhaPdf;

/// Versão do protocolo NDJSON. Igual a `PROTOCOLO_DAEMON` em
/// `extrator_valores.py` — sobe junto sempre que o formato mudar.
/// 2: `extrair`/`varrer` levam `senhas: [{padrao, senha}]` (senhas de PDF).
pub(crate) const PROTOCOLO_DAEMON: u32 = 2;

/// Resposta maior que isso é protocolo quebrado: sem teto, um worker que
/// nunca emite '\n' faria o app acumular memória sem limite. A maior resposta
/// legítima é a varredura completa (~600 arquivos × ~250 bytes ≈ 150 KB).
const MAX_BYTES_LINHA: u64 = 32 * 1024 * 1024;

/// Prazo para subir, importar pdfplumber/pypdf/pypdfium2 e dizer "pronto".
/// Medido ~0,5 s a frio; a folga cobre antivírus escaneando na 1ª execução.
const TIMEOUT_PRONTO: Duration = Duration::from_secs(20);

/// Sem isso cada worker abre uma janela de console preta no Windows — o
/// plugin shell do Tauri passava esse flag por nós.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Resultado de um comando que o worker executou: `Err` é falha **do
/// comando** (o worker continua saudável), não do processo.
pub(crate) type RespostaComando = Result<Value, String>;

#[derive(Debug, Clone)]
pub(crate) struct ComandoWorker {
    pub(crate) programa: PathBuf,
    pub(crate) args: Vec<String>,
}

impl ComandoWorker {
    /// O sidecar empacotado: o Tauri copia `extrator_valores.exe` para o lado
    /// do executável do app, no instalador e em `tauri dev` (conferido por
    /// `scripts/validar-instalador.ps1`). Falha em achar o exe aparece no
    /// primeiro `spawn`, com o caminho na mensagem.
    pub(crate) fn do_sidecar() -> Self {
        let programa = std::env::current_exe()
            .map(|exe| exe.with_file_name("extrator_valores.exe"))
            .unwrap_or_else(|_| PathBuf::from("extrator_valores.exe"));
        ComandoWorker { programa, args: vec!["--daemon".into()] }
    }
}

/// `senhas` só existe aqui, no stdin do daemon: nunca em argumento de linha
/// de comando nem no arquivo de cache. `Debug` de `SenhaPdf` é mascarado.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(crate) enum Pedido {
    Extrair {
        raiz: String,
        arquivo: String,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        senhas: Vec<SenhaPdf>,
    },
    Varrer {
        raiz: String,
        ano: Option<String>,
        mes: Option<String>,
        cache: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        senhas: Vec<SenhaPdf>,
    },
    Miniatura {
        arquivo: String,
        saida: String,
    },
    Versao,
}

#[derive(Debug, Deserialize)]
struct Resposta {
    id: Option<u64>,
    ok: bool,
    #[serde(default)]
    resultado: Value,
    #[serde(default)]
    erro: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Pronto {
    evento: String,
    protocolo: u32,
    versao: String,
}

/// Por que um worker deixou de ser confiável. Qualquer variante significa
/// "mate e descarte este processo" — nunca reaproveitar depois disso.
#[derive(Debug, PartialEq)]
pub(crate) enum ErroWorker {
    /// stdout fechou: o processo morreu (PDF que derruba o pdfium, falta de memória...).
    Morto,
    /// Linha que não é JSON, `id` trocado ou linha acima do teto.
    Protocolo(String),
    /// O pedido passou do prazo; o Python pode estar preso num PDF patológico.
    TempoEsgotado,
    /// Falha de leitura/escrita no pipe.
    Io(String),
}

impl std::fmt::Display for ErroWorker {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ErroWorker::Morto => write!(f, "o processo do extrator morreu"),
            ErroWorker::Protocolo(d) => write!(f, "resposta fora do protocolo: {d}"),
            ErroWorker::TempoEsgotado => write!(f, "tempo esgotado"),
            ErroWorker::Io(d) => write!(f, "falha no pipe do extrator: {d}"),
        }
    }
}

/// Confere o aviso de "pronto" e devolve a versão anunciada. Pura.
pub(crate) fn validar_pronto(linha: &[u8]) -> Result<String, String> {
    let pronto: Pronto = serde_json::from_slice(linha).map_err(|e| format!("aviso de pronto inválido: {e}"))?;
    if pronto.evento != "pronto" {
        return Err(format!("esperava o evento 'pronto', veio '{}'", pronto.evento));
    }
    if pronto.protocolo != PROTOCOLO_DAEMON {
        return Err(format!(
            "sidecar desatualizado (protocolo {}, o app espera {PROTOCOLO_DAEMON}) — rode npm run sidecar:build",
            pronto.protocolo
        ));
    }
    Ok(pronto.versao)
}

/// Lê uma linha terminada em '\n' (sem ela), com teto de tamanho.
async fn ler_linha_com_teto<R: AsyncBufRead + Unpin>(leitor: &mut R, teto: u64) -> Result<Vec<u8>, ErroWorker> {
    let mut linha = Vec::new();
    let lidos =
        (&mut *leitor).take(teto).read_until(b'\n', &mut linha).await.map_err(|e| ErroWorker::Io(e.to_string()))?;
    match linha.last() {
        Some(b'\n') => {
            linha.pop();
            Ok(linha)
        }
        _ if lidos as u64 >= teto => Err(ErroWorker::Protocolo(format!("linha passou de {teto} bytes sem quebra"))),
        _ => Err(ErroWorker::Morto),
    }
}

async fn ler_linha<R: AsyncBufRead + Unpin>(leitor: &mut R) -> Result<Vec<u8>, ErroWorker> {
    ler_linha_com_teto(leitor, MAX_BYTES_LINHA).await
}

/// Um pedido, uma resposta. Genérica sobre os pipes para ser testável com
/// `tokio::io::duplex`, sem processo de verdade.
pub(crate) async fn conversar<R, W>(
    leitor: &mut R,
    escritor: &mut W,
    id: u64,
    pedido: &Pedido,
) -> Result<RespostaComando, ErroWorker>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut json = serde_json::to_value(pedido).map_err(|e| ErroWorker::Protocolo(e.to_string()))?;
    let Some(objeto) = json.as_object_mut() else {
        return Err(ErroWorker::Protocolo("pedido não serializou como objeto".into()));
    };
    objeto.insert("id".into(), id.into());
    let mut linha = json.to_string();
    linha.push('\n');
    escritor.write_all(linha.as_bytes()).await.map_err(|e| ErroWorker::Io(e.to_string()))?;
    escritor.flush().await.map_err(|e| ErroWorker::Io(e.to_string()))?;

    let bytes = ler_linha(leitor).await?;
    let resposta: Resposta =
        serde_json::from_slice(&bytes).map_err(|e| ErroWorker::Protocolo(format!("resposta não é JSON: {e}")))?;
    // Resposta de outro pedido no pipe = conversa dessincronizada; o pool descarta o worker.
    if resposta.id != Some(id) {
        return Err(ErroWorker::Protocolo(format!("esperava id {id}, veio {:?}", resposta.id)));
    }
    if resposta.ok {
        Ok(Ok(resposta.resultado))
    } else {
        Ok(Err(resposta.erro.unwrap_or_else(|| "o extrator falhou sem mensagem".into())))
    }
}

/// Repassa o stderr do worker para o stderr do app, linha a linha. Precisa
/// ser drenado sempre: com o pipe cheio o Python bloqueia no próximo print.
fn drenar_stderr(id: u64, stderr: ChildStderr) {
    tokio::spawn(async move {
        let mut leitor = BufReader::new(stderr);
        let mut linha = Vec::new();
        loop {
            linha.clear();
            match leitor.read_until(b'\n', &mut linha).await {
                // 0 bytes ou erro = pipe fechado: o worker saiu, nada mais a drenar.
                Ok(0) | Err(_) => break,
                Ok(_) => tracing::warn!(worker = id, "{}", String::from_utf8_lossy(&linha).trim_end()),
            }
        }
    });
}

pub(crate) struct Worker {
    pub(crate) id: u64,
    escritor: BufWriter<ChildStdin>,
    leitor: BufReader<ChildStdout>,
    pub(crate) pedidos_atendidos: u32,
    pub(crate) ultimo_uso: Instant,
}

impl Worker {
    /// Sobe o processo e espera o "pronto". O `Child` volta separado: quem
    /// mata é o pool, que guarda todos num mapa — assim dá para matar até um
    /// worker emprestado no meio de um pedido (`RunEvent::Exit`).
    pub(crate) async fn iniciar(id: u64, comando: &ComandoWorker) -> Result<(Worker, Child, String), String> {
        let mut cmd = Command::new(&comando.programa);
        cmd.args(&comando.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1")
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut filho = cmd.spawn().map_err(|e| format!("não consegui iniciar {}: {e}", comando.programa.display()))?;
        let (Some(stdin), Some(stdout), Some(stderr)) = (filho.stdin.take(), filho.stdout.take(), filho.stderr.take())
        else {
            return Err("o extrator subiu sem os pipes de stdin/stdout/stderr".into());
        };
        drenar_stderr(id, stderr);

        let mut leitor = BufReader::new(stdout);
        let linha = tokio::time::timeout(TIMEOUT_PRONTO, ler_linha(&mut leitor))
            .await
            .map_err(|_| format!("o extrator não ficou pronto em {}s", TIMEOUT_PRONTO.as_secs()))?
            .map_err(|e| {
                format!("{e} ao iniciar — se o sidecar é anterior ao modo --daemon, rode npm run sidecar:build")
            })?;
        let versao = validar_pronto(&linha)?;

        let worker =
            Worker { id, escritor: BufWriter::new(stdin), leitor, pedidos_atendidos: 0, ultimo_uso: Instant::now() };
        Ok((worker, filho, versao))
    }

    pub(crate) async fn pedir(
        &mut self,
        id_pedido: u64,
        pedido: &Pedido,
        prazo: Duration,
    ) -> Result<RespostaComando, ErroWorker> {
        let resultado = tokio::time::timeout(prazo, conversar(&mut self.leitor, &mut self.escritor, id_pedido, pedido))
            .await
            .map_err(|_| ErroWorker::TempoEsgotado)?;
        self.pedidos_atendidos += 1;
        self.ultimo_uso = Instant::now();
        resultado
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{DuplexStream, ReadHalf, WriteHalf};

    type Lado = (BufReader<ReadHalf<DuplexStream>>, WriteHalf<DuplexStream>);

    /// (lado do app, lado do worker falso), ligados em memória.
    fn canos() -> (Lado, Lado) {
        let (app, worker) = tokio::io::duplex(64 * 1024);
        let (ar, aw) = tokio::io::split(app);
        let (wr, ww) = tokio::io::split(worker);
        ((BufReader::new(ar), aw), (BufReader::new(wr), ww))
    }

    /// Worker falso: lê um pedido, devolve-o em JSON e responde `resposta` crua.
    async fn responder(lado: &mut Lado, resposta: &str) -> Value {
        let pedido = ler_linha(&mut lado.0).await.unwrap();
        lado.1.write_all(resposta.as_bytes()).await.unwrap();
        lado.1.flush().await.unwrap();
        serde_json::from_slice(&pedido).unwrap()
    }

    #[tokio::test]
    async fn conversar_envia_uma_linha_com_id_e_op_e_devolve_o_resultado() {
        let ((mut ar, mut aw), mut falso) = canos();
        let falso = tokio::spawn(async move {
            responder(&mut falso, "{\"id\":7,\"ok\":true,\"resultado\":{\"março.pdf\":{\"confianca\":\"alta\"}}}\n")
                .await
        });
        let pedido = Pedido::Extrair { raiz: "C:/Área".into(), arquivo: "C:/Área/março.pdf".into(), senhas: vec![] };
        let r = conversar(&mut ar, &mut aw, 7, &pedido).await.unwrap().unwrap();
        assert_eq!(r["março.pdf"]["confianca"], "alta");
        let enviado = falso.await.unwrap();
        assert_eq!(enviado["id"], 7);
        assert_eq!(enviado["op"], "extrair");
        assert_eq!(enviado["arquivo"], "C:/Área/março.pdf");
    }

    #[tokio::test]
    async fn conversar_devolve_erro_do_comando_sem_marcar_o_worker_como_quebrado() {
        let ((mut ar, mut aw), mut falso) = canos();
        tokio::spawn(
            async move { responder(&mut falso, "{\"id\":1,\"ok\":false,\"erro\":\"MemoryError: x\"}\n").await },
        );
        let r = conversar(&mut ar, &mut aw, 1, &Pedido::Versao).await;
        assert_eq!(r, Ok(Err("MemoryError: x".to_string())));
    }

    #[tokio::test]
    async fn conversar_recusa_resposta_com_id_trocado() {
        let ((mut ar, mut aw), mut falso) = canos();
        tokio::spawn(async move { responder(&mut falso, "{\"id\":99,\"ok\":true,\"resultado\":null}\n").await });
        let r = conversar(&mut ar, &mut aw, 1, &Pedido::Versao).await;
        assert!(matches!(r, Err(ErroWorker::Protocolo(_))), "{r:?}");
    }

    #[tokio::test]
    async fn conversar_recusa_linha_que_nao_e_json() {
        let ((mut ar, mut aw), mut falso) = canos();
        tokio::spawn(async move { responder(&mut falso, "Traceback (most recent call last):\n").await });
        let r = conversar(&mut ar, &mut aw, 1, &Pedido::Versao).await;
        assert!(matches!(r, Err(ErroWorker::Protocolo(_))), "{r:?}");
    }

    #[tokio::test]
    async fn conversar_detecta_worker_morto_quando_o_stdout_fecha() {
        let ((mut ar, mut aw), falso) = canos();
        drop(falso);
        let r = conversar(&mut ar, &mut aw, 1, &Pedido::Versao).await;
        assert!(matches!(r, Err(ErroWorker::Morto) | Err(ErroWorker::Io(_))), "{r:?}");
    }

    #[tokio::test]
    async fn linha_sem_quebra_final_seguida_de_eof_e_worker_morto() {
        let mut leitor = BufReader::new(&b"{\"id\":1"[..]);
        assert_eq!(ler_linha(&mut leitor).await, Err(ErroWorker::Morto));
    }

    #[tokio::test]
    async fn linha_acima_do_teto_e_erro_de_protocolo() {
        let mut leitor = BufReader::new(&b"0123456789abcdefXYZ\n"[..]);
        assert!(matches!(ler_linha_com_teto(&mut leitor, 16).await, Err(ErroWorker::Protocolo(_))));
    }

    #[test]
    fn pedido_com_senha_leva_a_senha_no_json_mas_nunca_no_debug() {
        let senha = SenhaPdf { padrao: "claro".into(), senha: super::super::senhas::SegredoPdf::de("s3gr3d0") };
        let pedido = Pedido::Extrair { raiz: "C:/r".into(), arquivo: "C:/r/a.pdf".into(), senhas: vec![senha] };
        let json = serde_json::to_value(&pedido).unwrap();
        assert_eq!(json["senhas"], serde_json::json!([{"padrao": "claro", "senha": "s3gr3d0"}]));
        assert!(!format!("{pedido:?}").contains("s3gr3d0"));
    }

    #[test]
    fn pedido_sem_senha_nao_manda_o_campo() {
        let pedido = Pedido::Varrer { raiz: "r".into(), ano: None, mes: None, cache: None, senhas: vec![] };
        assert!(serde_json::to_value(&pedido).unwrap().get("senhas").is_none());
    }

    #[test]
    fn pedido_versao_serializa_so_com_op() {
        assert_eq!(serde_json::to_value(Pedido::Versao).unwrap(), serde_json::json!({"op": "versao"}));
    }

    #[test]
    fn validar_pronto_aceita_o_protocolo_atual_e_devolve_a_versao() {
        let linha = format!(
            "{{\"evento\":\"pronto\",\"protocolo\":{PROTOCOLO_DAEMON},\"versao\":\"extrator_valores schema=4\"}}"
        );
        assert_eq!(validar_pronto(linha.as_bytes()), Ok("extrator_valores schema=4".to_string()));
    }

    #[test]
    fn validar_pronto_recusa_protocolo_diferente_e_manda_recompilar() {
        let erro = validar_pronto(b"{\"evento\":\"pronto\",\"protocolo\":0,\"versao\":\"x\"}").unwrap_err();
        assert!(erro.contains("npm run sidecar:build"), "{erro}");
    }
}
