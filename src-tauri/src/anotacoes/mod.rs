//! A aba "Anotações" de Contas de Casa: os comandos `anotacoes_*` mais o
//! vigia do arquivo. Porte de `ipc-anotacoes.js`.
//!
//! A FONTE DE VERDADE É O `.TXT` DO USUÁRIO, na pasta de documentos —
//! única exceção à regra "o app nunca escreve em `raiz_documentos`",
//! limitada a este arquivo nomeado. Toda a lógica de parsing vive em
//! `parser` e toda a lógica de disco (travas, histórico, virada de mês)
//! vive em `disco`, ambos sem `AppHandle`/estado — só aqui ficam a ponte
//! Tauri e o vigia.
//!
//! Diferença de arquitetura frente ao original: lá o MESMO módulo JS
//! rodava tanto no processo principal quanto no renderer (evitava dois
//! parsers do mesmo arquivo divergirem um dia). Aqui, com Rust e
//! TypeScript sendo linguagens diferentes, o documento inteiro
//! (`DocumentoSaida`) é sempre resolvido no Rust e mandado pronto para a
//! UI — a UI nunca reimplementa `analisar`/`ordenarParaLeitura`, só chama
//! um comando por edição e redesenha com o que volta. Um único parser
//! continua existindo, só que do lado do processo principal.

pub mod disco;
pub mod pagas;
pub mod parser;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use chrono::{Datelike, Local};
use notify::Watcher;
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::db::Db;
use parser::{Documento, Status};

/// Mesma cadência da ronda de faturas do original — cobre o que o
/// `notify` sozinho não pega (sincronização de nuvem não dispara evento
/// de filesystem; ver aviso em `disco.rs`).
const INTERVALO_RONDA: Duration = Duration::from_millis(4000);

#[derive(Default)]
pub(crate) struct Interno {
    caminho: Option<PathBuf>,
    vigiado: Option<PathBuf>,
    assinatura: String,
    doc: Option<Documento>,
    watcher: Option<notify::RecommendedWatcher>,
}

pub struct AnotacoesState {
    pub(crate) interno: Mutex<Interno>,
    pub(crate) escrita: tokio::sync::Mutex<()>,
    /// Uma carga do arquivo vivo por vez (leitura + virada do mês): sempre tomada antes de `escrita`.
    pub(crate) carga: tokio::sync::Mutex<()>,
    pub(crate) vigia_agendado: std::sync::atomic::AtomicBool,
}

impl Default for AnotacoesState {
    fn default() -> Self {
        Self {
            interno: Mutex::new(Interno::default()),
            escrita: tokio::sync::Mutex::new(()),
            carga: tokio::sync::Mutex::new(()),
            vigia_agendado: std::sync::atomic::AtomicBool::new(false),
        }
    }
}

impl AnotacoesState {
    pub(crate) fn interno(&self) -> std::sync::MutexGuard<'_, Interno> {
        self.interno.lock().unwrap_or_else(|e| e.into_inner())
    }
}

// ------------------------------------------------------------------ DTOs

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CompetenciaSaida {
    pub ano: i32,
    pub mes: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ItemSaida {
    pub linha: usize,
    pub numero: u32,
    pub destaque: bool,
    pub nome: String,
    pub texto_editavel: String,
    pub parcela: Option<parser::Parcela>,
    pub dia: Option<u32>,
    pub valor_centavos: Option<i64>,
    pub status: Option<Status>,
    pub ambiguo: bool,
    pub atrasado: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DocumentoSaida {
    pub competencia: Option<CompetenciaSaida>,
    pub itens: Vec<ItemSaida>,
    /// Índices de `itens`, na ordem em que a tela deve exibi-los — a
    /// ordem do array em si continua sendo a do arquivo.
    pub ordem_leitura: Vec<usize>,
    pub livre: String,
    pub pendentes: usize,
}

fn doc_saida(doc: &Documento) -> DocumentoSaida {
    let hoje = parser::dia_de_hoje_se(doc.competencia.as_ref(), Local::now().date_naive());
    let ordem_leitura = parser::ordenar_para_leitura(&doc.itens, hoje);
    DocumentoSaida {
        competencia: doc.competencia.as_ref().map(|c| CompetenciaSaida { ano: c.ano, mes: c.mes.clone() }),
        itens: doc
            .itens
            .iter()
            .map(|i| ItemSaida {
                linha: i.linha,
                numero: i.numero,
                destaque: i.destaque,
                nome: i.nome.clone(),
                texto_editavel: i.texto_editavel.clone(),
                parcela: i.parcela,
                dia: i.dia,
                valor_centavos: i.valor_centavos,
                status: i.status,
                ambiguo: i.ambiguo,
                atrasado: parser::esta_atrasado(i, hoje),
            })
            .collect(),
        ordem_leitura,
        livre: doc.livre.clone(),
        pendentes: parser::contar_pendentes(doc),
    }
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ArquivoAnotacao {
    pub caminho: String,
    pub nome: String,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AnotacoesLeitura {
    pub ok: bool,
    pub sem_arquivo: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caminho: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc: Option<DocumentoSaida>,
    pub outros: Vec<ArquivoAnotacao>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mes_fechado: Option<String>,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AnotacoesOperacao {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    pub conflito: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc: Option<DocumentoSaida>,
    /// Só preenchido por `anotacoes_remover_item` — o texto renderizado
    /// de antes da remoção, para a UI oferecer "desfazer" chamando
    /// `anotacoes_restaurar_texto`. Igual ao "desfazer" do app original,
    /// que restaura o documento anterior inteiro em vez de reinserir só o
    /// item — reinserir a mão arriscaria remontar o arquivo diferente do
    /// que estava lá.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texto_anterior: Option<String>,
    /// texto logo depois da remoção; o Desfazer só vale se o arquivo ainda for este
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texto_posterior: Option<String>,
    /// Só em conflito: caminho onde a versão da tela foi guardada em
    /// histórico antes de o disco vencer — a UI pode oferecer "abrir o
    /// que foi guardado" (via `anotacoes_abrir`) apontando pra cá.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guardado: Option<String>,
    /// A competência virou durante esta gravação — o mês anterior foi
    /// congelado neste caminho. A UI deve avisar, senão o usuário acha
    /// que o conteúdo do mês que fechou simplesmente sumiu.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mes_fechado: Option<String>,
}

// -------------------------------------------------------- escopo/permissão

/// Fronteira de segurança de tudo que abre ou lê por caminho vindo do
/// frontend: só o arquivo vivo, os outros `.txt` de anotação da pasta de
/// documentos, e o que o próprio app gravou em `historico/`. Mesma
/// disciplina de `arquivos::dentro_de`. Porte de `anotacaoPermitida`
/// (`ipc-anotacoes.js:76-83`). Só `.txt`: `anotacoes_abrir` entrega o
/// arquivo ao app padrão do SO, e qualquer outra extensão ali viraria
/// execução.
struct EscopoEOutros {
    permitido: bool,
    outros: Vec<ArquivoAnotacao>,
}

fn escopo_e_outros(
    raiz: Option<&Path>,
    vivo: Option<&Path>,
    alvo: Option<&Path>,
    dir_anotacoes: &Path,
) -> EscopoEOutros {
    let candidatos = raiz.map(crate::caminhos::candidatos_anotacoes).unwrap_or_default();
    let dir_anotacoes_canon = crate::arquivos::resolver_caminho(dir_anotacoes);
    let permitido = match alvo {
        Some(alvo) => {
            if !alvo.extension().is_some_and(|e| e.eq_ignore_ascii_case("txt")) {
                false
            } else if vivo.is_some_and(|v| alvo == v) || candidatos.iter().any(|c| c == alvo) {
                true
            } else {
                crate::arquivos::dentro_de_base_resolvida(&dir_anotacoes_canon, alvo)
            }
        }
        None => false,
    };

    let vivo_canon = vivo.and_then(|p| p.canonicalize().ok());
    let outros = candidatos
        .into_iter()
        .filter(|c| match &vivo_canon {
            Some(v) => c.canonicalize().map(|cc| &cc != v).unwrap_or(true),
            None => true,
        })
        .map(|c| ArquivoAnotacao {
            nome: c.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            caminho: c.display().to_string(),
        })
        .collect();

    EscopoEOutros { permitido, outros }
}

#[cfg(test)]
fn anotacao_permitida(alvo: &Path, raiz: Option<&Path>, vivo: Option<&Path>, dir_anotacoes: &Path) -> bool {
    escopo_e_outros(raiz, vivo, Some(alvo), dir_anotacoes).permitido
}

async fn verificar_escopo_e_outros(
    dados: &Path,
    raiz: Option<&Path>,
    vivo: Option<&Path>,
    alvo: &Path,
) -> Result<EscopoEOutros, String> {
    let dados_buf = dados.to_path_buf();
    let raiz_buf = raiz.map(|p| p.to_path_buf());
    let vivo_buf = vivo.map(|p| p.to_path_buf());
    let alvo_buf = alvo.to_path_buf();
    crate::concorrencia::bloqueante_com_vaga(move || {
        let dir = crate::caminhos::dir_anotacoes(&dados_buf);
        escopo_e_outros(raiz_buf.as_deref(), vivo_buf.as_deref(), Some(&alvo_buf), &dir)
    })
    .await
    .map_err(|e| format!("verificação de escopo bloqueante falhou: {e}"))
}

async fn permitido(app: &AppHandle, db: &SqlitePool, estado: &AnotacoesState, alvo: &Path) -> Result<bool, String> {
    let vivo = estado.interno().caminho.clone();
    let raiz = crate::caminhos::ler_config(db, "raiz_documentos").await?.map(PathBuf::from);
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(verificar_escopo_e_outros(&dados, raiz.as_deref(), vivo.as_deref(), alvo).await?.permitido)
}

/// Os outros `.txt` de anotação que existem — histórico de anos
/// anteriores, só leitura. Porte de `outrosArquivosAnotacoes`
/// (`ipc-anotacoes.js:61-67`).
async fn outros_arquivos(
    app: &AppHandle,
    raiz: Option<&Path>,
    vivo: Option<&Path>,
) -> Result<Vec<ArquivoAnotacao>, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let raiz_buf = raiz.map(|p| p.to_path_buf());
    let vivo_buf = vivo.map(|p| p.to_path_buf());
    let res = crate::concorrencia::bloqueante_com_vaga(move || {
        let dir = crate::caminhos::dir_anotacoes(&dados);
        escopo_e_outros(raiz_buf.as_deref(), vivo_buf.as_deref(), None, &dir).outros
    })
    .await
    .map_err(|e| format!("listagem de outros arquivos bloqueante falhou: {e}"))?;
    Ok(res)
}

// ----------------------------------------------------------------- vigia

/// Confere se o arquivo mudou por fora. Chamado tanto pelo `notify`
/// quanto pela ronda periódica — dois gatilhos pelo mesmo motivo do
/// original: `notify` não vê mudança trazida por sincronização de nuvem,
/// e a ronda não depende de nada do sistema operacional. Porte de
/// `conferirAnotacoes` (`ipc-anotacoes.js:100-116`).
async fn conferir_core(dados: &Path, estado: &AnotacoesState) -> bool {
    let _escrita = estado.escrita.lock().await;
    let (caminho, assinatura_anterior) = {
        let interno = estado.interno();
        (interno.caminho.clone(), interno.assinatura.clone())
    };
    let Some(caminho) = caminho else { return false };
    // `dir_anotacoes` cria a pasta se faltar: disco, então dentro da vaga.
    let dados = dados.to_path_buf();

    let res = crate::concorrencia::bloqueante_com_vaga(move || {
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let atual = disco::assinatura(&caminho);
        if atual.is_empty() || atual == assinatura_anterior {
            return None;
        }

        let texto = disco::ler_texto(&caminho)?;
        if texto.is_empty() {
            return None;
        }

        if !disco::eh_arquivo_mensal(&dir, &caminho) {
            let anterior = disco::ler_ultimo_visto(&dir);
            disco::registrar_mudanca(&dir, anterior.as_deref(), &texto, Local::now());
        }
        Some((atual, texto))
    })
    .await;

    let Ok(Some((atual, texto))) = res else { return false };

    {
        let mut interno = estado.interno();
        interno.assinatura = atual;
        interno.doc = Some(parser::analisar(&texto));
    }
    true
}

/// Confere se o arquivo mudou por fora. Chamado tanto pelo `notify`
/// quanto pela ronda periódica — dois gatilhos pelo mesmo motivo do
/// original: `notify` não vê mudança trazida por sincronização de nuvem,
/// e a ronda não depende de nada do sistema operacional. Porte de
/// `conferirAnotacoes` (`ipc-anotacoes.js:100-116`).
async fn conferir_anotacoes(app: &AppHandle) {
    let estado = app.state::<AnotacoesState>();
    let Ok(dados) = app.path().app_data_dir() else { return };
    if conferir_core(&dados, &estado).await {
        let _ = app.emit("anotacoes:atualizadas", ());
    }
}

/// Religa só o `notify`, sem refazer a descoberta do arquivo. Chamado
/// depois de toda leitura/gravação bem-sucedida — mesmo cuidado do
/// original (`religarVigiaAnotacoes`), ainda que aqui a gravação nunca
/// troque a identidade do arquivo por rename: religar de qualquer forma é
/// barato e cobre peculiaridades de backend de watcher por plataforma.
fn iniciar_vigia(app: &AppHandle, estado: &AnotacoesState, caminho: PathBuf) {
    {
        let interno = estado.interno();
        if interno.vigiado.as_ref() == Some(&caminho) && interno.watcher.is_some() {
            return;
        }
    }

    // Fecha o antigo antes de abrir o novo. O `Drop` do notify e o `watch` (que
    // abre um handle no arquivo do OneDrive) rodam fora da worker do tokio;
    // religar é melhor esforço, então não espera terminar.
    let antigo = {
        let mut interno = estado.interno();
        interno.vigiado = None;
        interno.watcher.take()
    };
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        drop(antigo);
        let app_evento = app2.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if res.is_ok() {
                let app3 = app_evento.clone();
                let estado = app3.state::<AnotacoesState>();
                if estado
                    .vigia_agendado
                    .compare_exchange(
                        false,
                        true,
                        std::sync::atomic::Ordering::SeqCst,
                        std::sync::atomic::Ordering::SeqCst,
                    )
                    .is_ok()
                {
                    tauri::async_runtime::spawn(async move {
                        let estado = app3.state::<AnotacoesState>();
                        estado.vigia_agendado.store(false, std::sync::atomic::Ordering::SeqCst);
                        conferir_anotacoes(&app3).await;
                    });
                }
            }
        });
        let Ok(mut w) = watcher else { return };
        if w.watch(&caminho, notify::RecursiveMode::NonRecursive).is_err() {
            return;
        }
        let estado = app2.state::<AnotacoesState>();
        let sobra = {
            let mut interno = estado.interno();
            interno.vigiado = Some(caminho);
            interno.watcher.replace(w)
        };
        drop(sobra);
    });
}

/// Ronda periódica — chamada uma única vez no `.setup()` do app, roda
/// pelo tempo de vida inteiro do processo (mesmo padrão de `setInterval`
/// do original, sem contraparte de `pararVigiaAnotacoes`: o processo
/// morrendo já encerra a tarefa).
pub fn iniciar_ronda(app: &AppHandle) {
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(INTERVALO_RONDA).await;
            conferir_anotacoes(&app2).await;
        }
    });
}

// ------------------------------------------------------------- comandos

async fn ler_core(dados: &Path, estado: &AnotacoesState, caminho: &Path) -> Result<disco::LeituraResultado, String> {
    let dados = dados.to_path_buf();
    let c = caminho.to_path_buf();
    let agora = Local::now();
    let r = crate::concorrencia::bloqueante_com_vaga(move || {
        disco::ler(&crate::caminhos::dir_anotacoes(&dados), &c, agora)
    })
    .await
    .map_err(|e| format!("leitura bloqueante de anotações falhou: {e}"))?;

    if r.ok {
        let mut interno = estado.interno();
        interno.caminho = Some(caminho.to_path_buf());
        interno.assinatura = r.assinatura.clone().unwrap_or_default();
        interno.doc = r.doc.clone();
    }
    Ok(r)
}

pub fn validar_chave_mes(chave: &str) -> Result<(i32, u32), String> {
    let Some((ano_str, mes_str)) = chave.split_once('-') else {
        return Err(format!("mês fora do padrão AAAA-MM: \"{chave}\""));
    };
    if ano_str.len() != 4 || mes_str.len() != 2 {
        return Err(format!("mês fora do padrão AAAA-MM: \"{chave}\""));
    }
    if !ano_str.chars().all(|c| c.is_ascii_digit()) || !mes_str.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("mês fora do padrão AAAA-MM: \"{chave}\""));
    }
    let ano: i32 = ano_str.parse().map_err(|_| format!("mês fora do padrão AAAA-MM: \"{chave}\""))?;
    let mes: u32 = mes_str.parse().map_err(|_| format!("mês fora do padrão AAAA-MM: \"{chave}\""))?;
    if !(2000..=2100).contains(&ano) || !(1..=12).contains(&mes) {
        return Err(format!("mês fora do padrão AAAA-MM: \"{chave}\""));
    }
    Ok((ano, mes))
}

pub async fn ler_mes_core(
    dados: &Path,
    estado: &AnotacoesState,
    caminho: &Path,
    ano: i32,
    mes_num: u32,
) -> Result<AnotacoesLeitura, String> {
    let dados_buf = dados.to_path_buf();
    let caminho_buf = caminho.to_path_buf();
    let agora = Local::now();
    let leitura = crate::concorrencia::bloqueante_com_vaga(move || {
        if !caminho_buf.exists() {
            return None;
        }
        Some(disco::ler(&crate::caminhos::dir_anotacoes(&dados_buf), &caminho_buf, agora))
    })
    .await
    .map_err(|e| format!("leitura bloqueante do mês falhou: {e}"))?;

    if let Some(r) = leitura {
        if !r.ok {
            return Ok(AnotacoesLeitura {
                ok: false,
                erro: r.erro,
                caminho: Some(caminho.display().to_string()),
                nome: r.nome,
                ..Default::default()
            });
        }
        let doc_saida_opt = r.doc.as_ref().map(doc_saida);
        {
            let mut interno = estado.interno();
            interno.caminho = Some(caminho.to_path_buf());
            interno.assinatura = r.assinatura.unwrap_or_default();
            interno.doc = r.doc;
        }
        Ok(AnotacoesLeitura {
            ok: true,
            sem_arquivo: false,
            erro: None,
            caminho: Some(caminho.display().to_string()),
            nome: r.nome,
            doc: doc_saida_opt,
            outros: Vec::new(),
            mes_fechado: None,
        })
    } else {
        let sigla = crate::scanner::descoberta::MESES
            .get((mes_num.saturating_sub(1)) as usize)
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("{mes_num:02}"));
        let ano_dois = ano % 100;
        let doc_vazio = parser::analisar(&format!("{sigla}{ano_dois:02}\n"));
        {
            let mut interno = estado.interno();
            interno.caminho = Some(caminho.to_path_buf());
            interno.assinatura = String::new();
            interno.doc = Some(doc_vazio.clone());
        }
        Ok(AnotacoesLeitura {
            ok: true,
            sem_arquivo: false,
            erro: None,
            caminho: Some(caminho.display().to_string()),
            nome: caminho.file_name().map(|n| n.to_string_lossy().into_owned()),
            doc: Some(doc_saida(&doc_vazio)),
            outros: Vec::new(),
            mes_fechado: None,
        })
    }
}

/// Lê (ou descobre) o arquivo vivo e devolve o documento pronto para a
/// UI. Porte de `anotacoes:ler` (`ipc-anotacoes.js:153-160`).
#[tauri::command]
pub async fn anotacoes_ler(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    mes: Option<String>,
) -> Result<AnotacoesLeitura, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = crate::caminhos::dir_anotacoes(&dados);
    let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?.map(PathBuf::from);

    if let Some(ref chave) = mes {
        let (ano, mes_num) = validar_chave_mes(chave)?;
        let caminho = dir.join(format!("{ano:04}-{mes_num:02}.txt"));
        let vivo_atual = estado.interno().caminho.clone();
        let escopo = verificar_escopo_e_outros(&dados, raiz.as_deref(), vivo_atual.as_deref(), &caminho).await?;
        if !escopo.permitido {
            return Err("caminho fora da pasta é recusado".to_string());
        }
        let mut r = ler_mes_core(&dados, &estado, &caminho, ano, mes_num).await?;
        r.outros = escopo.outros;
        iniciar_vigia(&app, &estado, caminho);
        return Ok(r);
    }

    let ano_atual = Local::now().year();

    let Some(caminho) = crate::caminhos::arquivo_anotacoes(&db.0, raiz.as_deref(), ano_atual).await? else {
        return Ok(AnotacoesLeitura {
            ok: false,
            sem_arquivo: true,
            outros: outros_arquivos(&app, raiz.as_deref(), None).await?,
            ..Default::default()
        });
    };

    let r = carregar_vivo(&dados, &estado, &caminho, Local::now().date_naive()).await?;
    let outros = outros_arquivos(&app, raiz.as_deref(), Some(&caminho)).await?;

    if !r.ok {
        return Ok(AnotacoesLeitura { ok: false, erro: r.erro, outros, ..Default::default() });
    }

    iniciar_vigia(&app, &estado, caminho.clone());

    Ok(AnotacoesLeitura {
        ok: true,
        sem_arquivo: false,
        erro: None,
        caminho: Some(caminho.display().to_string()),
        nome: r.nome,
        // Do estado, não de `r`: a virada do calendário pode ter trocado o mês depois da leitura.
        doc: estado.interno().doc.as_ref().map(doc_saida),
        outros,
        mes_fechado: r.mes_fechado.map(|p| p.display().to_string()),
    })
}

/// Aplica uma transformação pura ao documento carregado, grava no disco
/// (com as quatro travas de `disco::gravar`) e devolve o resultado já
/// serializável — toda edição (`definir_status`/`definir_livre`/
/// `adicionar_item`/`remover_item`) passa por aqui. Porte do miolo comum
/// de `anotacoes:gravar` + `editarAnotacoes` do renderer original.
pub const MAX_TEXTO: usize = 1 << 20;

pub fn extensao_txt_valida(caminho: &Path) -> bool {
    caminho.extension().and_then(|ext| ext.to_str()).map(|ext| ext.eq_ignore_ascii_case("txt")).unwrap_or(false)
}

async fn aplicar_edicao_core(
    dados: &Path,
    estado: &AnotacoesState,
    transformar: impl FnOnce(&Documento) -> Result<Documento, String> + Send + 'static,
) -> Result<AnotacoesOperacao, String> {
    let _escrita = estado.escrita.lock().await;
    aplicar_edicao_travada(dados, estado, transformar).await
}

/// Corpo de `aplicar_edicao_core` para quem já segura `estado.escrita` e precisa
/// ler, conferir e gravar sem soltar a trava (a trava não é reentrante).
async fn aplicar_edicao_travada(
    dados: &Path,
    estado: &AnotacoesState,
    transformar: impl FnOnce(&Documento) -> Result<Documento, String> + Send + 'static,
) -> Result<AnotacoesOperacao, String> {
    let (caminho, assinatura_atual, doc_atual) = {
        let interno = estado.interno();
        (interno.caminho.clone(), interno.assinatura.clone(), interno.doc.clone())
    };
    let (Some(caminho), Some(doc_atual)) = (caminho, doc_atual) else {
        return Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("nenhum arquivo de anotações carregado".to_string()),
            ..Default::default()
        });
    };

    let dados = dados.to_path_buf();
    let doc_original = doc_atual.clone();
    let r = crate::concorrencia::bloqueante_com_vaga(move || {
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let novo_doc = match transformar(&doc_atual) {
            Ok(d) => d,
            Err(e) => return Ok((None, Err(e))),
        };
        let texto_novo = parser::renderizar(&novo_doc);
        let res = disco::gravar(&dir, &caminho, &texto_novo, Some(&assinatura_atual), Local::now());
        Ok::<_, String>((Some(texto_novo), Ok(res)))
    })
    .await
    .map_err(|e| format!("tarefa bloqueante de gravação falhou: {e}"))??;

    let (texto_novo, resultado) = match r {
        (Some(texto_novo), Ok(res)) => (texto_novo, res),
        (_, Err(e)) => {
            return Ok(AnotacoesOperacao {
                ok: false,
                erro: Some(e),
                doc: Some(doc_saida(&doc_original)),
                ..Default::default()
            });
        }
        (None, Ok(_)) => {
            return Err("estado inconsistente na gravação".to_string());
        }
    };

    let doc_reparseado = parser::analisar(&texto_novo);

    match resultado {
        disco::GravarResultado::Ok { assinatura, mes_fechado, .. } => {
            {
                let mut interno = estado.interno();
                interno.assinatura = assinatura;
                interno.doc = Some(doc_reparseado.clone());
            }
            Ok(AnotacoesOperacao {
                ok: true,
                doc: Some(doc_saida(&doc_reparseado)),
                mes_fechado: mes_fechado.map(|p| p.display().to_string()),
                ..Default::default()
            })
        }
        disco::GravarResultado::SemMudanca { assinatura } => {
            {
                let mut interno = estado.interno();
                interno.assinatura = assinatura;
                interno.doc = Some(doc_reparseado.clone());
            }
            Ok(AnotacoesOperacao { ok: true, doc: Some(doc_saida(&doc_reparseado)), ..Default::default() })
        }
        disco::GravarResultado::Conflito { texto_atual, assinatura, guardado } => {
            let doc_disco = parser::analisar(&texto_atual);
            {
                let mut interno = estado.interno();
                interno.assinatura = assinatura;
                interno.doc = Some(doc_disco.clone());
            }
            Ok(AnotacoesOperacao {
                ok: false,
                conflito: true,
                erro: Some("o arquivo mudou fora do app; a tela foi atualizada com o que está no disco".to_string()),
                doc: Some(doc_saida(&doc_disco)),
                guardado: guardado.map(|p| p.display().to_string()),
                ..Default::default()
            })
        }
        disco::GravarResultado::RecusadoVazio => Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("gravação recusada: apagaria todo o conteúdo do arquivo".to_string()),
            doc: Some(doc_saida(&doc_original)),
            ..Default::default()
        }),
        disco::GravarResultado::FalhaIntegridade => Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("o conteúdo não passou na conferência de integridade".to_string()),
            doc: Some(doc_saida(&doc_original)),
            ..Default::default()
        }),
        disco::GravarResultado::ErroEscrita(e) => Ok(AnotacoesOperacao {
            ok: false,
            erro: Some(e),
            doc: Some(doc_saida(&doc_original)),
            ..Default::default()
        }),
    }
}

async fn aplicar_edicao(
    app: &AppHandle,
    estado: &AnotacoesState,
    transformar: impl FnOnce(&Documento) -> Result<Documento, String> + Send + 'static,
) -> Result<AnotacoesOperacao, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let op = aplicar_edicao_core(&dados, estado, transformar).await?;
    if op.ok {
        religar_apos_edicao(estado, |caminho| iniciar_vigia(app, estado, caminho));
    }
    Ok(op)
}

/// Religa o vigia depois de uma edição gravada. O caminho é copiado numa
/// instrução própria: num `if let` direto sobre `estado.interno()` o guard do
/// `std::Mutex` viveria o bloco inteiro (edição 2021), e `religar` (que trava
/// `interno()` de novo) travaria a mesma thread — deadlock em toda edição.
fn religar_apos_edicao(estado: &AnotacoesState, religar: impl FnOnce(PathBuf)) {
    let caminho = estado.interno().caminho.clone();
    if let Some(caminho) = caminho {
        religar(caminho);
    }
}

/// Apelidos do dicionário por chave de entidade (`telecom` → `["claro"]`).
async fn apelidos_por_entidade(db: &SqlitePool) -> Result<std::collections::HashMap<String, Vec<String>>, String> {
    let dic = crate::scanner::dicionario::carregar(db).await?;
    Ok(dic.entidades.into_iter().map(|(chave, e)| (chave, e.aliases)).collect())
}

/// Conta do mês que virou paga → item da anotação passa para OK, pelo mesmo
/// caminho das edições da tela (trava, histórico, conflito). Devolve quantas
/// linhas mudaram; sem arquivo de anotações, 0. Lê o arquivo se a aba ainda
/// não foi aberta nesta sessão.
async fn marcar_pagas_core(
    dados: &Path,
    db: &SqlitePool,
    estado: &AnotacoesState,
    ano: &str,
    mes: &str,
) -> Result<usize, String> {
    if estado.interno().doc.is_none() {
        let raiz = crate::caminhos::ler_config(db, "raiz_documentos").await?.map(PathBuf::from);
        let Some(caminho) = crate::caminhos::arquivo_anotacoes(db, raiz.as_deref(), Local::now().year()).await? else {
            return Ok(0);
        };
        if !ler_core(dados, estado, &caminho).await?.ok {
            return Ok(0);
        }
    }

    let mesma_competencia = estado
        .interno()
        .doc
        .as_ref()
        .and_then(|d| d.competencia.as_ref())
        .is_some_and(|c| c.ano.to_string() == ano && c.mes.eq_ignore_ascii_case(mes));
    if !mesma_competencia {
        return Ok(0);
    }

    let contas = crate::contas::escanear_mes_completo(db, ano, mes).await?;
    let apelidos = apelidos_por_entidade(db).await?;
    let previstas = estado.interno().doc.as_ref().map_or(0, |d| pagas::itens_pagos(d, &contas, &apelidos).len());
    if previstas == 0 {
        return Ok(0);
    }

    // Recalcula sobre o documento que a trava de escrita entrega, não sobre a prévia.
    let op = aplicar_edicao_core(dados, estado, move |doc| {
        pagas::itens_pagos(doc, &contas, &apelidos)
            .into_iter()
            .try_fold(doc.clone(), |d, linha| parser::definir_status(&d, linha, Some(Status::Ok)))
    })
    .await?;
    if !op.ok {
        return Err(op.erro.unwrap_or_else(|| "gravação recusada".to_string()));
    }
    Ok(previstas)
}

/// Chamado pelo vigia de documentos depois de extrair o mês. Falha só vira
/// aviso no log: a anotação é conveniência, nunca bloqueia a extração.
pub(crate) async fn marcar_pagas_do_mes(app: &AppHandle, db: &SqlitePool, ano: &str, mes: &str) {
    let Ok(dados) = app.path().app_data_dir() else { return };
    let estado = app.state::<AnotacoesState>();
    match marcar_pagas_core(&dados, db, &estado, ano, mes).await {
        Ok(0) => {}
        Ok(n) => {
            tracing::info!("anotações: {n} item(ns) de {mes}/{ano} marcado(s) como pago(s)");
            religar_apos_edicao(&estado, |caminho| iniciar_vigia(app, &estado, caminho));
            let _ = app.emit("anotacoes:atualizadas", ());
        }
        Err(e) => tracing::warn!("anotações: não deu para marcar as pagas de {mes}/{ano}: {e}"),
    }
}

async fn assegurar_vivo_carregado(
    dados: &Path,
    estado: &AnotacoesState,
    caminho_vivo: Option<&Path>,
    hoje: chrono::NaiveDate,
) -> Result<(), String> {
    let Some(caminho) = caminho_vivo else {
        let mut interno = estado.interno();
        interno.caminho = None;
        interno.assinatura.clear();
        interno.doc = None;
        return Ok(());
    };
    let ja_carregado = {
        let interno = estado.interno();
        interno.caminho.as_deref() == Some(caminho) && interno.doc.is_some()
    };
    if !ja_carregado {
        let r = carregar_vivo(dados, estado, caminho, hoje).await?;
        if !r.ok {
            let mut interno = estado.interno();
            interno.caminho = None;
            interno.assinatura.clear();
            interno.doc = None;
            return Err(r.erro.unwrap_or_else(|| "não foi possível carregar o arquivo de anotações".to_string()));
        }
    }
    Ok(())
}

async fn assegurar_mes_carregado(
    app: &AppHandle,
    db: &SqlitePool,
    estado: &AnotacoesState,
    mes: Option<&str>,
) -> Result<(), String> {
    let Some(chave) = mes else {
        let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let raiz = crate::caminhos::ler_config(db, "raiz_documentos").await?.map(PathBuf::from);
        let caminho_vivo = crate::caminhos::arquivo_anotacoes(db, raiz.as_deref(), Local::now().year()).await?;
        return assegurar_vivo_carregado(&dados, estado, caminho_vivo.as_deref(), Local::now().date_naive()).await;
    };
    let (ano, mes_num) = validar_chave_mes(chave)?;
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = crate::caminhos::dir_anotacoes(&dados);
    let caminho = dir.join(format!("{ano:04}-{mes_num:02}.txt"));
    if !permitido(app, db, estado, &caminho).await? {
        return Err("caminho fora da pasta é recusado".to_string());
    }

    let ja_carregado = {
        let interno = estado.interno();
        interno.caminho.as_ref() == Some(&caminho) && interno.doc.is_some()
    };
    if !ja_carregado {
        ler_mes_core(&dados, estado, &caminho, ano, mes_num).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn anotacoes_definir_status(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    linha: usize,
    status: Option<Status>,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    aplicar_edicao(&app, &estado, move |doc| parser::definir_status(doc, linha, status)).await
}

async fn aplicar_edicao_com_historico<F>(
    dados: &Path,
    estado: &AnotacoesState,
    editar: F,
) -> Result<AnotacoesOperacao, String>
where
    F: FnOnce(&Documento) -> Result<Documento, String> + Send + 'static,
{
    let _escrita = estado.escrita.lock().await;
    let texto_anterior = estado.interno().doc.as_ref().map(parser::renderizar);
    let mut resultado = aplicar_edicao_travada(dados, estado, editar).await?;
    if resultado.ok {
        resultado.texto_anterior = texto_anterior;
        resultado.texto_posterior = estado.interno().doc.as_ref().map(parser::renderizar);
    }
    Ok(resultado)
}

async fn definir_parcela_core(
    dados: &Path,
    estado: &AnotacoesState,
    linha: usize,
    parcela: Option<parser::Parcela>,
) -> Result<AnotacoesOperacao, String> {
    aplicar_edicao_com_historico(dados, estado, move |doc| parser::definir_parcela(doc, linha, parcela)).await
}

#[tauri::command]
pub async fn anotacoes_definir_parcela(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    linha: usize,
    atual: Option<u32>,
    total: Option<u32>,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    let parcela = match (atual, total) {
        (Some(a), Some(t)) => Some(parser::Parcela { atual: a, total: t }),
        (None, None) => None,
        _ => return Ok(recusa("informe parcela atual e total, ou limpe as duas")),
    };
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let op = definir_parcela_core(&dados, &estado, linha, parcela).await?;
    if op.ok {
        religar_apos_edicao(&estado, |caminho| iniciar_vigia(&app, &estado, caminho));
    }
    Ok(op)
}

async fn editar_item_core(
    dados: &Path,
    estado: &AnotacoesState,
    linha: usize,
    texto: String,
) -> Result<AnotacoesOperacao, String> {
    aplicar_edicao_com_historico(dados, estado, move |doc| parser::editar_item(doc, linha, &texto)).await
}

#[tauri::command]
pub async fn anotacoes_editar_item(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    linha: usize,
    texto: String,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let op = editar_item_core(&dados, &estado, linha, texto).await?;
    if op.ok {
        religar_apos_edicao(&estado, |caminho| iniciar_vigia(&app, &estado, caminho));
    }
    Ok(op)
}

#[tauri::command]
pub async fn anotacoes_definir_livre(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    texto: String,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    if texto.len() > MAX_TEXTO {
        return Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("texto excede o limite de 1 MB".to_string()),
            ..Default::default()
        });
    }
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    aplicar_edicao(&app, &estado, move |doc| Ok(parser::definir_livre(doc, &texto))).await
}

#[tauri::command]
pub async fn anotacoes_adicionar_item(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    nome: String,
    dia: Option<u32>,
    valor_centavos: Option<i64>,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    aplicar_edicao(&app, &estado, move |doc| parser::adicionar_item(doc, &nome, dia, valor_centavos)).await
}

async fn remover_item_core(dados: &Path, estado: &AnotacoesState, linha: usize) -> Result<AnotacoesOperacao, String> {
    aplicar_edicao_com_historico(dados, estado, move |doc| parser::remover_item(doc, linha)).await
}

async fn restaurar_texto_core(
    dados: &Path,
    estado: &AnotacoesState,
    texto: String,
    esperado: String,
) -> Result<AnotacoesOperacao, String> {
    if texto.len() > MAX_TEXTO {
        return Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("texto excede o limite de 1 MB".to_string()),
            ..Default::default()
        });
    }
    let doc_validado = parser::analisar(&texto);
    if parser::renderizar(&doc_validado) != texto {
        return Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("texto de restauração inválido".to_string()),
            ..Default::default()
        });
    }
    aplicar_edicao_core(dados, estado, move |doc_atual| {
        if parser::renderizar(doc_atual) == esperado {
            Ok(doc_validado)
        } else {
            Err("as anotações mudaram depois da remoção".to_string())
        }
    })
    .await
}

#[tauri::command]
pub async fn anotacoes_remover_item(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    linha: usize,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let op = remover_item_core(&dados, &estado, linha).await?;
    if op.ok {
        religar_apos_edicao(&estado, |caminho| iniciar_vigia(&app, &estado, caminho));
    }
    Ok(op)
}

/// Desfaz a última remoção restaurando o texto de antes — mesma ideia do
/// "desfazer" original: repõe o documento anterior inteiro (não reinsere
/// só o item), passando pelas mesmas quatro travas de `disco::gravar`
/// (inclusive a de conflito, caso algo mais tenha escrito entre a
/// remoção e o desfazer).
#[tauri::command]
pub async fn anotacoes_restaurar_texto(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    texto: String,
    esperado: String,
    mes: Option<String>,
) -> Result<AnotacoesOperacao, String> {
    if texto.len() > MAX_TEXTO || esperado.len() > MAX_TEXTO {
        return Ok(AnotacoesOperacao {
            ok: false,
            erro: Some("texto excede o limite de 1 MB".to_string()),
            ..Default::default()
        });
    }
    assegurar_mes_carregado(&app, &db.0, &estado, mes.as_deref()).await?;
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let op = restaurar_texto_core(&dados, &estado, texto, esperado).await?;
    if op.ok {
        religar_apos_edicao(&estado, |caminho| iniciar_vigia(&app, &estado, caminho));
    }
    Ok(op)
}

fn recusa(erro: &str) -> AnotacoesOperacao {
    AnotacoesOperacao { ok: false, erro: Some(erro.to_string()), ..Default::default() }
}

/// Cria o mês seguinte ao do arquivo vivo: mesma lista, marcas tiradas. A
/// gravação passa pelas quatro travas de sempre, e o mês que saiu é congelado
/// em `AAAA-MM.txt` pelo ritual de virada. Nunca sobrescreve um mês que já existe.
async fn criar_mes_core(dados: &Path, estado: &AnotacoesState) -> Result<AnotacoesOperacao, String> {
    // Tudo sob a trava de escrita: o texto que congela e o `texto_anterior` do Desfazer têm de ser o mesmo.
    let _escrita = estado.escrita.lock().await;
    let Some(doc) = estado.interno().doc.clone() else {
        return Ok(recusa("nenhum arquivo de anotações carregado"));
    };
    let Some(atual) = doc.competencia.clone() else {
        return Ok(recusa("O arquivo não tem o mês na primeira linha."));
    };
    if disco::mes_ja_fechado(&crate::caminhos::dir_anotacoes(dados), &parser::mes_seguinte(&atual)) {
        return Ok(recusa("Esse mês já existe."));
    }
    let texto_anterior = parser::renderizar(&doc);
    let mut op = aplicar_edicao_travada(dados, estado, parser::novo_mes_a_partir).await?;
    if op.ok {
        if op.mes_fechado.is_none() {
            // O mês que saiu não foi congelado: sem ele não há mês novo, volta ao texto de antes.
            let volta = aplicar_edicao_travada(dados, estado, move |_| Ok(doc)).await?;
            if !volta.ok {
                return Ok(volta);
            }
            return Ok(recusa("Não foi possível guardar o mês anterior; nada foi criado."));
        }
        op.texto_anterior = Some(texto_anterior);
    }
    Ok(op)
}

async fn carregar_vivo_travado(
    dados: &Path,
    estado: &AnotacoesState,
    caminho: &Path,
    hoje: chrono::NaiveDate,
) -> Result<disco::LeituraResultado, String> {
    let r = ler_core(dados, estado, caminho).await?;
    if r.ok {
        if let Err(erro) = virar_para_o_calendario_core(dados, estado, hoje).await {
            tracing::warn!(%erro, "virada automática do mês das anotações falhou");
        }
    }
    Ok(r)
}

/// Lê o arquivo vivo e, passando o mês do calendário, vira o mês sozinho. Falha na virada
/// não derruba a leitura: o arquivo segue legível e o mês novo se cria à mão.
async fn carregar_vivo(
    dados: &Path,
    estado: &AnotacoesState,
    caminho: &Path,
    hoje: chrono::NaiveDate,
) -> Result<disco::LeituraResultado, String> {
    // Sem esta trava, duas cargas simultâneas leem o mesmo mês e a segunda cria um mês a mais.
    let _carga = estado.carga.lock().await;
    carregar_vivo_travado(dados, estado, caminho, hoje).await
}

/// Quando o calendário passa do mês do arquivo vivo, cria os meses que faltam, um a um
/// (cada criação guarda o anterior em `AAAA-MM.txt`). Devolve quantos criou. Para sem erro
/// quando não dá para seguir (sem mês na 1ª linha, mês já guardado, arquivo adiante do calendário).
async fn virar_para_o_calendario_core(
    dados: &Path,
    estado: &AnotacoesState,
    hoje: chrono::NaiveDate,
) -> Result<u32, String> {
    let alvo = hoje.year() * 12 + hoje.month0() as i32;
    let mut criados = 0;
    // Teto de um ano: arquivo parado há mais tempo vira à mão, não de uma vez.
    for _ in 0..12 {
        let atual = estado.interno().doc.as_ref().and_then(|d| d.competencia.as_ref()).and_then(parser::ordinal);
        if atual.is_none_or(|a| a >= alvo) {
            break;
        }
        if !criar_mes_core(dados, estado).await?.ok {
            break;
        }
        criados += 1;
    }
    Ok(criados)
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AnotacoesVersoes {
    pub ok: bool,
    pub competencia: Option<CompetenciaSaida>,
    pub versoes: Vec<ArquivoAnotacao>,
}

async fn versoes_core(
    dados: &Path,
    estado: &AnotacoesState,
) -> Result<(Option<parser::Competencia>, Vec<disco::VersaoArquivo>), String> {
    let comp = estado.interno().doc.as_ref().and_then(|d| d.competencia.clone());
    let dados = dados.to_path_buf();
    let comp_clone = comp.clone();
    let versoes = crate::concorrencia::bloqueante_com_vaga(move || {
        disco::versoes(&crate::caminhos::dir_anotacoes(&dados), comp_clone.as_ref())
    })
    .await
    .map_err(|e| format!("listagem de versões bloqueante falhou: {e}"))?;
    Ok((comp, versoes))
}

/// Porte de `anotacoes:versoes` (`ipc-anotacoes.js:190-195`).
#[tauri::command]
pub async fn anotacoes_versoes(app: AppHandle, estado: State<'_, AnotacoesState>) -> Result<AnotacoesVersoes, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let (comp, versoes) = versoes_core(&dados, &estado).await?;

    Ok(AnotacoesVersoes {
        ok: true,
        competencia: comp.map(|c| CompetenciaSaida { ano: c.ano, mes: c.mes }),
        versoes: versoes
            .into_iter()
            .map(|v| ArquivoAnotacao { caminho: v.caminho.display().to_string(), nome: v.nome })
            .collect(),
    })
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AnotacoesMeses {
    /// Mês do arquivo vivo; `None` sem arquivo carregado ou sem mês na primeira linha.
    pub vivo: Option<CompetenciaSaida>,
    pub fechados: Vec<CompetenciaSaida>,
}

fn ler_cabecalho_competencia(caminho: &Path) -> Option<parser::Competencia> {
    use std::io::{BufRead, BufReader};
    let arquivo = std::fs::File::open(caminho).ok()?;
    let leitor = BufReader::new(arquivo);
    for linha in leitor.lines().take(64) {
        let linha = linha.ok()?;
        let limpa = linha.trim_start_matches('\u{feff}');
        if !limpa.trim().is_empty() {
            return parser::competencia_de(limpa);
        }
    }
    None
}

/// Os meses que a tela pode abrir: o vivo e os já congelados em disco.
/// `caminho` é o arquivo vivo descoberto: se a leitura ainda não o carregou, carrega aqui.
async fn meses_core(
    dados: &Path,
    estado: &AnotacoesState,
    caminho: Option<&Path>,
    hoje: chrono::NaiveDate,
) -> Result<AnotacoesMeses, String> {
    let vivo = match caminho {
        None => None,
        Some(c) => {
            let (doc_existe, mesmo_caminho) = {
                let interno = estado.interno();
                (interno.doc.is_some(), interno.caminho.as_deref() == Some(c))
            };
            if doc_existe && mesmo_caminho {
                estado.interno().doc.as_ref().and_then(|d| d.competencia.clone())
            } else if !doc_existe {
                // A tela pede a lista junto com `anotacoes_ler`; chegando na frente, o estado está vazio.
                carregar_vivo(dados, estado, c, hoje).await?;
                estado.interno().doc.as_ref().and_then(|d| d.competencia.clone())
            } else {
                // Um mês fechado está no estado: lê apenas o cabeçalho do vivo para descobrir a
                // competência sem disparar `carregar_vivo_travado` nem escrita em disco.
                let c_buf = c.to_path_buf();
                crate::concorrencia::bloqueante_com_vaga(move || ler_cabecalho_competencia(&c_buf))
                    .await
                    .map_err(|e| format!("leitura do cabeçalho do vivo falhou: {e}"))?
            }
        }
    };
    let dados = dados.to_path_buf();
    let fechados = crate::concorrencia::bloqueante_com_vaga(move || {
        disco::meses_fechados(&crate::caminhos::dir_anotacoes(&dados))
    })
    .await
    .map_err(|e| format!("listagem de meses bloqueante falhou: {e}"))?;
    // O mês do vivo não é «fechado», mesmo que exista uma cópia congelada dele.
    let fechados = fechados.into_iter().filter(|c| Some(c) != vivo.as_ref());
    Ok(AnotacoesMeses {
        fechados: fechados.map(|c| CompetenciaSaida { ano: c.ano, mes: c.mes }).collect(),
        vivo: vivo.map(|c| CompetenciaSaida { ano: c.ano, mes: c.mes }),
    })
}

#[tauri::command]
pub async fn anotacoes_meses(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
) -> Result<AnotacoesMeses, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?.map(PathBuf::from);
    let caminho = crate::caminhos::arquivo_anotacoes(&db.0, raiz.as_deref(), Local::now().year()).await?;
    meses_core(&dados, &estado, caminho.as_deref(), Local::now().date_naive()).await
}

/// Abre o arquivo vivo (ou um `caminho` explícito dentro do escopo
/// permitido) no editor padrão do SO. Porte de `anotacoes:abrir`
/// (`ipc-anotacoes.js:172-181`).
#[tauri::command]
pub async fn anotacoes_abrir(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    caminho: Option<String>,
) -> Result<crate::arquivos::AcaoResultado, String> {
    let (alvo, veio_do_frontend) = match caminho {
        Some(c) => (PathBuf::from(c), true),
        None => {
            let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?.map(PathBuf::from);
            let Some(vivo) = crate::caminhos::arquivo_anotacoes(&db.0, raiz.as_deref(), Local::now().year()).await?
            else {
                return Ok(crate::arquivos::AcaoResultado {
                    ok: false,
                    erro: Some("nenhum arquivo de anotações carregado".to_string()),
                });
            };
            (vivo, false)
        }
    };
    let liberado =
        if veio_do_frontend { permitido(&app, &db.0, &estado, &alvo).await? } else { extensao_txt_valida(&alvo) };
    if !liberado {
        return Ok(crate::arquivos::AcaoResultado { ok: false, erro: Some("fora do escopo permitido".to_string()) });
    }
    match app.opener().open_path(alvo.to_string_lossy().into_owned(), None::<String>) {
        Ok(()) => Ok(crate::arquivos::AcaoResultado { ok: true, erro: None }),
        Err(e) => Ok(crate::arquivos::AcaoResultado { ok: false, erro: Some(e.to_string()) }),
    }
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EscolherAnotacoes {
    pub ok: bool,
    pub cancelado: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caminho: Option<String>,
}

/// Escolher o arquivo a mão — só faz sentido quando a descoberta
/// automática não achou nada. Nunca cria arquivo sozinho: um arquivo
/// vazio criado por engano no lugar errado é do tipo de coisa que faz o
/// usuário achar que perdeu o original. Porte de `anotacoes:escolher`
/// (`ipc-anotacoes.js:203-224`). A UI deve re-chamar `anotacoes_ler`
/// depois de um resultado `ok`, para carregar o arquivo escolhido e
/// religar o vigia — mesmo fluxo natural de invalidar a query.
#[tauri::command]
pub async fn anotacoes_escolher(app: AppHandle, db: State<'_, Db>) -> Result<EscolherAnotacoes, String> {
    let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?;
    let mut dialogo = app.dialog().file().set_title("Escolher o arquivo de anotações").add_filter("Texto", &["txt"]);
    if let Some(r) = &raiz {
        dialogo = dialogo.set_directory(r);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    dialogo.pick_file(move |f| {
        let _ = tx.send(f);
    });
    let Some(escolhido) = rx.await.map_err(|e| format!("diálogo cancelado ou fechado: {e}"))? else {
        return Ok(EscolherAnotacoes { ok: false, cancelado: true, ..Default::default() });
    };
    let caminho = escolhido.into_path().map_err(|e| format!("caminho de arquivo inválido: {e}"))?;

    if !extensao_txt_valida(&caminho) {
        return Ok(EscolherAnotacoes {
            ok: false,
            cancelado: false,
            erro: Some("escolha um arquivo .txt".to_string()),
            caminho: None,
        });
    }

    crate::caminhos::gravar_config(&db.0, "arquivo_anotacoes", &caminho.display().to_string()).await?;

    Ok(EscolherAnotacoes { ok: true, cancelado: false, erro: None, caminho: Some(caminho.display().to_string()) })
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportarResultado {
    pub ok: bool,
    pub cancelado: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
}

/// Baixa uma fotografia em Markdown da lista atual — nunca a fonte de
/// verdade (essa continua sendo o `.txt`), só uma leitura bonita para
/// compartilhar. Porte de `baixarAnotacoes` (`renderer.js:5113-5119`),
/// adaptado: o original delegava a um comando genérico de exportação de
/// relatório (`relatorio:exportar`, fora do escopo do Passo 13); aqui o
/// diálogo de salvar é próprio, autocontido.
#[tauri::command]
pub async fn anotacoes_exportar_markdown(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, AnotacoesState>,
    pin: Option<crate::seguranca::Senha>,
) -> Result<ExportarResultado, String> {
    crate::seguranca::exigir_para_exportar(&db.0, pin).await.map_err(|falha| falha.mensagem())?;
    let doc = estado.interno().doc.clone();
    let Some(doc) = doc else {
        return Ok(ExportarResultado {
            ok: false,
            cancelado: false,
            erro: Some("nenhum arquivo de anotações carregado".to_string()),
        });
    };

    let nome_sugerido = match &doc.competencia {
        Some(c) => format!("anotacoes-{}-{}.md", c.ano, c.mes),
        None => "anotacoes.md".to_string(),
    };

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(&nome_sugerido).add_filter("Markdown", &["md"]).save_file(move |f| {
        let _ = tx.send(f);
    });
    let Some(destino) = rx.await.map_err(|e| format!("diálogo cancelado ou fechado: {e}"))? else {
        return Ok(ExportarResultado { ok: false, cancelado: true, erro: None });
    };
    let caminho = destino.into_path().map_err(|e| format!("caminho inválido: {e}"))?;

    let md = parser::para_markdown(&doc);
    let caminho_para_gravar = caminho.clone();
    crate::concorrencia::bloqueante_com_vaga(move || {
        crate::gravacao::gravar_atomico(&caminho_para_gravar, md.as_bytes())
    })
    .await
    .map_err(|e| format!("gravação de markdown falhou: {e}"))?
    .map_err(|e| format!("não foi possível gravar {}: {e}", caminho.display()))?;
    Ok(ExportarResultado { ok: true, cancelado: false, erro: None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::fs;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn comprovante_novo_marca_a_anotacao_uma_vez_e_guarda_versao() {
        let pool = pool_migrado().await;
        crate::scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let dir_mes = tmp.path().join("2025").join("Contas").join("DEZ");
        fs::create_dir_all(&dir_mes).unwrap();
        fs::write(dir_mes.join("Fatura Light DEZ25.pdf"), b"a").unwrap();
        crate::caminhos::gravar_config(&pool, "raiz_documentos", &tmp.path().display().to_string()).await.unwrap();
        let txt = tmp.path().join("Vencimento Contas 2025.txt");
        fs::write(&txt, "DEZ25\r\n1) Luz: dia 10 FALTA\r\n2) Aluguel FALTA\r\n3) Light PARCIAL\r\n").unwrap();
        crate::caminhos::gravar_config(&pool, "arquivo_anotacoes", &txt.display().to_string()).await.unwrap();
        let dados = tmp.path().join("dados");
        let estado = AnotacoesState::default();

        assert_eq!(marcar_pagas_core(&dados, &pool, &estado, "2025", "DEZ").await.unwrap(), 0, "conta ainda não paga");

        sqlx::query("INSERT INTO conta_overrides (id, status) VALUES ('energia|2025-12', 'pago')")
            .execute(&pool)
            .await
            .unwrap();
        // "Luz" e "Light" casam com a mesma conta: dois itens, não mexe. Sem a linha do Light, marca.
        assert_eq!(marcar_pagas_core(&dados, &pool, &estado, "2025", "DEZ").await.unwrap(), 0);
        fs::write(&txt, "DEZ25\r\n1) Luz: dia 10 FALTA\r\n2) Aluguel FALTA\r\n").unwrap();
        estado.interno().doc = None;

        assert_eq!(marcar_pagas_core(&dados, &pool, &estado, "2025", "DEZ").await.unwrap(), 1);
        assert_eq!(fs::read_to_string(&txt).unwrap(), "DEZ25\r\n1) Luz: dia 10 OK\r\n2) Aluguel FALTA\r\n");
        let comp = parser::Competencia { ano: 2025, mes: "DEZ".to_string() };
        let dir_anot = crate::caminhos::dir_anotacoes(&dados);
        let versoes = disco::versoes(&dir_anot, Some(&comp)).len();
        assert!(versoes >= 1, "a versão anterior foi para o histórico");

        assert_eq!(marcar_pagas_core(&dados, &pool, &estado, "2025", "DEZ").await.unwrap(), 0, "segunda rodada");
        assert_eq!(disco::versoes(&dir_anot, Some(&comp)).len(), versoes, "nada gravado de novo");
        assert_eq!(marcar_pagas_core(&dados, &pool, &estado, "2025", "NOV").await.unwrap(), 0, "outra competência");
    }

    #[tokio::test]
    async fn sem_arquivo_de_anotacoes_nao_faz_nada() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let estado = AnotacoesState::default();
        assert_eq!(marcar_pagas_core(tmp.path(), &pool, &estado, "2025", "DEZ").await.unwrap(), 0);
    }

    #[test]
    fn anotacao_permitida_aceita_o_arquivo_vivo() {
        let tmp = tempfile::tempdir().unwrap();
        let vivo = tmp.path().join("Vencimento Contas 2026.txt");
        fs::write(&vivo, "x").unwrap();
        let dir_anot = tmp.path().join("dados").join("anotacoes");

        assert!(anotacao_permitida(&vivo, None, Some(&vivo), &dir_anot));
    }

    #[test]
    fn anotacao_permitida_aceita_outro_candidato_na_raiz() {
        let raiz = tempfile::tempdir().unwrap();
        let outro = raiz.path().join("Vencimento Contas ate DEZ23.txt");
        fs::write(&outro, "x").unwrap();
        let dir_anot = raiz.path().join("dados").join("anotacoes");

        assert!(anotacao_permitida(&outro, Some(raiz.path()), None, &dir_anot));
    }

    #[test]
    fn anotacao_permitida_aceita_arquivo_dentro_do_historico() {
        let dados = tempfile::tempdir().unwrap();
        let dir_anot = dados.path().join("anotacoes");
        let versao = dir_anot.join("historico").join("2026-09").join("2026-09-01 000000.txt");
        fs::create_dir_all(versao.parent().unwrap()).unwrap();
        fs::write(&versao, "x").unwrap();

        assert!(anotacao_permitida(&versao, None, None, &dir_anot));
    }

    #[test]
    fn anotacao_permitida_rejeita_o_que_nao_e_txt_mesmo_dentro_do_historico() {
        let dados = tempfile::tempdir().unwrap();
        let dir_anot = dados.path().join("anotacoes");
        let intruso = dir_anot.join("historico").join("abrir.bat");
        fs::create_dir_all(intruso.parent().unwrap()).unwrap();
        fs::write(&intruso, "x").unwrap();

        assert!(!anotacao_permitida(&intruso, None, None, &dir_anot));
        assert!(!anotacao_permitida(&dir_anot.join("historico"), None, None, &dir_anot));
    }

    #[test]
    fn anotacao_permitida_rejeita_caminho_fora_de_qualquer_escopo() {
        let fora = tempfile::tempdir().unwrap();
        let alvo = fora.path().join("outra-coisa.txt");
        fs::write(&alvo, "x").unwrap();
        let dir_anot = tempfile::tempdir().unwrap().path().join("anotacoes");

        assert!(!anotacao_permitida(&alvo, None, None, &dir_anot));
    }

    #[test]
    fn doc_saida_calcula_pendentes_e_ordem_de_leitura() {
        let doc = parser::analisar("1) A OK\n2) B: dia 1\n");
        let saida = doc_saida(&doc);
        assert_eq!(saida.pendentes, 1);
        assert_eq!(saida.itens.len(), 2);
        assert_eq!(saida.ordem_leitura.len(), 2);
    }

    #[tokio::test]
    async fn oito_definir_status_em_paralelo_sem_conflito() {
        use std::sync::Arc;

        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let arquivo = tmp.path().join("Vencimento Contas 2026.txt");

        let texto_inicial = "\
# Vencimento Contas 2026

1) Item 1: dia 1
2) Item 2: dia 2
3) Item 3: dia 3
4) Item 4: dia 4
5) Item 5: dia 5
6) Item 6: dia 6
7) Item 7: dia 7
8) Item 8: dia 8
";
        fs::write(&arquivo, texto_inicial).unwrap();

        let doc_inicial = parser::analisar(texto_inicial);
        let ass_inicial = disco::assinatura(&arquivo);

        let estado = Arc::new(AnotacoesState::default());
        {
            let mut interno = estado.interno();
            interno.caminho = Some(arquivo.clone());
            interno.assinatura = ass_inicial;
            interno.doc = Some(doc_inicial.clone());
        }

        let mut handles = Vec::new();
        for item in &doc_inicial.itens {
            let linha = item.linha;
            let estado_clone = Arc::clone(&estado);
            let dados_clone = dados.clone();
            handles.push(tokio::spawn(async move {
                aplicar_edicao_core(&dados_clone, &estado_clone, move |doc| {
                    parser::definir_status(doc, linha, Some(Status::Ok))
                })
                .await
            }));
        }

        let mut resultados = Vec::new();
        for h in handles {
            resultados.push(h.await);
        }
        for (i, r) in resultados.into_iter().enumerate() {
            let op = r.expect("tarefa não deve entrar em pânico").expect("aplicar_edicao_core não deve falhar");
            assert!(op.ok, "operação {i} deveria ter ok: true");
            assert!(!op.conflito, "operação {i} não deveria ter conflito");
        }

        let texto_final = fs::read_to_string(&arquivo).unwrap();
        let doc_final = parser::analisar(&texto_final);
        assert_eq!(doc_final.itens.len(), 8);
        for item in &doc_final.itens {
            assert_eq!(item.status, Some(Status::Ok), "item {:?} deveria estar ok", item.nome);
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn gravacao_executa_em_bloqueante_com_vaga() {
        use std::sync::Arc;

        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let arquivo = tmp.path().join("Vencimento Contas 2026.txt");

        let texto_inicial = "# Vencimento Contas 2026\n\n1) Conta Teste: dia 10 R$ 50,00\n";
        fs::write(&arquivo, texto_inicial).unwrap();

        let doc_inicial = parser::analisar(texto_inicial);
        let ass_inicial = disco::assinatura(&arquivo);

        let estado = Arc::new(AnotacoesState::default());
        {
            let mut interno = estado.interno();
            interno.caminho = Some(arquivo.clone());
            interno.assinatura = ass_inicial;
            interno.doc = Some(doc_inicial);
        }

        let (res, batidas) = crate::concorrencia::batidas_durante(async {
            aplicar_edicao_core(&dados, &estado, |doc| {
                std::thread::sleep(std::time::Duration::from_millis(100));
                parser::definir_status(doc, 2, Some(Status::Ok))
            })
            .await
        })
        .await;

        let op = res.expect("não deve falhar");
        assert!(op.ok);
        assert!(batidas >= 3, "runtime deve bater durante a gravação (teve {batidas} batidas)");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn leitura_e_versoes_respeitam_vagas_e_mantem_runtime_livre() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let arquivo = tmp.path().join("Vencimento Contas 2026.txt");

        let texto_inicial = "SET26\n\n1) Conta Teste: dia 10 R$ 50,00\n";
        fs::write(&arquivo, texto_inicial).unwrap();

        let estado = AnotacoesState::default();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res_leitura, batidas_leitura) =
            crate::concorrencia::batidas_durante(async { ler_core(&dados, &estado, &arquivo).await }).await;
        let terminou_leitura = std::time::Instant::now();

        let r = res_leitura.expect("leitura não deve falhar");
        assert!(r.ok);
        assert!(batidas_leitura >= 5, "runtime deve bater durante espera de vaga na leitura ({batidas_leitura})");
        assert!(
            terminou_leitura >= presas.liberam_em,
            "terminou antes de alguma vaga voltar: não passou pelo semáforo"
        );

        presas.devolver().await;

        let presas_v = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res_versoes, batidas_versoes) =
            crate::concorrencia::batidas_durante(async { versoes_core(&dados, &estado).await }).await;
        let terminou_v = std::time::Instant::now();

        let (comp, _versoes) = res_versoes.expect("listagem de versões não deve falhar");
        assert_eq!(comp.as_ref().map(|c| c.ano), Some(2026));
        assert!(batidas_versoes >= 5, "runtime deve bater durante espera de vaga em versões ({batidas_versoes})");
        assert!(terminou_v >= presas_v.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");

        presas_v.devolver().await;
    }

    #[test]
    fn religar_apos_edicao_solta_o_estado_antes_de_religar() {
        // `iniciar_vigia` trava `estado.interno()` logo no começo. Se o guard
        // de quem chama ainda estiver vivo, é o mesmo `std::Mutex` travado duas
        // vezes pela mesma thread: deadlock em toda edição de anotação.
        let estado = std::sync::Arc::new(AnotacoesState::default());
        estado.interno().caminho = Some(PathBuf::from("Vencimento Contas 2026.txt"));
        let (tx, rx) = std::sync::mpsc::channel();
        let e = std::sync::Arc::clone(&estado);
        std::thread::spawn(move || {
            religar_apos_edicao(&e, |caminho| {
                let _vigiado = e.interno().vigiado.clone();
                let _ = tx.send(caminho);
            });
        });

        let religado = rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("religar travou: o estado seguia preso (deadlock)");
        assert_eq!(religado, PathBuf::from("Vencimento Contas 2026.txt"));
    }

    const MES_OUT: &str = "OUT26\n1) Água: dia 10 (85,00) OK\n2) Luz: dia 15 (120,00) FALTA\n______________________\nlembrar do síndico\n";

    /// Pasta de teste com o arquivo vivo carregado no estado, como `ler_core` deixa.
    fn vivo_carregado(texto: &str) -> (tempfile::TempDir, PathBuf, PathBuf, AnotacoesState) {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let arquivo = tmp.path().join("Vencimento Contas 2026.txt");
        fs::write(&arquivo, texto).unwrap();
        let estado = AnotacoesState::default();
        {
            let mut interno = estado.interno();
            interno.caminho = Some(arquivo.clone());
            interno.assinatura = disco::assinatura(&arquivo);
            interno.doc = Some(parser::analisar(texto));
        }
        (tmp, dados, arquivo, estado)
    }

    #[tokio::test]
    async fn criar_mes_grava_o_seguinte_e_fecha_o_anterior_em_ano_mes_txt() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let op = criar_mes_core(&dados, &estado).await.unwrap();
        assert!(op.ok, "{:?}", op.erro);
        assert!(op.mes_fechado.is_some());
        let dir = crate::caminhos::dir_anotacoes(&dados);
        assert_eq!(fs::read_to_string(dir.join("2026-10.txt")).unwrap(), MES_OUT);
        assert!(fs::read_to_string(&arquivo).unwrap().starts_with("NOV26\n"));
    }

    #[tokio::test]
    async fn criar_mes_zera_marcas_e_o_vivo_passa_a_ter_o_mes_novo() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let op = criar_mes_core(&dados, &estado).await.unwrap();
        let doc = op.doc.unwrap();
        assert_eq!(doc.competencia.unwrap().mes, "NOV");
        assert!(doc.itens.iter().all(|i| i.status.is_none()));
        assert_eq!(doc.livre, "lembrar do síndico\n");
        assert_eq!(
            fs::read_to_string(&arquivo).unwrap(),
            "NOV26\n1) Água: dia 10 (85,00)\n2) Luz: dia 15 (120,00)\n______________________\nlembrar do síndico\n"
        );
        assert_eq!(estado.interno().doc.as_ref().unwrap().competencia.as_ref().unwrap().mes, "NOV");
    }

    #[tokio::test]
    async fn criar_mes_recusa_quando_o_seguinte_ja_existe_sem_sobrescrever() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("2026-11.txt"), "antigo").unwrap();
        let op = criar_mes_core(&dados, &estado).await.unwrap();
        assert!(!op.ok);
        assert_eq!(op.erro.as_deref(), Some("Esse mês já existe."));
        assert_eq!(fs::read_to_string(dir.join("2026-11.txt")).unwrap(), "antigo");
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), MES_OUT);
    }

    #[tokio::test]
    async fn criar_mes_sem_competencia_recusa_sem_gravar() {
        let texto = "contas da casa\n1) Água OK\n";
        let (_tmp, dados, arquivo, estado) = vivo_carregado(texto);
        let op = criar_mes_core(&dados, &estado).await.unwrap();
        assert!(!op.ok);
        assert_eq!(op.erro.as_deref(), Some("O arquivo não tem o mês na primeira linha."));
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), texto);
    }

    #[tokio::test]
    async fn criar_mes_devolve_texto_anterior_igual_ao_do_vivo_de_antes() {
        let (_tmp, dados, _arquivo, estado) = vivo_carregado(MES_OUT);
        let op = criar_mes_core(&dados, &estado).await.unwrap();
        assert_eq!(op.texto_anterior.as_deref(), Some(MES_OUT));
    }

    #[tokio::test]
    async fn restaurar_texto_recusa_quando_o_vivo_mudou() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let remocao = remover_item_core(&dados, &estado, 2).await.unwrap();
        assert!(remocao.ok, "{:?}", remocao.erro);
        let texto_anterior = remocao.texto_anterior.expect("precisa do texto de antes");
        let texto_posterior = remocao.texto_posterior.expect("precisa do texto de depois");

        let editado =
            aplicar_edicao_core(&dados, &estado, |d| parser::definir_status(d, 1, Some(Status::Falta))).await.unwrap();
        assert!(editado.ok);
        let antes = fs::read_to_string(&arquivo).unwrap();

        let restaurado = restaurar_texto_core(&dados, &estado, texto_anterior, texto_posterior).await.unwrap();
        assert!(!restaurado.ok, "as anotações mudaram depois da remoção");
        assert_eq!(restaurado.erro.as_deref(), Some("as anotações mudaram depois da remoção"));
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), antes);
    }

    #[tokio::test]
    async fn restaurar_texto_volta_quando_nada_mudou() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let remocao = remover_item_core(&dados, &estado, 2).await.unwrap();
        assert!(remocao.ok, "{:?}", remocao.erro);
        let texto_anterior = remocao.texto_anterior.expect("precisa do texto de antes");
        let texto_posterior = remocao.texto_posterior.expect("precisa do texto de depois");

        let restaurado = restaurar_texto_core(&dados, &estado, texto_anterior, texto_posterior).await.unwrap();
        assert!(restaurado.ok, "{:?}", restaurado.erro);
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), MES_OUT);
    }

    #[tokio::test]
    async fn criar_mes_duas_vezes_seguidas_nao_pula_um_mes() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        assert!(criar_mes_core(&dados, &estado).await.unwrap().ok);
        assert!(criar_mes_core(&dados, &estado).await.unwrap().ok);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        assert!(fs::read_to_string(dir.join("2026-11.txt")).unwrap().starts_with("NOV26"));
        assert!(fs::read_to_string(&arquivo).unwrap().starts_with("DEZ26"));
    }

    /// Simula uma edição que entra enquanto outra operação espera a trava de escrita.
    fn editar_por_fora(estado: &AnotacoesState, arquivo: &Path, linha: usize) -> String {
        let doc = estado.interno().doc.clone().unwrap();
        let novo = parser::renderizar(&parser::definir_status(&doc, linha, Some(Status::Ok)).unwrap());
        fs::write(arquivo, &novo).unwrap();
        let mut interno = estado.interno();
        interno.assinatura = disco::assinatura(arquivo);
        interno.doc = Some(parser::analisar(&novo));
        novo
    }

    #[tokio::test]
    async fn criar_mes_devolve_o_texto_que_ficou_congelado_mesmo_com_edicao_na_espera() {
        use std::sync::Arc;
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let estado = Arc::new(estado);

        let trava = estado.escrita.lock().await;
        let (d, e) = (dados.clone(), Arc::clone(&estado));
        let criar = tokio::spawn(async move { criar_mes_core(&d, &e).await });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let editado = editar_por_fora(&estado, &arquivo, 2);
        drop(trava);

        let op = criar.await.unwrap().unwrap();
        assert!(op.ok, "{:?}", op.erro);
        let congelado = fs::read_to_string(crate::caminhos::dir_anotacoes(&dados).join("2026-10.txt")).unwrap();
        assert_eq!(congelado, editado);
        assert_eq!(op.texto_anterior.as_deref(), Some(congelado.as_str()), "o Desfazer precisa do texto que congelou");
    }

    // achado Rust-3: `fechar_mes` engolia o erro e a criação devolvia ok sem congelar o mês que saiu
    #[tokio::test]
    async fn criar_mes_recusa_e_nao_cria_quando_o_mes_anterior_nao_pode_ser_congelado() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        fs::create_dir_all(dir.join("2026-10.txt")).unwrap();
        let op = criar_mes_core(&dados, &estado).await.unwrap();
        assert!(!op.ok, "sem congelar OUT não pode haver mês novo");
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), MES_OUT);
        assert!(estado.interno().doc.as_ref().unwrap().competencia.as_ref().unwrap().mes == "OUT");
        assert!(op.erro.is_some());
    }

    #[tokio::test]
    async fn meses_carrega_o_arquivo_vivo_quando_a_lista_chega_antes_da_leitura() {
        // Bug de 02/11: `anotacoes_meses` e `anotacoes_ler` saem juntas na tela; com a lista na frente
        // o estado estava vazio, o mês atual vinha `None` e o seletor de mês não aparecia.
        let (_tmp, dados, arquivo, _carregado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("2026-09.txt"), "SET26\n").unwrap();
        let estado = AnotacoesState::default();

        let meses = meses_core(&dados, &estado, Some(&arquivo), dia(2026, 10, 5)).await.unwrap();

        let vivo = meses.vivo.expect("o mês do arquivo vivo tem de vir mesmo sem a leitura ter rodado antes");
        assert_eq!((vivo.ano, vivo.mes.as_str()), (2026, "OUT"));
        assert!(meses.fechados.iter().any(|c| (c.ano, c.mes.as_str()) == (2026, "SET")));
    }

    fn dia(a: i32, m: u32, d: u32) -> chrono::NaiveDate {
        chrono::NaiveDate::from_ymd_opt(a, m, d).unwrap()
    }

    fn mes_do_vivo(estado: &AnotacoesState) -> (i32, String) {
        let interno = estado.interno();
        let c = interno.doc.as_ref().unwrap().competencia.clone().unwrap();
        (c.ano, c.mes)
    }

    #[tokio::test]
    async fn lista_de_meses_que_chega_primeiro_ja_mostra_o_mes_virado_pelo_calendario() {
        let (_tmp, dados, arquivo, _carregado) = vivo_carregado(MES_OUT);
        let estado = AnotacoesState::default();
        let meses = meses_core(&dados, &estado, Some(&arquivo), dia(2026, 11, 2)).await.unwrap();
        let vivo = meses.vivo.unwrap();
        assert_eq!((vivo.ano, vivo.mes.as_str()), (2026, "NOV"));
        assert!(meses.fechados.iter().any(|c| (c.ano, c.mes.as_str()) == (2026, "OUT")));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn duas_cargas_ao_mesmo_tempo_criam_um_mes_so() {
        // No arranque a tela dispara `anotacoes_ler` e `anotacoes_meses` juntas, as duas com o estado vazio:
        // sem trava na carga, cada uma via OUT, a primeira criava NOV e a segunda criava DEZ por cima.
        for _ in 0..20 {
            let (_tmp, dados, arquivo, _carregado) = vivo_carregado(MES_OUT);
            let estado = AnotacoesState::default();
            let hoje = dia(2026, 11, 2);
            let (a, b) = tokio::join!(
                carregar_vivo(&dados, &estado, &arquivo, hoje),
                carregar_vivo(&dados, &estado, &arquivo, hoje)
            );
            a.unwrap();
            b.unwrap();
            assert_eq!(mes_do_vivo(&estado), (2026, "NOV".to_string()));
            assert!(fs::read_to_string(&arquivo).unwrap().starts_with("NOV26\n"));
            assert!(!crate::caminhos::dir_anotacoes(&dados).join("2026-11.txt").exists());
        }
    }

    #[tokio::test]
    async fn virada_cria_o_mes_do_calendario_e_guarda_o_que_saiu() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2026, 11, 2)).await.unwrap();
        assert_eq!(criados, 1);
        assert_eq!(mes_do_vivo(&estado), (2026, "NOV".to_string()));
        assert!(fs::read_to_string(&arquivo).unwrap().starts_with("NOV26\n"));
        let dir = crate::caminhos::dir_anotacoes(&dados);
        assert_eq!(fs::read_to_string(dir.join("2026-10.txt")).unwrap(), MES_OUT);
    }

    #[tokio::test]
    async fn virada_com_dois_meses_de_atraso_cria_os_dois_em_ordem() {
        let (_tmp, dados, _arquivo, estado) = vivo_carregado(MES_OUT);
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2026, 12, 15)).await.unwrap();
        assert_eq!(criados, 2);
        assert_eq!(mes_do_vivo(&estado), (2026, "DEZ".to_string()));
        let dir = crate::caminhos::dir_anotacoes(&dados);
        assert!(dir.join("2026-10.txt").is_file() && dir.join("2026-11.txt").is_file());
    }

    #[tokio::test]
    async fn virada_atravessa_a_virada_do_ano() {
        let (_tmp, dados, _arquivo, estado) = vivo_carregado("DEZ26\n1) Água: dia 10 (85,00) OK\n");
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2027, 1, 3)).await.unwrap();
        assert_eq!(criados, 1);
        assert_eq!(mes_do_vivo(&estado), (2027, "JAN".to_string()));
    }

    #[tokio::test]
    async fn virada_nao_mexe_quando_o_arquivo_ja_esta_no_mes_do_calendario() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2026, 10, 31)).await.unwrap();
        assert_eq!(criados, 0);
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), MES_OUT);
        assert!(!crate::caminhos::dir_anotacoes(&dados).join("2026-10.txt").exists());
    }

    #[tokio::test]
    async fn virada_nao_anda_para_tras_quando_o_arquivo_esta_adiante_do_calendario() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2026, 9, 20)).await.unwrap();
        assert_eq!(criados, 0);
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), MES_OUT);
    }

    #[tokio::test]
    async fn virada_sem_mes_na_primeira_linha_nao_grava_nada() {
        let texto = "CHECK-LIST CASA\n1) Água: dia 10 (85,00) OK\n";
        let (_tmp, dados, arquivo, estado) = vivo_carregado(texto);
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2026, 11, 2)).await.unwrap();
        assert_eq!(criados, 0);
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), texto);
    }

    #[tokio::test]
    async fn virada_para_quando_o_mes_seguinte_ja_existe_guardado() {
        let (_tmp, dados, arquivo, estado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("2026-11.txt"), "antigo").unwrap();
        let criados = virar_para_o_calendario_core(&dados, &estado, dia(2026, 11, 2)).await.unwrap();
        assert_eq!(criados, 0);
        assert_eq!(fs::read_to_string(&arquivo).unwrap(), MES_OUT);
        assert_eq!(fs::read_to_string(dir.join("2026-11.txt")).unwrap(), "antigo");
    }

    #[tokio::test]
    async fn conferir_core_devolve_false_apos_editar() {
        use std::sync::Arc;

        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let arquivo = tmp.path().join("Vencimento Contas 2026.txt");

        let texto_inicial = "# Vencimento Contas 2026\n\n1) Item 1: dia 5 R$ 10,00\n";
        fs::write(&arquivo, texto_inicial).unwrap();

        let doc_inicial = parser::analisar(texto_inicial);
        let ass_inicial = disco::assinatura(&arquivo);

        let estado = Arc::new(AnotacoesState::default());
        {
            let mut interno = estado.interno();
            interno.caminho = Some(arquivo.clone());
            interno.assinatura = ass_inicial;
            interno.doc = Some(doc_inicial);
        }

        let op = aplicar_edicao_core(&dados, &estado, |doc| parser::definir_status(doc, 2, Some(Status::Ok)))
            .await
            .expect("aplicar_edicao_core deve rodar");
        assert!(op.ok);

        let emitiu = conferir_core(&dados, &estado).await;
        assert!(!emitiu, "conferir_core não deve reagir à própria gravação (sem eco)");
    }

    #[tokio::test]
    async fn arquivo_truncado_a_zero_bytes_nao_arquiva_nem_zera_ultimo_visto() {
        use std::sync::Arc;

        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arquivo = tmp.path().join("Vencimento Contas 2026.txt");

        let texto_inicial = "# Vencimento Contas 2026\n\n1) Item 1: dia 5 R$ 10,00\n";
        fs::write(&arquivo, texto_inicial).unwrap();

        disco::registrar_mudanca(&dir, None, texto_inicial, Local::now());
        assert_eq!(disco::ler_ultimo_visto(&dir).as_deref(), Some(texto_inicial));

        let doc_inicial = parser::analisar(texto_inicial);
        let ass_inicial = disco::assinatura(&arquivo);

        let estado = Arc::new(AnotacoesState::default());
        {
            let mut interno = estado.interno();
            interno.caminho = Some(arquivo.clone());
            interno.assinatura = ass_inicial;
            interno.doc = Some(doc_inicial);
        }

        fs::write(&arquivo, "").unwrap();

        let emitiu = conferir_core(&dados, &estado).await;
        assert!(!emitiu, "arquivo com 0 bytes não deve disparar emissão");
        assert_eq!(disco::ler_ultimo_visto(&dir).as_deref(), Some(texto_inicial), "último visto não deve ser zerado");
        let versoes = disco::versoes(&dir, None);
        assert!(versoes.is_empty(), "não deve arquivar arquivo vazio como nova versão");
    }

    #[test]
    fn checagem_extensao_txt_valida() {
        use std::path::Path;
        assert!(extensao_txt_valida(Path::new("contas.txt")));
        assert!(extensao_txt_valida(Path::new("contas.TXT")));
        assert!(extensao_txt_valida(Path::new("C:/pasta/contas.Txt")));
        assert!(!extensao_txt_valida(Path::new("contas.md")));
        assert!(!extensao_txt_valida(Path::new("contas.csv")));
        assert!(!extensao_txt_valida(Path::new("contas")));
    }

    #[test]
    fn limite_max_texto_e_de_1_mb() {
        assert_eq!(MAX_TEXTO, 1 << 20);
        let texto_grande = "x".repeat(2_000_000);
        assert!(texto_grande.len() > MAX_TEXTO);
    }

    #[test]
    fn mes_fora_do_padrao_aaaa_mm_e_recusado() {
        assert!(validar_chave_mes("2026-10").is_ok());
        assert!(validar_chave_mes("2026-01").is_ok());
        assert!(validar_chave_mes("2026-13").is_err());
        assert!(validar_chave_mes("2026-00").is_err());
        assert!(validar_chave_mes("2026-1").is_err());
        assert!(validar_chave_mes("26-10").is_err());
        assert!(validar_chave_mes("invalido").is_err());
        assert!(validar_chave_mes("../2026-10").is_err());
        assert!(validar_chave_mes("2026/10").is_err());
        assert!(validar_chave_mes("1999-12").is_err());
    }

    #[test]
    fn caminho_fora_da_pasta_e_recusado() {
        let tmp = tempfile::tempdir().unwrap();
        let raiz = tmp.path().join("faturas");
        let dir_anotacoes = tmp.path().join("dados").join("anotacoes");
        let vivo = raiz.join("Vencimento Contas 2026.txt");
        fs::create_dir_all(&raiz).unwrap();
        fs::create_dir_all(&dir_anotacoes).unwrap();
        fs::write(&vivo, "OUT26\n").unwrap();

        let dentro = dir_anotacoes.join("2026-09.txt");
        assert!(anotacao_permitida(&dentro, Some(&raiz), Some(&vivo), &dir_anotacoes));

        let fora1 = dir_anotacoes.join("../fora.txt");
        assert!(!anotacao_permitida(&fora1, Some(&raiz), Some(&vivo), &dir_anotacoes));

        let fora2 = Path::new("C:/Windows/system32/cmd.exe");
        assert!(!anotacao_permitida(fora2, Some(&raiz), Some(&vivo), &dir_anotacoes));

        let fora3 = raiz.join("nao_anotacao.pdf");
        assert!(!anotacao_permitida(&fora3, Some(&raiz), Some(&vivo), &dir_anotacoes));
    }

    #[tokio::test]
    async fn editar_mes_passado_nao_fecha_nem_altera_o_vivo() {
        let (_tmp, dados, arquivo_vivo, estado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arq_passado = dir.join("2026-09.txt");
        let texto_set = "SET26\n1) Internet: dia 5 (100,00) FALTA\n";
        fs::write(&arq_passado, texto_set).unwrap();

        let leitura = ler_mes_core(&dados, &estado, &arq_passado, 2026, 9).await.unwrap();
        assert!(leitura.ok);

        let op =
            aplicar_edicao_core(&dados, &estado, |d| parser::definir_status(d, 1, Some(Status::Ok))).await.unwrap();
        assert!(op.ok);
        assert!(op.mes_fechado.is_none(), "editar mês passado não pode fechar mês");

        let conteudo_passado = fs::read_to_string(&arq_passado).unwrap();
        assert!(conteudo_passado.contains("OK"));

        let conteudo_vivo = fs::read_to_string(&arquivo_vivo).unwrap();
        assert_eq!(conteudo_vivo, MES_OUT, "o arquivo vivo não pode ser alterado ao editar mês passado");
    }

    #[tokio::test]
    async fn mes_sem_arquivo_abre_vazio_e_nasce_na_primeira_edicao() {
        let (_tmp, dados, arquivo_vivo, estado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arq_novo = dir.join("2026-12.txt");
        assert!(!arq_novo.exists(), "arquivo de dezembro não deve existir ainda");

        let leitura = ler_mes_core(&dados, &estado, &arq_novo, 2026, 12).await.unwrap();
        assert!(leitura.ok);
        assert!(!leitura.sem_arquivo);
        let doc = leitura.doc.expect("deve devolver documento vazio pronto");
        assert_eq!(doc.itens.len(), 0);
        assert_eq!(doc.competencia.unwrap().ano, 2026);
        assert!(!arq_novo.exists(), "ler mês sem arquivo não deve criar arquivo no disco antes de editar");

        let op =
            aplicar_edicao_core(&dados, &estado, |d| parser::adicionar_item(d, "Aluguel", Some(10), Some(150_000)))
                .await
                .unwrap();
        assert!(op.ok);

        assert!(arq_novo.exists(), "arquivo deve nascer na primeira edição");
        let texto_gravado = fs::read_to_string(&arq_novo).unwrap();
        assert!(texto_gravado.contains("Aluguel"));
        assert!(texto_gravado.contains("1.500,00"));

        assert_eq!(fs::read_to_string(&arquivo_vivo).unwrap(), MES_OUT);
    }

    #[tokio::test]
    async fn assegurar_mes_vivo_recarrega_arquivo_vivo_apos_leitura_de_mes_fechado() {
        let texto_nov = "NOV26\n1) Água: dia 10 (85,00) FALTA\n";
        let (_tmp, dados, arquivo_vivo, estado) = vivo_carregado(texto_nov);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arq_fechado = dir.join("2026-10.txt");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&arq_fechado, MES_OUT).unwrap();

        let leitura = ler_mes_core(&dados, &estado, &arq_fechado, 2026, 10).await.unwrap();
        assert!(leitura.ok);

        assegurar_vivo_carregado(&dados, &estado, Some(&arquivo_vivo), dia(2026, 11, 5)).await.unwrap();
        let op =
            aplicar_edicao_core(&dados, &estado, |d| parser::definir_status(d, 1, Some(Status::Ok))).await.unwrap();
        assert!(op.ok, "{:?}", op.erro);

        assert_eq!(fs::read_to_string(&arq_fechado).unwrap(), MES_OUT, "mês fechado não pode ser alterado");
        let vivo_atual = fs::read_to_string(&arquivo_vivo).unwrap();
        assert!(
            vivo_atual.contains("1) Água: dia 10 (85,00) OK"),
            "arquivo vivo devia ter recebido a edição: {vivo_atual}"
        );
    }

    #[tokio::test]
    async fn meses_core_devolve_competencia_do_vivo_mesmo_com_mes_fechado_no_estado() {
        let texto_nov = "NOV26\n1) Água: dia 10 (85,00) FALTA\n";
        let (_tmp, dados, arquivo_vivo, estado) = vivo_carregado(texto_nov);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arq_fechado = dir.join("2026-10.txt");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&arq_fechado, MES_OUT).unwrap();

        let leitura = ler_mes_core(&dados, &estado, &arq_fechado, 2026, 10).await.unwrap();
        assert!(leitura.ok);

        let res = meses_core(&dados, &estado, Some(&arquivo_vivo), dia(2026, 11, 5)).await.unwrap();
        let vivo = res.vivo.expect("vivo deve estar presente");
        assert_eq!((vivo.ano, vivo.mes.as_str()), (2026, "NOV"));
        assert!(res.fechados.iter().any(|c| (c.ano, c.mes.as_str()) == (2026, "OUT")));
    }

    #[tokio::test]
    async fn meses_core_com_mes_fechado_le_so_cabecalho_sem_virar_nem_escrever_em_disco() {
        let (_tmp, dados, arquivo_vivo, estado) = vivo_carregado(MES_OUT);
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arq_fechado = dir.join("2026-09.txt");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&arq_fechado, "SET26\n1) Água: dia 10 (85,00) OK\n").unwrap();

        let leitura = ler_mes_core(&dados, &estado, &arq_fechado, 2026, 9).await.unwrap();
        assert!(leitura.ok);

        // `hoje` está dois meses à frente do vivo: se disparasse `carregar_vivo_travado`, viraria OUT -> NOV -> DEZ e gravaria em disco.
        let res = meses_core(&dados, &estado, Some(&arquivo_vivo), dia(2026, 12, 5)).await.unwrap();
        let vivo = res.vivo.expect("vivo deve vir do cabeçalho");
        assert_eq!((vivo.ano, vivo.mes.as_str()), (2026, "OUT"));
        assert_eq!(fs::read_to_string(&arquivo_vivo).unwrap(), MES_OUT, "arquivo vivo não pode ser alterado");
        assert!(!dir.join("2026-10.txt").exists(), "mês do vivo não pode ser congelado por meses_core");
        assert!(!dir.join("2026-11.txt").exists(), "nenhum mês intermediário pode ser gravado em disco");
        assert_eq!(estado.interno().caminho.as_deref(), Some(arq_fechado.as_path()));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn ler_mes_core_respeita_vagas_sem_bloquear_runtime() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let dir = crate::caminhos::dir_anotacoes(&dados);
        let arq = dir.join("2026-09.txt");
        fs::write(&arq, "SET26\n1) Luz: dia 10 (90,00) OK\n").unwrap();
        let estado = AnotacoesState::default();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(ler_mes_core(&dados, &estado, &arq, 2026, 9)).await;
        let terminou = std::time::Instant::now();

        assert!(res.unwrap().ok);
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante ler_mes_core: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn definir_parcela_e_editar_item_gravam_no_txt_e_devolvem_historico_para_desfazer() {
        let texto_inicial = "DEZ26\n1) Seguro Auto (1/3) - 320,00 OK\n";
        let (_tmp, dados, arquivo_vivo, estado) = vivo_carregado(texto_inicial);

        let op1 = definir_parcela_core(&dados, &estado, 1, Some(parser::Parcela { atual: 2, total: 3 })).await.unwrap();
        assert!(op1.ok, "{:?}", op1.erro);
        assert_eq!(op1.texto_anterior.as_deref(), Some(texto_inicial));
        assert_eq!(op1.texto_posterior.as_deref(), Some("DEZ26\n1) Seguro Auto (2/3) - 320,00 OK\n"));
        assert_eq!(fs::read_to_string(&arquivo_vivo).unwrap(), "DEZ26\n1) Seguro Auto (2/3) - 320,00 OK\n");

        let op2 = editar_item_core(&dados, &estado, 1, "Seguro Auto (2/3) - 350,00".to_string()).await.unwrap();
        assert!(op2.ok, "{:?}", op2.erro);
        let esperado_pos_edicao = "DEZ26\n1) Seguro Auto (2/3) - 350,00 OK\n";
        assert_eq!(fs::read_to_string(&arquivo_vivo).unwrap(), esperado_pos_edicao);

        let desfeito = restaurar_texto_core(&dados, &estado, op2.texto_anterior.unwrap(), op2.texto_posterior.unwrap())
            .await
            .unwrap();
        assert!(desfeito.ok);
        assert_eq!(fs::read_to_string(&arquivo_vivo).unwrap(), "DEZ26\n1) Seguro Auto (2/3) - 320,00 OK\n");
    }

    #[tokio::test]
    async fn b_rust_3_conferir_core_nao_registra_mudanca_para_mes_fechado() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        let dir = crate::caminhos::dir_anotacoes(&dados);
        fs::create_dir_all(&dir).unwrap();

        let texto_vivo = "OUT26\n1) Água FALTA\n";
        let arq_fechado = dir.join("2026-09.txt");
        let texto_set_v1 = "SET26\n1) Água OK\n";
        fs::write(&arq_fechado, texto_set_v1).unwrap();
        disco::registrar_mudanca(&dir, None, texto_vivo, Local::now());

        let estado = AnotacoesState::default();
        let leitura = ler_mes_core(&dados, &estado, &arq_fechado, 2026, 9).await.unwrap();
        assert!(leitura.ok);

        std::thread::sleep(std::time::Duration::from_millis(20));
        let texto_set_v2 = "SET26\n1) Água OK\n2) Luz OK\n";
        fs::write(&arq_fechado, texto_set_v2).unwrap();

        assert!(conferir_core(&dados, &estado).await);
        assert_eq!(
            disco::ler_ultimo_visto(&dir).as_deref(),
            Some(texto_vivo),
            "observar mês fechado não pode sobrescrever ultimo-visto.txt"
        );
        assert!(!dir.join("2026-10.txt").exists(), "observar mês fechado não pode congelar o mês vivo");
    }

    #[tokio::test]
    async fn b_rust_4_edicao_com_historico_le_snapshots_dentro_da_trava_de_escrita() {
        use std::sync::Arc;

        let texto_v1 = "OUT26\n1) Água\n2) Luz\n";
        let (_tmp, dados, arquivo_vivo, estado_raw) = vivo_carregado(texto_v1);
        let estado = Arc::new(estado_raw);

        let guarda = estado.escrita.lock().await;

        let dados_clone = dados.clone();
        let estado_clone = Arc::clone(&estado);
        let tarefa =
            tokio::spawn(
                async move { editar_item_core(&dados_clone, &estado_clone, 1, "Água 100,00".to_string()).await },
            );

        for _ in 0..10 {
            tokio::task::yield_now().await;
        }

        let texto_v2 = "OUT26\n1) Água\n2) Luz OK\n";
        fs::write(&arquivo_vivo, texto_v2).unwrap();
        {
            let mut interno = estado.interno();
            interno.assinatura = disco::assinatura(&arquivo_vivo);
            interno.doc = Some(parser::analisar(texto_v2));
        }
        drop(guarda);

        let op = tarefa.await.unwrap().unwrap();
        assert!(op.ok, "{:?}", op.erro);
        assert_eq!(
            op.texto_anterior.as_deref(),
            Some(texto_v2),
            "texto_anterior precisa ser lido dentro da trava de escrita"
        );
        assert_eq!(op.texto_posterior.as_deref(), Some("OUT26\n1) Água 100,00\n2) Luz OK\n"));

        // Mesmo invariante para remover_item_core.
        let guarda2 = estado.escrita.lock().await;
        let dados_clone2 = dados.clone();
        let estado_clone2 = Arc::clone(&estado);
        let tarefa2 = tokio::spawn(async move { remover_item_core(&dados_clone2, &estado_clone2, 2).await });
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        let texto_v3 = "OUT26\n1) Água 100,00 OK\n2) Luz OK\n";
        fs::write(&arquivo_vivo, texto_v3).unwrap();
        {
            let mut interno = estado.interno();
            interno.assinatura = disco::assinatura(&arquivo_vivo);
            interno.doc = Some(parser::analisar(texto_v3));
        }
        drop(guarda2);

        let op2 = tarefa2.await.unwrap().unwrap();
        assert!(op2.ok, "{:?}", op2.erro);
        assert_eq!(op2.texto_anterior.as_deref(), Some(texto_v3));
        assert_eq!(op2.texto_posterior.as_deref(), Some("OUT26\n1) Água 100,00 OK\n"));
    }
}
