use regex::Regex;
use serde::Serialize;
use sqlx::SqlitePool;
use std::collections::VecDeque;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::db::Db;

/// Lê uma chave solta de `app_config` (`raiz_documentos`, `destino_versoes`,
/// `arquivo_anotacoes`). `None` quando a chave nunca foi definida.
/// Roda em quase todo comando. Compartilhada com o guardião de `EXPLAIN` em
/// `db::tests` (PK de `app_config`).
pub(crate) const SQL_LER_CONFIG: &str = "SELECT valor FROM app_config WHERE chave = ?";

pub async fn ler_config(pool: &SqlitePool, chave: &str) -> Result<Option<String>, String> {
    sqlx::query_scalar::<_, String>(SQL_LER_CONFIG).bind(chave).fetch_optional(pool).await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRoot {
    pub root: Option<String>,
    pub discovered: bool,
    /// Há pasta gravada, mas ela não existe mais no disco (movida, OneDrive
    /// desligado). Distingue "pasta sumiu" de "pasta sem contas" nas telas.
    pub raiz_ausente: bool,
    pub dados: String,
}

async fn obter_app_root(pool: &SqlitePool, dados: PathBuf) -> Result<AppRoot, String> {
    let root = ler_config(pool, "raiz_documentos").await?;
    let (root, raiz_ausente) = match root {
        Some(r) => {
            // `is_dir` toca o disco da pasta (OneDrive, rede): na vaga, nunca na runtime.
            let (r, existe) = crate::concorrencia::bloqueante_com_vaga(move || {
                let existe = Path::new(&r).is_dir();
                (r, existe)
            })
            .await?;
            (Some(r), !existe)
        }
        None => (None, false),
    };
    Ok(AppRoot { discovered: root.is_some(), root, raiz_ausente, dados: dados.display().to_string() })
}

// ------------------------------------------------------------ reencontro

/// Quantos níveis abaixo de cada base a busca desce. A pasta costuma mudar de
/// lugar inteira (OneDrive desligado, Área de Trabalho reorganizada), não
/// afundar numa árvore.
const PROFUNDIDADE_REENCONTRO: usize = 4;
/// Teto de pastas visitadas: a busca roda no boot, e uma base gigante não
/// pode segurar a janela.
const MAX_PASTAS_REENCONTRO: usize = 20_000;

/// Prazo máximo para a busca em largura: se o usuário tiver uma base gigante
/// ou um link lento, não segura a inicialização do app.
const PRAZO_REENCONTRO: std::time::Duration = std::time::Duration::from_secs(5);

/// Resultado da busca em largura. `completa = false` quando o prazo ou o teto de pastas cortou a varredura:
/// o que ficou sem visitar pode ter outra candidata de mesmo nome, então quem decide não pode escolher entre
/// as `achadas`.
#[derive(Debug)]
pub(crate) struct Reencontro {
    pub achadas: Vec<PathBuf>,
    pub completa: bool,
}

/// Só uma pasta, e só se a busca terminou: várias, nenhuma ou busca cortada → não chuta.
fn unica_candidata(r: Reencontro) -> Option<PathBuf> {
    if !r.completa {
        return None;
    }
    let mut achadas = r.achadas.into_iter();
    match (achadas.next(), achadas.next()) {
        (Some(unica), None) => Some(unica),
        _ => None,
    }
}

/// Pastas chamadas `nome` sob `bases` que passam em `raiz_valida`, em largura
/// e sem seguir atalho/symlink, até o prazo informado. Só lê disco — testável em tempdir.
pub(crate) fn reencontrar_raiz_ate(
    nome: &OsStr,
    bases: &[PathBuf],
    prazo: std::time::Duration,
    max_pastas: usize,
) -> Reencontro {
    let mut achadas: Vec<PathBuf> = Vec::new();
    let mut completa = true;
    let mut fila: VecDeque<(PathBuf, usize)> = bases.iter().filter(|b| b.is_dir()).map(|b| (b.clone(), 0)).collect();
    let mut visitadas = 0;
    let inicio = std::time::Instant::now();
    while let Some((dir, nivel)) = fila.pop_front() {
        visitadas += 1;
        if inicio.elapsed() >= prazo {
            tracing::warn!("reencontro da pasta de documentos parou no prazo de {prazo:?}");
            completa = false;
            break;
        }
        if visitadas > max_pastas {
            tracing::warn!("reencontro da pasta de documentos parou no teto de {max_pastas} pastas");
            completa = false;
            break;
        }
        let Ok(entradas) = std::fs::read_dir(&dir) else { continue };
        for entrada in entradas.filter_map(Result::ok) {
            if !entrada.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let caminho = entrada.path();
            if entrada.file_name() == nome && raiz_valida(&caminho) {
                if !achadas.contains(&caminho) {
                    achadas.push(caminho);
                }
            } else if nivel + 1 < PROFUNDIDADE_REENCONTRO {
                fila.push_back((caminho, nivel + 1));
            }
        }
    }
    Reencontro { achadas, completa }
}

pub(crate) fn reencontrar_raiz(nome: &OsStr, bases: &[PathBuf]) -> Reencontro {
    reencontrar_raiz_ate(nome, bases, PRAZO_REENCONTRO, MAX_PASTAS_REENCONTRO)
}

/// Onde procurar uma pasta de documentos que sumiu: Área de Trabalho,
/// Documentos e toda pasta `OneDrive*` do perfil.
pub fn bases_reencontro(app: &AppHandle) -> Vec<PathBuf> {
    let caminhos = app.path();
    let mut bases: Vec<PathBuf> =
        [caminhos.desktop_dir(), caminhos.document_dir()].into_iter().filter_map(Result::ok).collect();
    if let Ok(entradas) = caminhos.home_dir().and_then(|home| std::fs::read_dir(home).map_err(Into::into)) {
        bases.extend(
            entradas
                .filter_map(Result::ok)
                .filter(|e| e.file_name().to_string_lossy().starts_with("OneDrive"))
                .map(|e| e.path()),
        );
    }
    bases
}

/// Boot: se a pasta gravada sumiu, procura uma de mesmo nome e válida em
/// `bases`. Exatamente uma → regrava a chave, e todo leitor de
/// `raiz_documentos` passa a vê-la. Nenhuma ou várias → não chuta: a chave
/// fica, e as telas mostram a pasta como ausente (`AppRoot::raiz_ausente`).
pub async fn reencontrar_raiz_se_sumiu<F>(pool: &SqlitePool, bases: F) -> Result<Option<PathBuf>, String>
where
    F: FnOnce() -> Vec<PathBuf> + Send + 'static,
{
    let Some(gravada) = ler_config(pool, "raiz_documentos").await?.map(PathBuf::from) else {
        return Ok(None);
    };
    // Todo o disco (is_dir, listar o perfil, busca em largura) numa vaga só; `bases` só roda se a pasta sumiu.
    let (gravada, reencontro) = crate::concorrencia::bloqueante_com_vaga(move || {
        if gravada.is_dir() {
            return (gravada, None);
        }
        let Some(nome) = gravada.file_name().map(ToOwned::to_owned) else {
            return (gravada, None);
        };
        let reencontro = reencontrar_raiz(&nome, &bases());
        (gravada, Some(reencontro))
    })
    .await?;
    let Some(reencontro) = reencontro else {
        return Ok(None);
    };
    let (candidatas, completa) = (reencontro.achadas.len(), reencontro.completa);
    let Some(nova) = unica_candidata(reencontro) else {
        tracing::warn!(
            "pasta de documentos {} sumiu; {candidatas} candidata(s) de mesmo nome, busca completa: {completa}",
            gravada.display()
        );
        return Ok(None);
    };
    gravar_config(pool, "raiz_documentos", &nova.display().to_string()).await?;
    tracing::info!("pasta de documentos reencontrada: {} → {}", gravada.display(), nova.display());
    Ok(Some(nova))
}

// ------------------------------------------------------------ anotações

/// Pasta onde ficam o histórico e os fechamentos mensais das anotações —
/// o arquivo VIVO não mora aqui, mora com o usuário (ver
/// `arquivo_anotacoes` abaixo). Porte de `dirAnotacoes` (`caminhos.js:96-100`).
pub fn dir_anotacoes(dados: &Path) -> PathBuf {
    static CRIADO: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    let d = dados.join("anotacoes");
    CRIADO.get_or_init(|| {
        if let Err(e) = std::fs::create_dir_all(&d) {
            tracing::warn!("falha ao criar pasta de anotações {}: {e}", d.display());
        }
    });
    if cfg!(test) && !d.exists() {
        if let Err(e) = std::fs::create_dir_all(&d) {
            tracing::warn!("falha ao criar pasta de anotações {}: {e}", d.display());
        }
    }
    d
}

/// Pasta de cache das miniaturas `.webp` (nome = hash de conteúdo do
/// arquivo original) — ver `miniaturas::hash_conteudo`.
pub fn dir_thumbnails(dados: &Path) -> PathBuf {
    static CRIADO: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    let d = dados.join("thumbnails");
    CRIADO.get_or_init(|| {
        if let Err(e) = std::fs::create_dir_all(&d) {
            tracing::warn!("falha ao criar pasta de thumbnails {}: {e}", d.display());
        }
    });
    if cfg!(test) && !d.exists() {
        if let Err(e) = std::fs::create_dir_all(&d) {
            tracing::warn!("falha ao criar pasta de thumbnails {}: {e}", d.display());
        }
    }
    d
}

/// Todos os arquivos de anotação que existem na pasta de documentos —
/// tipicamente dois: o do ano corrente (atualizado mês a mês) e um
/// histórico fechado de anos anteriores. Porte de `candidatosAnotacoes`
/// (`caminhos.js:111-122`).
pub fn candidatos_anotacoes(raiz: &Path) -> Vec<PathBuf> {
    static RE: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"(?i)^Vencimento Contas.*\.txt$") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });

    let Ok(entradas) = std::fs::read_dir(raiz) else {
        return Vec::new(); // pasta da nuvem fora do ar, por exemplo
    };
    entradas
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().into_string().ok().map(|n| (n, e.path())))
        .filter(|(n, _)| RE.is_match(n))
        .map(|(_, p)| p)
        .collect()
}

/// O arquivo de anotações VIVO — a fonte de verdade do bloco de notas.
/// Mora na pasta do usuário, não em `raizDados`: havendo uma cópia só,
/// não existe cenário de "qual das duas versões está certa". É a ÚNICA
/// exceção à regra "o app nunca escreve em `raiz_documentos`", limitada a
/// este arquivo nomeado. Nunca CRIA arquivo — se não achou, devolve
/// `None` e a UI pede para escolher. Preferência quando há mais de um
/// candidato: o nome com o ano corrente; depois o de maior ano no nome;
/// senão o primeiro da lista. Porte de `arquivoAnotacoes`
/// (`caminhos.js:138-156`).
pub async fn arquivo_anotacoes(
    pool: &SqlitePool,
    raiz: Option<&Path>,
    ano_atual: i32,
) -> Result<Option<PathBuf>, String> {
    let configurado = ler_config(pool, "arquivo_anotacoes").await?.map(PathBuf::from);
    // `exists` e a listagem da raiz tocam o OneDrive: vão para a vaga, nunca
    // para a worker do tokio (a sub-aba Anotações chama isto a cada abertura).
    let raiz = raiz.map(Path::to_path_buf);
    crate::concorrencia::bloqueante_com_vaga(move || {
        escolher_arquivo_anotacoes(configurado, raiz.as_deref(), ano_atual)
    })
    .await
    .map_err(|e| format!("descoberta do arquivo de anotações falhou: {e}"))
}

/// Parte de disco de [`arquivo_anotacoes`]: síncrona, roda na vaga.
fn escolher_arquivo_anotacoes(configurado: Option<PathBuf>, raiz: Option<&Path>, ano_atual: i32) -> Option<PathBuf> {
    if let Some(p) = configurado {
        return p.exists().then_some(p);
    }

    let mut candidatos = candidatos_anotacoes(raiz?);
    if candidatos.is_empty() {
        return None;
    }

    static RE_ANO: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"\b(20\d{2})\b") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });
    let ano_atual_str = ano_atual.to_string();

    if let Some(i) =
        candidatos.iter().position(|c| c.file_name().is_some_and(|n| n.to_string_lossy().contains(&ano_atual_str)))
    {
        return Some(candidatos.swap_remove(i));
    }

    candidatos.into_iter().max_by_key(|c| {
        let nome = c.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
        RE_ANO.captures(&nome).and_then(|m| m[1].parse::<i32>().ok()).unwrap_or(0)
    })
}

#[tauri::command]
pub async fn app_get_root(app: AppHandle, db: State<'_, Db>) -> Result<AppRoot, String> {
    let dados =
        app.path().app_data_dir().map_err(|e| format!("não foi possível resolver o diretório de dados do app: {e}"))?;
    obter_app_root(&db.0, dados).await
}

/// Uma pasta só é aceita como raiz de documentos se tiver pelo menos um
/// ano (`AAAA`) com subpasta `Contas` — mesmo critério de `scanner.js`
/// (`ehRaizValida`) no app original, para não persistir silenciosamente
/// uma pasta claramente errada escolhida por engano no diálogo nativo.
fn raiz_valida(dir: &Path) -> bool {
    let Ok(entradas) = std::fs::read_dir(dir) else {
        return false;
    };
    entradas.filter_map(Result::ok).any(|entrada| {
        let nome = entrada.file_name();
        let nome = nome.to_string_lossy();
        nome.len() == 4 && nome.chars().all(|c| c.is_ascii_digit()) && entrada.path().join("Contas").is_dir()
    })
}

pub(crate) async fn gravar_config(pool: &SqlitePool, chave: &str, valor: &str) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO app_config (chave, valor) VALUES (?, ?) \
         ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor",
    )
    .bind(chave)
    .bind(valor)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) async fn remover_config(pool: &SqlitePool, chave: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM app_config WHERE chave = ?").bind(chave).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EscolherRaizResultado {
    pub ok: bool,
    pub erro: Option<String>,
    pub root: AppRoot,
}

/// Lógica pura de `caminhos_escolher_raiz`, testável sem abrir diálogo
/// nativo: `candidato = None` é o usuário cancelando o diálogo (não é
/// erro, devolve o estado atual sem gravar nada).
async fn definir_raiz(
    pool: &SqlitePool,
    dados: PathBuf,
    candidato: Option<PathBuf>,
) -> Result<EscolherRaizResultado, String> {
    let Some(caminho) = candidato else {
        return Ok(EscolherRaizResultado { ok: true, erro: None, root: obter_app_root(pool, dados).await? });
    };

    let (caminho, valida) = crate::concorrencia::bloqueante_com_vaga(move || {
        let valida = raiz_valida(&caminho);
        (caminho, valida)
    })
    .await?;
    if !valida {
        return Ok(EscolherRaizResultado {
            ok: false,
            erro: Some(format!(
                "A pasta \"{}\" não parece conter faturas organizadas em AAAA/Contas/MES.",
                caminho.display()
            )),
            root: obter_app_root(pool, dados).await?,
        });
    }

    gravar_config(pool, "raiz_documentos", &caminho.display().to_string()).await?;

    Ok(EscolherRaizResultado { ok: true, erro: None, root: obter_app_root(pool, dados).await? })
}

/// Diálogo nativo de pasta sem prender um worker do tokio: o plugin chama o
/// callback quando o usuário responde e o resultado volta por um `oneshot`.
/// `Ok(None)` é o usuário cancelando — nunca erro.
pub async fn escolher_pasta(app: &AppHandle, titulo: &str, inicial: Option<&str>) -> Result<Option<PathBuf>, String> {
    let (enviar, receber) = tokio::sync::oneshot::channel();
    let mut dialogo = app.dialog().file().set_title(titulo);
    if let Some(inicial) = inicial {
        dialogo = dialogo.set_directory(inicial);
    }
    dialogo.pick_folder(move |pasta| {
        let _ = enviar.send(pasta);
    });
    let Some(pasta) = receber.await.map_err(|_| "o diálogo de pasta fechou sem resposta".to_string())? else {
        return Ok(None);
    };
    pasta.into_path().map(Some).map_err(|e| format!("caminho de pasta inválido: {e}"))
}

#[tauri::command]
pub async fn caminhos_escolher_raiz(app: AppHandle, db: State<'_, Db>) -> Result<EscolherRaizResultado, String> {
    let dados =
        app.path().app_data_dir().map_err(|e| format!("não foi possível resolver o diretório de dados do app: {e}"))?;
    let atual = ler_config(&db.0, "raiz_documentos").await?;
    let candidato = escolher_pasta(&app, "Selecionar pasta de documentos", atual.as_deref()).await?;
    definir_raiz(&db.0, dados, candidato).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn sem_raiz_configurada_devolve_root_none_e_discovered_false() {
        let pool = pool_migrado().await;

        let resultado = obter_app_root(&pool, PathBuf::from("C:/dados")).await.expect("comando não deve falhar");

        assert_eq!(resultado.root, None);
        assert!(!resultado.discovered);
        assert_eq!(resultado.dados, "C:/dados");
    }

    #[tokio::test]
    async fn com_raiz_configurada_devolve_root_e_discovered_true() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('raiz_documentos', 'D:/Faturas')")
            .execute(&pool)
            .await
            .expect("insert de fixture não deve falhar");

        let resultado = obter_app_root(&pool, PathBuf::from("C:/dados")).await.expect("comando não deve falhar");

        assert_eq!(resultado.root.as_deref(), Some("D:/Faturas"));
        assert!(resultado.discovered);
        assert!(resultado.raiz_ausente, "D:/Faturas não existe neste disco de teste");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn app_get_root_confere_a_pasta_na_vaga() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        gravar_config(&pool, "raiz_documentos", &tmp.path().display().to_string()).await.unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let raiz = obter_app_root(&pool, tmp.path().to_path_buf()).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "is_dir só podia rodar com uma vaga em mãos");
        presas.devolver().await;
        assert!(!raiz.raiz_ausente);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn escolher_a_raiz_valida_a_pasta_na_vaga() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("2025").join("Contas")).unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let r = definir_raiz(&pool, tmp.path().to_path_buf(), Some(tmp.path().to_path_buf())).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "read_dir só podia rodar com uma vaga em mãos");
        presas.devolver().await;
        assert!(r.ok);
    }

    fn criar_ano_com_contas(base: &Path, ano: &str) {
        std::fs::create_dir_all(base.join(ano).join("Contas")).expect("mkdir deve funcionar");
    }

    #[test]
    fn reencontrar_raiz_acha_pasta_de_mesmo_nome_movida_para_subpasta() {
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        let movida = tmp.path().join("Área de Trabalho antiga").join("Administração Casa");
        criar_ano_com_contas(&movida, "2026");

        let achadas = reencontrar_raiz(OsStr::new("Administração Casa"), &[tmp.path().to_path_buf()]).achadas;

        assert_eq!(achadas, vec![movida]);
    }

    #[test]
    fn reencontrar_raiz_ignora_pasta_de_mesmo_nome_sem_layout_de_contas() {
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        std::fs::create_dir_all(tmp.path().join("Administração Casa")).unwrap();

        assert!(reencontrar_raiz(OsStr::new("Administração Casa"), &[tmp.path().to_path_buf()]).achadas.is_empty());
    }

    #[test]
    fn reencontrar_raiz_devolve_todas_quando_ha_mais_de_uma_candidata() {
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        criar_ano_com_contas(&tmp.path().join("a").join("Casa"), "2025");
        criar_ano_com_contas(&tmp.path().join("b").join("Casa"), "2026");

        assert_eq!(reencontrar_raiz(OsStr::new("Casa"), &[tmp.path().to_path_buf()]).achadas.len(), 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn pasta_no_lugar_nao_lista_o_perfil_nem_a_procura() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        gravar_config(&pool, "raiz_documentos", &tmp.path().display().to_string()).await.unwrap();
        let chamou = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sinal = std::sync::Arc::clone(&chamou);

        let r = reencontrar_raiz_se_sumiu(&pool, move || {
            sinal.store(true, std::sync::atomic::Ordering::SeqCst);
            Vec::new()
        })
        .await
        .unwrap();

        assert!(r.is_none());
        assert!(
            !chamou.load(std::sync::atomic::Ordering::SeqCst),
            "com a pasta no lugar, `bases` nem deve ser chamada"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn reencontro_confere_o_disco_na_vaga() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let sumida = tmp.path().join("Documentos que sumiram");
        gravar_config(&pool, "raiz_documentos", &sumida.display().to_string()).await.unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let r = reencontrar_raiz_se_sumiu(&pool, Vec::new).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "is_dir/busca só podiam rodar com uma vaga em mãos");
        presas.devolver().await;
        assert!(r.is_none());
    }

    #[test]
    fn busca_respeita_o_prazo_em_tempo() {
        let tmp = tempfile::tempdir().unwrap();
        let alvo = tmp.path().join("base").join("Documentos");
        std::fs::create_dir_all(alvo.join("2025").join("Contas")).unwrap();
        let bases = vec![tmp.path().join("base")];

        let sem_tempo = reencontrar_raiz_ate(
            std::ffi::OsStr::new("Documentos"),
            &bases,
            std::time::Duration::ZERO,
            MAX_PASTAS_REENCONTRO,
        );
        assert!(sem_tempo.achadas.is_empty(), "prazo zerado: a busca desiste antes de visitar a primeira pasta");
        assert!(!sem_tempo.completa);

        let com_tempo = reencontrar_raiz_ate(
            std::ffi::OsStr::new("Documentos"),
            &bases,
            std::time::Duration::from_secs(5),
            MAX_PASTAS_REENCONTRO,
        );
        assert_eq!(com_tempo.achadas, vec![alvo]);
        assert!(com_tempo.completa);
    }

    #[test]
    fn busca_cortada_pelo_teto_nao_e_completa_e_nao_escolhe() {
        let tmp = tempfile::tempdir().unwrap();
        for lado in ["a", "b"] {
            std::fs::create_dir_all(tmp.path().join(lado).join("Documentos").join("2025").join("Contas")).unwrap();
        }
        let bases = vec![tmp.path().to_path_buf()];

        // Teto de 2 pastas: visita a base e a primeira subpasta, acha uma `Documentos`, e corta antes da outra.
        let r = reencontrar_raiz_ate(std::ffi::OsStr::new("Documentos"), &bases, std::time::Duration::from_secs(5), 2);
        assert!(!r.completa, "o teto cortou a busca");
        assert_eq!(r.achadas.len(), 1, "achou uma antes do corte; a outra ficou sem visitar");
        assert_eq!(unica_candidata(r), None, "busca incompleta nunca escolhe pasta");
    }

    #[test]
    fn unica_candidata_so_escolhe_com_a_busca_completa_e_uma_so() {
        let uma = || vec![PathBuf::from("C:/docs")];
        let duas = || vec![PathBuf::from("C:/docs"), PathBuf::from("D:/docs")];
        assert_eq!(unica_candidata(Reencontro { achadas: uma(), completa: true }), Some(PathBuf::from("C:/docs")));
        assert_eq!(unica_candidata(Reencontro { achadas: uma(), completa: false }), None);
        assert_eq!(unica_candidata(Reencontro { achadas: duas(), completa: true }), None);
        assert_eq!(unica_candidata(Reencontro { achadas: Vec::new(), completa: true }), None);
    }

    #[tokio::test]
    async fn raiz_sumida_com_uma_candidata_e_regravada() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        let nova = tmp.path().join("nova").join("Casa");
        criar_ano_com_contas(&nova, "2026");
        gravar_config(&pool, "raiz_documentos", "Z:/nao/existe/Casa").await.unwrap();

        let bases = vec![tmp.path().to_path_buf()];
        let reencontrada = reencontrar_raiz_se_sumiu(&pool, move || bases).await.unwrap();

        assert_eq!(reencontrada.as_ref(), Some(&nova));
        assert_eq!(ler_config(&pool, "raiz_documentos").await.unwrap(), Some(nova.display().to_string()));
    }

    #[tokio::test]
    async fn raiz_sumida_sem_candidata_unica_nao_e_tocada() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        criar_ano_com_contas(&tmp.path().join("a").join("Casa"), "2025");
        criar_ano_com_contas(&tmp.path().join("b").join("Casa"), "2026");
        gravar_config(&pool, "raiz_documentos", "Z:/nao/existe/Casa").await.unwrap();

        let bases = vec![tmp.path().to_path_buf()];
        assert_eq!(reencontrar_raiz_se_sumiu(&pool, move || bases).await.unwrap(), None);
        assert_eq!(ler_config(&pool, "raiz_documentos").await.unwrap().as_deref(), Some("Z:/nao/existe/Casa"));
    }

    #[tokio::test]
    async fn raiz_existente_nao_dispara_busca() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        let atual = tmp.path().to_path_buf();
        gravar_config(&pool, "raiz_documentos", &atual.display().to_string()).await.unwrap();

        let bases = vec![tmp.path().to_path_buf()];
        assert_eq!(reencontrar_raiz_se_sumiu(&pool, move || bases).await.unwrap(), None);
    }

    #[test]
    fn raiz_valida_aceita_pasta_com_ano_e_subpasta_contas() {
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        criar_ano_com_contas(tmp.path(), "2024");

        assert!(raiz_valida(tmp.path()));
    }

    #[test]
    fn raiz_valida_rejeita_pasta_sem_nenhum_ano_valido() {
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        std::fs::create_dir_all(tmp.path().join("Documentos")).expect("mkdir deve funcionar");

        assert!(!raiz_valida(tmp.path()));
    }

    #[test]
    fn raiz_valida_rejeita_ano_sem_subpasta_contas() {
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        std::fs::create_dir_all(tmp.path().join("2024")).expect("mkdir deve funcionar");

        assert!(!raiz_valida(tmp.path()));
    }

    #[test]
    fn raiz_valida_rejeita_pasta_inexistente() {
        assert!(!raiz_valida(Path::new("Z:/isso/nao/existe/de/verdade")));
    }

    #[tokio::test]
    async fn definir_raiz_com_candidato_none_devolve_estado_atual_sem_gravar() {
        let pool = pool_migrado().await;

        let resultado = definir_raiz(&pool, PathBuf::from("C:/dados"), None).await.expect("cancelar não deve falhar");

        assert!(resultado.ok);
        assert!(resultado.erro.is_none());
        assert_eq!(resultado.root.root, None);
    }

    #[tokio::test]
    async fn definir_raiz_com_pasta_invalida_nao_grava_e_devolve_erro_amigavel() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");

        let resultado = definir_raiz(&pool, PathBuf::from("C:/dados"), Some(tmp.path().to_path_buf()))
            .await
            .expect("validação falhando não deve virar Err");

        assert!(!resultado.ok);
        assert!(resultado.erro.is_some());
        assert_eq!(resultado.root.root, None, "pasta inválida não deve ser persistida");
    }

    #[tokio::test]
    async fn definir_raiz_com_pasta_valida_grava_em_app_config_e_devolve_root_atualizado() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().expect("tempdir deve abrir");
        criar_ano_com_contas(tmp.path(), "2024");

        let resultado = definir_raiz(&pool, PathBuf::from("C:/dados"), Some(tmp.path().to_path_buf()))
            .await
            .expect("pasta válida não deve falhar");

        assert!(resultado.ok);
        assert!(resultado.erro.is_none());
        assert_eq!(resultado.root.root.as_deref(), Some(tmp.path().display().to_string().as_str()));
        assert!(resultado.root.discovered);

        let gravado = ler_config(&pool, "raiz_documentos").await.expect("leitura não deve falhar");
        assert_eq!(gravado.as_deref(), Some(tmp.path().display().to_string().as_str()));
    }

    #[tokio::test]
    async fn definir_raiz_troca_pasta_ja_configurada_pela_nova() {
        let pool = pool_migrado().await;
        let tmp1 = tempfile::tempdir().expect("tempdir deve abrir");
        let tmp2 = tempfile::tempdir().expect("tempdir deve abrir");
        criar_ano_com_contas(tmp1.path(), "2023");
        criar_ano_com_contas(tmp2.path(), "2024");

        definir_raiz(&pool, PathBuf::from("C:/dados"), Some(tmp1.path().to_path_buf()))
            .await
            .expect("primeira gravação não deve falhar");
        let resultado = definir_raiz(&pool, PathBuf::from("C:/dados"), Some(tmp2.path().to_path_buf()))
            .await
            .expect("segunda gravação não deve falhar");

        assert_eq!(resultado.root.root.as_deref(), Some(tmp2.path().display().to_string().as_str()));
    }

    #[test]
    fn candidatos_anotacoes_acha_so_arquivos_com_o_prefixo_esperado() {
        let raiz = tempfile::tempdir().unwrap();
        std::fs::write(raiz.path().join("Vencimento Contas 2026.txt"), "x").unwrap();
        std::fs::write(raiz.path().join("vencimento contas ate DEZ23.txt"), "x").unwrap();
        std::fs::write(raiz.path().join("outra coisa.txt"), "x").unwrap();

        let candidatos = candidatos_anotacoes(raiz.path());
        assert_eq!(candidatos.len(), 2);
    }

    #[test]
    fn candidatos_anotacoes_pasta_inexistente_devolve_lista_vazia() {
        assert!(candidatos_anotacoes(Path::new("Z:/nao/existe")).is_empty());
    }

    #[tokio::test]
    async fn arquivo_anotacoes_prefere_o_configurado_manualmente_se_existir() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let escolhido = tmp.path().join("escolhido a mao.txt");
        std::fs::write(&escolhido, "x").unwrap();
        gravar_config(&pool, "arquivo_anotacoes", &escolhido.display().to_string()).await.unwrap();

        let r = arquivo_anotacoes(&pool, None, 2026).await.unwrap();
        assert_eq!(r, Some(escolhido));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn arquivo_anotacoes_lista_a_raiz_na_vaga_sem_prender_a_runtime() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();
        let vivo = raiz.path().join("Vencimento Contas 2026.txt");
        std::fs::write(&vivo, "x").unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (r, batidas) =
            crate::concorrencia::batidas_durante(arquivo_anotacoes(&pool, Some(raiz.path()), 2026)).await;
        let terminou = std::time::Instant::now();

        assert_eq!(r.expect("descoberta não deve falhar"), Some(vivo));
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante a descoberta: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn arquivo_anotacoes_configurado_mas_apagado_devolve_none() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "arquivo_anotacoes", "Z:/nao/existe/mais.txt").await.unwrap();

        let r = arquivo_anotacoes(&pool, None, 2026).await.unwrap();
        assert_eq!(r, None);
    }

    #[tokio::test]
    async fn arquivo_anotacoes_sem_configuracao_e_sem_candidatos_devolve_none() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();

        let r = arquivo_anotacoes(&pool, Some(raiz.path()), 2026).await.unwrap();
        assert_eq!(r, None);
    }

    #[tokio::test]
    async fn arquivo_anotacoes_prefere_o_nome_com_o_ano_corrente() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();
        let antigo = raiz.path().join("Vencimento Contas ate DEZ23.txt");
        let atual = raiz.path().join("Vencimento Contas 2026.txt");
        std::fs::write(&antigo, "x").unwrap();
        std::fs::write(&atual, "x").unwrap();

        let r = arquivo_anotacoes(&pool, Some(raiz.path()), 2026).await.unwrap();
        assert_eq!(r, Some(atual));
    }

    #[tokio::test]
    async fn arquivo_anotacoes_sem_ano_corrente_prefere_o_maior_ano_no_nome() {
        let pool = pool_migrado().await;
        let raiz = tempfile::tempdir().unwrap();
        let velho = raiz.path().join("Vencimento Contas 2023.txt");
        let novo = raiz.path().join("Vencimento Contas 2025.txt");
        std::fs::write(&velho, "x").unwrap();
        std::fs::write(&novo, "x").unwrap();

        let r = arquivo_anotacoes(&pool, Some(raiz.path()), 2026).await.unwrap();
        assert_eq!(r, Some(novo));
    }

    #[test]
    fn contrato_escolher_raiz_so_inteiros() {
        let root = AppRoot {
            root: Some("D:/Faturas".into()),
            discovered: true,
            raiz_ausente: false,
            dados: "C:/dados".into(),
        };
        assert_contrato(&root, &["root", "discovered", "raizAusente", "dados"]);
        let resultado = EscolherRaizResultado { ok: false, erro: Some("inválida".into()), root };
        assert_contrato(&resultado, &["ok", "erro", "root"]);
    }

    #[tokio::test]
    async fn log_de_app_config_registra_valor_anterior_ao_trocar_a_raiz() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "raiz_documentos", "C:/Docs1").await.unwrap();
        gravar_config(&pool, "raiz_documentos", "C:/Docs2").await.unwrap();

        let versoes: Vec<(String, String)> =
            sqlx::query_as("SELECT operacao, valor FROM app_config_log WHERE chave = 'raiz_documentos' ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();

        assert_eq!(versoes.len(), 2);
        assert_eq!(versoes[0], ("insert".into(), "C:/Docs1".into()));
        assert_eq!(versoes[1], ("update".into(), "C:/Docs2".into()));
    }

    #[tokio::test]
    async fn upsert_com_o_mesmo_valor_nao_gera_linha_no_log() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "raiz_documentos", "C:/Docs").await.unwrap();
        let contagem_antes: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM app_config_log WHERE chave = 'raiz_documentos'")
                .fetch_one(&pool)
                .await
                .unwrap();

        gravar_config(&pool, "raiz_documentos", "C:/Docs").await.unwrap();

        let contagem_depois: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM app_config_log WHERE chave = 'raiz_documentos'")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(contagem_antes, contagem_depois, "upsert com mesmo valor não deve criar nova linha no log");
    }

    #[tokio::test]
    async fn app_config_log_recusa_update_e_delete() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "raiz_documentos", "C:/Docs").await.unwrap();

        let err_upd = sqlx::query("UPDATE app_config_log SET valor = 'C:/Hacked'").execute(&pool).await;
        assert!(err_upd.is_err(), "app_config_log deve recusar UPDATE");

        let err_del = sqlx::query("DELETE FROM app_config_log").execute(&pool).await;
        assert!(err_del.is_err(), "app_config_log deve recusar DELETE");
    }

    #[tokio::test]
    async fn booleano_de_preferencia_recusa_sim() {
        let pool = pool_migrado().await;

        let err = gravar_config(&pool, "ticker_visivel", "sim").await;
        assert!(err.is_err(), "preferência booleana deve recusar 'sim'");

        let ok = gravar_config(&pool, "ticker_visivel", "true").await;
        assert!(ok.is_ok(), "preferência booleana deve aceitar 'true'");
    }

    #[tokio::test]
    async fn ultimo_backup_recusa_data_invalida() {
        let pool = pool_migrado().await;

        let err = gravar_config(&pool, "ultimo_backup", "amanha").await;
        assert!(err.is_err(), "ultimo_backup deve recusar data inválida");

        let ok = gravar_config(&pool, "ultimo_backup", "2026-09-27T17:00:00Z").await;
        assert!(ok.is_ok(), "ultimo_backup deve aceitar timestamp ISO válido");
    }

    #[tokio::test]
    async fn vw_config_atual_mostra_tipo_e_ultima_atualizacao() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "raiz_documentos", "C:/Docs").await.unwrap();
        gravar_config(&pool, "ticker_visivel", "true").await.unwrap();
        gravar_config(&pool, "ultimo_backup", "2026-09-27T12:00:00Z").await.unwrap();

        let linhas: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT chave, valor, tipo FROM vw_config_atual WHERE chave IN ('raiz_documentos', 'ticker_visivel', 'ultimo_backup') ORDER BY chave",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(
            linhas,
            vec![
                ("raiz_documentos".into(), "C:/Docs".into(), "caminho".into()),
                ("ticker_visivel".into(), "true".into(), "booleano".into()),
                ("ultimo_backup".into(), "2026-09-27T12:00:00Z".into(), "data".into()),
            ]
        );
    }

    #[tokio::test]
    async fn vw_backups_mensal_calcula_intervalo_e_contagem() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "ultimo_backup", "2026-08-01T10:00:00Z").await.unwrap();
        gravar_config(&pool, "ultimo_backup", "2026-08-05T10:00:00Z").await.unwrap();
        gravar_config(&pool, "ultimo_backup", "2026-08-15T10:00:00Z").await.unwrap();

        let (competencia, backups, maior_intervalo): (String, i64, Option<i64>) = sqlx::query_as(
            "SELECT competencia, backups, maior_intervalo_dias FROM vw_backups_mensal WHERE competencia = '2026-08-01'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(competencia, "2026-08-01");
        assert_eq!(backups, 3);
        assert_eq!(maior_intervalo, Some(10)); // entre dia 5 e dia 15
    }

    #[tokio::test]
    async fn vw_backups_mensal_mede_o_intervalo_desde_o_backup_do_mes_anterior() {
        let pool = pool_migrado().await;
        gravar_config(&pool, "ultimo_backup", "2026-07-01T10:00:00Z").await.unwrap();
        gravar_config(&pool, "ultimo_backup", "2026-08-10T10:00:00Z").await.unwrap();

        let maior_intervalo: Option<i64> =
            sqlx::query_scalar("SELECT maior_intervalo_dias FROM vw_backups_mensal WHERE competencia = '2026-08-01'")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(maior_intervalo, Some(40), "40 dias parado entre julho e agosto precisa aparecer");
    }

    // P12 parte 2, item 7 — bordas da pasta de documentos e das anotações ──────
    async fn tentar_raiz(pool: &SqlitePool, candidato: PathBuf) -> EscolherRaizResultado {
        definir_raiz(pool, PathBuf::from("C:/dados"), Some(candidato)).await.expect("definir_raiz não devolve Err")
    }

    fn com_ano(base: &Path, ano: &str, contas: &str) -> PathBuf {
        std::fs::create_dir_all(base.join(ano).join(contas)).unwrap();
        base.to_path_buf()
    }

    #[tokio::test]
    async fn raiz_com_acento_espaco_e_emoji_e_aceita() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let raiz = com_ano(&tmp.path().join("Faturas da Família 😀"), "2026", "Contas");

        let r = tentar_raiz(&pool, raiz.clone()).await;

        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(r.root.root.as_deref(), Some(raiz.display().to_string().as_str()));
        assert_eq!(ler_config(&pool, "raiz_documentos").await.unwrap(), Some(raiz.display().to_string()));
    }

    #[tokio::test]
    async fn raiz_recusada_nao_troca_a_pasta_anterior() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let boa = com_ano(&tmp.path().join("boa"), "2026", "Contas");
        assert!(tentar_raiz(&pool, boa.clone()).await.ok);

        let arquivo = tmp.path().join("faturas.txt");
        std::fs::write(&arquivo, b"x").unwrap();
        let contas_arquivo = tmp.path().join("contas_arquivo");
        std::fs::create_dir_all(contas_arquivo.join("2026")).unwrap();
        std::fs::write(contas_arquivo.join("2026").join("Contas"), b"x").unwrap();
        let ano_curto = com_ano(&tmp.path().join("curto"), "26", "Contas");
        let ano_longo = com_ano(&tmp.path().join("longo"), "20266", "Contas");

        for (caso, candidato) in [
            ("arquivo no lugar da pasta", arquivo),
            ("caminho vazio", PathBuf::new()),
            ("Contas é arquivo", contas_arquivo),
            ("ano de 2 dígitos", ano_curto),
            ("ano de 5 dígitos", ano_longo),
        ] {
            let r = tentar_raiz(&pool, candidato).await;
            assert!(!r.ok, "{caso}: devia recusar");
            assert!(r.erro.as_deref().is_some_and(|e| e.contains("AAAA/Contas")), "{caso}: {:?}", r.erro);
            assert_eq!(r.root.root.as_deref(), Some(boa.display().to_string().as_str()), "{caso}: a anterior vale");
        }
    }

    #[tokio::test]
    async fn qualquer_ano_de_4_digitos_vale_e_contas_ignora_caixa_no_windows() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        assert!(tentar_raiz(&pool, com_ano(&tmp.path().join("zero"), "0000", "Contas")).await.ok);
        assert!(tentar_raiz(&pool, com_ano(&tmp.path().join("hoje"), "2026", "Contas")).await.ok);
        let minusculo = tentar_raiz(&pool, com_ano(&tmp.path().join("minusculo"), "2026", "contas")).await.ok;
        assert_eq!(minusculo, cfg!(windows), "o Windows não diferencia caixa no nome da pasta");
    }

    #[tokio::test]
    async fn raiz_que_sumiu_fica_gravada_e_marcada_como_ausente() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let raiz = com_ano(&tmp.path().join("Faturas"), "2026", "Contas");
        assert!(tentar_raiz(&pool, raiz.clone()).await.ok);

        std::fs::remove_dir_all(&raiz).unwrap();
        let estado = obter_app_root(&pool, PathBuf::from("C:/dados")).await.unwrap();

        assert!(estado.raiz_ausente);
        assert!(estado.discovered);
        assert_eq!(ler_config(&pool, "raiz_documentos").await.unwrap(), Some(raiz.display().to_string()));
    }

    #[test]
    fn candidatos_anotacoes_ignora_caixa_e_deixa_bak_e_subpasta_de_fora() {
        let raiz = tempfile::tempdir().unwrap();
        for nome in ["Vencimento Contas 2026.TXT", "vencimento contas.txt", "Vencimento Contas 2026.txt.bak"] {
            std::fs::write(raiz.path().join(nome), b"x").unwrap();
        }
        let sub = raiz.path().join("2025");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("Vencimento Contas 2025.txt"), b"x").unwrap();

        let mut nomes: Vec<String> = candidatos_anotacoes(raiz.path())
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        nomes.sort();

        assert_eq!(nomes, vec!["Vencimento Contas 2026.TXT", "vencimento contas.txt"]);
    }
}
