//! Pool de workers `extrator_valores --daemon`. Mantém processos Python
//! aquecidos entre pedidos em vez de pagar ~330–490 ms de CreateProcess +
//! imports a cada PDF (medição.
//!
//! Regras: no máximo `MAX_WORKERS` processos vivos; cada um atende um pedido
//! por vez; worker que falha (morto, protocolo, prazo) é morto e descartado —
//! o próximo pedido sobe outro. Não existe "reiniciar em segundo plano":
//! a substituição é preguiçosa, no próximo empréstimo.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::process::Child;
use tokio::sync::{Semaphore, SemaphorePermit};

use super::worker::{ComandoWorker, ErroWorker, Pedido, RespostaComando, Worker};

/// Mesmo teto do lote concorrente: N workers = N extrações em paralelo, o
/// mesmo custo de CPU/RAM já calibrado para N processos avulsos.
const MAX_WORKERS: usize = super::CONCORRENCIA_LOTE;
/// Recicla o processo depois disso: contém vazamento lento de memória do
/// pdfminer e faz um Tesseract instalado com o app aberto ser notado.
const MAX_PEDIDOS_POR_WORKER: u32 = 500;
/// Worker ocioso há mais que isso é encerrado (exceto os `MIN_AQUECIDOS`).
const OCIOSIDADE_MAX: Duration = Duration::from_secs(5 * 60);
/// Quantos workers ficam vivos mesmo parados, para a próxima miniatura ou
/// arquivo arrastado responder quente.
const MIN_AQUECIDOS: usize = 1;
/// Frequência do laço de faxina iniciado em `lib.rs`.
pub(crate) const INTERVALO_FAXINA: Duration = Duration::from_secs(60);
const ERRO_ENCERRADO: &str = "o extrator está encerrando junto com o app";

fn travar<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct PoolWorkers {
    comando: ComandoWorker,
    ociosos: Mutex<Vec<Worker>>,
    /// Todo processo vivo, ocioso ou emprestado — é por aqui que se mata.
    filhos: Mutex<HashMap<u64, Child>>,
    vagas: Semaphore,
    proximo_worker: AtomicU64,
    proximo_pedido: AtomicU64,
    versao: Mutex<Option<String>>,
    encerrado: AtomicBool,
}

impl PoolWorkers {
    pub(crate) fn novo(comando: ComandoWorker) -> Self {
        PoolWorkers {
            comando,
            ociosos: Mutex::new(Vec::new()),
            filhos: Mutex::new(HashMap::new()),
            vagas: Semaphore::new(MAX_WORKERS),
            proximo_worker: AtomicU64::new(1),
            proximo_pedido: AtomicU64::new(1),
            versao: Mutex::new(None),
            encerrado: AtomicBool::new(false),
        }
    }

    /// Executa um pedido num worker do pool. `Err` só para falha de
    /// infraestrutura ou do comando; PDF inválido volta `Ok` com
    /// `confianca: "nenhuma"`, como sempre.
    pub(crate) async fn pedir(&self, pedido: &Pedido, prazo: Duration) -> Result<Value, String> {
        let mut emprestimo = self.emprestar().await?;
        let mut tentativa = emprestimo.pedir(pedido, prazo).await;
        if deve_tentar_de_novo(&tentativa, emprestimo.reaproveitado) {
            emprestimo.trocar_worker().await?;
            tentativa = emprestimo.pedir(pedido, prazo).await;
        }
        match tentativa {
            Ok(resposta) => {
                emprestimo.devolver();
                resposta
            }
            Err(ErroWorker::TempoEsgotado) => Err(format!(
                "tempo esgotado ({}s) — o arquivo pode estar corrompido ou é grande demais",
                prazo.as_secs()
            )),
            Err(e) => Err(format!("{e}; o próximo pedido sobe um extrator novo")),
        }
        // Nos ramos de erro o `emprestimo` cai aqui e o Drop mata o worker.
    }

    /// Sobe 1 worker ocioso se não houver nenhum — chamado no `setup` em
    /// segundo plano para a primeira extração já sair quente.
    pub(crate) async fn aquecer(&self) -> Result<(), String> {
        let _vaga = self.vagas.acquire().await.map_err(|_| ERRO_ENCERRADO.to_string())?;
        let ja_tem_ocioso = !travar(&self.ociosos).is_empty();
        if ja_tem_ocioso {
            return Ok(());
        }
        let worker = self.iniciar_worker().await?;
        travar(&self.ociosos).push(worker);
        Ok(())
    }

    /// Versão anunciada no "pronto" do último worker que subiu.
    pub(crate) fn versao_conhecida(&self) -> Option<String> {
        travar(&self.versao).clone()
    }

    /// Encerra ociosos parados há muito tempo, preservando `MIN_AQUECIDOS`.
    pub(crate) fn aparar_ociosos(&self, agora: Instant) {
        let removidos: Vec<Worker> = {
            let mut ociosos = travar(&self.ociosos);
            let usos: Vec<Instant> = ociosos.iter().map(|w| w.ultimo_uso).collect();
            escolher_para_aparar(&usos, agora, OCIOSIDADE_MAX, MIN_AQUECIDOS)
                .into_iter()
                .map(|i| ociosos.swap_remove(i))
                .collect()
        };
        for worker in removidos {
            self.descartar(worker.id);
        }
    }

    /// `RunEvent::Exit`: mata todo processo, ocioso ou emprestado, e recusa
    /// pedidos novos. O Python também sai sozinho no EOF do stdin se o app
    /// morrer sem passar por aqui.
    pub(crate) fn encerrar(&self) {
        self.encerrado.store(true, Ordering::SeqCst);
        self.vagas.close();
        travar(&self.ociosos).clear();
        let filhos: Vec<(u64, Child)> = travar(&self.filhos).drain().collect();
        for (_, mut filho) in filhos {
            // Já morto também cai aqui; não há o que fazer além de tentar.
            let _ = filho.start_kill();
        }
    }

    async fn emprestar(&self) -> Result<Emprestimo<'_>, String> {
        let vaga = self.vagas.acquire().await.map_err(|_| ERRO_ENCERRADO.to_string())?;
        let ocioso = travar(&self.ociosos).pop();
        let reaproveitado = ocioso.is_some();
        let worker = match ocioso {
            Some(w) => w,
            None => self.iniciar_worker().await?,
        };
        Ok(Emprestimo { pool: self, worker: Some(worker), reaproveitado, _vaga: vaga })
    }

    async fn iniciar_worker(&self) -> Result<Worker, String> {
        if self.encerrado.load(Ordering::SeqCst) {
            return Err(ERRO_ENCERRADO.into());
        }
        let id = self.proximo_worker.fetch_add(1, Ordering::Relaxed);
        let (worker, filho, versao) = Worker::iniciar(id, &self.comando).await?;
        travar(&self.filhos).insert(id, filho);
        *travar(&self.versao) = Some(versao);
        Ok(worker)
    }

    fn descartar(&self, id: u64) {
        let filho = travar(&self.filhos).remove(&id);
        if let Some(mut filho) = filho {
            // start_kill não espera; o tokio recolhe o processo em segundo
            // plano. Erro aqui = processo já morto (caso `Morto`).
            let _ = filho.start_kill();
        }
    }

    fn novo_id_pedido(&self) -> u64 {
        self.proximo_pedido.fetch_add(1, Ordering::Relaxed)
    }

    #[cfg(test)]
    fn vivos(&self) -> usize {
        travar(&self.filhos).len()
    }
}

/// Um worker fora do pool, com a vaga do semáforo. Por padrão o `Drop`
/// **mata** o worker: só `devolver()` o põe de volta. Assim um pedido
/// cancelado no meio (tarefa abortada, timeout externo) nunca devolve ao
/// pool um processo com resposta velha no pipe.
struct Emprestimo<'a> {
    pool: &'a PoolWorkers,
    worker: Option<Worker>,
    reaproveitado: bool,
    _vaga: SemaphorePermit<'a>,
}

impl Emprestimo<'_> {
    async fn pedir(&mut self, pedido: &Pedido, prazo: Duration) -> Result<RespostaComando, ErroWorker> {
        let id = self.pool.novo_id_pedido();
        match self.worker.as_mut() {
            Some(worker) => worker.pedir(id, pedido, prazo).await,
            None => Err(ErroWorker::Morto),
        }
    }

    async fn trocar_worker(&mut self) -> Result<(), String> {
        if let Some(velho) = self.worker.take() {
            self.pool.descartar(velho.id);
        }
        self.worker = Some(self.pool.iniciar_worker().await?);
        self.reaproveitado = false;
        Ok(())
    }

    fn devolver(mut self) {
        let Some(worker) = self.worker.take() else { return };
        let gasto = worker.pedidos_atendidos >= MAX_PEDIDOS_POR_WORKER;
        if gasto || self.pool.encerrado.load(Ordering::SeqCst) {
            self.pool.descartar(worker.id);
        } else {
            travar(&self.pool.ociosos).push(worker);
        }
    }
}

impl Drop for Emprestimo<'_> {
    fn drop(&mut self) {
        if let Some(worker) = self.worker.take() {
            self.pool.descartar(worker.id);
        }
    }
}

/// Worker ocioso pode ter morrido parado (antivírus, falta de memória do
/// sistema): merece **uma** nova tentativa num processo novo. Nunca para
/// worker recém-criado nem para prazo estourado — se o próprio PDF derruba o
/// Python, insistir só derrubaria outro processo.
fn deve_tentar_de_novo(tentativa: &Result<RespostaComando, ErroWorker>, reaproveitado: bool) -> bool {
    reaproveitado && matches!(tentativa, Err(ErroWorker::Morto) | Err(ErroWorker::Io(_)))
}

/// Índices dos ociosos a encerrar, em ordem decrescente (seguro para
/// `swap_remove`): parados há mais que `ociosidade_max`, preservando os
/// `minimo` usados mais recentemente. Pura.
fn escolher_para_aparar(
    ultimos_usos: &[Instant],
    agora: Instant,
    ociosidade_max: Duration,
    minimo: usize,
) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..ultimos_usos.len()).collect();
    indices.sort_by(|&a, &b| ultimos_usos[b].cmp(&ultimos_usos[a]));
    let mut aparar: Vec<usize> = indices
        .into_iter()
        .skip(minimo)
        .filter(|&i| agora.saturating_duration_since(ultimos_usos[i]) > ociosidade_max)
        .collect();
    aparar.sort_unstable_by(|a, b| b.cmp(a));
    aparar
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const PRAZO_TESTE: Duration = Duration::from_secs(30);

    #[test]
    fn aparar_preserva_o_minimo_mais_recente_mesmo_parado() {
        let base = Instant::now();
        let agora = base + Duration::from_secs(3600);
        let usos = [base, base + Duration::from_secs(10), base + Duration::from_secs(5)];
        assert_eq!(escolher_para_aparar(&usos, agora, OCIOSIDADE_MAX, 1), vec![2, 0]);
    }

    #[test]
    fn aparar_nao_toca_em_quem_esta_dentro_do_prazo() {
        let agora = Instant::now();
        assert!(escolher_para_aparar(&[agora, agora, agora], agora, OCIOSIDADE_MAX, 0).is_empty());
    }

    #[test]
    fn nova_tentativa_so_para_worker_reaproveitado_que_morreu() {
        assert!(deve_tentar_de_novo(&Err(ErroWorker::Morto), true));
        assert!(deve_tentar_de_novo(&Err(ErroWorker::Io("pipe".into())), true));
        assert!(!deve_tentar_de_novo(&Err(ErroWorker::Morto), false));
        assert!(!deve_tentar_de_novo(&Err(ErroWorker::TempoEsgotado), true));
        assert!(!deve_tentar_de_novo(&Err(ErroWorker::Protocolo("x".into())), true));
        assert!(!deve_tentar_de_novo(&Ok(Err("pdf ruim".to_string())), true));
    }

    /// Processo real: o script Python direto, sem precisar do sidecar compilado.
    fn comando_python() -> ComandoWorker {
        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/python/extrator_valores.py");
        ComandoWorker {
            programa: "python".into(),
            args: vec![script.to_string_lossy().into_owned(), "--daemon".into()],
        }
    }

    #[tokio::test]
    #[ignore = "sobe Python de verdade (requirements.txt instalado) — rodado pela etapa daemon do ./check.ps1"]
    async fn worker_real_reaproveita_o_mesmo_processo_entre_pedidos() {
        let pool = PoolWorkers::novo(comando_python());
        let v1 = pool.pedir(&Pedido::Versao, PRAZO_TESTE).await.unwrap();
        let v2 = pool.pedir(&Pedido::Versao, PRAZO_TESTE).await.unwrap();
        assert_eq!(v1, v2);
        assert_eq!(pool.vivos(), 1);
        assert_eq!(pool.versao_conhecida().as_deref(), v1.as_str());
    }

    #[tokio::test]
    #[ignore = "sobe Python de verdade (requirements.txt instalado) — rodado pela etapa daemon do ./check.ps1"]
    async fn worker_real_sobrevive_a_pdf_invalido_e_continua_no_mesmo_processo() {
        let pool = PoolWorkers::novo(comando_python());
        let pasta = std::env::temp_dir().join(format!("planejador-daemon-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&pasta).unwrap();
        let pdf = pasta.join("Março falso.pdf");
        std::fs::write(&pdf, b"isto nao e um pdf").unwrap();

        let pedido = Pedido::Extrair {
            raiz: pasta.to_string_lossy().into_owned(),
            arquivo: pdf.to_string_lossy().into_owned(),
            senhas: vec![],
        };
        let resultado = pool.pedir(&pedido, PRAZO_TESTE).await.unwrap();
        assert_eq!(resultado["março falso.pdf"]["confianca"], "nenhuma");
        assert!(pool.pedir(&Pedido::Versao, PRAZO_TESTE).await.is_ok());
        assert_eq!(pool.vivos(), 1);
        std::fs::remove_dir_all(&pasta).unwrap();
    }

    #[tokio::test]
    #[ignore = "sobe Python de verdade (requirements.txt instalado) — rodado pela etapa daemon do ./check.ps1"]
    async fn worker_real_morto_enquanto_ocioso_e_substituido_sem_erro() {
        let pool = PoolWorkers::novo(comando_python());
        pool.aquecer().await.unwrap();
        let id = pool.ociosos.lock().unwrap()[0].id;
        let mut filho = pool.filhos.lock().unwrap().remove(&id).unwrap();
        filho.kill().await.unwrap();

        let versao = pool.pedir(&Pedido::Versao, PRAZO_TESTE).await;
        assert!(versao.is_ok(), "{versao:?}");
        assert_eq!(pool.vivos(), 1);
    }

    #[tokio::test]
    #[ignore = "sobe Python de verdade (requirements.txt instalado) — rodado pela etapa daemon do ./check.ps1"]
    async fn encerrar_mata_os_workers_e_recusa_pedidos_novos() {
        let pool = PoolWorkers::novo(comando_python());
        pool.aquecer().await.unwrap();
        pool.encerrar();
        assert_eq!(pool.vivos(), 0);
        assert!(pool.pedir(&Pedido::Versao, PRAZO_TESTE).await.is_err());
    }

    #[test]
    fn pool_sobrevive_a_mutex_envenenado() {
        let pool = PoolWorkers::novo(ComandoWorker { programa: "echo".into(), args: vec![] });
        let _ = std::panic::catch_unwind(|| {
            let _lock = pool.versao.lock().unwrap();
            panic!("pânico simulado com mutex retido");
        });
        assert!(pool.versao.is_poisoned());
        assert_eq!(pool.versao_conhecida(), None);
    }
}
