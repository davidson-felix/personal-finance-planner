//! Registro de receita extra a partir de comprovante recebido ( item 7).

use sqlx::SqlitePool;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

use crate::caixa_entrada::{validar_na_caixa_canonica, CaixaState};
use crate::proventos::erro::{CodigoErroProventos, ErroProventos};
use crate::renda::tipos::{LinhaReceitaExtraDto, TipoReceitaExtra};

pub fn destino_livre(pasta: &Path, arquivo_origem: &Path) -> PathBuf {
    let stem = arquivo_origem.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = arquivo_origem.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();

    let nome_inicial = if ext.is_empty() { stem.clone() } else { format!("{stem}.{ext}") };
    let primeiro = pasta.join(&nome_inicial);
    if !primeiro.exists() {
        return primeiro;
    }
    let mut n = 2;
    loop {
        let nome = if ext.is_empty() { format!("{stem} ({n})") } else { format!("{stem} ({n}).{ext}") };
        let candidato = pasta.join(nome);
        if !candidato.exists() {
            return candidato;
        }
        n += 1;
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn registrar_receita_com<F>(
    pool: &SqlitePool,
    raiz: &Path,
    caminho: &str,
    data_recebimento: &str,
    valor_centavos: i64,
    descricao: &str,
    tipo: TipoReceitaExtra,
    mover: F,
) -> Result<LinhaReceitaExtraDto, ErroProventos>
where
    F: FnOnce(&Path, &Path) -> Result<(), String> + Send + 'static,
{
    let (raiz_buf, origem_buf) = (raiz.to_path_buf(), PathBuf::from(caminho));
    let na_caixa =
        crate::concorrencia::bloqueante_com_vaga(move || validar_na_caixa_canonica(&raiz_buf, &origem_buf).is_ok())
            .await
            .map_err(|e| ErroProventos {
                codigo: CodigoErroProventos::Interno,
                mensagem: format!("Falha ao verificar arquivo na caixa de entrada: {e}"),
            })?;
    if !na_caixa {
        return Err(ErroProventos {
            codigo: CodigoErroProventos::ForaDoEscopoPermitido,
            mensagem: "O arquivo não está mais na caixa de entrada. Atualize a lista.".to_string(),
        });
    }

    let extra = crate::renda::registrar_extra_no_banco(pool, data_recebimento, valor_centavos, descricao, tipo).await?;

    let d = chrono::NaiveDate::parse_from_str(data_recebimento, "%Y-%m-%d")
        .map_err(|_| ErroProventos::novo(CodigoErroProventos::ReceitaExtraInvalida))?;
    let ano = d.format("%Y").to_string();
    let mes = d.format("%m").to_string();
    let pasta_destino = raiz.join("Receitas extras").join(ano).join(mes);

    let origem_mover = PathBuf::from(caminho);
    let resultado_disco = crate::concorrencia::bloqueante_com_vaga(move || {
        if let Err(e) = std::fs::create_dir_all(&pasta_destino) {
            return Err(format!("Não foi possível criar a pasta de destino: {e}"));
        }
        let destino = destino_livre(&pasta_destino, &origem_mover);
        if let Err(e) = mover(&origem_mover, &destino) {
            return Err(format!("Não foi possível mover o arquivo: {e}"));
        }
        Ok(())
    })
    .await;

    match resultado_disco {
        Ok(Ok(())) => {}
        Ok(Err(mensagem)) => {
            let _ = crate::renda::desfazer_extra_no_banco(pool, extra.id).await;
            return Err(ErroProventos { codigo: CodigoErroProventos::Banco, mensagem });
        }
        Err(e) => {
            let _ = crate::renda::desfazer_extra_no_banco(pool, extra.id).await;
            return Err(ErroProventos {
                codigo: CodigoErroProventos::Interno,
                mensagem: format!("Falha ao mover arquivo: {e}"),
            });
        }
    }

    // O próximo arquivo com esse nome na caixa é outro comprovante: lê do zero.
    // A receita já está registrada e o arquivo já mudou de pasta: falha aqui não pode virar erro para o usuário.
    let origem = Path::new(caminho);
    if let Err(e) = sqlx::query("DELETE FROM valores_extraidos WHERE chave_relativa = ?")
        .bind(crate::scanner::chave_cache(raiz, origem))
        .execute(pool)
        .await
    {
        tracing::warn!("caixa: não foi possível limpar o cache do arquivo movido: {e}");
    }

    Ok(extra)
}

pub async fn registrar_receita_logic(
    pool: &SqlitePool,
    raiz: &Path,
    caminho: &str,
    data_recebimento: &str,
    valor_centavos: i64,
    descricao: &str,
    tipo: TipoReceitaExtra,
) -> Result<LinhaReceitaExtraDto, ErroProventos> {
    registrar_receita_com(pool, raiz, caminho, data_recebimento, valor_centavos, descricao, tipo, |de, para| {
        crate::caixa_entrada::movimento::recortar(de, para)
    })
    .await
}

pub(crate) async fn raiz_ou_erro_receita(pool: &SqlitePool) -> Result<PathBuf, ErroProventos> {
    match crate::caixa_entrada::raiz_ou_erro(pool).await {
        Ok(Some(raiz)) => Ok(raiz),
        Ok(None) => Err(ErroProventos::novo(CodigoErroProventos::Interno)),
        Err(e) => {
            tracing::warn!("caixa: erro ao ler pasta de documentos para receita: {e}");
            Err(ErroProventos::novo(CodigoErroProventos::Banco))
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn caixa_registrar_receita(
    app: AppHandle,
    db: State<'_, crate::db::Db>,
    estado: State<'_, CaixaState>,
    caminho: String,
    data_recebimento: String,
    valor_centavos: i64,
    descricao: String,
    tipo: TipoReceitaExtra,
) -> Result<LinhaReceitaExtraDto, ErroProventos> {
    let _vez = estado.fila.lock().await;
    let raiz = raiz_ou_erro_receita(&db.0).await?;
    let path = PathBuf::from(&caminho);
    let r = registrar_receita_logic(&db.0, &raiz, &caminho, &data_recebimento, valor_centavos, &descricao, tipo).await;
    if r.is_ok() {
        estado.falhas.esquecer(&path);
        crate::caixa_entrada::avisar(&app);
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::caixa_entrada::PASTA_CAIXA;
    use sqlx::SqlitePool;

    async fn pool() -> SqlitePool {
        let p = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&p).await.unwrap();
        p
    }

    fn criar_caixa(raiz: &Path) -> PathBuf {
        let caixa = raiz.join(PASTA_CAIXA);
        std::fs::create_dir_all(&caixa).unwrap();
        caixa
    }

    #[tokio::test]
    async fn feliz_linha_criada_arquivo_movido_some_da_caixa() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("pix.pdf");
        std::fs::write(&arquivo, b"dados ficticios").unwrap();

        let res = registrar_receita_logic(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano de Tal",
            TipoReceitaExtra::Outro,
        )
        .await
        .unwrap();

        assert_eq!(res.valor_centavos, 12345);
        assert_eq!(res.data_recebimento, "2026-10-15");
        assert_eq!(res.descricao, "Recebido de Fulano de Tal");
        assert_eq!(res.tipo, TipoReceitaExtra::Outro);

        assert!(!arquivo.exists(), "arquivo saiu da Caixa de entrada");
        let destino = tmp.path().join("Receitas extras").join("2026").join("10").join("pix.pdf");
        assert!(destino.exists(), "arquivo movido para Receitas extras/AAAA/MM/");
        assert_eq!(std::fs::read(&destino).unwrap(), b"dados ficticios");

        let ativas = crate::renda::listar_extras_no_banco(&p, "2026").await.unwrap();
        assert_eq!(ativas.len(), 1);
        assert_eq!(ativas[0].id, res.id);
    }

    #[tokio::test]
    async fn arquivo_fora_da_caixa_retorna_erro() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let fora = tmp.path().join("fora.pdf");
        std::fs::write(&fora, b"fora").unwrap();

        let err = registrar_receita_logic(
            &p,
            tmp.path(),
            fora.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano",
            TipoReceitaExtra::Freelance,
        )
        .await
        .unwrap_err();

        assert_eq!(err.codigo, CodigoErroProventos::ForaDoEscopoPermitido);
        assert_eq!(err.mensagem, "O arquivo não está mais na caixa de entrada. Atualize a lista.");

        let ativas = crate::renda::listar_extras_no_banco(&p, "2026").await.unwrap();
        assert!(ativas.is_empty());
    }

    #[tokio::test]
    async fn valor_zero_retorna_erro_receita_invalida() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("zero.pdf");
        std::fs::write(&arquivo, b"zero").unwrap();

        let err = registrar_receita_logic(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            0,
            "Recebido de Fulano",
            TipoReceitaExtra::Venda,
        )
        .await
        .unwrap_err();

        assert_eq!(err.codigo, CodigoErroProventos::ReceitaExtraInvalida);
        assert!(arquivo.exists(), "arquivo permanece na caixa");

        let ativas = crate::renda::listar_extras_no_banco(&p, "2026").await.unwrap();
        assert!(ativas.is_empty());
    }

    #[tokio::test]
    async fn data_invalida_retorna_erro_receita_invalida() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("data.pdf");
        std::fs::write(&arquivo, b"data").unwrap();

        let err = registrar_receita_logic(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-02-31",
            12345,
            "Recebido de Fulano",
            TipoReceitaExtra::Outro,
        )
        .await
        .unwrap_err();

        assert_eq!(err.codigo, CodigoErroProventos::ReceitaExtraInvalida);
        assert!(arquivo.exists(), "arquivo permanece na caixa");

        let ativas = crate::renda::listar_extras_no_banco(&p, "2026").await.unwrap();
        assert!(ativas.is_empty());
    }

    #[tokio::test]
    async fn colisao_de_nome_acrescenta_sufixo_dois() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("pix.pdf");
        std::fs::write(&arquivo, b"novo").unwrap();

        let pasta_destino = tmp.path().join("Receitas extras").join("2026").join("10");
        std::fs::create_dir_all(&pasta_destino).unwrap();
        std::fs::write(pasta_destino.join("pix.pdf"), b"ja existia").unwrap();

        let res = registrar_receita_logic(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano",
            TipoReceitaExtra::Outro,
        )
        .await
        .unwrap();

        assert_eq!(res.valor_centavos, 12345);
        assert!(!arquivo.exists());
        assert_eq!(std::fs::read(pasta_destino.join("pix.pdf")).unwrap(), b"ja existia");
        assert_eq!(std::fs::read(pasta_destino.join("pix (2).pdf")).unwrap(), b"novo");
    }

    #[tokio::test]
    async fn falha_ao_mover_desfaz_extra_no_banco() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("erro.pdf");
        std::fs::write(&arquivo, b"erro").unwrap();

        let err = registrar_receita_com(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano",
            TipoReceitaExtra::Outro,
            |_de, _para| Err("simulando falha de disco".to_string()),
        )
        .await
        .unwrap_err();

        assert_eq!(err.codigo, CodigoErroProventos::Banco);
        assert!(arquivo.exists(), "arquivo permanece na caixa");

        let ativas = crate::renda::listar_extras_no_banco(&p, "2026").await.unwrap();
        assert!(ativas.is_empty(), "a linha ativa deve ter sido desfeita");

        let total_desfeitas: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM receitas_extras WHERE desfeito_em IS NOT NULL")
                .fetch_one(&p)
                .await
                .unwrap();
        assert_eq!(total_desfeitas, 1, "a linha foi marcada como desfeita no banco");
    }

    #[tokio::test]
    async fn registrar_receita_apaga_linha_de_valores_extraidos() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("pix.pdf");
        std::fs::write(&arquivo, b"dados ficticios").unwrap();

        let chave = crate::scanner::chave_cache(tmp.path(), &arquivo);
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, destinatario, sentido) VALUES (?, 12345, 'alta', 15, 12, 'pix.pdf', 'Fulano de Tal', 'recebido')"
        )
        .bind(&chave)
        .execute(&p)
        .await
        .unwrap();

        let contagem_antes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos WHERE chave_relativa = ?")
            .bind(&chave)
            .fetch_one(&p)
            .await
            .unwrap();
        assert_eq!(contagem_antes, 1);

        let res = registrar_receita_logic(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano de Tal",
            TipoReceitaExtra::Outro,
        )
        .await
        .unwrap();
        assert_eq!(res.valor_centavos, 12345);

        let contagem_depois: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos WHERE chave_relativa = ?")
                .bind(&chave)
                .fetch_one(&p)
                .await
                .unwrap();
        assert_eq!(contagem_depois, 0, "linha de cache deve ter sido apagada após o registro");
    }

    #[tokio::test]
    async fn falha_ao_mover_mantem_linha_de_valores_extraidos() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("pix.pdf");
        std::fs::write(&arquivo, b"dados ficticios").unwrap();

        let chave = crate::scanner::chave_cache(tmp.path(), &arquivo);
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo, destinatario, sentido) VALUES (?, 12345, 'alta', 15, 12, 'pix.pdf', 'Fulano de Tal', 'recebido')"
        )
        .bind(&chave)
        .execute(&p)
        .await
        .unwrap();

        let err = registrar_receita_com(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano de Tal",
            TipoReceitaExtra::Outro,
            |_de, _para| Err("simulando falha de disco".to_string()),
        )
        .await
        .unwrap_err();
        assert_eq!(err.codigo, CodigoErroProventos::Banco);

        let contagem_depois: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos WHERE chave_relativa = ?")
                .bind(&chave)
                .fetch_one(&p)
                .await
                .unwrap();
        assert_eq!(contagem_depois, 1, "linha de cache deve ser mantida se o mover falhou");
    }

    #[tokio::test]
    async fn b2_vg_4_raiz_ou_erro_receita_retorna_codigo_banco_quando_pool_fecha() {
        let p = pool().await;
        p.close().await;

        let err = raiz_ou_erro_receita(&p).await.unwrap_err();
        assert_eq!(err.codigo, CodigoErroProventos::Banco);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn registrar_receita_executa_disco_na_vaga_sem_prender_a_runtime() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let caixa = criar_caixa(tmp.path());
        let arquivo = caixa.join("pix.pdf");
        std::fs::write(&arquivo, b"dados ficticios").unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(200).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(registrar_receita_logic(
            &p,
            tmp.path(),
            arquivo.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano",
            TipoReceitaExtra::Outro,
        ))
        .await;
        let terminou = std::time::Instant::now();

        res.expect("registro deve suceder");
        assert!(terminou >= presas.liberam_em, "terminou antes da vaga liberar: I/O de disco não passou pela vaga");
        assert!(batidas >= 3, "runtime presa durante I/O de disco: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn registrar_receita_recusa_diretorio_na_caixa() {
        let tmp = tempfile::tempdir().unwrap();
        let p = pool().await;
        let dir = criar_caixa(tmp.path()).join("sub.pdf");
        std::fs::create_dir_all(&dir).unwrap();

        let err = registrar_receita_logic(
            &p,
            tmp.path(),
            dir.to_str().unwrap(),
            "2026-10-15",
            12345,
            "Recebido de Fulano",
            TipoReceitaExtra::Outro,
        )
        .await
        .unwrap_err();

        assert_eq!(err.codigo, CodigoErroProventos::ForaDoEscopoPermitido);
        assert!(dir.is_dir());
    }
}
