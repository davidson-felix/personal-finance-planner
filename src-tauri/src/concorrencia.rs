//! Limite global de trabalho pesado: no máximo `VAGAS_TRABALHO_PESADO` tarefas
//! bloqueantes (varredura de disco no OneDrive, laços de CPU sobre histórico)
//! ao mesmo tempo, para não disputar núcleo e I/O com o resto da UI.
//!
//! A vaga envolve **só** a folha bloqueante: quem a segura nunca espera
//! conexão do pool SQLite nem outra vaga — sem espera circular, sem deadlock.

use std::sync::{Arc, LazyLock};
use tokio::sync::Semaphore;

pub(crate) const VAGAS_TRABALHO_PESADO: usize = 2;

static VAGAS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(VAGAS_TRABALHO_PESADO)));

pub(crate) async fn bloqueante_com_vaga<T, F>(trabalho: F) -> Result<T, String>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    let vaga =
        Arc::clone(&VAGAS).acquire_owned().await.map_err(|e| format!("limite de trabalho pesado indisponível: {e}"))?;
    tokio::task::spawn_blocking(move || {
        // A vaga viaja para dentro da thread: só volta quando o trabalho
        // termina, mesmo que quem chamou tenha desistido (comando cancelado).
        let _vaga = vaga;
        trabalho()
    })
    .await
    .map_err(|e| format!("tarefa bloqueante falhou: {e}"))
}

/// Roda `f` enquanto um ticker de 10 ms conta batidas. Se a runtime ficar
/// bloqueada pelo trabalho de `f`, o ticker não avança e o teste reprova.
#[cfg(test)]
pub(crate) async fn batidas_durante<F, T>(f: F) -> (T, usize)
where
    F: std::future::Future<Output = T>,
{
    use std::sync::atomic::{AtomicUsize, Ordering};
    let batidas = std::sync::Arc::new(AtomicUsize::new(0));
    let b = std::sync::Arc::clone(&batidas);
    let ticker = tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            b.fetch_add(1, Ordering::SeqCst);
        }
    });
    let saida = f.await;
    ticker.abort();
    (saida, batidas.load(Ordering::SeqCst))
}

/// As vagas globais presas por um teste, e o instante em que voltam a ficar
/// livres (todas juntas).
#[cfg(test)]
pub(crate) struct VagasPresas {
    pub tarefas: Vec<tokio::task::JoinHandle<Result<(), String>>>,
    /// Antes disto nenhuma vaga está livre: quem terminou antes não passou
    /// pelo semáforo. Medido de dentro das vagas, não de quem chamou — o
    /// atraso de escalonamento do teste não entra na conta.
    pub liberam_em: std::time::Instant,
}

#[cfg(test)]
impl VagasPresas {
    pub(crate) async fn devolver(self) {
        for t in self.tarefas {
            t.await.expect("tarefa da vaga não deve abortar").expect("vaga deve existir");
        }
    }
}

/// Prende as `VAGAS_TRABALHO_PESADO` vagas globais por `ms` e só devolve
/// depois que todas já estão presas. Serve para provar que uma função de
/// produção passa pelo semáforo: com as vagas presas, ela tem de esperar.
#[cfg(test)]
pub(crate) async fn ocupar_as_vagas(ms: u64) -> VagasPresas {
    // Todas as vagas de uma vez (`acquire_many`, na fila justa do tokio): quem
    // espera não segura nenhuma vaga parcial que outro teste precise — sem
    // espera circular entre testes paralelos. O prazo só começa a contar com
    // todas em mãos, então quem chama sempre espera `ms` inteiros.
    let todas = Arc::clone(&VAGAS)
        .acquire_many_owned(VAGAS_TRABALHO_PESADO as u32)
        .await
        .expect("o semáforo de teste não é fechado");
    let liberam_em = std::time::Instant::now() + std::time::Duration::from_millis(ms);
    // Solta numa thread própria: não depende da runtime do teste andar.
    let tarefa = tokio::task::spawn_blocking(move || {
        // `sleep` pode acordar frações de ms antes do alvo medido por `Instant`:
        // só solta quando o prazo prometido em `liberam_em` passou de verdade.
        while std::time::Instant::now() < liberam_em {
            std::thread::sleep(liberam_em.saturating_duration_since(std::time::Instant::now()));
        }
        drop(todas);
        Ok(())
    });
    VagasPresas { tarefas: vec![tarefa], liberam_em }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn nunca_passa_de_duas_tarefas_ao_mesmo_tempo() {
        let ativas = Arc::new(AtomicUsize::new(0));
        let pico = Arc::new(AtomicUsize::new(0));
        let mut tarefas = tokio::task::JoinSet::new();
        for _ in 0..8 {
            let (ativas, pico) = (Arc::clone(&ativas), Arc::clone(&pico));
            tarefas.spawn(async move {
                bloqueante_com_vaga(move || {
                    let agora = ativas.fetch_add(1, Ordering::SeqCst) + 1;
                    pico.fetch_max(agora, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    ativas.fetch_sub(1, Ordering::SeqCst);
                })
                .await
            });
        }
        while let Some(r) = tarefas.join_next().await {
            r.expect("tarefa não deve abortar").expect("vaga deve existir");
        }
        assert!(pico.load(Ordering::SeqCst) <= VAGAS_TRABALHO_PESADO);
    }

    #[tokio::test]
    async fn pânico_dentro_da_tarefa_devolve_a_vaga() {
        for _ in 0..(VAGAS_TRABALHO_PESADO * 3) {
            let erro = bloqueante_com_vaga(|| -> () { panic!("falha proposital do teste") }).await;
            assert!(erro.is_err());
        }
        // Se alguma vaga tivesse vazado, esta chamada travaria para sempre.
        assert_eq!(bloqueante_com_vaga(|| 7).await.expect("vaga livre"), 7);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batidas_durante_detecta_bloqueio_de_runtime_e_liberacao_com_vaga() {
        let (_, batidas_bloqueado) = batidas_durante(async {
            std::thread::sleep(std::time::Duration::from_millis(100));
        })
        .await;
        assert!(batidas_bloqueado < 4, "esperado poucas batidas durante sleep síncrono no current_thread");

        let (res, batidas_livre) = batidas_durante(async {
            bloqueante_com_vaga(|| {
                std::thread::sleep(std::time::Duration::from_millis(200));
                42
            })
            .await
        })
        .await;
        assert_eq!(res.unwrap(), 42);
        // Piso igual ao dos testes irmãos: o timer do Windows (~15,6 ms) e a suíte em paralelo
        // derrubam as batidas; runtime de fato bloqueada dá 0 a 1, longe de 5.
        assert!(
            batidas_livre >= 5,
            "bloqueante_com_vaga deveria manter runtime livre (>= 5 batidas em 200ms), mas teve {batidas_livre}"
        );
    }
}
