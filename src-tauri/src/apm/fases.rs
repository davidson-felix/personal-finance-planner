//! Decomposição de um comando lento em fases (SQLite × disco × resto).
//!
//! A camada IPC diz QUAL comando passou de 16 ms; isto diz ONDE o tempo foi.
//! `detalhar` abre um acumulador local da tarefa tokio e roda o comando;
//! `fase` mede um trecho de I/O e soma no acumulador — fora de um `detalhar`
//! (outros chamadores da mesma função) não faz nada. O laço de meses do
//! `scan_visao_geral` chama a mesma folha dezenas de vezes: somar por nome dá
//! o total por tipo de trabalho, que é o que decide o que otimizar.
//!
//! Regra de uso: só em folhas (uma `fase` não deve envolver outra), senão o
//! tempo conta duas vezes.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::time::{Duration, Instant};

use super::ipc::ORCAMENTO_FRAME;

type Acumulado = BTreeMap<&'static str, (Duration, u32)>;

tokio::task_local! {
    static FASES: RefCell<Acumulado>;
}

/// Roda `comando` acumulando as `fase`s de dentro; se passou do orçamento de
/// frame, grava a decomposição no `perf.log` (abaixo disso, só em `debug`).
pub async fn detalhar<T>(comando: &'static str, trabalho: impl Future<Output = T>) -> T {
    let (saida, total, fases) = medir_fases(trabalho).await;
    let detalhe = resumir(total, &fases);
    if total > ORCAMENTO_FRAME {
        tracing::info!(cmd = comando, total_ms = %ms(total), "fases: {detalhe}");
    } else {
        tracing::debug!(cmd = comando, total_ms = %ms(total), "fases: {detalhe}");
    }
    saida
}

/// Mede `trabalho` como a fase `nome` do `detalhar` em volta, se houver.
pub async fn fase<T>(nome: &'static str, trabalho: impl Future<Output = T>) -> T {
    let inicio = Instant::now();
    let saida = trabalho.await;
    let decorrido = inicio.elapsed();
    // Sem `detalhar` em volta, `try_with` falha e a medida é descartada.
    let _ = FASES.try_with(|fases| {
        let mut fases = fases.borrow_mut();
        let (tempo, vezes) = fases.entry(nome).or_default();
        *tempo += decorrido;
        *vezes += 1;
    });
    saida
}

async fn medir_fases<T>(trabalho: impl Future<Output = T>) -> (T, Duration, Acumulado) {
    let inicio = Instant::now();
    FASES
        .scope(RefCell::new(Acumulado::new()), async {
            let saida = trabalho.await;
            let fases = FASES.with(|fases| fases.take());
            (saida, inicio.elapsed(), fases)
        })
        .await
}

/// `sqlite=12.3ms×14 disco=140.1ms×12 resto=14.6ms` — o resto é o que não
/// caiu em fase nenhuma (CPU de montagem, serialização, espera de thread).
fn resumir(total: Duration, fases: &Acumulado) -> String {
    let medido: Duration = fases.values().map(|(tempo, _)| *tempo).sum();
    let mut partes: Vec<String> =
        fases.iter().map(|(nome, (tempo, vezes))| format!("{nome}={}ms×{vezes}", ms(*tempo))).collect();
    partes.push(format!("resto={}ms", ms(total.saturating_sub(medido))));
    partes.join(" ")
}

fn ms(duracao: Duration) -> String {
    format!("{:.1}", duracao.as_secs_f64() * 1000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn detalhar_soma_as_fases_por_nome_e_conta_as_vezes() {
        let (saida, _total, fases) = medir_fases(async {
            fase("sqlite", async {}).await;
            fase("disco", async {}).await;
            fase("sqlite", async {}).await;
            42
        })
        .await;

        assert_eq!(saida, 42);
        assert_eq!(fases["sqlite"].1, 2);
        assert_eq!(fases["disco"].1, 1);
    }

    #[tokio::test]
    async fn fase_fora_de_detalhar_so_devolve_o_resultado() {
        assert_eq!(fase("sqlite", async { 7 }).await, 7);
    }

    #[tokio::test]
    async fn cada_detalhar_tem_acumulador_proprio() {
        let (_, _, primeiro) = medir_fases(fase("disco", async {})).await;
        let (_, _, segundo) = medir_fases(async {}).await;

        assert_eq!(primeiro.len(), 1);
        assert!(segundo.is_empty());
    }

    #[test]
    fn resumir_lista_fases_em_ordem_e_calcula_o_resto() {
        let fases =
            Acumulado::from([("sqlite", (Duration::from_millis(12), 14)), ("disco", (Duration::from_millis(140), 12))]);

        assert_eq!(resumir(Duration::from_millis(170), &fases), "disco=140.0ms×12 sqlite=12.0ms×14 resto=18.0ms");
    }

    #[test]
    fn resumir_sem_fases_mostra_so_o_resto() {
        assert_eq!(resumir(Duration::from_millis(5), &Acumulado::new()), "resto=5.0ms");
    }
}
