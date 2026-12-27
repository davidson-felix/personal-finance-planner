//! Área de transferência como recurso do programa (H7, decisão D2 de produto em 21/10): copia o segredo
//! (frase, chave de recuperação) fora do histórico e da nuvem do Windows e limpa em 30 s só se o conteúdo
//! ainda for o segredo copiado. Guarda só o hash na memória, nunca o texto. O efeito entra por
//! `AreaDoSistema` para os testes trocarem o Windows por um falso.

mod sistema;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use zeroize::{Zeroize, Zeroizing};

use crate::caminhos::{gravar_config, ler_config};
use crate::db::Db;
use crate::seguranca::Senha;

/// Chave em `app_config`; ausente ou ilegível = ligado (o lado seguro).
pub(crate) const CHAVE_LIMPEZA: &str = "area_transferencia_limpar_ativo";
/// Quanto o segredo fica na área de transferência antes da limpeza.
pub(crate) const PRAZO_LIMPEZA: Duration = Duration::from_secs(30);

/// O que o Windows faz com a área de transferência, em três gestos.
pub(crate) trait AreaDoSistema: Send + Sync {
    /// Grava o texto com os três formatos que o tiram do histórico, da nuvem e do monitoramento.
    fn gravar_privado(&self, texto: &str) -> Result<(), String>;
    /// Texto atual da área de transferência: `Ok(None)` se estiver vazia ou em outro formato; `Err` se não deu
    /// para abrir ou ler (outro programa com a área aberta). `Err` não prova que o segredo saiu de lá.
    fn ler_texto(&self) -> Result<Option<Zeroizing<String>>, String>;
    fn esvaziar(&self) -> Result<(), String>;
}

fn hash_do_texto(texto: &[u8]) -> [u8; 32] {
    Sha256::digest(texto).into()
}

struct Pendente {
    geracao: u64,
    hash: [u8; 32],
}

impl Drop for Pendente {
    fn drop(&mut self) {
        self.hash.zeroize();
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Limpeza {
    /// O conteúdo ainda era o segredo e a área foi esvaziada.
    Limpou,
    /// A pessoa copiou outra coisa: não se toca no que não é nosso.
    ConteudoMudou,
    /// Nada pendente, ou o pedido é de uma cópia que já foi trocada por outra.
    SemEfeito,
}

/// Estado do app (`manage`): o hash do segredo copiado por último e o contador que invalida timers velhos.
#[derive(Default)]
pub struct Controle {
    pendente: Mutex<Option<Pendente>>,
    proxima_geracao: AtomicU64,
}

impl Controle {
    fn pendente(&self) -> std::sync::MutexGuard<'_, Option<Pendente>> {
        self.pendente.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Copia o segredo e devolve a geração desta cópia. Falha de gravação não deixa hash para trás.
    pub(crate) fn copiar(&self, area: &dyn AreaDoSistema, segredo: &Senha) -> Result<u64, String> {
        let texto = std::str::from_utf8(segredo.bytes()).map_err(|_| "texto inválido".to_owned())?;
        let mut pendente = self.pendente();
        area.gravar_privado(texto)?;
        let geracao = self.proxima_geracao.fetch_add(1, Ordering::Relaxed) + 1;
        *pendente = Some(Pendente { geracao, hash: hash_do_texto(segredo.bytes()) });
        Ok(geracao)
    }

    /// Esvazia a área só se o conteúdo ainda for o segredo copiado. `geracao` é a do timer que pede;
    /// `None` é o pedido manual, que vale para a cópia atual. O hash é descartado em todo caso.
    pub(crate) fn limpar_se_ainda_for_o_segredo(&self, area: &dyn AreaDoSistema, geracao: Option<u64>) -> Limpeza {
        let mut pendente = self.pendente();
        let Some(atual) = pendente.as_ref() else {
            return Limpeza::SemEfeito;
        };
        if geracao.is_some_and(|g| g != atual.geracao) {
            return Limpeza::SemEfeito;
        }
        let lido = match area.ler_texto() {
            Ok(lido) => lido,
            // Leitura que falha não prova que o conteúdo mudou: mantém pendente para nova tentativa.
            Err(_) => return Limpeza::SemEfeito,
        };
        let igual = lido.is_some_and(|texto| hash_do_texto(texto.as_bytes()) == atual.hash);
        if !igual {
            *pendente = None;
            return Limpeza::ConteudoMudou;
        }
        if area.esvaziar().is_ok() {
            *pendente = None;
            Limpeza::Limpou
        } else {
            // Falha transitória: mantém pendente para o timer de 30 s ou o limpar_ao_sair tentarem de novo.
            Limpeza::SemEfeito
        }
    }
}

/// Ausente, `1` ou lixo = ligado; só `0` desliga.
pub(crate) fn limpeza_ligada(valor: Option<&str>) -> bool {
    valor != Some("0")
}

async fn limpeza_esta_ligada(pool: &SqlitePool) -> bool {
    limpeza_ligada(ler_config(pool, CHAVE_LIMPEZA).await.ok().flatten().as_deref())
}

/// Copia o segredo fora do histórico e, com o interruptor ligado, agenda a limpeza para daqui a 30 s.
#[tauri::command]
pub async fn area_transferencia_copiar_segredo(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, std::sync::Arc<Controle>>,
    texto: Senha,
) -> Result<(), String> {
    let area = sistema::da_janela_principal(&app);
    let controle = std::sync::Arc::clone(&estado);
    let geracao = {
        let controle = std::sync::Arc::clone(&controle);
        tokio::task::spawn_blocking(move || controle.copiar(area.as_ref(), &texto))
            .await
            .map_err(|e| e.to_string())??
    };
    if limpeza_esta_ligada(&db.0).await {
        let area = sistema::da_janela_principal(&app);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(PRAZO_LIMPEZA).await;
            let _ = tokio::task::spawn_blocking(move || {
                controle.limpar_se_ainda_for_o_segredo(area.as_ref(), Some(geracao))
            })
            .await;
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn area_transferencia_config_ler(db: State<'_, Db>) -> Result<bool, String> {
    Ok(limpeza_esta_ligada(&db.0).await)
}

#[tauri::command]
pub async fn area_transferencia_config_definir(db: State<'_, Db>, ativo: bool) -> Result<(), String> {
    gravar_config(&db.0, CHAVE_LIMPEZA, if ativo { "1" } else { "0" }).await
}

/// Função quase pura que o `RunEvent::Exit` chama: só precisa da área de transferência já escolhida.
pub(crate) fn limpar_com_area(area: &dyn AreaDoSistema, estado: &Controle) {
    estado.limpar_se_ainda_for_o_segredo(area, None);
}

/// Limpeza ao fechar o app: sem isso, uma task de 30 s abandonada deixa o segredo na área de
/// transferência do Windows indefinidamente quando o processo fecha antes do prazo.
pub(crate) fn limpar_ao_sair(app: &AppHandle, estado: &Controle) {
    limpar_com_area(sistema::da_janela_principal(app).as_ref(), estado);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    /// Área falsa: guarda o que foi gravado e conta os esvaziamentos.
    #[derive(Default)]
    struct Falsa {
        texto: Mutex<Option<String>>,
        gravacoes: AtomicUsize,
        esvaziamentos: AtomicUsize,
        recusa_gravar: bool,
        recusa_esvaziar: bool,
        ocupada_para_ler: std::sync::atomic::AtomicBool,
    }

    impl Falsa {
        fn copiou_outra_coisa(&self, texto: &str) {
            *self.texto.lock().unwrap() = Some(texto.to_owned());
        }
    }

    impl AreaDoSistema for Falsa {
        fn gravar_privado(&self, texto: &str) -> Result<(), String> {
            if self.recusa_gravar {
                return Err("ocupada".into());
            }
            self.gravacoes.fetch_add(1, Ordering::Relaxed);
            *self.texto.lock().unwrap() = Some(texto.to_owned());
            Ok(())
        }
        fn ler_texto(&self) -> Result<Option<Zeroizing<String>>, String> {
            if self.ocupada_para_ler.load(Ordering::Relaxed) {
                return Err("ocupada".into());
            }
            Ok(self.texto.lock().unwrap().clone().map(Zeroizing::new))
        }
        fn esvaziar(&self) -> Result<(), String> {
            if self.recusa_esvaziar {
                return Err("ocupada".into());
            }
            self.esvaziamentos.fetch_add(1, Ordering::Relaxed);
            *self.texto.lock().unwrap() = None;
            Ok(())
        }
    }

    fn segredo() -> Senha {
        Senha::de("ABCD-EFGH-JKLM-NPQR")
    }

    #[test]
    fn copiar_grava_o_texto_e_guarda_so_o_hash() {
        let (area, controle) = (Falsa::default(), Controle::default());
        let geracao = controle.copiar(&area, &segredo()).unwrap();
        assert_eq!(geracao, 1);
        assert_eq!(area.texto.lock().unwrap().as_deref(), Some("ABCD-EFGH-JKLM-NPQR"));
        let guardado = controle.pendente();
        let hash = guardado.as_ref().unwrap().hash;
        assert_eq!(hash, hash_do_texto(b"ABCD-EFGH-JKLM-NPQR"));
        assert!(!hash.windows(4).any(|janela| janela == b"ABCD"), "o texto não pode estar no hash guardado");
    }

    #[test]
    fn copiar_que_falha_nao_deixa_hash_nem_gasta_geracao() {
        let (area, controle) = (Falsa { recusa_gravar: true, ..Falsa::default() }, Controle::default());
        assert_eq!(controle.copiar(&area, &segredo()), Err("ocupada".into()));
        assert!(controle.pendente().is_none());
    }

    #[test]
    fn limpa_quando_o_conteudo_ainda_e_o_segredo() {
        let (area, controle) = (Falsa::default(), Controle::default());
        let geracao = controle.copiar(&area, &segredo()).unwrap();
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, Some(geracao)), Limpeza::Limpou);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 1);
        assert!(area.texto.lock().unwrap().is_none());
        assert!(controle.pendente().is_none(), "o hash some depois da limpeza");
    }

    #[test]
    fn nao_toca_no_que_a_pessoa_copiou_depois() {
        let (area, controle) = (Falsa::default(), Controle::default());
        let geracao = controle.copiar(&area, &segredo()).unwrap();
        area.copiou_outra_coisa("lista de compras");
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, Some(geracao)), Limpeza::ConteudoMudou);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 0);
        assert_eq!(area.texto.lock().unwrap().as_deref(), Some("lista de compras"));
        assert!(controle.pendente().is_none(), "o hash também some quando não limpa");
    }

    #[test]
    fn sem_pendente_nao_faz_nada() {
        let (area, controle) = (Falsa::default(), Controle::default());
        area.copiou_outra_coisa("qualquer coisa");
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, None), Limpeza::SemEfeito);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn timer_de_copia_antiga_nao_limpa_a_copia_nova() {
        let (area, controle) = (Falsa::default(), Controle::default());
        let velha = controle.copiar(&area, &segredo()).unwrap();
        let nova = controle.copiar(&area, &Senha::de("WXYZ-2345-6789-ABCD")).unwrap();
        assert_ne!(velha, nova);
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, Some(velha)), Limpeza::SemEfeito);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 0);
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, Some(nova)), Limpeza::Limpou);
    }

    #[test]
    fn pedido_manual_vale_para_a_copia_atual() {
        let (area, controle) = (Falsa::default(), Controle::default());
        controle.copiar(&area, &segredo()).unwrap();
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, None), Limpeza::Limpou);
    }

    #[test]
    fn falha_ao_abrir_a_area_para_ler_mantem_pendente_para_nova_tentativa() {
        let (area, controle) = (Falsa::default(), Controle::default());
        let geracao = controle.copiar(&area, &segredo()).unwrap();
        area.ocupada_para_ler.store(true, Ordering::Relaxed);
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, Some(geracao)), Limpeza::SemEfeito);
        assert!(area.texto.lock().unwrap().is_some(), "o segredo continua na área, a leitura falhou");
        assert!(controle.pendente().is_some(), "leitura que falha não pode descartar o pendente");
        area.ocupada_para_ler.store(false, Ordering::Relaxed);
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, None), Limpeza::Limpou);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn falha_transitoria_ao_esvaziar_mantem_pendente_para_nova_tentativa() {
        let (area, controle) = (Falsa { recusa_esvaziar: true, ..Falsa::default() }, Controle::default());
        let geracao = controle.copiar(&area, &segredo()).unwrap();
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(&area, Some(geracao)), Limpeza::SemEfeito);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 0);
        assert!(area.texto.lock().unwrap().is_some(), "o segredo continua na área, a limpeza falhou");
        let guardado = controle.pendente();
        assert!(guardado.is_some(), "pendente precisa sobreviver para o timer ou o limpar_ao_sair tentarem de novo");
        assert_eq!(guardado.as_ref().unwrap().geracao, geracao);
    }

    #[test]
    fn interruptor_so_desliga_com_zero() {
        assert!(limpeza_ligada(None), "sem linha = ligado");
        assert!(limpeza_ligada(Some("1")));
        assert!(limpeza_ligada(Some("talvez")), "lixo = lado seguro");
        assert!(!limpeza_ligada(Some("0")));
    }

    #[test]
    fn prazo_e_de_30_segundos() {
        assert_eq!(PRAZO_LIMPEZA, Duration::from_secs(30));
    }

    #[test]
    fn limpar_ao_sair_esvazia_a_area_se_ainda_for_o_segredo() {
        let (area, controle) = (Falsa::default(), Controle::default());
        controle.copiar(&area, &segredo()).unwrap();
        limpar_com_area(&area, &controle);
        assert_eq!(area.esvaziamentos.load(Ordering::Relaxed), 1);
        assert!(area.texto.lock().unwrap().is_none());
    }

    #[test]
    fn copiar_concorrente_com_limpeza_nao_apaga_segredo_novo() {
        use std::sync::{mpsc, Arc};

        struct AreaComJanelaDeCorrida {
            texto: Mutex<Option<String>>,
            lendo_tx: Mutex<Option<mpsc::Sender<()>>>,
            gravou_tx: mpsc::Sender<()>,
            gravou_rx: Mutex<Option<mpsc::Receiver<()>>>,
            segredo_novo: &'static str,
        }

        impl AreaDoSistema for AreaComJanelaDeCorrida {
            fn gravar_privado(&self, texto: &str) -> Result<(), String> {
                *self.texto.lock().unwrap() = Some(texto.to_owned());
                if texto == self.segredo_novo {
                    let _ = self.gravou_tx.send(());
                }
                Ok(())
            }
            fn ler_texto(&self) -> Result<Option<Zeroizing<String>>, String> {
                let lido = self.texto.lock().unwrap().clone().map(Zeroizing::new);
                let tx = self.lendo_tx.lock().unwrap().take();
                if let Some(tx) = tx {
                    let _ = tx.send(());
                }
                let rx = self.gravou_rx.lock().unwrap().take();
                if let Some(rx) = rx {
                    let _ = rx.recv_timeout(Duration::from_millis(80));
                }
                Ok(lido)
            }
            fn esvaziar(&self) -> Result<(), String> {
                *self.texto.lock().unwrap() = None;
                Ok(())
            }
        }

        let (lendo_tx, lendo_rx) = mpsc::channel();
        let (gravou_tx, gravou_rx) = mpsc::channel();
        let segredo_novo = "WXYZ-2345-6789-ABCD";
        let area = Arc::new(AreaComJanelaDeCorrida {
            texto: Mutex::new(None),
            lendo_tx: Mutex::new(None),
            gravou_tx,
            gravou_rx: Mutex::new(None),
            segredo_novo,
        });
        let controle = Arc::new(Controle::default());
        let g1 = controle.copiar(area.as_ref(), &segredo()).unwrap();
        *area.lendo_tx.lock().unwrap() = Some(lendo_tx);
        *area.gravou_rx.lock().unwrap() = Some(gravou_rx);

        let area_limpar = Arc::clone(&area);
        let ctrl_limpar = Arc::clone(&controle);
        let t_limpar =
            std::thread::spawn(move || ctrl_limpar.limpar_se_ainda_for_o_segredo(area_limpar.as_ref(), Some(g1)));

        lendo_rx.recv().unwrap();
        let g2 = controle.copiar(area.as_ref(), &Senha::de(segredo_novo)).unwrap();
        t_limpar.join().unwrap();

        assert_eq!(area.texto.lock().unwrap().as_deref(), Some(segredo_novo));
        assert_eq!(controle.limpar_se_ainda_for_o_segredo(area.as_ref(), Some(g2)), Limpeza::Limpou);
    }

    #[test]
    fn duas_copias_concorrentes_nao_desalinham_texto_e_hash_pendente() {
        use std::sync::{mpsc, Arc};

        struct AreaCorridaEntreCopias {
            texto: Mutex<Option<String>>,
            a_gravou_tx: Mutex<Option<mpsc::Sender<()>>>,
            b_gravou_tx: Mutex<Option<mpsc::Sender<()>>>,
            b_gravou_rx: Mutex<Option<mpsc::Receiver<()>>>,
        }

        impl AreaDoSistema for AreaCorridaEntreCopias {
            fn gravar_privado(&self, texto: &str) -> Result<(), String> {
                *self.texto.lock().unwrap() = Some(texto.to_owned());
                if texto == "AAAA-1111" {
                    let tx = self.a_gravou_tx.lock().unwrap().take();
                    if let Some(tx) = tx {
                        let _ = tx.send(());
                    }
                    let rx = self.b_gravou_rx.lock().unwrap().take();
                    if let Some(rx) = rx {
                        let _ = rx.recv_timeout(Duration::from_millis(80));
                    }
                } else if texto == "BBBB-2222" {
                    let tx = self.b_gravou_tx.lock().unwrap().take();
                    if let Some(tx) = tx {
                        let _ = tx.send(());
                    }
                }
                Ok(())
            }
            fn ler_texto(&self) -> Result<Option<Zeroizing<String>>, String> {
                Ok(self.texto.lock().unwrap().clone().map(Zeroizing::new))
            }
            fn esvaziar(&self) -> Result<(), String> {
                *self.texto.lock().unwrap() = None;
                Ok(())
            }
        }

        let (a_tx, a_rx) = mpsc::channel();
        let (b_tx, b_rx) = mpsc::channel();
        let area = Arc::new(AreaCorridaEntreCopias {
            texto: Mutex::new(None),
            a_gravou_tx: Mutex::new(Some(a_tx)),
            b_gravou_tx: Mutex::new(Some(b_tx)),
            b_gravou_rx: Mutex::new(Some(b_rx)),
        });
        let controle = Arc::new(Controle::default());

        let area_a = Arc::clone(&area);
        let ctrl_a = Arc::clone(&controle);
        let t_a = std::thread::spawn(move || ctrl_a.copiar(area_a.as_ref(), &Senha::de("AAAA-1111")).unwrap());

        a_rx.recv().unwrap();
        let area_b = Arc::clone(&area);
        let ctrl_b = Arc::clone(&controle);
        let t_b = std::thread::spawn(move || ctrl_b.copiar(area_b.as_ref(), &Senha::de("BBBB-2222")).unwrap());

        let _ga = t_a.join().unwrap();
        let _gb = t_b.join().unwrap();

        assert_eq!(controle.limpar_se_ainda_for_o_segredo(area.as_ref(), None), Limpeza::Limpou);
        assert!(area.texto.lock().unwrap().is_none());
    }
}
