//! Camada 2 (Pastas fora da nuvem): acha se o banco, os backups, a cópia extra ou a pasta de documentos estão
//! dentro de OneDrive, Google Drive, Dropbox ou Syncthing. Só lê: nunca move, renomeia nem apaga (P6 §4.4).
//! O log guarda só o código do resultado; o caminho vive em memória (`ProtecaoState`) e vai só para a tela (R6).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager};

use super::config::{self, Interruptor};
use super::contrato::ProtecaoStatusDto;
use super::erro::{Codigo, ProtecaoErro};
use super::status::{montar_status, ProtecaoState};
use crate::caminhos::ler_config;

/// Teto de leitura de `info.json` e `config.xml`: arquivo maior é ignorado (, item 5).
pub(crate) const TETO_LEITURA: u64 = 1024 * 1024;
/// «Vencida» = último `verificar` do log com mais de 24 h.
const VALIDADE_VARREDURA_H: i64 = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Nuvem {
    OneDrive,
    GoogleDrive,
    Dropbox,
    Syncthing,
}

impl Nuvem {
    /// Código do log (`detalhes`) e do DTO; o front traduz pelo sufixo (`lib/protecao.ts`, `NUVENS`).
    pub(crate) fn codigo(self) -> &'static str {
        match self {
            Nuvem::OneDrive => "pasta_sincronizada_onedrive",
            Nuvem::GoogleDrive => "pasta_sincronizada_gdrive",
            Nuvem::Dropbox => "pasta_sincronizada_dropbox",
            Nuvem::Syncthing => "pasta_sincronizada_syncthing",
        }
    }
}

pub(crate) const RESULTADO_OK: &str = "pastas_ok";

/// Variáveis de ambiente (dublê nos testes).
pub(crate) trait Ambiente: Send + Sync {
    fn var(&self, nome: &str) -> Option<String>;
}

/// Só leitura de disco: não há método de escrita, então a varredura não tem como mexer em arquivo.
pub(crate) trait Sistema: Send + Sync {
    /// Até `teto + 1` bytes do arquivo, ou `None` se não abre.
    fn ler(&self, caminho: &Path, teto: u64) -> Option<Vec<u8>>;
    fn existe_pasta(&self, caminho: &Path) -> bool;
    fn canonicalizar(&self, caminho: &Path) -> Option<PathBuf>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PastaDeNuvem {
    pub nuvem: Nuvem,
    pub raiz: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Achado {
    pub nuvem: Nuvem,
    /// Rota do app que caiu dentro da nuvem, como o app a conhece.
    pub caminho: String,
}

/// As rotas que a camada confere (P6 §4.4). Rota não configurada fica de fora. O destino da exportação CSV não
/// entra: o app pergunta a pasta a cada exportação e não guarda nenhuma.
pub(crate) fn rotas(dados: &Path, copia_extra: Option<String>, documentos: Option<String>) -> Vec<String> {
    let mut todas = vec![
        dados.join("planejador.db").to_string_lossy().into_owned(),
        crate::backup::destino_padrao_em(dados).to_string_lossy().into_owned(),
    ];
    todas.extend([copia_extra, documentos].into_iter().flatten().filter(|r| !r.trim().is_empty()));
    todas
}

/// Caminho em componentes comparáveis: `\\?\` fora, `/` vira `\`, `.` e `..` resolvidos, caixa ignorada.
/// Relativo ou vazio não compara com nada (variável `OneDrive=""` não pode virar «tudo está dentro»).
fn componentes(caminho: &str) -> Option<Vec<String>> {
    let texto = caminho.trim().replace('/', "\\");
    let (unc, resto) = if let Some(r) = texto.strip_prefix(r"\\?\UNC\") {
        (true, r.to_string())
    } else if let Some(r) = texto.strip_prefix(r"\\?\") {
        (false, r.to_string())
    } else if let Some(r) = texto.strip_prefix(r"\\") {
        (true, r.to_string())
    } else {
        (false, texto)
    };
    let mut partes: Vec<String> = if unc { vec![r"\\".to_string()] } else { Vec::new() };
    for parte in resto.split('\\') {
        match parte {
            "" | "." => {}
            ".." => {
                // Nunca sobe acima do disco ou do servidor: `C:\..` continua em `C:`.
                if partes.len() > if unc { 2 } else { 1 } {
                    partes.pop();
                }
            }
            _ => partes.push(parte.to_lowercase()),
        }
    }
    let absoluto =
        if unc { partes.len() >= 3 } else { partes.first().is_some_and(|d| d.len() == 2 && d.ends_with(':')) };
    absoluto.then_some(partes)
}

fn resolvido(sistema: &dyn Sistema, caminho: &str) -> Option<Vec<String>> {
    match sistema.canonicalizar(Path::new(caminho.trim())) {
        Some(canonico) => componentes(&canonico.to_string_lossy()),
        None => componentes(caminho),
    }
}

/// Arquivo pequeno e em UTF-8, sem BOM; maior que o teto é ignorado inteiro.
fn ler_texto(sistema: &dyn Sistema, caminho: &Path) -> Option<String> {
    let bytes = sistema.ler(caminho, TETO_LEITURA)?;
    if bytes.len() as u64 > TETO_LEITURA {
        return None;
    }
    let texto = String::from_utf8(bytes).ok()?;
    Some(texto.strip_prefix('\u{feff}').unwrap_or(&texto).to_string())
}

/// `info.json` do Dropbox: um objeto por conta (`personal`, `business`) com `path` em texto.
fn raizes_dropbox(texto: &str) -> Vec<String> {
    let Ok(serde_json::Value::Object(contas)) = serde_json::from_str::<serde_json::Value>(texto) else {
        return Vec::new();
    };
    contas.values().filter_map(|conta| conta.get("path")?.as_str().map(str::to_string)).collect()
}

fn desescapar_xml(valor: &str) -> Option<String> {
    let mut saida = String::with_capacity(valor.len());
    let mut resto = valor;
    while let Some(i) = resto.find('&') {
        saida.push_str(&resto[..i]);
        let fim = resto[i..].find(';')? + i;
        saida.push(match &resto[i + 1..fim] {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            // Entidade declarada no próprio arquivo (`<!ENTITY`) nunca é expandida.
            _ => return None,
        });
        resto = &resto[fim + 1..];
    }
    saida.push_str(resto);
    Some(saida)
}

/// `config.xml` do Syncthing: o `path` de cada `<folder>`. Leitura estrita, sem parser de XML: arquivo sem o
/// fechamento `</configuration>` (truncado) ou com `<!DOCTYPE`/`<!ENTITY` é ignorado inteiro.
fn raizes_syncthing(texto: &str) -> Vec<String> {
    if !texto.contains("</configuration>") || texto.contains("<!DOCTYPE") || texto.contains("<!ENTITY") {
        return Vec::new();
    }
    let mut raizes = Vec::new();
    for trecho in texto.split("<folder").skip(1) {
        let Some(tag) = trecho.split('>').next() else { continue };
        let Some(inicio) = tag.find(" path=\"") else { continue };
        let valor = &tag[inicio + 7..];
        let Some(fim) = valor.find('"') else { continue };
        if let Some(raiz) = desescapar_xml(&valor[..fim]) {
            raizes.push(raiz);
        }
    }
    raizes
}

/// O cliente do Google Drive monta o Drive numa unidade (`G:\\My Drive`) ou numa pasta espelho no perfil; nenhum
/// dos dois fica em `%LOCALAPPDATA%\\Google\\DriveFS` (só o cache). Nomes de pasta que conheço, em minúsculas
/// porque `componentes` baixa a caixa; não conferi na documentação atual do Google.
const PASTAS_DO_GOOGLE_DRIVE: [&str; 3] = ["my drive", "meu drive", "google drive"];

pub(crate) fn pastas_de_nuvem(ambiente: &dyn Ambiente, sistema: &dyn Sistema) -> Vec<PastaDeNuvem> {
    let mut achadas = Vec::new();
    let mut juntar = |nuvem, raizes: Vec<String>| {
        achadas.extend(raizes.into_iter().filter(|r| !r.trim().is_empty()).map(|raiz| PastaDeNuvem { nuvem, raiz }));
    };
    let onedrive = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].iter().filter_map(|v| ambiente.var(v));
    juntar(Nuvem::OneDrive, onedrive.collect());

    let local = ambiente.var("LOCALAPPDATA").filter(|v| !v.trim().is_empty());
    let roaming = ambiente.var("APPDATA").filter(|v| !v.trim().is_empty());
    if let Some(local) = &local {
        let drive = Path::new(local).join("Google").join("DriveFS");
        if sistema.existe_pasta(&drive) {
            juntar(Nuvem::GoogleDrive, vec![drive.to_string_lossy().into_owned()]);
        }
    }
    for base in [&roaming, &local].into_iter().flatten() {
        if let Some(texto) = ler_texto(sistema, &Path::new(base).join("Dropbox").join("info.json")) {
            juntar(Nuvem::Dropbox, raizes_dropbox(&texto));
        }
    }
    if let Some(local) = &local {
        if let Some(texto) = ler_texto(sistema, &Path::new(local).join("Syncthing").join("config.xml")) {
            juntar(Nuvem::Syncthing, raizes_syncthing(&texto));
        }
    }
    achadas
}

pub(crate) fn varrer(ambiente: &dyn Ambiente, sistema: &dyn Sistema, rotas: &[String]) -> Vec<Achado> {
    let nuvens: Vec<(Nuvem, Vec<String>)> = pastas_de_nuvem(ambiente, sistema)
        .into_iter()
        .filter_map(|p| Some((p.nuvem, resolvido(sistema, &p.raiz)?)))
        .collect();
    rotas
        .iter()
        .filter_map(|rota| {
            let partes = resolvido(sistema, rota)?;
            let nuvem = match nuvens.iter().find(|(_, raiz)| partes.starts_with(raiz)) {
                Some((nuvem, _)) => *nuvem,
                None if partes.iter().any(|p| PASTAS_DO_GOOGLE_DRIVE.contains(&p.as_str())) => Nuvem::GoogleDrive,
                None => return None,
            };
            Some(Achado { nuvem, caminho: rota.clone() })
        })
        .collect()
}

pub(crate) fn varredura_vencida(ultima: Option<&str>, agora: DateTime<Utc>) -> bool {
    match ultima.and_then(|iso| DateTime::parse_from_rfc3339(iso).ok()) {
        Some(quando) => agora - quando.with_timezone(&Utc) > chrono::Duration::hours(VALIDADE_VARREDURA_H),
        None => true,
    }
}

const SQL_REGISTRAR: &str =
    "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) VALUES ('pastasSeguras', 'verificar', ?, ?)";

/// Varre numa vaga de trabalho pesado, grava só o código no log e guarda os caminhos em memória.
pub(crate) async fn verificar(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    ambiente: Arc<dyn Ambiente>,
    sistema: Arc<dyn Sistema>,
    rotas: Vec<String>,
    agora: DateTime<Utc>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let achados = crate::concorrencia::bloqueante_com_vaga(move || varrer(ambiente.as_ref(), sistema.as_ref(), &rotas))
        .await
        .map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    let codigo = achados.first().map_or(RESULTADO_OK, |a| a.nuvem.codigo());
    let quando = agora.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    sqlx::query(SQL_REGISTRAR).bind(codigo).bind(quando).execute(pool).await?;
    if let Ok(mut afetadas) = estado.pastas_afetadas.lock() {
        *afetadas = achados.into_iter().map(|a| a.caminho).collect();
    }
    montar_status(pool, estado, agora).await
}

/// Varredura de fundo: ao abrir o app (`primeira`) e, depois, só quando a última passou de 24 h.
pub(crate) fn deve_varrer(primeira: bool, ligada: bool, ultima: Option<&str>, agora: DateTime<Utc>) -> bool {
    ligada && (primeira || varredura_vencida(ultima, agora))
}

/// Variáveis de ambiente do processo.
pub(crate) struct AmbienteReal;

impl Ambiente for AmbienteReal {
    fn var(&self, nome: &str) -> Option<String> {
        std::env::var(nome).ok()
    }
}

/// Disco de verdade, só leitura e com teto.
pub(crate) struct SistemaReal;

impl Sistema for SistemaReal {
    fn ler(&self, caminho: &Path, teto: u64) -> Option<Vec<u8>> {
        use std::io::Read;
        let mut bytes = Vec::new();
        std::fs::File::open(caminho).ok()?.take(teto + 1).read_to_end(&mut bytes).ok()?;
        Some(bytes)
    }
    fn existe_pasta(&self, caminho: &Path) -> bool {
        caminho.is_dir()
    }
    fn canonicalizar(&self, caminho: &Path) -> Option<PathBuf> {
        std::fs::canonicalize(caminho).ok()
    }
}

/// Rotas do app de verdade: pasta de dados (banco e backups) e as duas pastas que o usuário escolhe.
pub(crate) async fn rotas_do_app(app: &AppHandle, pool: &SqlitePool) -> Result<Vec<String>, ProtecaoErro> {
    let interno = |_| ProtecaoErro::from(Codigo::ErroInterno);
    let dados = app.path().app_data_dir().map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    let copia_extra = ler_config(pool, "destino_versoes").await.map_err(interno)?;
    let documentos = ler_config(pool, "raiz_documentos").await.map_err(interno)?;
    Ok(rotas(&dados, copia_extra, documentos))
}

/// Ouvido pelo front (`useProtecaoAtualizada`) para reler o status depois da varredura de fundo.
pub(crate) const EVENTO_PROTECAO_ATUALIZADA: &str = "protecao:atualizada";
const PRIMEIRA_VARREDURA: std::time::Duration = std::time::Duration::from_secs(5);
const CONFERIR_A_CADA: std::time::Duration = std::time::Duration::from_secs(60 * 60);

async fn rodada_de_fundo(app: &AppHandle, pool: &SqlitePool, primeira: bool) -> Result<(), ProtecaoErro> {
    let ligada = config::ler_interruptores(pool).await?.ligado(Interruptor::PastasSeguras);
    let ultima: Option<String> =
        sqlx::query_scalar("SELECT pastas_verificadas_em FROM vw_protecao_atual").fetch_one(pool).await?;
    let agora = Utc::now();
    if !deve_varrer(primeira, ligada, ultima.as_deref(), agora) {
        return Ok(());
    }
    let rotas = rotas_do_app(app, pool).await?;
    let estado = app.state::<ProtecaoState>();
    verificar(pool, &estado, Arc::new(AmbienteReal), Arc::new(SistemaReal), rotas, agora).await?;
    if let Err(erro) = app.emit(EVENTO_PROTECAO_ATUALIZADA, ()) {
        tracing::warn!("aviso de proteção atualizada não emitido: {erro}");
    }
    Ok(())
}

/// Primeira varredura 5 s depois do boot, em tarefa própria; depois confere de hora em hora se venceu (o app vive
/// dias na bandeja e dorme com o PC, então não é um `interval` de 24 h). O log nunca leva caminho.
pub fn iniciar(app: &AppHandle, pool: SqlitePool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PRIMEIRA_VARREDURA).await;
        let mut primeira = true;
        loop {
            if let Err(erro) = rodada_de_fundo(&app, &pool, primeira).await {
                tracing::warn!(codigo = erro.codigo, "varredura de pastas sincronizadas falhou");
            }
            primeira = false;
            tokio::time::sleep(CONFERIR_A_CADA).await;
        }
    });
}

#[cfg(test)]
#[path = "tests_pastas.rs"]
mod tests;
