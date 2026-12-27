//! Backfill em segundo plano dos valores pendentes do histórico de contas (2023 a 2025).
//!
//! Filtra faturas na tabela `contas_historico` com valor zerado ou nulo e que possuam
//! arquivo correspondente no disco. Processa a extração em background com concorrência
//! limitada a 2 processos simultâneos via `Arc<tokio::sync::Semaphore>`, protegendo a CPU
//! contra sobrecargas durante as invocações do sidecar `extrator_valores`.
//!
//! Emite:
//! - `historico:progresso`: a cada fatura processada com `{ processados, total, valorEncontradoCentavos, arquivo }`
//! - `historico:concluido`: ao finalizar a fila, após materializar os novos dados no SQLite.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db::Db;
use crate::extracao::{self, ExtracaoState};
use crate::scanner;

use super::historico::{materializar_historico, MaterializacaoResultado};

/// Anos contemplados pelo processamento de faturas históricas.
pub const ANOS_HISTORICO: &[&str] = &["2023", "2024", "2025"];

pub const ERRO_VARREDURA_EM_ANDAMENTO: &str = "Já existe uma varredura em andamento.";

/// Trava de "uma varredura histórica por vez". Sem ela, sair e voltar da aba
/// Configurações reabilitava o botão e o backend aceitava um segundo lote em
/// paralelo (dobrando os processos do sidecar e as escritas no SQLite).
#[derive(Default)]
pub struct ExtracaoHistoricaState {
    rodando: AtomicBool,
}

impl ExtracaoHistoricaState {
    /// `true` se reservou a varredura; `false` se já havia uma em andamento.
    pub fn tentar_iniciar(&self) -> bool {
        self.rodando.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }

    pub fn finalizar(&self) {
        self.rodando.store(false, Ordering::SeqCst);
    }

    pub fn rodando(&self) -> bool {
        self.rodando.load(Ordering::SeqCst)
    }
}

/// Libera a trava no `Drop`: garante `finalizar()` mesmo se `processar` entrar em pânico.
struct LiberaVarredura(AppHandle);

impl Drop for LiberaVarredura {
    fn drop(&mut self) {
        self.0.state::<ExtracaoHistoricaState>().finalizar();
    }
}

/// Chaves já extraídas com valor positivo. `valor_centavos > 0` já exclui `NULL`
/// (equivale ao antigo `IS NOT NULL AND > 0`). Compartilhada com o guardião de `EXPLAIN` em `db::tests`.
pub(crate) const SQL_JA_EXTRAIDOS: &str = "SELECT chave_relativa FROM valores_extraidos WHERE valor_centavos > 0";

/// Quantas contas históricas já foram materializadas (decide entre filtrar por pendência ou varrer tudo).
pub(crate) const SQL_TOTAL_HISTORICO: &str =
    "SELECT COUNT(*) FROM contas_historico WHERE competencia_ano IN ('2023', '2024', '2025')";

/// Contas históricas sem valor. O `WHERE` repete, igual, o do índice parcial `idx_contas_historico_pendentes`.
pub(crate) const SQL_HISTORICO_PENDENTE: &str = "SELECT competencia_ano, competencia_mes, entidade_nome \
     FROM contas_historico WHERE competencia_ano IN ('2023', '2024', '2025') \
     AND (valor_centavos IS NULL OR valor_centavos = 0)";

type ChavePendente = (String, String, String);

/// Parte de disco da varredura: síncrona, roda na vaga. `pendentes` = `None` significa "histórico ainda
/// não materializado": vale todo arquivo ainda não extraído.
fn varrer_pendentes(
    raiz: &Path,
    dic: &scanner::dicionario::Dicionario,
    ja_extraidos: &HashSet<String>,
    pendentes: Option<&HashSet<ChavePendente>>,
) -> Vec<PathBuf> {
    let mut achados = Vec::new();
    for ano in ANOS_HISTORICO {
        for mes in scanner::descoberta::listar_meses(raiz, ano) {
            for caminho in scanner::descoberta::listar_arquivos(raiz, ano, &mes, dic) {
                if !caminho.is_file() || ja_extraidos.contains(&scanner::chave_cache(raiz, &caminho)) {
                    continue;
                }
                let Some(pendentes) = pendentes else {
                    achados.push(caminho);
                    continue;
                };
                let analisado = scanner::analise_arquivo::analisar_arquivo(&caminho, ano, &mes, dic);
                let nome_entidade =
                    analisado.entidade.as_ref().map_or(analisado.nome_exibicao.as_str(), |e| e.nome.as_str());
                if pendentes.contains(&((*ano).to_string(), mes.to_uppercase(), nome_entidade.to_string())) {
                    achados.push(caminho);
                }
            }
        }
    }
    achados
}

pub(crate) async fn arquivos_pendentes_de_extracao(pool: &SqlitePool, raiz: &Path) -> Result<Vec<PathBuf>, String> {
    let dic = scanner::dicionario::carregar(pool).await?;
    let ja_extraidos: HashSet<String> =
        sqlx::query_scalar(SQL_JA_EXTRAIDOS).fetch_all(pool).await.map_err(|e| e.to_string())?.into_iter().collect();
    let total_historico: i64 =
        sqlx::query_scalar(SQL_TOTAL_HISTORICO).fetch_one(pool).await.map_err(|e| e.to_string())?;
    let pendentes: Option<HashSet<ChavePendente>> = if total_historico > 0 {
        let linhas: Vec<ChavePendente> =
            sqlx::query_as(SQL_HISTORICO_PENDENTE).fetch_all(pool).await.map_err(|e| e.to_string())?;
        Some(linhas.into_iter().map(|(ano, mes, nome)| (ano, mes.to_uppercase(), nome)).collect())
    } else {
        None
    };

    let raiz = raiz.to_path_buf();
    crate::concorrencia::bloqueante_com_vaga(move || varrer_pendentes(&raiz, &dic, &ja_extraidos, pendentes.as_ref()))
        .await
}

/// Payload do evento `historico:progresso` emitido a cada fatura processada.
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoricoProgressoPayload {
    pub processados: usize,
    pub total: usize,
    pub valor_encontrado_centavos: i64,
    pub arquivo: String,
}

/// Payload do evento `historico:concluido` emitido ao finalizar o lote inteiro.
#[derive(Debug, Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoricoConcluidoPayload {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    pub arquivos_processados: usize,
    pub materializacao: MaterializacaoResultado,
}

/// Orquestra a extração concorrente com semáforo compartilhado do lote.
async fn processar(
    app: &AppHandle,
    pool: &SqlitePool,
    estado: &ExtracaoState,
) -> Result<HistoricoConcluidoPayload, String> {
    let raiz = crate::caminhos::ler_config(pool, "raiz_documentos")
        .await?
        .ok_or_else(|| "nenhuma pasta de documentos configurada".to_string())?;
    let raiz: Arc<str> = Arc::from(raiz);

    let pendentes = arquivos_pendentes_de_extracao(pool, Path::new(&*raiz)).await?;
    let arquivos_processados = pendentes.len();

    if arquivos_processados > 0 {
        let semaforo = estado.semaforo_lote();
        let contador = Arc::new(AtomicUsize::new(0));
        // Cofre ilegível aborta a varredura: sem senha, todo PDF protegido voltaria como falha com `ok: true`.
        let senhas = Arc::new(extracao::senhas::para_extrator(pool, Arc::clone(&estado.cofre)).await?);
        let mut tarefas = Vec::with_capacity(arquivos_processados);

        for caminho in pendentes {
            let app = app.clone();
            let pool = pool.clone();
            let semaforo = semaforo.clone();
            let contador = contador.clone();
            let raiz = Arc::clone(&raiz);
            let senhas = Arc::clone(&senhas);

            tarefas.push(tokio::spawn(async move {
                let Ok(_permit) = semaforo.acquire().await else {
                    return Err("semáforo de extração encerrado".into());
                };
                let estado = app.state::<ExtracaoState>();
                let resultado = extracao::executar_arquivo_unico(&app, &pool, &estado, &raiz, &senhas, &caminho).await;

                let chave = scanner::chave_cache(Path::new(&*raiz), &caminho);
                let valor_encontrado: i64 =
                    sqlx::query_scalar("SELECT valor_centavos FROM valores_extraidos WHERE chave_relativa = ?")
                        .bind(&chave)
                        .fetch_optional(&pool)
                        .await
                        .ok()
                        .flatten()
                        .flatten()
                        .unwrap_or(0);

                let processados = contador.fetch_add(1, Ordering::SeqCst) + 1;
                let arquivo = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();

                let _ = app.emit(
                    "historico:progresso",
                    HistoricoProgressoPayload {
                        processados,
                        total: arquivos_processados,
                        valor_encontrado_centavos: valor_encontrado,
                        arquivo,
                    },
                );

                resultado
            }));
        }

        for tarefa in tarefas {
            match tarefa.await {
                Ok(Ok(_)) => {}
                Ok(Err(erro)) => tracing::warn!("falha ao extrair arquivo: {erro}"),
                Err(erro) => tracing::warn!("tarefa de extração abortou: {erro}"),
            }
        }
    }

    let materializacao = materializar_historico(pool).await?;
    Ok(HistoricoConcluidoPayload { ok: true, erro: None, arquivos_processados, materializacao })
}

/// Comando IPC principal: dispara o backfill histórico assíncrono via `tokio::spawn`
/// e retorna `Ok(())` imediatamente ao frontend.
#[tauri::command]
pub async fn iniciar_extracao_historica_background(app_handle: AppHandle) -> Result<(), String> {
    if !app_handle.state::<ExtracaoHistoricaState>().tentar_iniciar() {
        return Err(ERRO_VARREDURA_EM_ANDAMENTO.to_string());
    }
    let pool = app_handle.state::<Db>().0.clone();
    let app_bg = app_handle.clone();
    tokio::spawn(async move {
        let libera = LiberaVarredura(app_bg.clone());
        let estado = app_bg.state::<ExtracaoState>();
        let payload = match processar(&app_bg, &pool, &estado).await {
            Ok(p) => p,
            Err(e) => HistoricoConcluidoPayload { ok: false, erro: Some(e), ..Default::default() },
        };
        // Libera ANTES de emitir: o front reabilita o botão ao receber o evento,
        // e um clique imediato não pode esbarrar na trava ainda presa.
        drop(libera);
        let _ = app_bg.emit("historico:concluido", payload);
    });
    Ok(())
}

/// Consultado pelo front ao montar o app: re-hidrata o estado "rodando" depois
/// de recarregar a janela ou trocar de aba no meio de uma varredura.
#[tauri::command]
pub async fn extracao_historica_status(estado: State<'_, ExtracaoHistoricaState>) -> Result<bool, String> {
    Ok(estado.rodando())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::fs;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        scanner::dicionario::semear_se_vazio(&pool).await.expect("seed do dicionário não deve falhar");
        pool
    }

    #[tokio::test]
    async fn arquivos_pendentes_de_extracao_inclui_arquivo_nunca_extraido() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();
        let dir = raiz.path().join("2023").join("Contas").join("JAN");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("fatura-agua.pdf"), b"conteudo").unwrap();

        let pendentes = arquivos_pendentes_de_extracao(&pool, raiz.path()).await.unwrap();

        assert_eq!(pendentes.len(), 1);
        assert_eq!(pendentes[0].file_name().unwrap().to_str().unwrap(), "fatura-agua.pdf");
    }

    #[tokio::test]
    async fn arquivos_pendentes_de_extracao_ignora_arquivo_ja_no_cache() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();
        let dir = raiz.path().join("2023").join("Contas").join("JAN");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("fatura-agua.pdf"), b"conteudo").unwrap();

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo) \
             VALUES ('2023/contas/jan/fatura-agua.pdf', 5000, 'alta', 8, 3, 'fatura-agua.pdf')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let pendentes = arquivos_pendentes_de_extracao(&pool, raiz.path()).await.unwrap();

        assert!(pendentes.is_empty(), "arquivo já em valores_extraidos não deve ser reprocessado");
    }

    #[tokio::test]
    async fn arquivos_pendentes_de_extracao_sem_pasta_nenhuma_e_vazio() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();

        let pendentes = arquivos_pendentes_de_extracao(&pool, raiz.path()).await.unwrap();

        assert!(pendentes.is_empty());
    }

    #[tokio::test]
    async fn arquivos_pendentes_de_extracao_filtra_contas_historico_com_valor_zerado_ou_nulo() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();

        // Cria diretórios para 2022 (fora do range), 2023 e 2024
        let dir_2022 = raiz.path().join("2022").join("Contas").join("JAN");
        let dir_2023 = raiz.path().join("2023").join("Contas").join("JAN");
        let dir_2024 = raiz.path().join("2024").join("Contas").join("FEV");
        fs::create_dir_all(&dir_2022).unwrap();
        fs::create_dir_all(&dir_2023).unwrap();
        fs::create_dir_all(&dir_2024).unwrap();

        fs::write(dir_2022.join("fatura-luz-2022.pdf"), b"antigo").unwrap();
        fs::write(dir_2023.join("fatura-luz.pdf"), b"2023").unwrap();
        fs::write(dir_2024.join("fatura-gas.pdf"), b"2024").unwrap();

        // Popula contas_historico:
        // - 2023 JAN Energia: valor NULL (pendente)
        // - 2024 FEV Gás: valor 5000 (preenchido)
        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos) \
             VALUES ('Energia', 'Casa', '2023', 'JAN', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos) \
             VALUES ('Gás', 'Casa', '2024', 'FEV', 5000)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let pendentes = arquivos_pendentes_de_extracao(&pool, raiz.path()).await.unwrap();

        // Apenas a fatura de 2023 pendente deve ser retornada:
        // 2022 fica de fora do range 2023-2025; 2024 já possui valor_centavos preenchido
        assert_eq!(pendentes.len(), 1);
        assert_eq!(pendentes[0].file_name().unwrap().to_str().unwrap(), "fatura-luz.pdf");
    }

    #[tokio::test]
    async fn varredura_retroativa_fica_em_2023_a_2025_e_ignora_pasta_invalida() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();
        // Histórico vazio: vale todo arquivo ainda não extraído dentro de ANOS_HISTORICO.
        for (ano, mes, arquivo) in [
            ("2022", "JAN", "fatura-agua-2022.pdf"),
            ("2023", "JAN", "fatura-agua-2023.pdf"),
            ("2025", "DEZ", "fatura-agua-2025.pdf"),
            ("2026", "JAN", "fatura-agua-2026.pdf"),
            ("2023", "Janeiro", "fatura-agua-janeiro.pdf"),
            ("22023", "JAN", "fatura-agua-22023.pdf"),
        ] {
            let dir = raiz.path().join(ano).join("Contas").join(mes);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(arquivo), b"conteudo").unwrap();
        }

        let mut nomes: Vec<String> = arquivos_pendentes_de_extracao(&pool, raiz.path())
            .await
            .unwrap()
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        nomes.sort();

        // Caracterização (ver pendências): 2026 fica de fora mesmo depois de fechado.
        assert_eq!(nomes, vec!["fatura-agua-2023.pdf", "fatura-agua-2025.pdf"]);
        assert_eq!(ANOS_HISTORICO, &["2023", "2024", "2025"]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn varredura_de_pendentes_passa_pela_vaga() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("2024").join("Contas").join("JAN");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fatura-agua.pdf"), b"conteudo").unwrap();
        let pool = pool_migrado().await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let achados = arquivos_pendentes_de_extracao(&pool, tmp.path()).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser varrido com uma vaga em mãos");
        presas.devolver().await;
        assert_eq!(achados.len(), 1);
    }

    #[tokio::test]
    async fn erro_de_banco_no_total_do_historico_nao_vira_reprocessar_tudo() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = pool_migrado().await;
        sqlx::query("DROP TABLE contas_historico").execute(&pool).await.unwrap();

        let erro = arquivos_pendentes_de_extracao(&pool, tmp.path()).await.unwrap_err();
        assert!(erro.contains("contas_historico"), "o erro do banco tem de chegar a quem chamou: {erro}");
    }

    #[test]
    fn contrato_historico_progresso_so_inteiros() {
        let payload = HistoricoProgressoPayload {
            processados: 1,
            total: 10,
            valor_encontrado_centavos: 4500,
            arquivo: "fatura.pdf".into(),
        };
        assert_contrato(&payload, &["processados", "total", "valorEncontradoCentavos", "arquivo"]);
    }

    #[test]
    fn contrato_historico_concluido_so_inteiros() {
        let payload = HistoricoConcluidoPayload {
            ok: false,
            erro: Some("falhou".into()),
            arquivos_processados: 3,
            materializacao: MaterializacaoResultado { anos_processados: 1, meses_processados: 2, contas_gravadas: 3 },
        };
        assert_contrato(&payload, &["ok", "erro", "arquivosProcessados", "materializacao"]);
        assert_contrato(&payload.materializacao, &["anosProcessados", "mesesProcessados", "contasGravadas"]);
    }

    #[test]
    fn historico_concluido_payload_serializa_em_camel_case() {
        let payload = HistoricoConcluidoPayload {
            ok: true,
            erro: None,
            arquivos_processados: 3,
            materializacao: MaterializacaoResultado { anos_processados: 1, meses_processados: 2, contas_gravadas: 5 },
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "ok": true,
                "arquivosProcessados": 3,
                "materializacao": {"anosProcessados": 1, "mesesProcessados": 2, "contasGravadas": 5},
            })
        );
    }

    #[test]
    fn trava_de_varredura_impede_segunda_execucao_ate_finalizar() {
        let estado = ExtracaoHistoricaState::default();

        assert!(estado.tentar_iniciar());
        assert!(estado.rodando());
        assert!(!estado.tentar_iniciar(), "segunda varredura não pode começar com a primeira rodando");

        estado.finalizar();

        assert!(!estado.rodando());
        assert!(estado.tentar_iniciar(), "depois de finalizar, uma nova varredura pode começar");
    }
}
