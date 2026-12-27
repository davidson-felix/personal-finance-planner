//! vigia_documentos — observa a pasta raiz configurada (`raiz_documentos`)
//! e avisa a UI quando um PDF/imagem novo aparece, sem precisar de rescan
//! manual. Porte de `vigia.js` do app antigo, simplificado: o `notify`
//! (backend nativo do Windows) observa a raiz inteira em modo recursivo
//! numa chamada só, então não precisa do esquema "um watcher por ano + vigia
//! da raiz" que o `fs.watch` do Node exigia.
//!
//! Mesma disciplina anti-pânico do resto do projeto: pasta ausente, sem
//! permissão ou removida no meio do caminho nunca deve derrubar o boot nem
//! travar a ronda — só deixa o vigia inativo até a próxima verificação.

use notify::Watcher;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Mesmo tempo do app antigo: junta várias notificações do SO (criação,
/// escrita, rename do temporário do navegador) numa passada só.
const DEBOUNCE: Duration = Duration::from_millis(2500);
/// Confere se a raiz configurada mudou (usuário trocou em Configurações) —
/// mesma cadência da ronda de `anotacoes`.
const INTERVALO_RONDA: Duration = Duration::from_secs(60);

/// Rede de segurança da Caixa: o vigia só acorda com evento do Windows, e evento se perde
/// (buffer cheio, cópia em andamento, leitura que falhou), então a triagem também roda no relógio.
const INTERVALO_RONDA_CAIXA: Duration = Duration::from_secs(5 * 60);

/// A ronda só relê leitura que falhou de 3 em 3 (15 min) e só se houver o que reler.
fn reler_na_ronda(a_retomar: usize, ronda: u32) -> bool {
    a_retomar > 0 && ronda.is_multiple_of(3)
}

#[derive(Default)]
struct Interno {
    watcher: Option<notify::RecommendedWatcher>,
    raiz: Option<PathBuf>,
}

pub struct VigiaState {
    interno: Mutex<Interno>,
    tx: tokio::sync::mpsc::UnboundedSender<Vec<PathBuf>>,
}

fn travar<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Só reage a extensão que o scanner de fato lê — mesmo filtro do app
/// antigo (`REGEX_EXTENSOES_PERMITIDAS`), pra um `.crdownload`/`.tmp` de
/// download em andamento não agendar reprocessamento à toa.
fn extensao_permitida(caminho: &Path) -> bool {
    let Some(ext) = caminho.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    ext.eq_ignore_ascii_case("pdf")
        || ext.eq_ignore_ascii_case("jpg")
        || ext.eq_ignore_ascii_case("jpeg")
        || ext.eq_ignore_ascii_case("png")
        || ext.eq_ignore_ascii_case("webp")
        || ext.eq_ignore_ascii_case("docx")
        || ext.eq_ignore_ascii_case("doc")
}

/// O que o callback do SO deixa passar: documento do scanner ou planilha
/// (a planilha da B3 é separada no laço, onde a raiz é conhecida).
fn passa_no_filtro(caminho: &Path) -> bool {
    extensao_permitida(caminho) || crate::importacao_b3::eh_planilha(caminho)
}

/// Arquivo sem extensão direto na caixa de entrada (o celular perde a extensão
/// quando o nome é digitado por cima): a triagem acrescenta a extensão pelo conteúdo.
fn sem_extensao_na_caixa(raiz: &Path, caminho: &Path) -> bool {
    crate::caixa_entrada::sem_extensao_lida(caminho) && crate::caixa_entrada::esta_na_caixa(raiz, caminho)
}

/// O que o callback do SO deixa passar, com a raiz conhecida.
fn evento_relevante(raiz: &Path, caminho: &Path) -> bool {
    passa_no_filtro(caminho) || sem_extensao_na_caixa(raiz, caminho)
}

/// Lote só com planilhas não mexe nas contas: sem extração nem releitura do
/// Extrato, senão cada salvamento automático do Excel na raiz relia o mês.
fn tem_documento(caminhos: &[PathBuf]) -> bool {
    caminhos.iter().any(|p| extensao_permitida(p))
}

/// O lote tem arquivo direto na caixa de entrada ou em subpasta vigiada de
/// renda/contracheques? Inclui o que acabou de sair da caixa: a triagem roda de novo,
/// acha a caixa como está e não move nada.
fn tocou_a_caixa(raiz: &Path, caminhos: &[PathBuf]) -> bool {
    caminhos.iter().any(|c| {
        crate::caixa_entrada::esta_na_caixa(raiz, c) || crate::caixa_entrada::subpasta_vigiada(raiz, c).is_some()
    })
}

/// Meses (`AAAA`, `MES` em maiúsculas) que os caminhos do lote tocaram. Só vale
/// arquivo em `<raiz>/AAAA/Contas/MES/`, direto ou numa subpasta de categoria
/// (um nível), com extensão lida pelo scanner — o mesmo recorte de
/// `listar_arquivos`; o resto não entra em varredura nenhuma.
fn meses_tocados(raiz: &Path, caminhos: &[PathBuf]) -> BTreeSet<(String, String)> {
    // O Windows ignora caixa no caminho; o evento pode chegar com a unidade em outra caixa.
    let raiz_baixa = PathBuf::from(raiz.to_string_lossy().to_lowercase());
    let mut meses = BTreeSet::new();
    for caminho in caminhos.iter().filter(|c| extensao_permitida(c)) {
        let baixo = PathBuf::from(caminho.to_string_lossy().to_lowercase());
        let Ok(resto) = baixo.strip_prefix(&raiz_baixa) else { continue };
        let partes: Vec<_> = resto.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
        let [ano, contas, mes, ..] = partes.as_slice() else { continue };
        if !matches!(partes.len(), 4 | 5) {
            continue;
        }
        let mes = mes.to_uppercase();
        if contas == "contas"
            && crate::scanner::descoberta::ano_valido(ano)
            && crate::scanner::descoberta::mes_valido(&mes)
        {
            meses.insert((ano.clone(), mes));
        }
    }
    meses
}

/// Espera o primeiro lote e segue juntando até `DEBOUNCE` de silêncio: várias
/// notificações do SO viram uma passada só, com todos os caminhos vistos.
async fn receber_lote(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Vec<PathBuf>>) -> Option<Vec<PathBuf>> {
    let mut caminhos = rx.recv().await?;
    while let Ok(Some(mais)) = tokio::time::timeout(DEBOUNCE, rx.recv()).await {
        caminhos.extend(mais);
    }
    Some(caminhos)
}

/// Extrai cada mês tocado uma vez, em ordem. Falha só vira aviso: a lista nova
/// aparece na tela mesmo sem valor, e o cache por tamanho tenta de novo no
/// próximo arquivo salvo ou no "Extrair valores".
async fn extrair_meses<F, Fut>(meses: BTreeSet<(String, String)>, mut extrair: F)
where
    F: FnMut(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<crate::extracao::ExtracaoResultado, String>>,
{
    for (ano, mes) in meses {
        match extrair(ano.clone(), mes.clone()).await {
            Ok(r) if r.ok => tracing::info!("vigia: {mes}/{ano} extraído sozinho ({} novos)", r.novos),
            Ok(r) => tracing::warn!("vigia: extração de {mes}/{ano} sem sucesso: {}", r.erro.unwrap_or_default()),
            Err(e) => tracing::warn!("vigia: extração de {mes}/{ano} falhou: {e}"),
        }
    }
}

async fn iniciar_watcher(estado: &VigiaState, raiz: PathBuf) {
    let tx = estado.tx.clone();
    // Fecha o antigo antes de abrir o novo (Drop do notify). Os dois, e o
    // `watch` recursivo que abre a raiz no OneDrive, rodam fora da worker do
    // tokio: com a nuvem lenta, abrir o handle pode demorar.
    let antigo = travar(&estado.interno).watcher.take();
    let alvo = raiz.clone();
    let raiz_evento = raiz.clone();
    let novo = tokio::task::spawn_blocking(move || {
        drop(antigo);
        let mut w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(evento) = res else { return };
            let caminhos: Vec<PathBuf> =
                evento.paths.into_iter().filter(|p| evento_relevante(&raiz_evento, p)).collect();
            if caminhos.is_empty() {
                return;
            }
            let _ = tx.send(caminhos);
        })
        .ok()?;
        w.watch(&alvo, notify::RecursiveMode::Recursive).ok()?;
        Some(w)
    })
    .await
    .ok()
    .flatten();

    let mut interno = travar(&estado.interno);
    match novo {
        Some(w) => {
            interno.watcher = Some(w);
            interno.raiz = Some(raiz);
        }
        None => interno.raiz = None, // pasta inacessível: ronda tenta de novo
    }
}

/// Religa o vigia se a raiz salva em `app_config` mudou desde a última
/// checagem — cobre tanto o boot (raiz ainda não observada) quanto a troca
/// de pasta em Configurações em tempo real.
async fn conferir_raiz(estado: &VigiaState, pool: &sqlx::SqlitePool) {
    let Ok(Some(raiz)) = crate::caminhos::ler_config(pool, "raiz_documentos").await else {
        return;
    };
    let raiz = PathBuf::from(raiz);
    let atual = travar(&estado.interno).raiz.clone();
    if atual.as_ref() != Some(&raiz) {
        iniciar_watcher(estado, raiz).await;
    }
}

/// Liga o vigia e a ronda periódica que o mantém sincronizado com a raiz
/// configurada. Chamado uma única vez no `.setup()` do app; sem contraparte
/// de "parar" — o processo terminando já encerra a tarefa (mesmo padrão de
/// `anotacoes::iniciar_ronda`).
pub fn iniciar(app: &AppHandle, pool: sqlx::SqlitePool) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();
    app.manage(VigiaState { interno: Mutex::new(Interno::default()), tx });
    let app_emit = app.clone();
    let pool_extracao = pool.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(caminhos) = receber_lote(&mut rx).await {
            let raiz = travar(&app_emit.state::<VigiaState>().interno).raiz.clone();
            if let Some(raiz) = &raiz {
                let planilhas = crate::importacao_b3::planilhas_da_b3(raiz, &caminhos);
                if !planilhas.is_empty() {
                    let resumos = crate::importacao_b3::importar_varios(&pool_extracao, &planilhas, true).await;
                    if !resumos.is_empty() {
                        if let Err(e) = app_emit.emit(crate::importacao_b3::EVENTO_IMPORTADO, &resumos) {
                            tracing::warn!("falha ao emitir b3:importado: {e}");
                        }
                    }
                }
            }
            let comprovante_sem_extensao =
                raiz.as_ref().is_some_and(|r| caminhos.iter().any(|c| sem_extensao_na_caixa(r, c)));
            if !tem_documento(&caminhos) && !comprovante_sem_extensao {
                continue;
            }
            if let Some(raiz) = raiz {
                // Comprovante novo na caixa do celular: tria primeiro; o que for movido
                // para a pasta do mês volta como evento e entra na extração abaixo.
                if tocou_a_caixa(&raiz, &caminhos) {
                    crate::caixa_entrada::triar(&app_emit, &pool_extracao, false).await;
                }
                // Comprovante salvo na pasta já sai lido, sem clicar em "Extrair valores".
                let estado = app_emit.state::<crate::extracao::ExtracaoState>();
                let meses = meses_tocados(&raiz, &caminhos);
                extrair_meses(meses.clone(), |ano, mes| {
                    crate::extracao::executar_logic(&pool_extracao, &estado, Some(ano), Some(mes))
                })
                .await;
                // Conta que virou paga leva junto o item da anotação do mês.
                for (ano, mes) in &meses {
                    crate::anotacoes::marcar_pagas_do_mes(&app_emit, &pool_extracao, ano, mes).await;
                }
            }
            if let Err(e) = app_emit.emit("dados:atualizados", ()) {
                tracing::warn!("falha ao emitir dados:atualizados: {e}");
            }
        }
    });
    let (app_ronda, pool_ronda) = (app.clone(), pool.clone());
    tauri::async_runtime::spawn(async move {
        let mut ronda: u32 = 0;
        let mut a_retomar = 0;
        loop {
            tokio::time::sleep(INTERVALO_RONDA_CAIXA).await;
            ronda = ronda.wrapping_add(1);
            let resumo = crate::caixa_entrada::triar(&app_ronda, &pool_ronda, reler_na_ronda(a_retomar, ronda)).await;
            a_retomar = resumo.a_retomar;
        }
    });
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let estado = app2.state::<VigiaState>();
        loop {
            conferir_raiz(&estado, &pool).await;
            tokio::time::sleep(INTERVALO_RONDA).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    async fn pool_com_raiz(raiz: &std::path::Path) -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        crate::caminhos::gravar_config(&pool, "raiz_documentos", &raiz.display().to_string()).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn conferir_raiz_vigia_a_pasta_que_existe_e_desiste_da_que_nao_existe() {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let estado = VigiaState { interno: Mutex::new(Interno::default()), tx };

        let raiz = tempfile::tempdir().unwrap();
        conferir_raiz(&estado, &pool_com_raiz(raiz.path()).await).await;
        {
            let interno = travar(&estado.interno);
            assert_eq!(interno.raiz.as_deref(), Some(raiz.path()));
            assert!(interno.watcher.is_some(), "pasta existente fica vigiada");
        }

        let sumiu = raiz.path().join("nao-existe");
        conferir_raiz(&estado, &pool_com_raiz(&sumiu).await).await;
        let interno = travar(&estado.interno);
        assert_eq!(interno.raiz, None, "pasta inacessível: a ronda tenta de novo");
        assert!(interno.watcher.is_none(), "o vigia antigo foi fechado");
    }

    #[test]
    fn evento_sem_extensao_so_passa_dentro_da_caixa_de_entrada() {
        let raiz = Path::new("C:/Docs");
        // Comprovante que o celular mandou sem extensão: a triagem precisa saber.
        assert!(evento_relevante(raiz, Path::new("C:/Docs/Caixa de entrada/Aluguel OUT26 pago")));
        assert!(evento_relevante(raiz, Path::new("C:/Docs/Caixa de entrada/IMG-1.jpg")));
        // Pasta ou arquivo sem extensão em qualquer outro lugar continua ignorado.
        assert!(!evento_relevante(raiz, Path::new("C:/Docs/2026")));
        assert!(!evento_relevante(raiz, Path::new("C:/Docs/Caixa de entrada/sub/sem-extensao")));
        assert!(!evento_relevante(raiz, Path::new("C:/Docs/Caixa de entrada/.syncthing.x.tmp")));
    }

    #[test]
    fn evento_de_nome_com_ponto_na_caixa_acorda_a_triagem() {
        let raiz = Path::new("C:/Docs");
        assert!(evento_relevante(raiz, Path::new("C:/Docs/Caixa de entrada/Padaria 12.50")));
        assert!(!evento_relevante(raiz, Path::new("C:/Docs/Caixa de entrada/baixando.crdownload")));
        assert!(!evento_relevante(raiz, Path::new("C:/Docs/2026/Padaria 12.50")));
    }

    #[test]
    fn ronda_so_rele_falha_de_tres_em_tres_e_com_o_que_reler() {
        assert!(!reler_na_ronda(0, 3));
        assert!(!reler_na_ronda(2, 1));
        assert!(!reler_na_ronda(2, 2));
        assert!(reler_na_ronda(2, 3));
    }

    #[test]
    fn extensao_permitida_aceita_documento_e_imagem_ignora_o_resto() {
        assert!(extensao_permitida(Path::new("fatura.pdf")));
        assert!(extensao_permitida(Path::new("FATURA.PDF")));
        assert!(extensao_permitida(Path::new("comprovante.jpg")));
        assert!(extensao_permitida(Path::new("comprovante.jpeg")));
        assert!(extensao_permitida(Path::new("scan.png")));
        assert!(extensao_permitida(Path::new("scan.webp")));
        assert!(!extensao_permitida(Path::new("download.crdownload")));
        assert!(!extensao_permitida(Path::new("planilha.xlsx")));
        assert!(!extensao_permitida(Path::new("sem-extensao")));
    }

    #[test]
    fn callback_deixa_passar_xlsx_para_a_b3() {
        assert!(passa_no_filtro(Path::new(r"C:\Casa\Extratos\B3\mov.xlsx")));
        assert!(passa_no_filtro(Path::new(r"C:\Casa\2026\Contas\OUT\luz.pdf")));
        assert!(!passa_no_filtro(Path::new(r"C:\Casa\x.crdownload")));
    }

    #[test]
    fn lote_so_de_planilhas_nao_rele_as_contas() {
        let planilha = PathBuf::from(r"C:\Casa\Extratos\B3\mov.xlsx");
        let conta = PathBuf::from(r"C:\Casa\2026\Contas\OUT\luz.pdf");
        assert!(!tem_documento(std::slice::from_ref(&planilha)));
        assert!(tem_documento(&[planilha, conta]));
    }

    #[tokio::test]
    async fn rajada_de_100_eventos_gera_1_emit() {
        tokio::time::pause();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();
        let emissoes = Arc::new(AtomicUsize::new(0));
        let emissoes_clone = emissoes.clone();

        tokio::spawn(async move {
            while receber_lote(&mut rx).await.is_some() {
                emissoes_clone.fetch_add(1, Ordering::SeqCst);
            }
        });

        // Dispara rajada de 100 eventos espaçados por 50ms (5s total > DEBOUNCE 2.5s)
        for _ in 0..100 {
            let _ = tx.send(vec![PathBuf::from("a.pdf")]);
            tokio::time::advance(Duration::from_millis(50)).await;
            tokio::task::yield_now().await;
        }

        // Enquanto a rajada está ativa ou antes do silêncio de 2.5s terminar, nada emitiu
        assert_eq!(emissoes.load(Ordering::SeqCst), 0);

        // Avança o tempo além do DEBOUNCE a partir do último evento
        tokio::time::advance(DEBOUNCE + Duration::from_millis(100)).await;
        tokio::task::yield_now().await;

        // Deve ter emitido exatamente 1 vez!
        assert_eq!(emissoes.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn lote_junta_os_caminhos_de_todas_as_notificacoes() {
        tokio::time::pause();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();
        tx.send(vec![PathBuf::from("a.pdf")]).unwrap();
        tx.send(vec![PathBuf::from("b.pdf"), PathBuf::from("c.pdf")]).unwrap();
        let lote = receber_lote(&mut rx).await.unwrap();
        assert_eq!(lote.len(), 3, "nenhum caminho do lote se perde");
    }

    fn caminhos(raiz: &Path, relativos: &[&str]) -> Vec<PathBuf> {
        relativos.iter().map(|r| raiz.join(r)).collect()
    }

    fn mes(ano: &str, mes: &str) -> (String, String) {
        (ano.to_string(), mes.to_string())
    }

    #[test]
    fn meses_tocados_aceita_so_arquivo_direto_na_pasta_do_mes() {
        let raiz = Path::new("C:/Docs");
        let lote = caminhos(
            raiz,
            &["2026/Contas/OUT/Claro OUT26 paga.jpeg", "2026/Contas/out/Luz.pdf", "2025/Contas/DEZ/x.png"],
        );
        let esperado: BTreeSet<_> = [mes("2025", "DEZ"), mes("2026", "OUT")].into();
        assert_eq!(meses_tocados(raiz, &lote), esperado, "duplicata some e a caixa do mês é normalizada");
    }

    #[test]
    fn meses_tocados_ignora_caminho_fora_de_contas_e_ano_invalido() {
        let raiz = Path::new("C:/Docs");
        let lote = caminhos(
            raiz,
            &[
                "2026/Outros/OUT/a.pdf",          // fora de Contas
                "26/Contas/OUT/a.pdf",            // ano inválido
                "2026/Contas/Boletos/a.pdf",      // pasta que não é mês
                "2026/Contas/OUT/sub/mais/a.pdf", // duas subpastas: o scanner não desce
                "2026/Contas/OUT",                // a própria pasta
                "2026/Contas/OUT/baixando.crdownload",
            ],
        );
        assert!(meses_tocados(raiz, &lote).is_empty());
        assert!(meses_tocados(raiz, &[PathBuf::from("D:/Outra/2026/Contas/OUT/a.pdf")]).is_empty(), "fora da raiz");
    }

    #[test]
    fn meses_tocados_aceita_a_subpasta_de_categoria_do_mes() {
        let raiz = Path::new("C:/Docs");
        let lote = caminhos(raiz, &["2026/Contas/OUT/Alimentação/Ifood pago.jpg"]);
        let esperado: BTreeSet<_> = [mes("2026", "OUT")].into();
        assert_eq!(meses_tocados(raiz, &lote), esperado, "comprovante organizado marca a conta paga");
    }

    #[test]
    fn tocou_a_caixa_so_com_arquivo_direto_nela() {
        let raiz = Path::new("C:/Docs");
        assert!(tocou_a_caixa(raiz, &caminhos(raiz, &["Caixa de entrada/IMG-1.jpg"])));
        assert!(tocou_a_caixa(raiz, &caminhos(raiz, &["caixa de entrada/IMG-1.jpg", "2026/Contas/OUT/a.pdf"])));
        assert!(!tocou_a_caixa(raiz, &caminhos(raiz, &["2026/Contas/OUT/a.pdf"])));
        assert!(!tocou_a_caixa(raiz, &caminhos(raiz, &["Caixa de entrada/sub/IMG-1.jpg"])));
    }

    #[test]
    fn tocou_a_caixa_inclui_subpastas_vigiadas_de_contracheques() {
        let raiz = Path::new("C:/Docs");
        assert!(tocou_a_caixa(
            raiz,
            &caminhos(raiz, &["2026/Contracheques de Pagamento e Comprovante de Rendimento Anual/cc1234567-112026.pdf"])
        ));
        assert!(tocou_a_caixa(raiz, &caminhos(raiz, &["Proventos/Contracheques de Pagamento/Holerite.pdf"])));
        assert!(!tocou_a_caixa(raiz, &caminhos(raiz, &["Proventos/Comprovantes de Rendimento Anual/informe.pdf"])));
        assert!(!tocou_a_caixa(
            raiz,
            &caminhos(raiz, &["2026/Contracheques de Pagamento e Comprovante de Rendimento Anual/sub/cc1234567-112026.pdf"])
        ));
        assert!(!tocou_a_caixa(raiz, &caminhos(raiz, &["2026/Contas/NOV/Fatura.pdf"])));
    }

    #[test]
    fn meses_tocados_ignora_a_caixa_da_raiz() {
        let lote = [PathBuf::from("c:/docs/2026/Contas/OUT/a.pdf")];
        let esperado: BTreeSet<_> = [mes("2026", "OUT")].into();
        assert_eq!(meses_tocados(Path::new("C:/Docs"), &lote), esperado);
    }

    #[tokio::test]
    async fn cada_mes_tocado_e_extraido_uma_vez_por_lote_mesmo_com_falha() {
        let raiz = Path::new("C:/Docs");
        let lote = caminhos(
            raiz,
            &["2026/Contas/OUT/a.pdf", "2026/Contas/OUT/b.jpeg", "2026/Contas/OUT/a.pdf", "2026/Contas/SET/c.pdf"],
        );
        let pedidos = std::sync::Mutex::new(Vec::new());
        extrair_meses(meses_tocados(raiz, &lote), |ano, mes| {
            pedidos.lock().unwrap().push(format!("{mes}/{ano}"));
            // Extrator falso: SET falha, OUT responde; a falha não interrompe o lote.
            let falhou = mes == "SET";
            async move {
                if falhou {
                    Err("extrator indisponível".to_string())
                } else {
                    Ok(crate::extracao::ExtracaoResultado { ok: true, ..Default::default() })
                }
            }
        })
        .await;
        assert_eq!(*pedidos.lock().unwrap(), ["OUT/2026", "SET/2026"]);
    }
}
