//! Cache de miniaturas `.webp` de PDF/imagem, geradas sob demanda pelo
//! mesmo sidecar Python (`extrator_valores.py --miniatura`) usado pela
//! extração de valores — nunca chama o sidecar de novo se o `.webp` já
//! existe em `app_data_dir/thumbnails/`.
//!
//! Nome do arquivo em cache é o hash de CONTEÚDO (blake3, não-criptográfico
//! é suficiente aqui), nunca do caminho: duas cópias idênticas do mesmo
//! comprovante em meses diferentes reaproveitam a mesma miniatura, e o
//! cache sobrevive a mover/renomear o arquivo original.
//!
//! Falha ao gerar (PDF corrompido, timeout, Pillow/pypdfium2 ausente) nunca
//! vira `Err` bruto pro comando Tauri — só "sem miniatura disponível". Um
//! hover que falha não pode quebrar a tela.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager, State};

use crate::db::Db;
use crate::extracao::{worker::Pedido, ExtracaoState, TIMEOUT_EXTRACAO};

/// Miniaturas paradas há mais de 30 dias são lixo provável (arquivo original
/// já não existe mais / mês antigo nunca mais revisitado) — poda best-effort
/// no boot, nunca bloqueia nada se falhar.
const IDADE_MAXIMA: Duration = Duration::from_secs(30 * 24 * 60 * 60);

type ChaveHashMiniatura = (PathBuf, u128, u64);

const MAX_CACHE_HASH: usize = 2048;

static CACHE_HASH: LazyLock<Mutex<HashMap<ChaveHashMiniatura, String>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn chave_cache_hash(caminho: &Path, meta: &std::fs::Metadata) -> Option<ChaveHashMiniatura> {
    let mtime_ms = meta.modified().ok()?.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis();
    Some((caminho.to_path_buf(), mtime_ms, meta.len()))
}

fn hash_conteudo_em(caminho: &Path, cache: &Mutex<HashMap<ChaveHashMiniatura, String>>) -> Result<String, String> {
    let chave = std::fs::metadata(caminho).ok().and_then(|meta| chave_cache_hash(caminho, &meta));
    if let Some(ref c) = chave {
        let guarda = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(hash) = guarda.get(c) {
            return Ok(hash.clone());
        }
    }

    let mut f = std::fs::File::open(caminho).map_err(|e| format!("não foi possível abrir o arquivo: {e}"))?;
    let mut h = blake3::Hasher::new();
    h.update_reader(&mut f).map_err(|e| format!("não foi possível ler o arquivo: {e}"))?;
    let hash = h.finalize().to_hex().to_string();

    if let Some(c) = chave {
        let mut guarda = cache.lock().unwrap_or_else(|e| e.into_inner());
        if guarda.len() >= MAX_CACHE_HASH {
            guarda.clear();
        }
        guarda.insert(c, hash.clone());
    }
    Ok(hash)
}

/// Hash de conteúdo (não do caminho) — nunca lança; falha de leitura vira
/// `Err` legível, tratada pelo chamador como "sem miniatura disponível".
/// Reaproveita o hash em memória quando `(caminho, mtime_ms, tamanho_bytes)`
/// não mudou, evitando reler o arquivo inteiro a cada hover.
pub(crate) fn hash_conteudo(caminho: &Path) -> Result<String, String> {
    hash_conteudo_em(caminho, &CACHE_HASH)
}

fn caminho_cache(dados: &Path, hash: &str) -> PathBuf {
    crate::caminhos::dir_thumbnails(dados).join(format!("{hash}.webp"))
}

/// Decide se o cache já resolve (`.webp` existe) ou se precisa chamar o
/// sidecar — pura e testável sem `AppHandle`/processo real, isolada da
/// geração de verdade em [`gerar_ou_reaproveitar`].
fn decidir_cache(dados: &Path, hash: &str) -> (PathBuf, bool) {
    let destino = caminho_cache(dados, hash);
    let precisa_gerar = !destino.exists();
    (destino, precisa_gerar)
}

#[derive(Debug, Deserialize)]
struct SaidaMiniatura {
    ok: bool,
    #[serde(default)]
    erro: Option<String>,
}

/// Pede a miniatura a um worker do pool (`Pedido::Miniatura`) — processo já
/// aquecido, com pypdfium2 importado; o pool mata o worker no timeout/saída.
async fn chamar_sidecar(estado: &ExtracaoState, caminho_original: &Path, destino: &Path) -> Result<(), String> {
    let pedido = Pedido::Miniatura {
        arquivo: caminho_original.to_string_lossy().into_owned(),
        saida: destino.to_string_lossy().into_owned(),
    };
    let resultado = estado.pool.pedir(&pedido, TIMEOUT_EXTRACAO).await?;
    let resposta: SaidaMiniatura =
        serde_json::from_value(resultado).map_err(|e| format!("resposta inesperada do sidecar de miniatura: {e}"))?;
    if !resposta.ok {
        return Err(resposta.erro.unwrap_or_else(|| "falha desconhecida ao gerar miniatura".into()));
    }
    Ok(())
}

/// Hash do conteúdo + decisão de cache dentro de uma vaga (folha bloqueante).
/// A vaga é solta antes de qualquer outro semáforo.
pub(crate) async fn hash_e_decidir(dados: &Path, original: &Path) -> Result<(PathBuf, bool), String> {
    let (orig, d) = (original.to_path_buf(), dados.to_path_buf());
    crate::concorrencia::bloqueante_com_vaga(move || hash_conteudo(&orig).map(|h| decidir_cache(&d, &h)))
        .await
        .map_err(|e| e.to_string())?
}

/// Gera a miniatura só se ainda não existir em cache. Reaproveita o mesmo
/// semáforo de concorrência do lote de extração (`ExtracaoState`) — evita N
/// processos de miniatura competindo com N processos de extração pelo
/// mesmo recurso real.
pub(crate) async fn gerar_ou_reaproveitar(
    app: &AppHandle,
    estado: &ExtracaoState,
    caminho_original: &Path,
) -> Result<PathBuf, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let (destino, precisa_gerar) = hash_e_decidir(&dados, caminho_original).await?;
    if !precisa_gerar {
        return Ok(destino);
    }

    let semaforo = estado.semaforo_lote();
    let _permissao = semaforo.acquire_owned().await.map_err(|e| e.to_string())?;
    // Outra chamada pode ter gerado o mesmo hash enquanto esta esperava a
    // permissão do semáforo — reconfere antes de chamar o sidecar de novo.
    if tokio::fs::try_exists(&destino).await.unwrap_or(false) {
        return Ok(destino);
    }

    let tmp = destino.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let resultado = chamar_sidecar(estado, caminho_original, &tmp).await;
    publicar(&tmp, &destino, resultado).await
}

/// Publica o arquivo temporário da miniatura de forma atômica no destino final,
/// ou garante a exclusão do arquivo temporário caso a geração tenha falhado.
pub(crate) async fn publicar(tmp: &Path, destino: &Path, resultado: Result<(), String>) -> Result<PathBuf, String> {
    match resultado {
        Ok(()) => {
            tokio::fs::rename(tmp, destino).await.map_err(|e| format!("não foi possível publicar a miniatura: {e}"))?;
            Ok(destino.to_path_buf())
        }
        Err(e) => {
            if let Err(e2) = tokio::fs::remove_file(tmp).await {
                if e2.kind() != std::io::ErrorKind::NotFound {
                    tracing::debug!("tmp de miniatura já ausente: {e2}");
                }
            }
            Err(e)
        }
    }
}

async fn documento_da_raiz(pool: &SqlitePool, alvo: &Path) -> Result<(), String> {
    let raiz = crate::caminhos::ler_config(pool, "raiz_documentos").await?.ok_or("pasta de documentos não definida")?;
    let exts = crate::scanner::dicionario::extensoes_aceitas(pool).await?;
    let r = PathBuf::from(raiz);
    let a = alvo.to_path_buf();
    crate::concorrencia::bloqueante_com_vaga(move || crate::arquivos::validar_documento(&r, &a, &exts)).await?
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MiniaturaResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caminho: Option<String>,
}

/// Devolve o caminho do `.webp` em cache — frontend lê os bytes via
/// `convertFileSrc`, sem um segundo comando de leitura. Nunca propaga erro
/// bruto: falha vira `{ok: false}`, e a UI trata como "sem miniatura",
/// nunca uma exceção que derrubaria o popover de hover.
///
/// Só documento da raiz (`arquivos::validar_documento`): sem essa barreira,
/// um `invoke` forjado leria qualquer arquivo do disco e o devolveria como
/// imagem legível pelo webview via `asset:`.
#[tauri::command]
pub async fn miniatura_obter(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ExtracaoState>,
    caminho: String,
) -> Result<MiniaturaResultado, String> {
    let alvo = Path::new(&caminho);
    if let Err(e) = documento_da_raiz(&db.0, alvo).await {
        tracing::warn!("miniatura recusada para {caminho}: {e}");
        return Ok(MiniaturaResultado { ok: false, caminho: None });
    }
    match gerar_ou_reaproveitar(&app, &estado, alvo).await {
        Ok(destino) => Ok(MiniaturaResultado { ok: true, caminho: Some(destino.to_string_lossy().into_owned()) }),
        Err(e) => {
            tracing::warn!("sem miniatura disponível para {caminho}: {e}");
            Ok(MiniaturaResultado { ok: false, caminho: None })
        }
    }
}

/// Remove miniaturas com `mtime` mais velho que [`IDADE_MAXIMA`] — pura o
/// bastante pra testar com uma pasta forjada, separada da resolução de
/// `app_data_dir` de verdade.
fn remover_antigas_de(pasta: &Path, agora: SystemTime) -> Result<usize, String> {
    let entradas = std::fs::read_dir(pasta).map_err(|e| e.to_string())?;
    let mut removidas = 0usize;
    for entrada in entradas.flatten() {
        let Ok(meta) = entrada.metadata() else { continue };
        let Ok(modificado) = meta.modified() else { continue };
        let idade = agora.duration_since(modificado).unwrap_or_default();
        if idade > IDADE_MAXIMA && std::fs::remove_file(entrada.path()).is_ok() {
            removidas += 1;
        }
    }
    Ok(removidas)
}

/// Chamada uma vez no `.setup()` do app — best-effort, nunca deve atrapalhar
/// o boot (mesma disciplina de `bandeja::criar`/`janela::aplicar_tema`).
pub async fn limpar_antigas(app: &AppHandle) -> Result<usize, String> {
    let dados = app.path().app_data_dir().map_err(|e| e.to_string())?;
    limpar_antigas_em(dados).await
}

/// Varre a pasta inteira do cache (`read_dir` + `metadata` + `remove_file`):
/// trabalho de disco, então na vaga — nunca numa worker do tokio.
async fn limpar_antigas_em(dados: PathBuf) -> Result<usize, String> {
    crate::concorrencia::bloqueante_com_vaga(move || {
        let pasta = crate::caminhos::dir_thumbnails(&dados);
        remover_antigas_de(&pasta, SystemTime::now())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool_com_raiz(raiz: &Path) -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        crate::scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        crate::caminhos::gravar_config(&pool, "raiz_documentos", &raiz.display().to_string()).await.unwrap();
        pool
    }

    #[tokio::test(flavor = "current_thread")]
    async fn limpeza_do_cache_roda_na_vaga_sem_prender_a_runtime() {
        let dados = tempfile::tempdir().unwrap();
        let pasta = crate::caminhos::dir_thumbnails(dados.path());
        std::fs::write(pasta.join("recente.webp"), b"x").unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (r, batidas) = crate::concorrencia::batidas_durante(limpar_antigas_em(dados.path().to_path_buf())).await;
        let terminou = std::time::Instant::now();

        assert_eq!(r.expect("limpeza não deve falhar"), 0, "miniatura recente não sai do cache");
        assert!(pasta.join("recente.webp").exists());
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante a limpeza: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn documento_da_raiz_aceita_pdf_da_pasta_de_contas() {
        let raiz = tempfile::tempdir().unwrap();
        let pdf = raiz.path().join("2026").join("Contas").join("JAN").join("luz.pdf");
        std::fs::create_dir_all(pdf.parent().unwrap()).unwrap();
        std::fs::write(&pdf, b"%PDF").unwrap();
        let pool = pool_com_raiz(raiz.path()).await;

        assert!(documento_da_raiz(&pool, &pdf).await.is_ok());
    }

    #[tokio::test]
    async fn documento_da_raiz_recusa_arquivo_fora_da_raiz_e_extensao_nao_documento() {
        let raiz = tempfile::tempdir().unwrap();
        let fora = tempfile::tempdir().unwrap();
        let segredo = fora.path().join("segredo.png");
        std::fs::write(&segredo, b"x").unwrap();
        let banco = raiz.path().join("dados.db");
        std::fs::write(&banco, b"x").unwrap();
        let pool = pool_com_raiz(raiz.path()).await;

        assert_eq!(documento_da_raiz(&pool, &segredo).await.unwrap_err(), "fora do escopo permitido");
        assert_eq!(documento_da_raiz(&pool, &banco).await.unwrap_err(), "tipo de arquivo não permitido");
    }

    #[test]
    fn hash_conteudo_e_deterministico_e_ignora_o_caminho() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.pdf");
        let b = dir.path().join("subpasta");
        std::fs::create_dir_all(&b).unwrap();
        let b = b.join("b.pdf");
        std::fs::write(&a, b"mesmo conteudo").unwrap();
        std::fs::write(&b, b"mesmo conteudo").unwrap();

        assert_eq!(hash_conteudo(&a).unwrap(), hash_conteudo(&b).unwrap());
    }

    #[test]
    fn hash_conteudo_muda_com_o_conteudo() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.pdf");
        let b = dir.path().join("b.pdf");
        std::fs::write(&a, b"conteudo 1").unwrap();
        std::fs::write(&b, b"conteudo 2").unwrap();

        assert_ne!(hash_conteudo(&a).unwrap(), hash_conteudo(&b).unwrap());
    }

    #[test]
    fn decidir_cache_pede_geracao_quando_webp_nao_existe() {
        let dir = tempfile::tempdir().unwrap();
        let (destino, precisa_gerar) = decidir_cache(dir.path(), "hashqualquer");
        assert!(precisa_gerar);
        assert_eq!(destino, crate::caminhos::dir_thumbnails(dir.path()).join("hashqualquer.webp"));
    }

    #[test]
    fn decidir_cache_reaproveita_quando_webp_ja_existe() {
        let dir = tempfile::tempdir().unwrap();
        let destino_esperado = crate::caminhos::dir_thumbnails(dir.path()).join("hashqualquer.webp");
        std::fs::write(&destino_esperado, b"webp falso").unwrap();

        let (destino, precisa_gerar) = decidir_cache(dir.path(), "hashqualquer");
        assert!(!precisa_gerar);
        assert_eq!(destino, destino_esperado);
    }

    #[test]
    fn remover_antigas_de_remove_so_mtime_alem_do_limite() {
        let dir = tempfile::tempdir().unwrap();
        let antigo = dir.path().join("antigo.webp");
        let recente = dir.path().join("recente.webp");
        std::fs::write(&antigo, b"x").unwrap();
        std::fs::write(&recente, b"x").unwrap();

        let agora = SystemTime::now();
        let mtime_antigo = agora - Duration::from_secs(31 * 24 * 60 * 60);
        std::fs::OpenOptions::new().write(true).open(&antigo).unwrap().set_modified(mtime_antigo).unwrap();

        let removidas = remover_antigas_de(dir.path(), agora).unwrap();

        assert_eq!(removidas, 1);
        assert!(!antigo.exists());
        assert!(recente.exists());
    }

    #[test]
    fn remover_antigas_de_pasta_vazia_e_no_op() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(remover_antigas_de(dir.path(), SystemTime::now()).unwrap(), 0);
    }

    #[test]
    fn hash_conteudo_stream_igual_ao_blake3_hash() {
        let dir = tempfile::tempdir().unwrap();
        let arq = dir.path().join("grande.bin");
        let tamanho = 3 * 1024 * 1024 + 7;
        let mut bytes = vec![0u8; tamanho];
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = (i % 251) as u8;
        }
        std::fs::write(&arq, &bytes).unwrap();

        let hash_stream = hash_conteudo(&arq).unwrap();
        let hash_esperado = blake3::hash(&bytes).to_hex().to_string();

        assert_eq!(hash_stream, hash_esperado);
    }

    #[tokio::test]
    async fn publicar_miniatura_nao_deixa_parcial() {
        let dir = tempfile::tempdir().unwrap();
        let destino = dir.path().join("thumb.webp");
        let tmp = dir.path().join("thumb.tmp");

        // Caso 1: Sucesso publica no destino e consome o tmp
        std::fs::write(&tmp, b"webp completo").unwrap();
        let res = publicar(&tmp, &destino, Ok(())).await.unwrap();
        assert_eq!(res, destino);
        assert!(destino.exists());
        assert!(!tmp.exists());
        assert_eq!(std::fs::read(&destino).unwrap(), b"webp completo");

        // Caso 2: Falha apaga o tmp e nunca cria o destino parcial
        let destino2 = dir.path().join("thumb_falha.webp");
        let tmp2 = dir.path().join("thumb_falha.tmp");
        std::fs::write(&tmp2, b"webp incompleto").unwrap();
        let err = publicar(&tmp2, &destino2, Err("sidecar crash".into())).await.unwrap_err();
        assert_eq!(err, "sidecar crash");
        assert!(!tmp2.exists(), "tmp deve ser removido após erro");
        assert!(!destino2.exists(), "destino não pode ser criado em caso de erro");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn hash_e_decidir_respeita_vagas_e_mantem_runtime_livre() {
        let dir = tempfile::tempdir().unwrap();
        let dados = dir.path().join("dados");
        let arq = dir.path().join("arquivo_3mib.bin");
        let bytes = vec![0x42u8; 3 * 1024 * 1024];
        std::fs::write(&arq, &bytes).unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(async { hash_e_decidir(&dados, &arq).await }).await;

        let terminou = std::time::Instant::now();
        let (destino, precisa_gerar) = res.expect("hash_e_decidir deve ter sucesso");
        assert!(precisa_gerar);
        assert!(destino.to_string_lossy().contains(".webp"));
        assert!(batidas >= 5, "runtime deve continuar batendo enquanto espera a vaga (teve {batidas} batidas)");
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");

        presas.devolver().await;
    }

    #[test]
    fn hash_conteudo_em_reaproveita_cache_por_caminho_mtime_e_tamanho() {
        let dir = tempfile::tempdir().unwrap();
        let arq = dir.path().join("doc.pdf");
        std::fs::write(&arq, b"conteudo inicial").unwrap();
        let cache = Mutex::new(HashMap::new());

        let h1 = hash_conteudo_em(&arq, &cache).unwrap();
        assert_eq!(cache.lock().unwrap().len(), 1);

        // Sobrescreve a entrada em memória para provar que a 2ª chamada não releu o disco.
        let sentinela = "hash-em-cache".to_string();
        for v in cache.lock().unwrap().values_mut() {
            *v = sentinela.clone();
        }
        let h2 = hash_conteudo_em(&arq, &cache).unwrap();
        assert_eq!(h2, sentinela);
        assert_ne!(h1, sentinela);

        // Tamanho diferente invalida a chave e recalcula do disco.
        std::fs::write(&arq, b"conteudo bem diferente e maior").unwrap();
        let h3 = hash_conteudo_em(&arq, &cache).unwrap();
        assert_ne!(h3, sentinela);
        assert_eq!(h3, blake3::hash(b"conteudo bem diferente e maior").to_hex().to_string());
        assert_eq!(cache.lock().unwrap().len(), 2);

        // mtime diferente com mesmo tamanho também invalida a chave.
        let meta = std::fs::metadata(&arq).unwrap();
        let novo_mtime = meta.modified().unwrap() + Duration::from_secs(5);
        std::fs::OpenOptions::new().write(true).open(&arq).unwrap().set_modified(novo_mtime).unwrap();
        for v in cache.lock().unwrap().values_mut() {
            *v = sentinela.clone();
        }
        let h4 = hash_conteudo_em(&arq, &cache).unwrap();
        assert_eq!(h4, h3);
        assert_eq!(cache.lock().unwrap().len(), 3);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn documento_da_raiz_respeita_vagas_e_mantem_runtime_livre() {
        let raiz = tempfile::tempdir().unwrap();
        let pdf = raiz.path().join("2026").join("Contas").join("JAN").join("luz.pdf");
        std::fs::create_dir_all(pdf.parent().unwrap()).unwrap();
        std::fs::write(&pdf, b"%PDF").unwrap();
        let pool = pool_com_raiz(raiz.path()).await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(documento_da_raiz(&pool, &pdf)).await;
        let terminou = std::time::Instant::now();

        assert!(res.is_ok());
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante validação de documento: {batidas} batidas");
        presas.devolver().await;
    }
}
