//! Importação da planilha de Movimentação da B3: a planilha vira o livro de
//! movimentações, e o livro vira a posição da Carteira.
//! Spec:

pub mod leitor;
pub mod livro;
pub mod normalizar;
pub mod status;

use std::io::Cursor;
use std::path::{Path, PathBuf};

use calamine::{open_workbook_auto_from_rs, Data, DataType, Reader};

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::db::Db;
use crate::portfolio::lotes::Evento;
use crate::portfolio::projecao;
use livro::{Gravacao, Origem};

#[derive(Serialize, Debug, Default, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoImportacao {
    pub arquivo_nome: String,
    pub novas: i64,
    pub ja_existiam: i64,
    pub desconhecidas: i64,
    pub ativos_atualizados: i64,
    pub pendencias: i64,
    pub ja_importado: bool,
    pub aviso: Option<String>,
}

pub(crate) const PASTA_B3: [&str; 2] = ["Extratos", "B3"];
pub(crate) const AVISO_SEM_RAIZ: &str = "Configure a pasta raiz para guardar os arquivos da B3";
pub(crate) const EVENTO_IMPORTADO: &str = "b3:importado";
const ESPERA_VARREDURA: std::time::Duration = std::time::Duration::from_secs(15);

pub(crate) fn pasta_b3(raiz: &Path) -> PathBuf {
    PASTA_B3.iter().fold(raiz.to_path_buf(), |p, parte| p.join(parte))
}

/// `.xlsx` que não seja o temporário `~$` que o Excel cria ao abrir o arquivo.
pub(crate) fn eh_planilha(caminho: &Path) -> bool {
    let nome = caminho.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
    caminho.extension().is_some_and(|e| e.eq_ignore_ascii_case("xlsx")) && !nome.starts_with("~$")
}

/// O Windows ignora caixa no caminho, então a comparação é em minúsculas.
pub(crate) fn planilhas_da_b3(raiz: &Path, caminhos: &[PathBuf]) -> Vec<PathBuf> {
    let pasta = pasta_b3(raiz).to_string_lossy().to_lowercase();
    caminhos
        .iter()
        .filter(|c| eh_planilha(c))
        .filter(|c| c.parent().is_some_and(|p| p.to_string_lossy().to_lowercase() == pasta))
        .cloned()
        .collect()
}

/// Um arquivo quebrado (ou aberto no Excel) vira log e não impede os outros.
pub(crate) async fn importar_varios(
    pool: &SqlitePool,
    caminhos: &[PathBuf],
    registrar_se_conhecido: bool,
) -> Vec<ResumoImportacao> {
    let mut resumos = Vec::new();
    for caminho in caminhos {
        match importar_arquivo(pool, caminho, registrar_se_conhecido).await {
            Ok(r) => resumos.push(r),
            Err(e) => tracing::warn!("B3: {} não importado: {e}", caminho.display()),
        }
    }
    resumos
}

/// Uma passada na pasta depois do boot: arquivo que caiu com o app fechado
/// também entra; arquivo conhecido é pulado sem registrar. Também refaz a
/// projeção, caso a última tenha parado no meio.
pub fn iniciar(app: &AppHandle, pool: SqlitePool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ESPERA_VARREDURA).await;
        if let Err(e) = projecao::projetar(&pool).await {
            tracing::warn!("B3: projeção do boot falhou: {e}");
        }
        let Ok(Some(raiz)) = crate::caminhos::ler_config(&pool, "raiz_documentos").await else { return };
        let pasta = pasta_b3(Path::new(&raiz));
        let lidos = crate::concorrencia::bloqueante_com_vaga(move || {
            std::fs::read_dir(&pasta)
                .map(|d| d.filter_map(Result::ok).map(|e| e.path()).filter(|p| eh_planilha(p)).collect::<Vec<_>>())
        })
        .await;
        let Ok(Ok(caminhos)) = lidos else { return };
        let novos: Vec<ResumoImportacao> =
            importar_varios(&pool, &caminhos, false).await.into_iter().filter(|r| !r.ja_importado).collect();
        if !novos.is_empty() {
            if let Err(e) = tauri::Emitter::emit(&app, EVENTO_IMPORTADO, &novos) {
                tracing::warn!("falha ao emitir {EVENTO_IMPORTADO}: {e}");
            }
        }
    });
}

pub(crate) fn destino_sem_sobrescrever(pasta: &Path, nome: &str) -> PathBuf {
    let caminho = pasta.join(nome);
    if !caminho.exists() {
        return caminho;
    }
    let (base, ext) = nome.rsplit_once('.').unwrap_or((nome, "xlsx"));
    (2..).map(|n| pasta.join(format!("{base} ({n}).{ext}"))).find(|p| !p.exists()).expect("sempre existe um nome livre")
}

fn texto_celula(celula: &Data) -> String {
    match celula {
        Data::DateTime(_) | Data::DateTimeIso(_) => {
            celula.as_date().map(|d| d.format("%d/%m/%Y").to_string()).unwrap_or_default()
        }
        outra => outra.to_string().trim().to_string(),
    }
}

fn numero_celula(celula: &Data) -> Option<f64> {
    match celula {
        Data::Float(f) => Some(*f),
        Data::Int(i) => Some(*i as f64),
        Data::String(s) if s.contains(',') => s.trim().replace('.', "").replace(',', ".").parse().ok(),
        Data::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Lê a planilha B3 a partir dos bytes já lidos em memória (evita abrir o `.xlsx` duas vezes).
fn ler_xlsx_bytes(bytes: &[u8]) -> Result<Vec<normalizar::LinhaBruta>, String> {
    let mut planilha = open_workbook_auto_from_rs(Cursor::new(bytes))
        .map_err(|e| format!("Não foi possível abrir a planilha: {e}"))?;
    let faixa = planilha
        .worksheet_range_at(0)
        .ok_or_else(|| normalizar::ERRO_NAO_E_B3.to_string())?
        .map_err(|e| format!("Não foi possível ler a planilha: {e}"))?;

    let mut linhas = faixa.rows();
    let cabecalho: Vec<String> =
        linhas.next().ok_or_else(|| normalizar::ERRO_NAO_E_B3.to_string())?.iter().map(texto_celula).collect();
    normalizar::validar_cabecalho(&cabecalho)?;

    linhas
        .enumerate()
        .filter(|(_, celulas)| celulas.iter().any(|c| !matches!(c, Data::Empty)))
        .map(|(i, c)| {
            let numero_linha = i + 2;
            let celula = |indice: usize| c.get(indice).unwrap_or(&Data::Empty);
            Ok(normalizar::LinhaBruta {
                entrada_saida: texto_celula(celula(0)),
                data: texto_celula(celula(1)),
                movimentacao: texto_celula(celula(2)),
                produto: texto_celula(celula(3)),
                instituicao: texto_celula(celula(4)),
                quantidade: numero_celula(celula(5))
                    .ok_or_else(|| format!("linha {numero_linha}: quantidade inválida"))?,
                preco_unitario: texto_celula(celula(6)),
                valor: numero_celula(celula(7)).ok_or_else(|| format!("linha {numero_linha}: valor inválido"))?,
            })
        })
        .collect()
}

/// Porta única das três entradas (vigia, varredura do boot e botão). Arquivo já
/// conhecido só é registrado quando `registrar_se_conhecido`: o botão e o vigia
/// apagam o aviso do dia 5; a varredura do boot não.
pub(crate) async fn importar_arquivo(
    pool: &SqlitePool,
    caminho: &Path,
    registrar_se_conhecido: bool,
) -> Result<ResumoImportacao, String> {
    let arquivo_nome = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let alvo = caminho.to_path_buf();
    let (bytes, sha) = crate::concorrencia::bloqueante_com_vaga(move || {
        let bytes = std::fs::read(&alvo)?;
        let sha = normalizar::sha256_hex(&bytes);
        Ok::<_, std::io::Error>((bytes, sha))
    })
    .await?
    .map_err(|e| format!("Não foi possível ler {arquivo_nome}. Feche o arquivo no Excel e tente de novo. ({e})"))?;

    if let Some(linhas) = livro::arquivo_conhecido(pool, &sha).await? {
        let gravacao = Gravacao { novas: 0, ja_existiam: linhas };
        if registrar_se_conhecido {
            livro::registrar_importacao(pool, &arquivo_nome, &sha, &gravacao).await?;
        }
        return Ok(ResumoImportacao { arquivo_nome, ja_existiam: linhas, ja_importado: true, ..Default::default() });
    }

    let linhas = crate::concorrencia::bloqueante_com_vaga(move || ler_xlsx_bytes(&bytes)).await??;
    let movs = normalizar::normalizar(&linhas)?;
    let desconhecidas = movs.iter().filter(|m| m.evento == Evento::Desconhecido).count() as i64;
    let gravacao = livro::gravar(pool, &movs, Origem::Arquivo { nome: &arquivo_nome, sha256: &sha }).await?;
    livro::registrar_importacao(pool, &arquivo_nome, &sha, &gravacao).await?;

    projecao::vincular_automatico(pool).await?;
    let projecao = projecao::projetar(pool).await?;
    Ok(ResumoImportacao {
        arquivo_nome,
        novas: gravacao.novas,
        ja_existiam: gravacao.ja_existiam,
        desconhecidas,
        ativos_atualizados: projecao.ativos_atualizados,
        pendencias: projecao.pendencias,
        ja_importado: false,
        aviso: None,
    })
}

/// Botão "Importar da B3": escolhe o arquivo, copia para `Extratos\B3` (sem
/// sobrescrever) e importa a cópia. Sem raiz configurada, importa direto e avisa.
#[tauri::command]
pub async fn portfolio_importar_b3_escolher(
    app: AppHandle,
    db: State<'_, Db>,
) -> Result<Option<ResumoImportacao>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Importar Movimentação da B3").add_filter("Planilha da B3", &["xlsx"]).pick_file(
        move |f| {
            let _ = tx.send(f);
        },
    );
    let Some(escolhido) = rx.await.map_err(|e| format!("diálogo cancelado ou fechado: {e}"))? else {
        return Ok(None);
    };
    let origem = escolhido.into_path().map_err(|e| format!("caminho inválido: {e}"))?;

    let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?.map(PathBuf::from);
    let Some(raiz) = raiz.filter(|r| r.is_dir()) else {
        let mut resumo = importar_arquivo(&db.0, &origem, true).await?;
        resumo.aviso = Some(AVISO_SEM_RAIZ.to_string());
        return Ok(Some(resumo));
    };
    let pasta = pasta_b3(&raiz);
    let nome =
        origem.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "movimentacao.xlsx".into());
    let ja_na_pasta = origem.parent().is_some_and(|p| p.eq(&pasta));
    let destino = if ja_na_pasta { origem.clone() } else { destino_sem_sobrescrever(&pasta, &nome) };
    if !ja_na_pasta {
        let (de, para, dir) = (origem.clone(), destino.clone(), pasta.clone());
        crate::concorrencia::bloqueante_com_vaga(move || {
            std::fs::create_dir_all(&dir).and_then(|()| std::fs::copy(&de, &para))
        })
        .await?
        .map_err(|e| format!("Não foi possível copiar o arquivo para Extratos\\B3: {e}"))?;
    }
    importar_arquivo(&db.0, &destino, true).await.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portfolio::teste::pool_migrado;

    fn fixture() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_ficticia.xlsx")
    }
    fn fixture_vazia() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_vazia.xlsx")
    }
    fn fixture_so_cabecalho() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_so_cabecalho.xlsx")
    }
    fn pasta_temp(nome: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("b3-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }
    async fn importacoes(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_importacoes_b3").fetch_one(pool).await.unwrap()
    }

    #[tokio::test]
    async fn importar_a_fixture_conta_novas_e_desconhecidas() {
        let pool = pool_migrado().await;
        let r = importar_arquivo(&pool, &fixture(), true).await.unwrap();
        assert_eq!(r.novas, 6);
        assert_eq!(r.ja_existiam, 0);
        assert_eq!(r.desconhecidas, 1, "a bonificação");
        assert!(!r.ja_importado);
        assert_eq!(r.arquivo_nome, "b3_movimentacao_ficticia.xlsx");
    }

    #[tokio::test]
    async fn importar_conhecido_pelo_botao_registra_e_apaga_o_aviso() {
        let pool = pool_migrado().await;
        importar_arquivo(&pool, &fixture(), true).await.unwrap();
        let r = importar_arquivo(&pool, &fixture(), true).await.unwrap();
        assert!(r.ja_importado);
        assert_eq!((r.novas, r.ja_existiam), (0, 6));
        assert_eq!(importacoes(&pool).await, 2, "a segunda importação também conta para o aviso");
    }

    #[tokio::test]
    async fn varredura_do_boot_nao_registra_arquivo_conhecido() {
        let pool = pool_migrado().await;
        importar_arquivo(&pool, &fixture(), true).await.unwrap();
        importar_arquivo(&pool, &fixture(), false).await.unwrap();
        assert_eq!(importacoes(&pool).await, 1);
    }

    #[tokio::test]
    async fn arquivo_ilegivel_nao_grava_nada() {
        let pool = pool_migrado().await;
        let dir = pasta_temp("ilegivel");
        let falso = dir.join("mov.xlsx");
        std::fs::write(&falso, b"PK quebrado").unwrap();
        assert!(importar_arquivo(&pool, &falso, true).await.is_err());
        assert_eq!(importacoes(&pool).await, 0);
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_movimentacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0);
    }

    #[tokio::test]
    async fn importar_planilha_so_com_cabecalho_registra_zero_movimentacoes() {
        // Planilha com cabeçalho mas sem linhas de movimentação é importada com sucesso gerando zero movimentos.
        let pool = pool_migrado().await;
        let dir = pasta_temp("so_cabecalho");
        let arquivo = dir.join("b3_movimentacao_so_cabecalho.xlsx");
        std::fs::copy(fixture_so_cabecalho(), &arquivo).unwrap();

        let r = importar_arquivo(&pool, &arquivo, true).await.unwrap();
        assert_eq!(r.novas, 0);
        assert_eq!(r.ja_existiam, 0);
        assert_eq!(r.desconhecidas, 0);
        assert_eq!(r.ativos_atualizados, 0);
        assert_eq!(r.pendencias, 0);
        assert!(!r.ja_importado);

        assert_eq!(importacoes(&pool).await, 1, "registra o arquivo no histórico de importações");
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_movimentacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0, "nenhuma movimentação foi gravada");
    }

    #[tokio::test]
    async fn importar_planilha_vazia_recusa_com_erro_e_nao_grava_nada() {
        // Planilha vazia é recusada com erro de arquivo não-B3 e não grava importação nem movimentações.
        let pool = pool_migrado().await;
        let dir = pasta_temp("vazia");
        let arquivo = dir.join("b3_movimentacao_vazia.xlsx");
        std::fs::copy(fixture_vazia(), &arquivo).unwrap();

        let erro = importar_arquivo(&pool, &arquivo, true).await.unwrap_err();
        assert_eq!(erro, normalizar::ERRO_NAO_E_B3);
        assert_eq!(importacoes(&pool).await, 0, "não registra importação para planilha recusada");
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_movimentacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0, "nenhuma movimentação é gravada");
    }

    #[test]
    fn destino_sem_sobrescrever_ganha_sufixo() {
        let dir = pasta_temp("destino");
        assert_eq!(destino_sem_sobrescrever(&dir, "mov.xlsx"), dir.join("mov.xlsx"));
        std::fs::write(dir.join("mov.xlsx"), b"x").unwrap();
        assert_eq!(destino_sem_sobrescrever(&dir, "mov.xlsx"), dir.join("mov (2).xlsx"));
    }

    #[test]
    fn pasta_b3_fica_dentro_da_raiz() {
        assert_eq!(pasta_b3(Path::new(r"C:\Casa")), PathBuf::from(r"C:\Casa\Extratos\B3"));
    }

    #[test]
    fn planilhas_da_b3_so_xlsx_direto_na_pasta_e_sem_temporario_do_excel() {
        let raiz = Path::new(r"C:\Casa");
        let caminhos = vec![
            PathBuf::from(r"C:\Casa\Extratos\B3\mov.xlsx"),
            PathBuf::from(r"c:\casa\extratos\b3\MOV2.XLSX"),
            PathBuf::from(r"C:\Casa\Extratos\B3\~$mov.xlsx"),
            PathBuf::from(r"C:\Casa\Extratos\B3\sub\mov.xlsx"),
            PathBuf::from(r"C:\Casa\Extratos\Inter\mov.xlsx"),
            PathBuf::from(r"C:\Casa\Extratos\B3\mov.pdf"),
        ];
        assert_eq!(
            planilhas_da_b3(raiz, &caminhos),
            vec![PathBuf::from(r"C:\Casa\Extratos\B3\mov.xlsx"), PathBuf::from(r"c:\casa\extratos\b3\MOV2.XLSX")]
        );
    }

    #[tokio::test]
    async fn importar_varios_segue_quando_um_falha() {
        let pool = pool_migrado().await;
        let dir = pasta_temp("varios");
        let falso = dir.join("quebrado.xlsx");
        std::fs::write(&falso, b"x").unwrap();
        let resumos = importar_varios(&pool, &[falso, fixture()], true).await;
        assert_eq!(resumos.len(), 1, "o quebrado só vira log");
        assert_eq!(resumos[0].novas, 6);
    }

    #[test]
    fn ler_xlsx_bytes_bate_com_leitor_de_disco() {
        let caminho = fixture();
        let bytes = std::fs::read(&caminho).unwrap();
        let por_bytes = ler_xlsx_bytes(&bytes).unwrap();
        let por_disco = leitor::ler_xlsx(&caminho).unwrap();
        assert_eq!(por_bytes.len(), por_disco.len());
        for (a, b) in por_bytes.iter().zip(por_disco.iter()) {
            assert_eq!(a.data, b.data);
            assert_eq!(a.produto, b.produto);
            assert_eq!(a.movimentacao, b.movimentacao);
            assert_eq!(a.quantidade, b.quantidade);
            assert_eq!(a.valor, b.valor);
        }
    }
}
