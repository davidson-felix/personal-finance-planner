//! Escrita atômica de uma camada (P10 item 2): efeito fora do banco e flag em `protecao_config` andam juntos.
//! Cada interruptor é **um** `UPDATE ... WHERE id = 1` sem ler antes e sem `BEGIN`; o gatilho do P7 grava o log
//! na mesma instrução e os `CHECK` recusam estado impossível, então não há leitura-validação-escrita a proteger.

use std::future::Future;

use sqlx::sqlite::SqliteArguments;
use sqlx::{Sqlite, SqlitePool};

use super::erro::ProtecaoErro;
use super::MUDANCA_DE_CAMADA;

/// Os seis flags de `protecao_config` que um clique liga e desliga. A camada 3 (banco cifrado) e a 7 (backup
/// cifrado) não têm coluna (), e «sempre oculto» e «travar na bandeja» são ajustes, não camadas.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Interruptor {
    DiscoProtegido,
    PastasSeguras,
    ModoPrivacidade,
    CapturaBloqueada,
    BloqueioInatividade,
    // Só desliga pela alternância genérica; o interruptor próprio fica reservado para o resumo (item 10).
    #[allow(dead_code)]
    ResumoIA,
}

impl Interruptor {
    #[cfg(test)]
    pub(crate) const TODOS: [Interruptor; 6] = [
        Interruptor::DiscoProtegido,
        Interruptor::PastasSeguras,
        Interruptor::ModoPrivacidade,
        Interruptor::CapturaBloqueada,
        Interruptor::BloqueioInatividade,
        Interruptor::ResumoIA,
    ];

    /// Um `UPDATE` constante por interruptor; o guardião `toda_query_sqlx_usa_sql_literal_com_bind` exige o
    /// literal `SQL_*` na própria chamada, então o `match` escolhe a consulta, não o texto.
    fn gravar(self, ligar: bool) -> sqlx::query::Query<'static, Sqlite, SqliteArguments> {
        let consulta = match self {
            Interruptor::DiscoProtegido => sqlx::query(SQL_GRAVAR_DISCO),
            Interruptor::PastasSeguras => sqlx::query(SQL_GRAVAR_PASTAS),
            Interruptor::ModoPrivacidade => sqlx::query(SQL_GRAVAR_PRIVACIDADE),
            Interruptor::CapturaBloqueada => sqlx::query(SQL_GRAVAR_CAPTURA),
            Interruptor::BloqueioInatividade => sqlx::query(SQL_GRAVAR_INATIVIDADE),
            Interruptor::ResumoIA => sqlx::query(SQL_GRAVAR_RESUMO),
        };
        consulta.bind(i64::from(ligar))
    }
}

const SQL_GRAVAR_DISCO: &str = "UPDATE protecao_config SET disco_protegido_declarado = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
const SQL_GRAVAR_PASTAS: &str = "UPDATE protecao_config SET pastas_seguras_ativo = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
// Desligar a camada apaga o «sempre oculto» na mesma instrução: o CHECK do P7 proíbe `sempre_oculto` sem a camada ligada.
const SQL_GRAVAR_PRIVACIDADE: &str = "UPDATE protecao_config SET modo_privacidade_ligado = ?1, \
     modo_privacidade_sempre_oculto = CASE WHEN ?1 = 1 THEN modo_privacidade_sempre_oculto ELSE 0 END, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
const SQL_GRAVAR_CAPTURA: &str = "UPDATE protecao_config SET captura_bloqueada_ativo = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
const SQL_GRAVAR_INATIVIDADE: &str = "UPDATE protecao_config SET inatividade_bloqueio_ativo = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
const SQL_GRAVAR_RESUMO: &str = "UPDATE protecao_config SET resumo_ia_ativo = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";

const SQL_GRAVAR_SEMPRE_OCULTO: &str = "UPDATE protecao_config SET modo_privacidade_sempre_oculto = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";

/// O tempo da trava mora na `seguranca` (R7): o app já trava por ele, então mudar aqui vale na hora.
const SQL_GRAVAR_MINUTOS: &str = "UPDATE seguranca SET minutos_auto_trava = ? WHERE id = 1";
const SQL_GRAVAR_BANDEJA: &str = "UPDATE protecao_config SET inatividade_travar_bandeja = ?, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";

const SQL_LER_INTERRUPTORES: &str = "SELECT disco_protegido_declarado, pastas_seguras_ativo, \
     modo_privacidade_ligado, captura_bloqueada_ativo, inatividade_bloqueio_ativo, resumo_ia_ativo \
     FROM protecao_config WHERE id = 1";

/// Os seis flags lidos de uma vez.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Interruptores {
    valores: [bool; 6],
}

impl Interruptores {
    pub(crate) fn ligado(&self, interruptor: Interruptor) -> bool {
        self.valores[interruptor as usize]
    }
}

pub(crate) async fn ler_interruptores(pool: &SqlitePool) -> Result<Interruptores, ProtecaoErro> {
    let linha: (i64, i64, i64, i64, i64, i64) = sqlx::query_as(SQL_LER_INTERRUPTORES).fetch_one(pool).await?;
    let (disco, pastas, privacidade, captura, inatividade, resumo) = linha;
    Ok(Interruptores { valores: [disco, pastas, privacidade, captura, inatividade, resumo].map(|v| v != 0) })
}

/// Aplica o efeito e grava o flag. Se o efeito falha, nada é gravado; se a gravação falha, `desfazer` devolve
/// o efeito ao que era antes de soltar a trava.
///
/// A ordem é a de R-C1: quem chama já conferiu o PIN, e a única conexão do pool só é pega no `UPDATE`, depois
/// da trava e do efeito. Nenhum `await` de espera (trava, Win32, vaga) acontece com conexão em mãos.
pub(crate) async fn definir_interruptor<A, FA, D, FD>(
    pool: &SqlitePool,
    interruptor: Interruptor,
    ligar: bool,
    aplicar: A,
    desfazer: D,
) -> Result<(), ProtecaoErro>
where
    A: FnOnce() -> FA,
    FA: Future<Output = Result<(), ProtecaoErro>>,
    D: FnOnce() -> FD,
    FD: Future<Output = ()>,
{
    let _camada = MUDANCA_DE_CAMADA.lock().await;
    aplicar().await?;
    if let Err(erro) = interruptor.gravar(ligar).execute(pool).await {
        desfazer().await;
        return Err(erro.into());
    }
    Ok(())
}

/// Opções finas da trava por inatividade: as duas colunas mudam juntas ou nenhuma. Sem efeito fora do banco,
/// então não passa por `MUDANCA_DE_CAMADA`. Quem chama já validou os minutos e a existência do PIN.
pub(crate) async fn definir_opcoes_inatividade(
    pool: &SqlitePool,
    minutos: i64,
    travar_na_bandeja: bool,
) -> Result<(), ProtecaoErro> {
    let mut transacao = pool.begin().await?;
    sqlx::query(SQL_GRAVAR_MINUTOS).bind(minutos).execute(&mut *transacao).await?;
    sqlx::query(SQL_GRAVAR_BANDEJA).bind(i64::from(travar_na_bandeja)).execute(&mut *transacao).await?;
    transacao.commit().await?;
    Ok(())
}

/// Quem chama já conferiu que a camada está ligada (o CHECK recusaria o contrário). Um `UPDATE`, sem efeito fora do banco.
pub(crate) async fn definir_sempre_oculto(pool: &SqlitePool, ligar: bool) -> Result<(), ProtecaoErro> {
    sqlx::query(SQL_GRAVAR_SEMPRE_OCULTO).bind(i64::from(ligar)).execute(pool).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use super::*;
    use crate::protecao::apoio_de_teste::{pool_migrado, UM_POR_VEZ};
    use crate::protecao::{MUDANCA_DE_CAMADA, OPERACAO_PESADA};

    /// As duas travas são globais: os testes que mexem nelas passam um de cada vez.
    async fn sem_efeito() -> Result<(), ProtecaoErro> {
        Ok(())
    }

    async fn nada() {}

    async fn linhas_ligar_desligar(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM protecao_log WHERE acao IN ('ligar','desligar')")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn grava_o_flag_e_o_gatilho_escreve_o_log() {
        let pool = pool_migrado(5).await;

        definir_interruptor(&pool, Interruptor::DiscoProtegido, true, sem_efeito, nada).await.unwrap();

        assert!(ler_interruptores(&pool).await.unwrap().ligado(Interruptor::DiscoProtegido));
        let ultimo: (String, String) = sqlx::query_as(
            "SELECT acao, detalhes FROM protecao_log WHERE camada = 'discoProtegido' ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ultimo, ("ligar".to_owned(), "ligada".to_owned()));
    }

    #[tokio::test]
    async fn cada_interruptor_mexe_so_na_propria_coluna() {
        let pool = pool_migrado(5).await;
        // O resumo só liga com caminho (CHECK do); o caminho entra pelo comando do item 10 do.
        sqlx::query("UPDATE protecao_config SET resumo_ia_caminho = 'C:\\resumo.json' WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        for alvo in Interruptor::TODOS {
            let antes = ler_interruptores(&pool).await.unwrap();

            definir_interruptor(&pool, alvo, !antes.ligado(alvo), sem_efeito, nada).await.unwrap();

            let depois = ler_interruptores(&pool).await.unwrap();
            for outro in Interruptor::TODOS {
                let esperado = if outro == alvo { !antes.ligado(outro) } else { antes.ligado(outro) };
                assert_eq!(depois.ligado(outro), esperado, "{alvo:?} mexeu em {outro:?}");
            }
        }
    }

    #[tokio::test]
    async fn efeito_que_falha_nao_grava_nem_desfaz() {
        let pool = pool_migrado(5).await;
        let desfeitos = Arc::new(AtomicUsize::new(0));
        let contador = Arc::clone(&desfeitos);

        let erro = definir_interruptor(
            &pool,
            Interruptor::CapturaBloqueada,
            true,
            || async { Err(crate::protecao::erro::Codigo::CapturaDisplayFalhou.into()) },
            move || async move {
                contador.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await
        .unwrap_err();

        assert_eq!(erro.codigo, "CAPTURA_DISPLAY_FALHOU");
        assert!(!ler_interruptores(&pool).await.unwrap().ligado(Interruptor::CapturaBloqueada));
        assert_eq!(linhas_ligar_desligar(&pool).await, 0);
        assert_eq!(desfeitos.load(Ordering::SeqCst), 0, "o efeito nem chegou a valer");
    }

    #[tokio::test]
    async fn gravacao_que_falha_desfaz_o_efeito() {
        let pool = pool_migrado(5).await;
        let efeito = Arc::new(AtomicBool::new(false));
        let (ao_aplicar, ao_desfazer) = (Arc::clone(&efeito), Arc::clone(&efeito));

        // Sem caminho gravado, o CHECK do P7 recusa `resumo_ia_ativo = 1`: a gravação falha de verdade.
        let erro = definir_interruptor(
            &pool,
            Interruptor::ResumoIA,
            true,
            move || async move {
                ao_aplicar.store(true, Ordering::SeqCst);
                Ok(())
            },
            move || async move { ao_desfazer.store(false, Ordering::SeqCst) },
        )
        .await
        .unwrap_err();

        assert_eq!(erro.codigo, "ERRO_INTERNO");
        assert!(!efeito.load(Ordering::SeqCst), "o efeito ficou ligado sem o flag");
        assert!(!ler_interruptores(&pool).await.unwrap().ligado(Interruptor::ResumoIA));
        assert_eq!(linhas_ligar_desligar(&pool).await, 0);
    }

    #[tokio::test]
    async fn dois_cliques_opostos_deixam_flag_e_efeito_iguais() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(5).await;
        let efeito = Arc::new(AtomicBool::new(false));

        for _ in 0..10 {
            let (liga, desliga) = (Arc::clone(&efeito), Arc::clone(&efeito));
            // O efeito de ligar vale já, mas só devolve depois: sem a trava, o clique oposto entra no meio e
            // a última gravação no banco discorda do último efeito no sistema.
            let ligar = definir_interruptor(
                &pool,
                Interruptor::CapturaBloqueada,
                true,
                move || async move {
                    liga.store(true, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(5)).await;
                    Ok(())
                },
                nada,
            );
            let desligar = definir_interruptor(
                &pool,
                Interruptor::CapturaBloqueada,
                false,
                move || async move {
                    desliga.store(false, Ordering::SeqCst);
                    Ok(())
                },
                nada,
            );

            let (a, b) = tokio::join!(ligar, desligar);
            a.unwrap();
            b.unwrap();

            let flag = ler_interruptores(&pool).await.unwrap().ligado(Interruptor::CapturaBloqueada);
            assert_eq!(flag, efeito.load(Ordering::SeqCst), "banco e sistema discordam");
        }
    }

    /// R-C1: quem espera trava, efeito ou vaga não segura conexão. Com um pool de uma conexão, um comando
    /// parado em `MUDANCA_DE_CAMADA` não pode impedir a leitura de outro.
    #[tokio::test]
    async fn nenhuma_conexao_presa_com_pool_de_uma() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(1).await;

        let mut cliques = Vec::new();
        for i in 0..4 {
            let pool = pool.clone();
            cliques.push(tokio::spawn(async move {
                definir_interruptor(
                    &pool,
                    Interruptor::ModoPrivacidade,
                    i % 2 == 0,
                    || async {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        Ok(())
                    },
                    nada,
                )
                .await
            }));
        }
        tokio::time::sleep(Duration::from_millis(20)).await;

        let leitura = tokio::time::timeout(Duration::from_millis(60), ler_interruptores(&pool)).await;

        assert!(leitura.expect("a leitura ficou sem conexão: alguém a segurou esperando").is_ok());
        for clique in cliques {
            clique.await.unwrap().unwrap();
        }
    }

    /// R-C2: `MUDANCA_DE_CAMADA` e `OPERACAO_PESADA` nunca se aninham, nem uma depende da outra.
    #[tokio::test]
    async fn trava_de_camada_e_de_operacao_nao_se_aninham() {
        let _vez = UM_POR_VEZ.lock().await;
        let pool = pool_migrado(5).await;

        let pesada = OPERACAO_PESADA.lock().await;
        let alternar = definir_interruptor(&pool, Interruptor::ModoPrivacidade, true, sem_efeito, nada);
        tokio::time::timeout(Duration::from_secs(2), alternar)
            .await
            .expect("alternar camada esperou a operação pesada")
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), ler_interruptores(&pool))
            .await
            .expect("ler o estado esperou a operação pesada")
            .unwrap();
        drop(pesada);

        let camada = MUDANCA_DE_CAMADA.lock().await;
        let pesada = OPERACAO_PESADA.try_lock().expect("a operação pesada esperou a mudança de camada");
        drop(pesada);
        drop(camada);
    }

    #[tokio::test]
    async fn todo_update_usa_a_chave_primaria() {
        let pool = pool_migrado(5).await;

        for sql in [
            SQL_GRAVAR_DISCO,
            SQL_GRAVAR_PASTAS,
            SQL_GRAVAR_PRIVACIDADE,
            SQL_GRAVAR_CAPTURA,
            SQL_GRAVAR_INATIVIDADE,
            SQL_GRAVAR_RESUMO,
            SQL_GRAVAR_MINUTOS,
            SQL_GRAVAR_BANDEJA,
        ] {
            let consulta = format!("EXPLAIN QUERY PLAN {sql}");
            let plano: Vec<(i64, i64, i64, String)> =
                sqlx::query_as(sqlx::AssertSqlSafe(consulta)).bind(1_i64).fetch_all(&pool).await.unwrap();
            let texto = plano.iter().map(|linha| linha.3.as_str()).collect::<Vec<_>>().join(" | ");
            assert!(texto.contains("USING INTEGER PRIMARY KEY"), "{sql}: {texto}");
            assert!(!texto.contains("SCAN"), "{sql}: {texto}");
        }
    }
}
