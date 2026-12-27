//! Senhas de abertura de PDF por emissor (ex.: faturas da Claro), dadas pelo
//! usuário em Configurações. Nunca adivinhamos nem forçamos senha.
//!
//! Onde cada coisa mora (regras de segredo:
//! - rótulo e padrão de nome de arquivo → `app_config` (`senhas_pdf`, JSON),
//!   não são segredo;
//! - a senha → Gerenciador de Credenciais do Windows (crate `keyring`), uma
//!   credencial por emissor. Nunca vai para o SQLite, para log (`Debug`
//!   mascarado), para argumento de processo nem de volta ao renderer;
//! - para o extrator ela só viaja no pedido NDJSON pelo stdin do daemon.

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize, Serializer};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, State};
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroize;

use super::ExtracaoState;
use crate::db::Db;
use crate::scanner;

const CHAVE_CONFIG: &str = "senhas_pdf";
/// Serviço das credenciais no Gerenciador de Credenciais do Windows.
const SERVICO_COFRE: &str = "planejador-contas.senhas-pdf";
const MAX_SENHA: usize = 128;
const MAX_TEXTO: usize = 64;

/// Motivos exatos que `extrator_valores.py` grava (`MOTIVO_PROTEGIDO`,
/// `MOTIVO_SENHA_INCORRETA`) — mudar lá exige mudar aqui.
pub(crate) const MOTIVO_PROTEGIDO: &str = "protegido por senha";
pub(crate) const MOTIVO_SENHA_INCORRETA: &str = "senha incorreta";

pub(crate) fn motivo_de_senha(motivo: &str) -> bool {
    motivo == MOTIVO_PROTEGIDO || motivo == MOTIVO_SENHA_INCORRETA
}

/// Senha de PDF em texto puro. `Debug` mascarado (nunca vaza num `{:?}` do
/// pedido ao worker) e zerada da memória ao sair de escopo. Serializa como
/// string só porque precisa ir no pedido NDJSON ao extrator.
#[derive(Clone, Deserialize)]
#[serde(transparent)]
pub struct SegredoPdf(String);

impl SegredoPdf {
    #[cfg(test)]
    pub(crate) fn de(texto: &str) -> Self {
        SegredoPdf(texto.to_owned())
    }

    fn texto(&self) -> &str {
        &self.0
    }

    fn validar(&self) -> Result<(), String> {
        if self.0.is_empty() {
            return Err("Informe a senha do PDF.".into());
        }
        if self.0.chars().count() > MAX_SENHA {
            return Err(format!("A senha pode ter no máximo {MAX_SENHA} caracteres."));
        }
        Ok(())
    }
}

impl fmt::Debug for SegredoPdf {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SegredoPdf(***)")
    }
}

impl Drop for SegredoPdf {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl Serialize for SegredoPdf {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

/// Um par `{padrao, senha}` do pedido `extrair`/`varrer` ao daemon.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct SenhaPdf {
    pub(crate) padrao: String,
    pub(crate) senha: SegredoPdf,
}

/// O que fica em `app_config` e o que a tela recebe: nunca a senha.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmissorSenha {
    pub id: String,
    pub rotulo: String,
    pub padrao: String,
}

/// Onde a senha mora de fato. Trait para os testes usarem memória em vez do
/// cofre real do Windows.
pub(crate) trait CofreSenhas: Send + Sync {
    fn gravar(&self, id: &str, senha: &SegredoPdf) -> Result<(), String>;
    fn ler(&self, id: &str) -> Result<Option<SegredoPdf>, String>;
    fn apagar(&self, id: &str) -> Result<(), String>;
}

/// Gerenciador de Credenciais do Windows via `keyring`.
pub(crate) struct CofreSistema;

impl CofreSistema {
    fn entrada(id: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICO_COFRE, id).map_err(|e| format!("cofre do sistema indisponível: {e}"))
    }
}

impl CofreSenhas for CofreSistema {
    fn gravar(&self, id: &str, senha: &SegredoPdf) -> Result<(), String> {
        Self::entrada(id)?.set_password(senha.texto()).map_err(|e| format!("não consegui gravar no cofre: {e}"))
    }

    fn ler(&self, id: &str) -> Result<Option<SegredoPdf>, String> {
        match Self::entrada(id)?.get_password() {
            Ok(texto) => Ok(Some(SegredoPdf(texto))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("não consegui ler do cofre: {e}")),
        }
    }

    fn apagar(&self, id: &str) -> Result<(), String> {
        match Self::entrada(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("não consegui apagar do cofre: {e}")),
        }
    }
}

/// `sem_acento` do Python (NFKD): "ª" vira "a", "Ｃ" vira "c" e "ﬁ" vira "fi". O NFD do scanner não
/// decompõe esses, e o Rust deixava de mandar a senha que o Python casaria.
fn sem_acento_compat(s: &str) -> String {
    s.nfkd().filter(|c| !unicode_normalization::char::is_combining_mark(*c)).collect::<String>().to_lowercase()
}

/// Padrão como o extrator compara: minúsculo, sem acento, sem espaço nas pontas.
pub(crate) fn normalizar_padrao(padrao: &str) -> String {
    sem_acento_compat(padrao.trim())
}

/// Mesma regra de `senha_para` no Python: o padrão aparece no nome do arquivo.
pub(crate) fn padrao_casa(padrao: &str, nome_arquivo: &str) -> bool {
    let padrao = normalizar_padrao(padrao);
    !padrao.is_empty() && sem_acento_compat(nome_arquivo).contains(&padrao)
}

fn texto_valido(texto: &str, campo: &str) -> Result<String, String> {
    let limpo = texto.trim();
    if limpo.is_empty() {
        return Err(format!("Informe o {campo}."));
    }
    if limpo.chars().count() > MAX_TEXTO {
        return Err(format!("O {campo} pode ter no máximo {MAX_TEXTO} caracteres."));
    }
    Ok(limpo.to_owned())
}

pub(crate) async fn listar(pool: &SqlitePool) -> Result<Vec<EmissorSenha>, String> {
    match crate::caminhos::ler_config(pool, CHAVE_CONFIG).await? {
        Some(json) => serde_json::from_str(&json).map_err(|e| format!("lista de senhas de PDF ilegível: {e}")),
        None => Ok(Vec::new()),
    }
}

async fn gravar_lista(pool: &SqlitePool, lista: &[EmissorSenha]) -> Result<(), String> {
    let json = serde_json::to_string(lista).map_err(|e| e.to_string())?;
    crate::caminhos::gravar_config(pool, CHAVE_CONFIG, &json).await
}

/// Uma alteração da lista por vez (ler → alterar → gravar). Sem isso, duas chamadas simultâneas leem a mesma
/// lista e a segunda apaga o emissor da primeira, deixando uma credencial órfã no cofre do Windows.
/// Ordem de travas: esta → vaga (a vaga nunca espera esta).
static LISTA: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Cria um emissor (`id` ausente) ou substitui a senha de um existente
/// (`id` presente: rótulo/padrão novos também valem). Senha vai ao cofre
/// antes da lista, para nunca listar emissor sem senha gravada; se a lista
/// falhar, a senha de um emissor novo é apagada do cofre e a de um existente
/// volta ao valor anterior.
pub(crate) async fn salvar(
    pool: &SqlitePool,
    cofre: Arc<dyn CofreSenhas>,
    id: Option<String>,
    rotulo: &str,
    padrao: &str,
    senha: SegredoPdf,
) -> Result<EmissorSenha, String> {
    let rotulo = texto_valido(rotulo, "emissor")?;
    let padrao = normalizar_padrao(&texto_valido(padrao, "padrão do nome do arquivo")?);
    senha.validar()?;

    let _vez = LISTA.lock().await;
    let mut lista = listar(pool).await?;
    let era_novo = id.is_none();
    let id = match id {
        Some(id) if lista.iter().any(|e| e.id == id) => id,
        Some(_) => return Err("Emissor não encontrado.".into()),
        None => uuid::Uuid::new_v4().to_string(),
    };
    if lista.iter().any(|e| e.id != id && e.padrao == padrao) {
        return Err(format!("Já existe uma senha para o padrão \"{padrao}\"."));
    }

    // Credential Manager (CredWrite/DPAPI) é syscall bloqueante: na vaga. A senha vai por movimento.
    let cofre_gravar = Arc::clone(&cofre);
    let id_cofre = id.clone();
    let anterior = crate::concorrencia::bloqueante_com_vaga(move || {
        // Senha antiga só serve para desfazer; se não der para lê-la, a troca segue sem rede de proteção.
        let anterior = if era_novo { None } else { cofre_gravar.ler(&id_cofre).unwrap_or(None) };
        cofre_gravar.gravar(&id_cofre, &senha).map(|()| anterior)
    })
    .await??;
    let emissor = EmissorSenha { id, rotulo, padrao };
    match lista.iter_mut().find(|e| e.id == emissor.id) {
        Some(existente) => *existente = emissor.clone(),
        None => lista.push(emissor.clone()),
    }
    if let Err(erro) = gravar_lista(pool, &lista).await {
        // Compensação: emissor novo não tem entrada na lista, então a senha ficaria órfã no cofre; emissor
        // existente voltaria a ter na lista uma senha que o cofre já não guarda.
        let id_desfazer = emissor.id.clone();
        let desfeito = crate::concorrencia::bloqueante_com_vaga(move || match anterior {
            Some(velha) => cofre.gravar(&id_desfazer, &velha),
            None if era_novo => cofre.apagar(&id_desfazer),
            None => Ok(()),
        })
        .await;
        if let Ok(Err(e)) | Err(e) = desfeito {
            tracing::warn!("cofre não voltou ao estado anterior após falha ao gravar a lista: {e}");
        }
        return Err(erro);
    }
    Ok(emissor)
}

pub(crate) async fn remover(pool: &SqlitePool, cofre: Arc<dyn CofreSenhas>, id: &str) -> Result<(), String> {
    let _vez = LISTA.lock().await;
    let mut lista = listar(pool).await?;
    lista.retain(|e| e.id != id);
    gravar_lista(pool, &lista).await?;
    let id_cofre = id.to_owned();
    let apagado = crate::concorrencia::bloqueante_com_vaga(move || cofre.apagar(&id_cofre)).await;
    if let Ok(Err(e)) | Err(e) = apagado {
        tracing::warn!("falha ao apagar credencial '{id}' do cofre após remover da lista: {e}");
    }
    Ok(())
}

/// Todos os pares `{padrao, senha}` para o pedido ao daemon. Credencial que
/// sumiu do cofre (apagada por fora) é pulada — o PDF volta a "protegido".
pub(crate) async fn para_extrator(pool: &SqlitePool, cofre: Arc<dyn CofreSenhas>) -> Result<Vec<SenhaPdf>, String> {
    let emissores = listar(pool).await?;
    crate::concorrencia::bloqueante_com_vaga(move || {
        let mut senhas = Vec::new();
        for emissor in emissores {
            match cofre.ler(&emissor.id) {
                Ok(Some(senha)) => senhas.push(SenhaPdf { padrao: emissor.padrao, senha }),
                Ok(None) => tracing::warn!(emissor = %emissor.rotulo, "senha de PDF ausente no cofre"),
                Err(e) => return Err(format!("falha ao ler credencial '{}' no cofre: {e}", emissor.rotulo)),
            }
        }
        Ok(senhas)
    })
    .await?
}

/// Só as senhas cujo padrão casa com este arquivo — o pedido de um arquivo
/// não carrega as senhas dos outros emissores.
pub(crate) fn filtrar_para_arquivo(senhas: &[SenhaPdf], arquivo: &Path) -> Vec<SenhaPdf> {
    let nome = arquivo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    senhas.iter().filter(|s| padrao_casa(&s.padrao, &nome)).cloned().collect()
}

/// PDFs da árvore de documentos (Contas, Renda Extra, Receitas, Contracheques,
/// Comprovantes Anuais e Caixa de entrada) cujo nome casa com `padrao`.
pub(crate) async fn arquivos_do_padrao(pool: &SqlitePool, raiz: &Path, padrao: &str) -> Result<Vec<PathBuf>, String> {
    let dic = scanner::dicionario::carregar(pool).await?;
    let raiz = raiz.to_path_buf();
    let padrao = padrao.to_owned();
    crate::concorrencia::bloqueante_com_vaga(move || {
        super::listar_caminhos_vivos(&raiz, &dic)
            .into_iter()
            .filter(|caminho| {
                let nome = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let pdf = caminho.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
                pdf && padrao_casa(&padrao, &nome)
            })
            .collect()
    })
    .await
}

// ------------------------------------------------------------ comandos

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalvarSenhaResultado {
    pub emissor: EmissorSenha,
    pub reprocessados: usize,
}

#[tauri::command]
pub async fn senhas_pdf_listar(db: State<'_, Db>) -> Result<Vec<EmissorSenha>, String> {
    listar(&db.0).await
}

/// Grava a senha e reprocessa só os PDFs daquele padrão (ignora o cache).
#[tauri::command]
pub async fn senhas_pdf_salvar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ExtracaoState>,
    id: Option<String>,
    rotulo: String,
    padrao: String,
    senha: SegredoPdf,
) -> Result<SalvarSenhaResultado, String> {
    let emissor = salvar(&db.0, Arc::clone(&estado.cofre), id, &rotulo, &padrao, senha).await?;

    let Some(raiz) = crate::caminhos::ler_config(&db.0, "raiz_documentos").await? else {
        return Ok(SalvarSenhaResultado { emissor, reprocessados: 0 });
    };
    let arquivos = arquivos_do_padrao(&db.0, Path::new(&raiz), &emissor.padrao).await?;
    let reprocessados = arquivos.len();
    if reprocessados > 0 {
        for r in super::executar_lote_com_progresso(&app, &db.0, &estado, arquivos).await {
            if let Err(e) = r {
                tracing::warn!("reprocesso após senha de PDF: {e}");
            }
        }
        if let Err(e) = app.emit("dados:atualizados", ()) {
            tracing::warn!("falha ao emitir dados:atualizados após salvar senha: {e}");
        }
    }
    Ok(SalvarSenhaResultado { emissor, reprocessados })
}

#[tauri::command]
pub async fn senhas_pdf_remover(db: State<'_, Db>, estado: State<'_, ExtracaoState>, id: String) -> Result<(), String> {
    remover(&db.0, Arc::clone(&estado.cofre), &id).await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    pub(crate) struct CofreMemoria {
        pub(crate) dados: Mutex<HashMap<String, String>>,
        pub(crate) leituras: std::sync::atomic::AtomicUsize,
    }

    impl CofreSenhas for CofreMemoria {
        fn gravar(&self, id: &str, senha: &SegredoPdf) -> Result<(), String> {
            self.dados.lock().unwrap().insert(id.into(), senha.texto().into());
            Ok(())
        }
        fn ler(&self, id: &str) -> Result<Option<SegredoPdf>, String> {
            self.leituras.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(self.dados.lock().unwrap().get(id).map(|s| SegredoPdf::de(s)))
        }
        fn apagar(&self, id: &str) -> Result<(), String> {
            self.dados.lock().unwrap().remove(id);
            Ok(())
        }
    }

    async fn pool_migrado() -> SqlitePool {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    #[test]
    fn debug_da_senha_e_mascarado_e_serializa_como_string() {
        let s = SenhaPdf { padrao: "claro".into(), senha: SegredoPdf::de("123456") };
        let debug = format!("{s:?}");
        assert!(!debug.contains("123456"), "{debug}");
        assert_eq!(serde_json::to_value(&s).unwrap(), serde_json::json!({"padrao": "claro", "senha": "123456"}));
    }

    #[test]
    fn contrato_dos_dtos_da_tela_nunca_leva_a_senha() {
        let emissor = EmissorSenha { id: "1".into(), rotulo: "Claro".into(), padrao: "claro".into() };
        crate::contrato_teste::assert_contrato(&emissor, &["id", "rotulo", "padrao"]);
        let r = SalvarSenhaResultado { emissor, reprocessados: 8 };
        crate::contrato_teste::assert_contrato(&r, &["emissor", "reprocessados"]);
    }

    #[test]
    fn padrao_casa_sem_acento_e_sem_caixa_como_o_python() {
        assert!(padrao_casa("Cláro", "Fatura CLARO AGO25.pdf"));
        assert!(padrao_casa("agua", "Fatura Água SET26.pdf"));
        assert!(!padrao_casa("light", "Fatura Claro AGO25.pdf"));
        assert!(!padrao_casa("   ", "qualquer.pdf"), "padrão vazio nunca casa");
    }

    #[derive(Debug, Deserialize)]
    struct CasoPadrao {
        padrao: String,
        nome: String,
        casa: bool,
    }

    /// Mesma tabela que `test_senha_pdf.py` (`PadroesGolden`) lê: Rust e Python têm de casar igual.
    #[test]
    fn padroes_golden() {
        let casos: Vec<CasoPadrao> =
            serde_json::from_str(include_str!("../../resources/python/golden/padroes_senha.json")).unwrap();
        assert!(!casos.is_empty());
        for caso in &casos {
            let senhas = [SenhaPdf { padrao: normalizar_padrao(&caso.padrao), senha: SegredoPdf::de("x") }];
            let casadas = filtrar_para_arquivo(&senhas, Path::new(&caso.nome)).len();
            assert!(casadas == usize::from(caso.casa), "B12: {caso:?}");
        }
    }

    /// Cofre que demora 50 ms para gravar: abre a janela em que a corrida acontece.
    #[derive(Default)]
    struct CofreLento(CofreMemoria);

    impl CofreSenhas for CofreLento {
        fn gravar(&self, id: &str, senha: &SegredoPdf) -> Result<(), String> {
            std::thread::sleep(std::time::Duration::from_millis(50));
            self.0.gravar(id, senha)
        }
        fn ler(&self, id: &str) -> Result<Option<SegredoPdf>, String> {
            self.0.ler(id)
        }
        fn apagar(&self, id: &str) -> Result<(), String> {
            self.0.apagar(id)
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn duas_senhas_salvas_juntas_ficam_as_duas_na_lista() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreLento::default());

        let (a, b) = tokio::join!(
            salvar(&pool, Arc::clone(&cofre), None, "Claro", "claro", SegredoPdf::de("a")),
            salvar(&pool, Arc::clone(&cofre), None, "Light", "light", SegredoPdf::de("b")),
        );
        a.unwrap();
        b.unwrap();

        let mut padroes: Vec<String> = listar(&pool).await.unwrap().into_iter().map(|e| e.padrao).collect();
        padroes.sort();
        assert_eq!(padroes, ["claro", "light"], "a segunda gravação não pode apagar o emissor da primeira");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn gravar_no_cofre_passa_pela_vaga() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        salvar(&pool, cofre, None, "Claro", "claro", SegredoPdf::de("a")).await.unwrap();
        assert!(
            std::time::Instant::now() >= presas.liberam_em,
            "o cofre do Windows só podia ser tocado com uma vaga em mãos"
        );
        presas.devolver().await;
    }

    #[tokio::test]
    async fn salvar_guarda_a_senha_so_no_cofre_e_nunca_no_sqlite() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, " Claro ", "CLÁRO", SegredoPdf::de("s3gr3d0")).await.unwrap();
        assert_eq!((e.rotulo.as_str(), e.padrao.as_str()), ("Claro", "claro"));

        let bruto: Vec<String> = sqlx::query_scalar("SELECT valor FROM app_config").fetch_all(&pool).await.unwrap();
        assert!(bruto.iter().all(|v| !v.contains("s3gr3d0")), "senha vazou para o SQLite: {bruto:?}");
        assert_eq!(cofre.ler(&e.id).unwrap().as_ref().map(|s| s.texto()), Some("s3gr3d0"));
        assert_eq!(listar(&pool).await.unwrap(), vec![e]);
    }

    #[tokio::test]
    async fn falha_ao_gravar_a_lista_nao_deixa_credencial_orfa_no_cofre() {
        let pool = pool_migrado().await;
        sqlx::query(
            "CREATE TRIGGER falha_lista BEFORE INSERT ON app_config WHEN NEW.chave = 'senhas_pdf' \
             BEGIN SELECT RAISE(ABORT, 'falha proposital'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
        let cofre = Arc::new(CofreMemoria::default());

        let erro = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("a")).await.unwrap_err();

        assert!(erro.contains("falha proposital"), "o erro do banco tem de chegar a quem chamou: {erro}");
        assert!(cofre.dados.lock().unwrap().is_empty(), "a senha não pode ficar no cofre sem emissor na lista");
    }

    #[tokio::test]
    async fn falha_ao_gravar_a_lista_restaura_a_senha_anterior_de_emissor_existente() {
        let pool = pool_migrado().await;
        let cofre = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("velha")).await.unwrap();
        sqlx::query(
            "CREATE TRIGGER falha_lista BEFORE INSERT ON app_config WHEN NEW.chave = 'senhas_pdf'              BEGIN SELECT RAISE(ABORT, 'falha proposital'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let erro = salvar(&pool, cofre.clone(), Some(e.id.clone()), "Claro", "claro", SegredoPdf::de("nova"))
            .await
            .unwrap_err();

        assert!(erro.contains("falha proposital"), "o erro do banco tem de chegar a quem chamou: {erro}");
        assert_eq!(cofre.ler(&e.id).unwrap().as_ref().map(|s| s.texto()), Some("velha"), "troca desfeita");
    }

    #[tokio::test]
    async fn substituir_troca_a_senha_sem_duplicar_o_emissor() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("velha")).await.unwrap();
        salvar(&pool, cofre.clone(), Some(e.id.clone()), "Claro", "claro", SegredoPdf::de("nova")).await.unwrap();
        assert_eq!(listar(&pool).await.unwrap().len(), 1);
        assert_eq!(cofre.ler(&e.id).unwrap().as_ref().map(|s| s.texto()), Some("nova"));
    }

    #[tokio::test]
    async fn salvar_recusa_campos_vazios_e_padrao_repetido() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        assert!(salvar(&pool, cofre.clone(), None, "", "claro", SegredoPdf::de("x")).await.is_err());
        assert!(salvar(&pool, cofre.clone(), None, "Claro", " ", SegredoPdf::de("x")).await.is_err());
        assert!(salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("")).await.is_err());
        salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("x")).await.unwrap();
        assert!(salvar(&pool, cofre.clone(), None, "Outra", "CLARO", SegredoPdf::de("y")).await.is_err());
        assert!(salvar(&pool, cofre.clone(), Some("inexistente".into()), "X", "x", SegredoPdf::de("y")).await.is_err());
    }

    #[tokio::test]
    async fn padrao_em_largura_total_e_repetido_do_mesmo_padrao_comum() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("x")).await.unwrap();
        let erro = salvar(&pool, cofre, None, "Claro largo", "Ｃｌａｒｏ", SegredoPdf::de("y")).await.unwrap_err();
        assert!(erro.contains("Já existe"), "{erro}");
    }

    #[tokio::test]
    async fn limites_de_rotulo_padrao_e_senha_contam_caracteres() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        let (a64, a65) = ("á".repeat(64), "á".repeat(65));
        salvar(&pool, cofre.clone(), None, &a64, &a64, SegredoPdf::de("x")).await.unwrap();
        assert!(salvar(&pool, cofre.clone(), None, &a65, "outro", SegredoPdf::de("x")).await.is_err());
        assert!(salvar(&pool, cofre.clone(), None, "Outro", &a65, SegredoPdf::de("x")).await.is_err());
        salvar(&pool, cofre.clone(), None, "Emoji", "emoji", SegredoPdf::de(&"😀".repeat(128))).await.unwrap();
        let erro = salvar(&pool, cofre.clone(), None, "Emoji2", "emoji2", SegredoPdf::de(&"😀".repeat(129)))
            .await
            .unwrap_err();
        assert!(erro.contains("no máximo 128"), "{erro}");
        assert_eq!(listar(&pool).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn senha_so_de_espacos_vai_intacta_ao_cofre() {
        let pool = pool_migrado().await;
        let cofre = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("   ")).await.unwrap();
        assert_eq!(cofre.dados.lock().unwrap().get(&e.id).map(String::as_str), Some("   "));
    }

    #[tokio::test]
    async fn remover_inexistente_nao_mexe_na_lista() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("x")).await.unwrap();
        remover(&pool, cofre, "inexistente").await.unwrap();
        assert_eq!(listar(&pool).await.unwrap(), vec![e]);
    }

    #[tokio::test]
    async fn substituir_pelo_padrao_de_outro_emissor_recusa_e_mantem_a_senha() {
        let pool = pool_migrado().await;
        let cofre = Arc::new(CofreMemoria::default());
        salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("a")).await.unwrap();
        let light = salvar(&pool, cofre.clone(), None, "Light", "light", SegredoPdf::de("velha")).await.unwrap();
        let erro = salvar(&pool, cofre.clone(), Some(light.id.clone()), "Light", "claro", SegredoPdf::de("nova"))
            .await
            .unwrap_err();
        assert!(erro.contains("Já existe"), "{erro}");
        assert_eq!(cofre.dados.lock().unwrap().get(&light.id).map(String::as_str), Some("velha"));
        assert_eq!(listar(&pool).await.unwrap()[1], light);
    }

    /// xorshift com semente fixa: o mesmo sorteio a cada execução.
    struct Rng(u64);

    impl Rng {
        fn next_u64(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn gen_range(&mut self, min: usize, max: usize) -> usize {
            min + (self.next_u64() % (max - min + 1) as u64) as usize
        }
        fn texto(&mut self, alfabeto: &[char], min: usize, max: usize) -> String {
            let tam = self.gen_range(min, max);
            (0..tam).map(|_| alfabeto[self.gen_range(0, alfabeto.len() - 1)]).collect()
        }
    }

    /// Acento, caixa, espaço, `ª`/`º` e largura total — o que um nome de fatura traz.
    fn alfabeto_de_nomes() -> Vec<char> {
        let mut alfabeto: Vec<char> = ('a'..='z').chain('A'..='Z').chain('0'..='9').collect();
        alfabeto.extend("áéíóúâêôãõçÁÉÇÃ ªº-_".chars());
        alfabeto.extend(('Ａ'..='Ｚ').chain('ａ'..='ｚ'));
        alfabeto
    }

    #[test]
    fn propriedade_normalizar_padrao_e_idempotente_e_casa_dentro_do_nome() {
        let mut rng = Rng(42);
        let alfabeto = alfabeto_de_nomes();
        for _ in 0..500 {
            let p = rng.texto(&alfabeto, 1, 20);
            let normal = normalizar_padrao(&p);
            assert_eq!(normalizar_padrao(&normal), normal, "não é idempotente: {p:?}");
            if normal.is_empty() {
                continue;
            }
            let nome = format!("{}{p}{}.pdf", rng.texto(&alfabeto, 0, 15), rng.texto(&alfabeto, 0, 15));
            assert!(padrao_casa(&p, &nome), "{p:?} não casou com {nome:?}");
        }
    }

    #[tokio::test]
    async fn propriedade_lista_de_emissores_volta_igual_do_banco() {
        let pool = pool_migrado().await;
        let mut rng = Rng(7);
        let mut alfabeto = alfabeto_de_nomes();
        alfabeto.extend(['"', ';', '\n', '\\', '😀']);
        for _ in 0..200 {
            let lista: Vec<EmissorSenha> = (0..rng.gen_range(0, 8))
                .map(|i| EmissorSenha {
                    id: format!("id-{i}"),
                    rotulo: rng.texto(&alfabeto, 1, 64),
                    padrao: rng.texto(&alfabeto, 1, 64),
                })
                .collect();
            gravar_lista(&pool, &lista).await.unwrap();
            assert_eq!(listar(&pool).await.unwrap(), lista);
        }
    }

    #[tokio::test]
    async fn lista_ilegivel_falha_em_tudo_sem_tocar_no_cofre() {
        for bruto in ["{lixo", r#"{"a":1}"#, r#"[{"id":"1"}]"#] {
            let pool = pool_migrado().await;
            crate::caminhos::gravar_config(&pool, CHAVE_CONFIG, bruto).await.unwrap();
            let memoria = Arc::new(CofreMemoria::default());
            let cofre: Arc<dyn CofreSenhas> = memoria.clone();

            let erros = [
                listar(&pool).await.unwrap_err(),
                salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("x")).await.unwrap_err(),
                remover(&pool, cofre.clone(), "1").await.unwrap_err(),
                para_extrator(&pool, cofre).await.unwrap_err(),
            ];
            for erro in &erros {
                assert!(erro.contains("ilegível"), "{bruto}: {erro}");
            }
            assert!(memoria.dados.lock().unwrap().is_empty(), "{bruto}: cofre recebeu senha");
            assert_eq!(memoria.leituras.load(std::sync::atomic::Ordering::SeqCst), 0, "{bruto}: cofre foi lido");
        }
    }

    #[tokio::test]
    async fn remover_apaga_do_cofre_e_da_lista() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("x")).await.unwrap();
        remover(&pool, cofre.clone(), &e.id).await.unwrap();
        assert!(listar(&pool).await.unwrap().is_empty());
        assert!(cofre.ler(&e.id).unwrap().is_none());
    }

    #[tokio::test]
    async fn remover_com_lista_falhando_mantem_a_senha_no_cofre() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreMemoria::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("segredo")).await.unwrap();
        sqlx::query(
            "CREATE TRIGGER falha_lista_remover BEFORE UPDATE ON app_config WHEN NEW.chave = 'senhas_pdf' \
             BEGIN SELECT RAISE(ABORT, 'falha proposital'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let erro = remover(&pool, cofre.clone(), &e.id).await.unwrap_err();
        assert!(erro.contains("falha proposital"), "o erro do banco tem de chegar a quem chamou: {erro}");
        assert_eq!(
            cofre.ler(&e.id).unwrap().as_ref().map(|s| s.texto()),
            Some("segredo"),
            "a senha não pode ser apagada do cofre se a lista falhou ao gravar"
        );
        assert_eq!(listar(&pool).await.unwrap().len(), 1, "o emissor continua na lista");
    }

    /// Cofre cujo método `apagar` sempre falha: simula falha do Credential Manager/DPAPI.
    #[derive(Default)]
    struct CofreFalhaApagar(CofreMemoria);

    impl CofreSenhas for CofreFalhaApagar {
        fn gravar(&self, id: &str, senha: &SegredoPdf) -> Result<(), String> {
            self.0.gravar(id, senha)
        }
        fn ler(&self, id: &str) -> Result<Option<SegredoPdf>, String> {
            self.0.ler(id)
        }
        fn apagar(&self, _id: &str) -> Result<(), String> {
            Err("falha proposital ao apagar".into())
        }
    }

    #[tokio::test]
    async fn remover_com_cofre_falhando_ja_tirou_o_emissor_da_lista() {
        let pool = pool_migrado().await;
        let cofre: Arc<dyn CofreSenhas> = Arc::new(CofreFalhaApagar::default());
        let e = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("segredo")).await.unwrap();

        remover(&pool, cofre.clone(), &e.id).await.unwrap();

        assert!(listar(&pool).await.unwrap().is_empty(), "emissor já foi retirado da lista");
        assert_eq!(
            cofre.ler(&e.id).unwrap().as_ref().map(|s| s.texto()),
            Some("segredo"),
            "senha fica no cofre se apagar falhou (senha órfã inofensiva)"
        );
    }

    #[tokio::test]
    async fn para_extrator_pula_credencial_sumida_e_filtra_por_arquivo() {
        let pool = pool_migrado().await;
        let cofre = Arc::new(CofreMemoria::default());
        let claro = salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("a")).await.unwrap();
        let light = salvar(&pool, cofre.clone(), None, "Light", "light", SegredoPdf::de("b")).await.unwrap();
        cofre.dados.lock().unwrap().remove(&light.id);

        let senhas = para_extrator(&pool, Arc::clone(&cofre) as Arc<dyn CofreSenhas>).await.unwrap();
        assert_eq!(senhas.iter().map(|s| s.padrao.as_str()).collect::<Vec<_>>(), vec![claro.padrao.as_str()]);
        assert_eq!(filtrar_para_arquivo(&senhas, Path::new("C:/x/Fatura Claro AGO25.pdf")).len(), 1);
        assert!(filtrar_para_arquivo(&senhas, Path::new("C:/x/Fatura Água.pdf")).is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn ler_as_senhas_do_cofre_passa_pela_vaga() {
        let pool = pool_migrado().await;
        let cofre = Arc::new(CofreMemoria::default());
        salvar(&pool, cofre.clone(), None, "Claro", "claro", SegredoPdf::de("a")).await.unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let senhas = para_extrator(&pool, Arc::clone(&cofre) as Arc<dyn CofreSenhas>).await.unwrap();
        assert!(
            std::time::Instant::now() >= presas.liberam_em,
            "o cofre do Windows só podia ser lido com uma vaga em mãos"
        );
        presas.devolver().await;
        assert_eq!(senhas.len(), 1);
    }

    #[tokio::test]
    async fn arquivos_do_padrao_lista_so_pdfs_com_o_padrao_no_nome() {
        let raiz = tempfile::tempdir().unwrap();
        let dir = raiz.path().join("2025").join("Contas").join("AGO");
        std::fs::create_dir_all(&dir).unwrap();
        for nome in ["Fatura Claro AGO25.pdf", "Fatura Light AGO25.pdf", "Fatura Claro AGO25.png"] {
            std::fs::write(dir.join(nome), b"x").unwrap();
        }
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let achados = arquivos_do_padrao(&pool, raiz.path(), "claro").await.unwrap();
        assert_eq!(achados, vec![dir.join("Fatura Claro AGO25.pdf")]);
    }

    #[tokio::test]
    async fn arquivos_do_padrao_inclui_caixa_contracheques_renda_extra_e_receitas() {
        let raiz = tempfile::tempdir().unwrap();
        let esperados = [
            raiz.path().join("2026").join("Contas").join("JAN").join("Fatura Claro JAN26.pdf"),
            raiz.path().join("2026").join("Contas").join("JAN").join("Renda Extra").join("Claro Extra.pdf"),
            raiz.path().join("2026").join("Receitas").join("FEV").join("Claro Receita.pdf"),
            raiz.path().join("Caixa de entrada").join("Fatura Claro Caixa.pdf"),
            raiz.path()
                .join("2026")
                .join("Contracheques de Pagamento e Comprovante de Rendimento Anual")
                .join("cc-claro-012026.pdf"),
            raiz.path().join("Proventos").join("Contracheques de Pagamento").join("claro-cc.pdf"),
            raiz.path().join("Proventos").join("Comprovantes de Rendimento Anual").join("claro-cr.pdf"),
        ];
        for arq in &esperados {
            std::fs::create_dir_all(arq.parent().unwrap()).unwrap();
            std::fs::write(arq, b"x").unwrap();
        }
        std::fs::write(raiz.path().join("Caixa de entrada").join("Fatura Light Caixa.pdf"), b"x").unwrap();
        std::fs::write(raiz.path().join("Caixa de entrada").join("Fatura Claro Caixa.png"), b"x").unwrap();

        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let achados = arquivos_do_padrao(&pool, raiz.path(), "claro").await.unwrap();
        let achados_set: std::collections::HashSet<_> = achados.into_iter().collect();
        for arq in &esperados {
            assert!(achados_set.contains(arq), "esperado {arq:?} na busca por padrão");
        }
        assert_eq!(achados_set.len(), esperados.len());
    }

    #[test]
    #[ignore = "grava e apaga uma credencial de teste no Gerenciador de Credenciais — etapa daemon do ./check.ps1"]
    fn cofre_do_sistema_grava_le_e_apaga() {
        let id = format!("teste-{}", uuid::Uuid::new_v4());
        let cofre = CofreSistema;
        cofre.gravar(&id, &SegredoPdf::de("ç-senha")).unwrap();
        assert_eq!(cofre.ler(&id).unwrap().map(|s| s.texto().to_owned()).as_deref(), Some("ç-senha"));
        cofre.apagar(&id).unwrap();
        assert!(cofre.ler(&id).unwrap().is_none());
    }
}
