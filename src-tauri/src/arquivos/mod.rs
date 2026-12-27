//! Abrir arquivo/pasta, remover arquivos e importar via drag-and-drop —
//! sempre restrito ao escopo de `raiz_documentos`. Porte de
//! `ipc-arquivos.js` (`file:open`, `pasta:abrir-mes`,
//! `conta:remover-arquivos`, `docs:importar`).

use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::db::Db;
use crate::scanner;

/// Confere que `alvo` está estritamente dentro de `base`, resolvendo
/// symlinks antes de comparar — porte de `dentroDe()` (`main.js:620-624`).
/// Um link dentro da raiz apontando pra fora dela escaparia de uma
/// checagem textual simples; `canonicalize` fecha essa porta.
///
/// Caminho que ainda não existe (o caso comum: arquivo já apagado) não
/// canonicaliza sozinho — em vez de usar o caminho cru como fallback
/// (que no Windows não carrega o prefixo verbatim `\\?\` de `canonicalize`
/// e nunca bateria com uma `base` canonicalizada), resolve o **pai**, que
/// deve existir, e reanexa o nome do arquivo. Se nem o pai existir, cai
/// pro caminho cru mesmo — resultado é rejeição por segurança (prefixo
/// não bate), nunca aceitação indevida. Nunca lança, só devolve `false`.
pub(crate) fn resolver_caminho(p: &Path) -> PathBuf {
    if let Ok(c) = p.canonicalize() {
        return c;
    }
    match (p.parent(), p.file_name()) {
        (Some(pai), Some(nome)) => pai.canonicalize().map(|c| c.join(nome)).unwrap_or_else(|_| p.to_path_buf()),
        _ => p.to_path_buf(),
    }
}

pub(crate) fn dentro_de_base_resolvida(base_real: &Path, alvo: &Path) -> bool {
    let alvo_real = resolver_caminho(alvo);
    alvo_real != base_real && alvo_real.starts_with(base_real)
}

pub(crate) fn dentro_de(base: &Path, alvo: &Path) -> bool {
    let base_real = resolver_caminho(base);
    dentro_de_base_resolvida(&base_real, alvo)
}

struct PastaResolvida {
    nivel: &'static str,
    caminho: PathBuf,
}

/// Escolhe qual pasta abrir para `<ano>/<mes>`: a do mês se existir, senão
/// a do ano, senão a raiz — sempre a mais específica que já existe, nunca
/// cria nada. Porte de `resolverPastaMes` (`main.js:632-641`).
fn resolver_pasta_mes(raiz: &Path, ano: &str, mes: &str) -> Option<PastaResolvida> {
    let candidatos: [(&'static str, PathBuf); 3] = [
        ("mes", raiz.join(ano).join("Contas").join(mes.to_uppercase())),
        ("ano", raiz.join(ano).join("Contas")),
        ("raiz", raiz.to_path_buf()),
    ];
    candidatos.into_iter().find(|(_, c)| c.is_dir()).map(|(nivel, caminho)| PastaResolvida { nivel, caminho })
}

/// A pasta do ano inteira (`<raiz>/<ano>`), onde ficam Contas, Movimentações e
/// a pasta de renda; sem ela, a raiz.
fn resolver_pasta_ano(raiz: &Path, ano: &str) -> Option<PastaResolvida> {
    let candidatos: [(&'static str, PathBuf); 2] = [("ano", raiz.join(ano)), ("raiz", raiz.to_path_buf())];
    candidatos.into_iter().find(|(_, c)| c.is_dir()).map(|(nivel, caminho)| PastaResolvida { nivel, caminho })
}

async fn raiz_configurada(pool: &SqlitePool) -> Result<Option<PathBuf>, String> {
    Ok(crate::caminhos::ler_config(pool, "raiz_documentos").await?.map(PathBuf::from))
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AcaoResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
}

impl AcaoResultado {
    fn erro(msg: impl Into<String>) -> Self {
        AcaoResultado { ok: false, erro: Some(msg.into()) }
    }

    fn ok() -> Self {
        AcaoResultado { ok: true, erro: None }
    }
}

/// Valida que `alvo` é um documento da raiz: dentro dela, extensão de
/// documento (lista branca vinda do dicionário, não um `const` hardcoded —
/// já é a fonte de verdade usada pelo scanner) e arquivo de verdade no
/// disco. É a barreira única de todo comando que recebe caminho de
/// documento do frontend — abrir (`open_path` entrega ao app padrão do SO;
/// um `.exe`/`.lnk` viraria execução), remover (uma pasta mandaria o ano
/// inteiro pra Lixeira) e gerar miniatura (leria qualquer arquivo do
/// disco). Porte da validação de `file:open` (`ipc-arquivos.js:24-44`),
/// separada do `open_path` nativo pra ser testável sem `AppHandle`.
pub(crate) fn validar_documento(raiz: &Path, alvo: &Path, extensoes_aceitas: &[String]) -> Result<(), String> {
    if !dentro_de(raiz, alvo) {
        return Err("fora do escopo permitido".into());
    }
    let ext = alvo.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default();
    if !extensoes_aceitas.iter().any(|e| e.eq_ignore_ascii_case(&ext)) {
        return Err("tipo de arquivo não permitido".into());
    }
    if !alvo.is_file() {
        return Err("arquivo não encontrado".into());
    }
    Ok(())
}

/// Abre um recibo no visualizador do SO, mas só dentro do escopo
/// permitido. Porte de `file:open` (`ipc-arquivos.js:24-48`).
#[tauri::command]
pub async fn file_open(app: AppHandle, db: State<'_, Db>, caminho: String) -> Result<AcaoResultado, String> {
    let Some(raiz) = raiz_configurada(&db.0).await? else {
        return Ok(AcaoResultado::erro("caminho inválido"));
    };
    let alvo = PathBuf::from(&caminho);
    let exts = scanner::dicionario::extensoes_aceitas(&db.0).await?;

    let r = raiz.clone();
    let a = alvo.clone();
    let validacao = crate::concorrencia::bloqueante_com_vaga(move || validar_documento(&r, &a, &exts)).await?;

    if let Err(erro) = validacao {
        return Ok(AcaoResultado::erro(erro));
    }

    match app.opener().open_path(alvo.to_string_lossy().into_owned(), None::<String>) {
        Ok(()) => Ok(AcaoResultado::ok()),
        Err(e) => Ok(AcaoResultado::erro(e.to_string())),
    }
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PastaAbertaResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nivel: Option<String>,
}

/// Abre no Explorador a pasta do mês selecionado — mesmo atalho manual que
/// o usuário já faz para largar um PDF ali. Porte de `pasta:abrir-mes`
/// (`ipc-arquivos.js:55-71`).
#[tauri::command]
pub async fn pasta_abrir_mes(
    app: AppHandle,
    db: State<'_, Db>,
    ano: String,
    mes: String,
) -> Result<PastaAbertaResultado, String> {
    let Some(raiz) = raiz_configurada(&db.0).await? else {
        return Ok(PastaAbertaResultado {
            ok: false,
            erro: Some("pasta de documentos não encontrada".into()),
            nivel: None,
        });
    };
    if !scanner::ano_valido(&ano) || !scanner::mes_valido(&mes) {
        return Ok(PastaAbertaResultado { ok: false, erro: Some("ano ou mês inválido".into()), nivel: None });
    }
    let r = raiz.clone();
    let a = ano.clone();
    let m = mes.clone();
    let Some(alvo) = crate::concorrencia::bloqueante_com_vaga(move || resolver_pasta_mes(&r, &a, &m)).await? else {
        return Ok(PastaAbertaResultado { ok: false, erro: Some("pasta não encontrada".into()), nivel: None });
    };

    match app.opener().open_path(alvo.caminho.to_string_lossy().into_owned(), None::<String>) {
        Ok(()) => Ok(PastaAbertaResultado { ok: true, erro: None, nivel: Some(alvo.nivel.to_string()) }),
        Err(e) => Ok(PastaAbertaResultado { ok: false, erro: Some(e.to_string()), nivel: None }),
    }
}

/// Abre no Explorador a pasta do ano selecionado (menu ⋯ da sub-aba Ano do Extrato).
#[tauri::command]
pub async fn pasta_abrir_ano(app: AppHandle, db: State<'_, Db>, ano: String) -> Result<PastaAbertaResultado, String> {
    abrir_pasta_do_ano(app, &db.0, ano, resolver_pasta_ano).await
}

async fn abrir_pasta_do_ano(
    app: AppHandle,
    pool: &SqlitePool,
    ano: String,
    resolver: fn(&Path, &str) -> Option<PastaResolvida>,
) -> Result<PastaAbertaResultado, String> {
    let Some(raiz) = raiz_configurada(pool).await? else {
        return Ok(PastaAbertaResultado {
            ok: false,
            erro: Some("pasta de documentos não encontrada".into()),
            nivel: None,
        });
    };
    if !scanner::ano_valido(&ano) {
        return Ok(PastaAbertaResultado { ok: false, erro: Some("ano inválido".into()), nivel: None });
    }
    let Some(alvo) = crate::concorrencia::bloqueante_com_vaga(move || resolver(&raiz, &ano)).await? else {
        return Ok(PastaAbertaResultado { ok: false, erro: Some("pasta não encontrada".into()), nivel: None });
    };

    match app.opener().open_path(alvo.caminho.to_string_lossy().into_owned(), None::<String>) {
        Ok(()) => Ok(PastaAbertaResultado { ok: true, erro: None, nivel: Some(alvo.nivel.to_string()) }),
        Err(e) => Ok(PastaAbertaResultado { ok: false, erro: Some(e.to_string()), nivel: None }),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FalhaRemocao {
    pub caminho: String,
    pub erro: String,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemocaoResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    pub removidos: Vec<String>,
    pub falhas: Vec<FalhaRemocao>,
}

/// Separa os documentos válidos da raiz dos demais, antes de qualquer
/// chamada nativa — a checagem de segurança fica pura e testável sem tocar
/// a Lixeira de verdade. Pasta nunca passa, nem dentro da raiz.
fn particionar_por_escopo(
    raiz: &Path,
    extensoes_aceitas: &[String],
    caminhos: Vec<String>,
) -> (Vec<(String, PathBuf)>, Vec<FalhaRemocao>) {
    let mut validos = Vec::new();
    let mut falhas = Vec::new();
    for c in caminhos {
        let alvo = PathBuf::from(&c);
        match validar_documento(raiz, &alvo, extensoes_aceitas) {
            Ok(()) => validos.push((c, alvo)),
            Err(erro) => falhas.push(FalhaRemocao { caminho: c, erro }),
        }
    }
    (validos, falhas)
}

/// Remove os arquivos físicos de uma conta movendo cada um para a Lixeira
/// do Windows (reversível pelo próprio usuário, nunca exclusão
/// permanente). Mesma barreira de escopo de `file_open`: só aceita
/// caminho dentro da raiz, senão um id malicioso não conseguiria apagar
/// nada fora da pasta de documentos — a confirmação já aconteceu no
/// frontend, mas este comando não confia nisso. Porte de
/// `conta:remover-arquivos` (`ipc-arquivos.js:82-105`).
#[tauri::command]
pub async fn conta_remover_arquivos(db: State<'_, Db>, caminhos: Vec<String>) -> Result<RemocaoResultado, String> {
    let Some(raiz) = raiz_configurada(&db.0).await? else {
        return Ok(RemocaoResultado { ok: false, erro: Some("nada para remover".into()), ..Default::default() });
    };
    if caminhos.is_empty() {
        return Ok(RemocaoResultado { ok: false, erro: Some("nada para remover".into()), ..Default::default() });
    }

    let exts = scanner::dicionario::extensoes_aceitas(&db.0).await?;
    let (removidos, falhas) = remover_arquivos_na_vaga(raiz, exts, caminhos).await?;

    Ok(RemocaoResultado { ok: falhas.is_empty(), erro: None, removidos, falhas })
}

pub(crate) async fn remover_arquivos_na_vaga(
    raiz: PathBuf,
    exts: Vec<String>,
    caminhos: Vec<String>,
) -> Result<(Vec<String>, Vec<FalhaRemocao>), String> {
    crate::concorrencia::bloqueante_com_vaga(move || {
        let (validos, mut falhas) = particionar_por_escopo(&raiz, &exts, caminhos);
        let mut removidos = Vec::with_capacity(validos.len());
        for (original, alvo) in validos {
            match trash::delete(&alvo) {
                Ok(()) => removidos.push(alvo.to_string_lossy().into_owned()),
                Err(e) => falhas.push(FalhaRemocao { caminho: original, erro: e.to_string() }),
            }
        }
        (removidos, falhas)
    })
    .await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FalhaImportacao {
    pub caminho: String,
    pub erro: String,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportarResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    pub itens: Vec<crate::contas::ContaSaida>,
    pub falhas: Vec<FalhaImportacao>,
}

fn copiar_arquivo_com_dedupe_atomico(
    origem: &Path,
    pasta_destino: &Path,
    nome_original: &str,
) -> std::io::Result<PathBuf> {
    let mut origem_file = std::fs::File::open(origem)?;
    let stem = Path::new(nome_original).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = Path::new(nome_original).extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();

    let mut i = 1u32;
    loop {
        let destino =
            if i == 1 { pasta_destino.join(nome_original) } else { pasta_destino.join(format!("{stem} ({i}){ext}")) };

        match std::fs::OpenOptions::new().write(true).create_new(true).open(&destino) {
            Ok(mut destino_file) => {
                if let Err(copy_err) = std::io::copy(&mut origem_file, &mut destino_file) {
                    drop(destino_file);
                    if let Err(rm_err) = std::fs::remove_file(&destino) {
                        tracing::warn!("falha ao remover destino parcial {}: {rm_err}", destino.display());
                    }
                    return Err(copy_err);
                }
                return Ok(destino);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                i += 1;
                continue;
            }
            Err(e) => return Err(e),
        }
    }
}

/// Copia cada `caminho` de origem para `pasta_destino`, validando extensão e
/// existência antes de tocar em disco. Pura o bastante pra testar sem
/// `AppHandle`: recebe a lista de extensões aceitas em vez do `Dicionario`
/// inteiro. Nunca aborta no primeiro erro — mesma resiliência de
/// `extracao::gravar_valores`/`portfolio::atualizar_cotacoes_logic`.
fn copiar_arquivos(
    pasta_destino: &Path,
    extensoes_aceitas: &[String],
    caminhos: &[String],
) -> (Vec<String>, Vec<FalhaImportacao>) {
    let mut copiados = Vec::new();
    let mut falhas = Vec::new();

    for origem in caminhos {
        let origem_path = PathBuf::from(origem);
        let nome = origem_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let ext =
            origem_path.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default();

        if !origem_path.is_file() {
            falhas.push(FalhaImportacao { caminho: origem.clone(), erro: "arquivo não encontrado".into() });
            continue;
        }
        if !extensoes_aceitas.iter().any(|e| e.eq_ignore_ascii_case(&ext)) {
            falhas.push(FalhaImportacao { caminho: origem.clone(), erro: "tipo de arquivo não suportado".into() });
            continue;
        }

        match copiar_arquivo_com_dedupe_atomico(&origem_path, pasta_destino, &nome) {
            Ok(destino) => copiados.push(destino.display().to_string()),
            Err(e) => falhas.push(FalhaImportacao { caminho: origem.clone(), erro: format!("falha ao copiar: {e}") }),
        }
    }

    (copiados, falhas)
}

pub(crate) async fn copiar_arquivos_na_vaga(
    pasta_destino: PathBuf,
    exts: Vec<String>,
    caminhos: Vec<String>,
) -> Result<Result<(Vec<String>, Vec<FalhaImportacao>), std::io::Error>, String> {
    crate::concorrencia::bloqueante_com_vaga(move || {
        std::fs::create_dir_all(&pasta_destino).map(|()| copiar_arquivos(&pasta_destino, &exts, &caminhos))
    })
    .await
}

/// Importa arquivos soltos via drag-and-drop (Extrato aceita arrastar PDF/
/// imagem direto na tela) para dentro de `<raiz>/<ano>/Contas/<MES>/`, roda a
/// extração de valores só nesse mês (best-effort — falhar aqui não desfaz a
/// cópia, o arquivo já aparece no Extrato pronto pra edição manual) e
/// devolve as contas tocadas já no mesmo formato (`ContaSaida`) que a tela
/// usa, pra abrir um modal de confirmação sem inventar um segundo formato.
/// Porte de `docs:importar` (`ipc-arquivos.js:107`) — a delegação a
/// `contas::escanear_mes_completo` é nova aqui: o original re-escaneava a
/// pasta inteira também, mas por um caminho próprio; aqui não existe um
/// segundo caminho, então o resultado nunca pode divergir do que a tela vai
/// mostrar ao recarregar.
#[tauri::command]
pub async fn docs_importar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, crate::extracao::ExtracaoState>,
    caminhos: Vec<String>,
    ano: String,
    mes: String,
) -> Result<ImportarResultado, String> {
    if caminhos.is_empty() {
        return Ok(ImportarResultado { ok: false, erro: Some("nenhum arquivo recebido".into()), ..Default::default() });
    }
    if !scanner::ano_valido(&ano) || !scanner::mes_valido(&mes) {
        return Ok(ImportarResultado { ok: false, erro: Some("ano ou mês inválido".into()), ..Default::default() });
    }
    let Some(raiz) = raiz_configurada(&db.0).await? else {
        return Ok(ImportarResultado {
            ok: false,
            erro: Some("pasta de documentos não encontrada".into()),
            ..Default::default()
        });
    };

    let exts = scanner::dicionario::extensoes_aceitas(&db.0).await?;
    let mes_upper = mes.to_uppercase();
    let pasta_destino = raiz.join(&ano).join("Contas").join(&mes_upper);
    let copia = copiar_arquivos_na_vaga(pasta_destino, exts, caminhos).await?;
    let (copiados, falhas) = match copia {
        Ok(r) => r,
        Err(e) => {
            return Ok(ImportarResultado {
                ok: false,
                erro: Some(format!("não foi possível preparar a pasta do mês: {e}")),
                ..Default::default()
            });
        }
    };

    if copiados.is_empty() {
        return Ok(ImportarResultado {
            ok: false,
            erro: Some("nenhum arquivo pôde ser importado".into()),
            falhas,
            ..Default::default()
        });
    }

    let copiados_absolutos: Vec<PathBuf> = copiados.iter().map(PathBuf::from).collect();
    // Arquivo copiado sem valor extraído continua importado (a conta aparece
    // com "—" e o "Extrair valores" do mês refaz); a falha só não some.
    for falha in crate::extracao::executar_lote_com_progresso(&app, &db.0, &estado, copiados_absolutos)
        .await
        .into_iter()
        .filter_map(Result::err)
    {
        tracing::warn!("extração pós-importação falhou: {falha}");
    }

    let copiados_set: std::collections::HashSet<&str> = copiados.iter().map(String::as_str).collect();
    let contas = crate::contas::escanear_mes_completo(&db.0, &ano, &mes_upper).await?;
    let itens = contas
        .into_iter()
        .filter(|conta| conta.arquivos.iter().any(|a| copiados_set.contains(a.caminho.as_str())))
        .collect();

    Ok(ImportarResultado { ok: true, erro: None, itens, falhas })
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EscolhaArquivos {
    pub cancelado: bool,
    pub caminhos: Vec<String>,
}

/// Extensões do dicionário (`.pdf`) no formato do filtro do diálogo (`pdf`).
fn filtro_do_dialogo(exts: &[String]) -> Vec<String> {
    exts.iter().map(|e| e.trim_start_matches('.').to_lowercase()).filter(|e| !e.is_empty()).collect()
}

/// Alternativa de teclado ao arrastar: abre o seletor nativo com os tipos
/// aceitos e só devolve os caminhos. A UI entrega esses caminhos ao mesmo
/// `docs_importar` do drag-and-drop, então existe um caminho de importação só
/// (cópia, extração e confirmação idênticas).
#[tauri::command]
pub async fn docs_escolher_arquivos(app: AppHandle, db: State<'_, Db>) -> Result<EscolhaArquivos, String> {
    let filtro = filtro_do_dialogo(&scanner::dicionario::extensoes_aceitas(&db.0).await?);
    let filtro_ref: Vec<&str> = filtro.iter().map(String::as_str).collect();

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Importar contas").add_filter("Contas", &filtro_ref).pick_files(move |f| {
        let _ = tx.send(f);
    });
    let Some(escolhidos) = rx.await.map_err(|e| format!("diálogo cancelado ou fechado: {e}"))? else {
        return Ok(EscolhaArquivos { cancelado: true, caminhos: Vec::new() });
    };

    let caminhos = escolhidos.into_iter().filter_map(|f| f.into_path().ok()).map(|p| p.display().to_string()).collect();
    Ok(EscolhaArquivos { cancelado: false, caminhos })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filtro_do_dialogo_tira_o_ponto_e_ignora_vazios() {
        let exts = vec![".pdf".to_string(), ".JPG".to_string(), ".".to_string(), String::new()];
        assert_eq!(filtro_do_dialogo(&exts), vec!["pdf".to_string(), "jpg".to_string()]);
    }
    use std::fs;

    #[test]
    fn dentro_de_aceita_arquivo_dentro_da_raiz() {
        let raiz = tempfile::tempdir().unwrap();
        let sub = raiz.path().join("2025").join("Contas").join("JAN");
        fs::create_dir_all(&sub).unwrap();
        let arquivo = sub.join("conta.pdf");
        fs::write(&arquivo, b"x").unwrap();

        assert!(dentro_de(raiz.path(), &arquivo));
    }

    #[test]
    fn dentro_de_rejeita_a_propria_raiz() {
        let raiz = tempfile::tempdir().unwrap();
        assert!(!dentro_de(raiz.path(), raiz.path()));
    }

    #[test]
    fn dentro_de_rejeita_caminho_fora_da_raiz() {
        let raiz = tempfile::tempdir().unwrap();
        let fora = tempfile::tempdir().unwrap();
        assert!(!dentro_de(raiz.path(), fora.path()));
    }

    #[test]
    fn dentro_de_rejeita_travessia_por_ponto_ponto() {
        let raiz = tempfile::tempdir().unwrap();
        let sub = raiz.path().join("2025");
        fs::create_dir_all(&sub).unwrap();
        let travessia = sub.join("..").join("..").join("Windows");
        assert!(!dentro_de(raiz.path(), &travessia));
    }

    #[test]
    fn resolver_pasta_mes_prefere_o_nivel_mes_quando_existe() {
        let raiz = tempfile::tempdir().unwrap();
        let mes_dir = raiz.path().join("2025").join("Contas").join("JAN");
        fs::create_dir_all(&mes_dir).unwrap();

        let r = resolver_pasta_mes(raiz.path(), "2025", "jan").unwrap();
        assert_eq!(r.nivel, "mes");
        assert_eq!(r.caminho, mes_dir);
    }

    #[test]
    fn resolver_pasta_mes_cai_pro_nivel_ano_sem_a_pasta_do_mes() {
        let raiz = tempfile::tempdir().unwrap();
        let ano_dir = raiz.path().join("2025").join("Contas");
        fs::create_dir_all(&ano_dir).unwrap();

        let r = resolver_pasta_mes(raiz.path(), "2025", "FEV").unwrap();
        assert_eq!(r.nivel, "ano");
        assert_eq!(r.caminho, ano_dir);
    }

    #[test]
    fn resolver_pasta_mes_cai_pra_raiz_sem_nada_criado() {
        let raiz = tempfile::tempdir().unwrap();
        let r = resolver_pasta_mes(raiz.path(), "2025", "MAR").unwrap();
        assert_eq!(r.nivel, "raiz");
        assert_eq!(r.caminho, raiz.path());
    }

    #[test]
    fn resolver_pasta_ano_abre_a_pasta_do_ano_inteira() {
        let raiz = tempfile::tempdir().unwrap();
        let ano_dir = raiz.path().join("2025");
        fs::create_dir_all(ano_dir.join("Contas").join("JAN")).unwrap();

        let r = resolver_pasta_ano(raiz.path(), "2025").unwrap();
        assert_eq!(r.nivel, "ano");
        assert_eq!(r.caminho, ano_dir);
    }

    #[test]
    fn resolver_pasta_ano_cai_pra_raiz_sem_a_pasta_do_ano() {
        let raiz = tempfile::tempdir().unwrap();
        fs::create_dir_all(raiz.path().join("2024")).unwrap();

        let r = resolver_pasta_ano(raiz.path(), "2025").unwrap();
        assert_eq!(r.nivel, "raiz");
        assert_eq!(r.caminho, raiz.path());
    }

    #[test]
    fn validar_documento_aceita_pdf_dentro_do_escopo() {
        let raiz = tempfile::tempdir().unwrap();
        let arquivo = raiz.path().join("conta.pdf");
        fs::write(&arquivo, b"x").unwrap();
        let extensoes = vec![".pdf".to_string(), ".jpg".to_string()];

        assert!(validar_documento(raiz.path(), &arquivo, &extensoes).is_ok());
    }

    #[test]
    fn validar_documento_rejeita_fora_do_escopo() {
        let raiz = tempfile::tempdir().unwrap();
        let fora = tempfile::tempdir().unwrap();
        let arquivo = fora.path().join("conta.pdf");
        fs::write(&arquivo, b"x").unwrap();
        let extensoes = vec![".pdf".to_string()];

        let erro = validar_documento(raiz.path(), &arquivo, &extensoes).unwrap_err();
        assert_eq!(erro, "fora do escopo permitido");
    }

    #[test]
    fn validar_documento_rejeita_extensao_nao_permitida() {
        let raiz = tempfile::tempdir().unwrap();
        let arquivo = raiz.path().join("script.exe");
        fs::write(&arquivo, b"x").unwrap();
        let extensoes = vec![".pdf".to_string()];

        let erro = validar_documento(raiz.path(), &arquivo, &extensoes).unwrap_err();
        assert_eq!(erro, "tipo de arquivo não permitido");
    }

    #[test]
    fn validar_documento_rejeita_arquivo_inexistente() {
        let raiz = tempfile::tempdir().unwrap();
        let arquivo = raiz.path().join("nao-existe.pdf");
        let extensoes = vec![".pdf".to_string()];

        let erro = validar_documento(raiz.path(), &arquivo, &extensoes).unwrap_err();
        assert_eq!(erro, "arquivo não encontrado");
    }

    #[test]
    fn particionar_por_escopo_separa_validos_de_invalidos() {
        let raiz = tempfile::tempdir().unwrap();
        let fora = tempfile::tempdir().unwrap();
        let dentro = raiz.path().join("a.pdf");
        fs::write(&dentro, b"x").unwrap();
        let fora_path = fora.path().join("b.pdf");
        fs::write(&fora_path, b"x").unwrap();

        let (validos, falhas) = particionar_por_escopo(
            raiz.path(),
            &[".pdf".to_string()],
            vec![dentro.to_string_lossy().into_owned(), fora_path.to_string_lossy().into_owned()],
        );

        assert_eq!(validos.len(), 1);
        assert_eq!(validos[0].1, dentro);
        assert_eq!(falhas.len(), 1);
        assert_eq!(falhas[0].erro, "fora do escopo permitido");
    }

    #[test]
    fn particionar_por_escopo_nunca_deixa_passar_pasta_nem_extensao_fora_da_lista() {
        let raiz = tempfile::tempdir().unwrap();
        let pasta_do_ano = raiz.path().join("2026");
        fs::create_dir_all(pasta_do_ano.join("Contas")).unwrap();
        let executavel = raiz.path().join("virus.exe");
        fs::write(&executavel, b"x").unwrap();
        let travessia = raiz.path().join("2026").join("..").join("..").join("fora.pdf");
        let pasta_disfarcada = raiz.path().join("disfarce.pdf");
        fs::create_dir_all(&pasta_disfarcada).unwrap();

        let (validos, falhas) = particionar_por_escopo(
            raiz.path(),
            &[".pdf".to_string()],
            [&pasta_do_ano, &executavel, &travessia, &pasta_disfarcada]
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
        );

        assert!(validos.is_empty(), "nada fora de documento da raiz pode ir pra Lixeira");
        let erros: Vec<&str> = falhas.iter().map(|f| f.erro.as_str()).collect();
        assert_eq!(
            erros,
            [
                "tipo de arquivo não permitido",
                "tipo de arquivo não permitido",
                "fora do escopo permitido",
                "arquivo não encontrado"
            ]
        );
    }

    /// Fecha o risco #3 de "Riscos a validar cedo" no plano (comportamento
    /// real da crate `trash`) — ainda não cobre a latência específica de
    /// uma pasta sincronizada pelo OneDrive, só confirma que a chamada
    /// básica funciona neste ambiente Windows.
    #[test]
    fn trash_delete_move_arquivo_pra_lixeira_e_ele_some_do_lugar_original() {
        let raiz = tempfile::tempdir().unwrap();
        let arquivo = raiz.path().join("descartavel.txt");
        fs::write(&arquivo, b"conteudo de teste").unwrap();
        assert!(arquivo.exists());

        trash::delete(&arquivo).unwrap();

        assert!(!arquivo.exists());
    }

    #[test]
    fn copiar_arquivos_copia_validos_e_reporta_falha_por_item_sem_abortar() {
        let origem = tempfile::tempdir().unwrap();
        let destino = tempfile::tempdir().unwrap();
        let pdf = origem.path().join("fatura.pdf");
        fs::write(&pdf, b"conteudo").unwrap();
        let exe = origem.path().join("script.exe");
        fs::write(&exe, b"x").unwrap();
        let extensoes = vec![".pdf".to_string(), ".jpg".to_string()];

        let (copiados, falhas) = copiar_arquivos(
            destino.path(),
            &extensoes,
            &[pdf.to_string_lossy().into_owned(), exe.to_string_lossy().into_owned(), "Z:/nao/existe.pdf".to_string()],
        );

        assert_eq!(copiados.len(), 1);
        assert!(Path::new(&copiados[0]).exists());
        assert_eq!(falhas.len(), 2);
        assert!(falhas.iter().any(|f| f.erro == "tipo de arquivo não suportado"));
        assert!(falhas.iter().any(|f| f.erro == "arquivo não encontrado"));
    }

    #[test]
    fn copiar_arquivos_dedupe_nome_quando_ja_existe_no_destino() {
        let origem = tempfile::tempdir().unwrap();
        let destino = tempfile::tempdir().unwrap();
        fs::write(destino.path().join("fatura.pdf"), b"ja existia").unwrap();
        let pdf = origem.path().join("fatura.pdf");
        fs::write(&pdf, b"novo conteudo").unwrap();
        let extensoes = vec![".pdf".to_string()];

        let (copiados, falhas) = copiar_arquivos(destino.path(), &extensoes, &[pdf.to_string_lossy().into_owned()]);

        assert!(falhas.is_empty());
        assert_eq!(copiados.len(), 1);
        assert_eq!(Path::new(&copiados[0]), destino.path().join("fatura (2).pdf"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn docs_importar_copia_dentro_da_vaga() {
        let presas = crate::concorrencia::ocupar_as_vagas(300).await;

        let origem = tempfile::tempdir().unwrap();
        let destino = tempfile::tempdir().unwrap();
        let pdf = origem.path().join("fatura.pdf");
        fs::write(&pdf, b"conteudo").unwrap();
        let destino_pasta = destino.path().join("2026").join("Contas").join("JAN");

        let (copia_res, batidas) = crate::concorrencia::batidas_durante(async {
            copiar_arquivos_na_vaga(
                destino_pasta.clone(),
                vec![".pdf".to_string()],
                vec![pdf.to_string_lossy().into_owned()],
            )
            .await
        })
        .await;
        let terminou = std::time::Instant::now();

        let (copiados, falhas) = copia_res.expect("sem erro na chamada").expect("cópia bem-sucedida");
        assert_eq!(copiados.len(), 1);
        assert!(falhas.is_empty());

        // Deve terminar DEPOIS de pelo menos uma vaga ser liberada
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");

        presas.devolver().await;

        assert!(batidas >= 5, "runtime deveria continuar batendo enquanto espera a vaga (teve {batidas} batidas)");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn conta_remover_arquivos_dentro_da_vaga() {
        let presas = crate::concorrencia::ocupar_as_vagas(300).await;

        let raiz = tempfile::tempdir().unwrap();
        let sub = raiz.path().join("2026").join("Contas").join("JAN");
        fs::create_dir_all(&sub).unwrap();
        let arq = sub.join("fatura.pdf");
        fs::write(&arq, b"conteudo").unwrap();

        let (res, batidas) = crate::concorrencia::batidas_durante(async {
            remover_arquivos_na_vaga(
                raiz.path().to_path_buf(),
                vec![".pdf".to_string()],
                vec![arq.to_string_lossy().into_owned()],
            )
            .await
        })
        .await;
        let terminou = std::time::Instant::now();

        let (removidos, falhas) = res.expect("sem erro na chamada");
        assert_eq!(removidos.len(), 1);
        assert!(falhas.is_empty());

        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");

        presas.devolver().await;

        assert!(batidas >= 5, "runtime não deve bloquear enquanto espera vaga (batidas = {batidas})");
    }

    #[test]
    fn copiar_arquivo_com_dedupe_atomico_com_origem_inexistente_nao_deixa_arquivo_vazio() {
        let dir = tempfile::tempdir().unwrap();
        let origem_inexistente = dir.path().join("origem_inexistente.pdf");
        let pasta_destino = dir.path().join("destino");
        std::fs::create_dir_all(&pasta_destino).unwrap();

        let res = copiar_arquivo_com_dedupe_atomico(&origem_inexistente, &pasta_destino, "Fatura Light.pdf");
        assert!(res.is_err(), "chamada com origem inexistente deveria retornar Err");

        let entradas: Vec<_> = std::fs::read_dir(&pasta_destino).unwrap().collect();
        assert_eq!(entradas.len(), 0, "pasta de destino deveria ficar vazia, mas sobraram arquivos: {entradas:?}");
    }

    #[test]
    fn copiar_arquivo_com_dedupe_atomico_com_arquivo_existente_e_origem_inexistente_preserva_destino() {
        let dir = tempfile::tempdir().unwrap();
        let origem_inexistente = dir.path().join("origem_inexistente.pdf");
        let pasta_destino = dir.path().join("destino");
        std::fs::create_dir_all(&pasta_destino).unwrap();

        let arquivo_original = pasta_destino.join("Fatura Light.pdf");
        std::fs::write(&arquivo_original, b"conteudo original").unwrap();

        let res = copiar_arquivo_com_dedupe_atomico(&origem_inexistente, &pasta_destino, "Fatura Light.pdf");
        assert!(res.is_err(), "deveria falhar pois origem nao existe");

        let duplicado = pasta_destino.join("Fatura Light (2).pdf");
        assert!(!duplicado.exists(), "Fatura Light (2).pdf nao deve ter sido criado");
        assert!(arquivo_original.exists(), "Fatura Light.pdf original deve ser preservado");
        assert_eq!(std::fs::read(&arquivo_original).unwrap(), b"conteudo original");

        let entradas: Vec<_> = std::fs::read_dir(&pasta_destino).unwrap().collect();
        assert_eq!(entradas.len(), 1, "somente o arquivo original deve existir");
    }
}
