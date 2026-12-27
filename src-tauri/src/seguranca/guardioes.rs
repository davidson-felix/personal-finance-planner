//! Guardiões estáticos de segurança — testes que leem a própria config e o
//! próprio código-fonte e reprovam regressão: capability nova sem decisão
//! consciente, escopo de URL não-HTTPS, CSP afrouxada e SQL montado com
//! string em vez de bind. Rodam no `cargo test`, logo no `check.ps1`.

use std::path::{Path, PathBuf};

use regex::Regex;
use serde_json::Value;

/// O que o frontend usa de fato (Titlebar, eventos, zoom, links externos).
/// Permissão nova só entra aqui junto com o motivo no plano de segurança.
const PERMISSOES_DO_RENDERER: [&str; 10] = [
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-is-maximized",
    "core:window:allow-internal-toggle-maximize",
    "core:window:allow-close",
    "core:window:allow-start-dragging",
    "core:webview:allow-set-webview-zoom",
    "opener:allow-open-url",
];

fn raiz_do_crate() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn ler_json(caminho: &Path) -> Value {
    let texto = std::fs::read_to_string(caminho).unwrap_or_else(|e| panic!("ler {}: {e}", caminho.display()));
    serde_json::from_str(&texto).unwrap_or_else(|e| panic!("JSON inválido em {}: {e}", caminho.display()))
}

fn capabilities() -> Vec<(PathBuf, Value)> {
    let pasta = raiz_do_crate().join("capabilities");
    let mut arquivos: Vec<PathBuf> = std::fs::read_dir(&pasta)
        .expect("pasta capabilities deve existir")
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    arquivos.sort();
    arquivos.into_iter().map(|p| (p.clone(), ler_json(&p))).collect()
}

fn permissoes(capability: &Value) -> Vec<&Value> {
    capability["permissions"].as_array().map(|a| a.iter().collect()).unwrap_or_default()
}

fn identificador(permissao: &Value) -> &str {
    permissao.as_str().or_else(|| permissao["identifier"].as_str()).expect("permissão sem identificador")
}

#[test]
fn capabilities_concedem_so_as_permissoes_que_o_renderer_usa() {
    for (arquivo, capability) in capabilities() {
        for permissao in permissoes(&capability) {
            let id = identificador(permissao);
            assert!(
                PERMISSOES_DO_RENDERER.contains(&id),
                "{}: permissão '{id}' fora da lista mínima — conjuntos *:default, fs, shell e http não entram no \
                 renderer; se for mesmo necessária, documente a justificativa de segurança e acrescente em \
                 PERMISSOES_DO_RENDERER",
                arquivo.display()
            );
        }
    }
}

#[test]
fn opener_so_abre_https() {
    for (arquivo, capability) in capabilities() {
        for permissao in permissoes(&capability).into_iter().filter(|p| identificador(p).starts_with("opener:")) {
            let escopo = permissao["allow"]
                .as_array()
                .unwrap_or_else(|| panic!("{}: opener sem escopo explícito herda mailto/tel/http", arquivo.display()));
            for regra in escopo {
                let url = regra["url"].as_str().unwrap_or_default();
                assert!(url.starts_with("https://"), "{}: escopo do opener não-HTTPS: {url}", arquivo.display());
            }
        }
    }
}

// -R5: o guia do disco abre `ms-settings:` pelo Rust; a capability do renderer nunca ganha esse esquema.
#[test]
fn capabilities_nao_citam_ms_settings() {
    for (arquivo, capability) in capabilities() {
        let texto = capability.to_string().to_lowercase();
        assert!(!texto.contains("ms-settings"), "{}: ms-settings: só abre pelo comando Rust", arquivo.display());
    }
}

#[test]
fn csp_e_protocolo_asset_continuam_fechados() {
    let conf = ler_json(&raiz_do_crate().join("tauri.conf.json"));
    let seguranca = &conf["app"]["security"];

    assert_eq!(seguranca["csp"]["script-src"], "'self'", "script-src só 'self' — nada de inline/eval/CDN");
    assert_eq!(seguranca["csp"]["object-src"], "'none'");
    let csp = seguranca["csp"].to_string();
    assert!(!csp.contains("unsafe-eval"), "CSP com unsafe-eval");
    assert_eq!(
        seguranca["assetProtocol"]["scope"],
        serde_json::json!(["$APPDATA/thumbnails/**"]),
        "asset: só serve o cache de miniaturas"
    );
}

fn arquivos_rust(pasta: &Path, saida: &mut Vec<PathBuf>) {
    for entrada in std::fs::read_dir(pasta).expect("pasta de fontes legível").flatten() {
        let caminho = entrada.path();
        if caminho.is_dir() {
            arquivos_rust(&caminho, saida);
        } else if caminho.extension().is_some_and(|e| e == "rs") {
            saida.push(caminho);
        }
    }
}

pub(crate) fn fontes() -> Vec<(PathBuf, String)> {
    let mut arquivos = Vec::new();
    arquivos_rust(&raiz_do_crate().join("src"), &mut arquivos);
    arquivos.into_iter().map(|p| (p.clone(), std::fs::read_to_string(&p).expect("fonte legível"))).collect()
}

pub(crate) fn linha_de(texto: &str, posicao: usize) -> usize {
    texto[..posicao].lines().count().max(1)
}

/// Comandos que levam dado para fora do banco. Com PIN ativo e o app travado (tela de bloqueio aberta), nenhum
/// deles pode responder: a trava não pode existir só no renderer.
const COMANDOS_DE_EXPORTACAO: [&str; 5] = [
    "protecao_backup_cifrado_exportar",
    "protecao_resumo_ia_gravar",
    "dados_exportar_csv",
    "relatorio_exportar_mes",
    "anotacoes_exportar_markdown",
];

#[test]
fn comando_de_exportacao_confere_se_o_app_esta_travado() {
    let fontes = fontes();
    for nome in COMANDOS_DE_EXPORTACAO {
        let padrao = format!("pub async fn {nome}(");
        let (caminho, texto, inicio) = fontes
            .iter()
            .find_map(|(c, t)| t.find(&padrao).map(|i| (c, t, i)))
            .unwrap_or_else(|| panic!("comando {nome} não encontrado em src/"));
        let resto = &texto[inicio..];
        let fim = resto.find("\n}").unwrap_or(resto.len());
        assert!(
            resto[..fim].contains("exigir_para_exportar"),
            "{nome} ({}) não chama exigir_para_exportar antes de exportar",
            caminho.display()
        );
        // O PIN chega como parâmetro `pin: Option<…>` ou dentro do DTO do pedido (`dados.pin`).
        assert!(
            resto[..fim].contains("pin: Option<") || resto[..fim].contains("dados.pin"),
            "{nome} não recebe o PIN que o interruptor de exportar exige (parâmetro `pin: Option<…>`)"
        );
    }
}

/// Comandos que mexem em cópias do banco sem pedir PIN (decisão de produto, 21/10: só «Restaurar backup» pede PIN no
/// front): no Rust eles só precisam recusar com o app travado.
const COMANDOS_SO_COM_APP_DESTRAVADO: [&str; 2] = ["backup_executar", "backup_escolher_destino"];

/// «Restaurar backup» troca o banco inteiro: além de recusar travado, com PIN ativo exige o PIN (H4, decisão de produto,
/// 21/10).
#[test]
fn restaurar_backup_exige_o_pin_no_rust() {
    let fontes = fontes();
    let padrao = "pub async fn backup_restaurar(";
    let (caminho, texto, inicio) = fontes
        .iter()
        .find_map(|(c, t)| t.find(padrao).map(|i| (c, t, i)))
        .expect("comando backup_restaurar não encontrado em src/");
    let resto = &texto[inicio..];
    let fim = resto.find("\n}").unwrap_or(resto.len());
    assert!(
        resto[..fim].contains("pin: Option<") && resto[..fim].contains("exigir_para_restaurar"),
        "backup_restaurar ({}) não recebe o PIN nem chama exigir_para_restaurar",
        caminho.display()
    );
}

#[test]
fn comando_de_backup_recusa_com_o_app_travado() {
    let fontes = fontes();
    for nome in COMANDOS_SO_COM_APP_DESTRAVADO {
        let padrao = format!("pub async fn {nome}(");
        let (caminho, texto, inicio) = fontes
            .iter()
            .find_map(|(c, t)| t.find(&padrao).map(|i| (c, t, i)))
            .unwrap_or_else(|| panic!("comando {nome} não encontrado em src/"));
        let resto = &texto[inicio..];
        let fim = resto.find("\n}").unwrap_or(resto.len());
        assert!(
            resto[..fim].contains("exigir_app_destravado"),
            "{nome} ({}) não chama exigir_app_destravado antes de mexer na cópia do banco",
            caminho.display()
        );
    }
}

#[test]
fn toda_query_sqlx_usa_sql_literal_com_bind() {
    let chamada = Regex::new(r"sqlx::(?:query|query_as|query_scalar|query_with|raw_sql)(?:::<[^(]*>)?\(").unwrap();
    let mut violacoes = Vec::new();
    for (arquivo, texto) in fontes() {
        for achado in chamada.find_iter(&texto) {
            let argumento = texto[achado.end()..].trim_start();
            let literal = argumento.starts_with('"') || argumento.starts_with("r\"") || argumento.starts_with("r#\"");
            let constante_sql = argumento.starts_with("SQL_")
                || argumento.starts_with("crate::avulsos::SQL_")
                || argumento.starts_with("crate::contas::SQL_")
                || argumento.starts_with("sqlx::AssertSqlSafe");
            // `concat!` de literais é resolvido em compilação — só aparece nos testes de PRAGMA do db.
            // Constantes `SQL_*` são strings literais compiladas e compartilhadas com testes de EXPLAIN.
            if !literal && !argumento.starts_with("concat!(") && !constante_sql {
                violacoes.push(format!("{}:{}", arquivo.display(), linha_de(&texto, achado.start())));
            }
        }
    }
    assert!(violacoes.is_empty(), "SQL que não é literal (use `?` + .bind): {violacoes:#?}");
}

/// O limite global de trabalho pesado tem dono: `concorrencia.rs` (2 vagas), `extracao` (workers e lote) e,
/// para rede, `conversor` e `portfolio` (cada um com o limite próprio de requisições). Semáforo novo em
/// outro arquivo é um segundo "2" que o resto do app não enxerga.
#[test]
fn semaforo_novo_so_nos_donos_do_limite() {
    const DONOS: [&str; 5] = [
        "src/concorrencia.rs",
        "src/extracao/mod.rs",
        "src/extracao/pool.rs",
        "src/conversor/mod.rs",
        "src/portfolio/mod.rs",
    ];
    let mut violacoes = Vec::new();
    for (arquivo, texto) in fontes() {
        let caminho = arquivo.to_string_lossy().replace('\\', "/");
        if caminho.ends_with("src/seguranca/guardioes.rs") || DONOS.iter().any(|d| caminho.ends_with(d)) {
            continue;
        }
        for (posicao, _) in texto.match_indices("Semaphore::new(") {
            violacoes.push(format!("{caminho}:{}", linha_de(&texto, posicao)));
        }
    }
    assert!(
        violacoes.is_empty(),
        "Semaphore::new fora dos donos do limite — reaproveite `concorrencia::bloqueante_com_vaga` ou `ExtracaoState::semaforo_lote()`: {violacoes:?}"
    );
}

#[test]
fn nenhum_format_monta_sql() {
    let sql_formatado =
        Regex::new(r#"format!\(\s*"[^"]*\b(SELECT\s|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|\sWHERE\s)"#)
            .unwrap();
    let mut violacoes = Vec::new();
    for (arquivo, texto) in fontes() {
        let caminho = arquivo.to_string_lossy().replace('\\', "/");
        for achado in sql_formatado.find_iter(&texto) {
            // Exceção única: a contagem por tabela da conferência do banco cifrado (nome vindo de `sqlite_master` e
            // validado por `identificador_seguro`). O gate de `protecao::guardioes` trava quem pode usá-la.
            let linha = texto[achado.start()..].lines().next().unwrap_or_default();
            if caminho.ends_with("/src/protecao/banco_cifrado.rs") && linha.contains("SELECT COUNT(*) FROM") {
                continue;
            }
            violacoes.push(format!("{}:{}", arquivo.display(), linha_de(&texto, achado.start())));
        }
    }
    assert!(violacoes.is_empty(), "format! montando SQL (use `?` + .bind): {violacoes:#?}");
}

// ── Proteção (P10 item 1): robustez e erro tipado ───────────────────────────

/// Fontes de produção de `src/protecao/`. Arquivo `tests*.rs` é só de teste; nos demais, o que vem depois do
/// primeiro `#[cfg(test)]` (os testes ficam no fim do arquivo) não conta.
fn fontes_da_protecao() -> Vec<(String, String)> {
    fontes()
        .into_iter()
        .filter_map(|(arquivo, texto)| {
            let caminho = arquivo.to_string_lossy().replace('\\', "/");
            let nome = arquivo.file_name()?.to_string_lossy().into_owned();
            if !caminho.contains("/src/protecao/") || nome.starts_with("tests") {
                return None;
            }
            let producao = texto.split("#[cfg(test)]").next().unwrap_or_default().to_owned();
            Some((caminho, producao))
        })
        .collect()
}

/// Linhas com `.unwrap()`, `.expect(`, `panic!`, `unreachable!`, `todo!` ou `unimplemented!`.
fn achados_de_panico(texto: &str) -> Vec<usize> {
    let proibido = Regex::new(r"\.unwrap\(\)|\.expect\(|\b(?:panic|unreachable|todo|unimplemented)!").unwrap();
    proibido.find_iter(texto).map(|achado| linha_de(texto, achado.start())).collect()
}

/// Linhas de `#[tauri::command]` cuja assinatura não devolve `Result<_, ProtecaoErro>`.
fn comandos_sem_erro_tipado(texto: &str) -> Vec<usize> {
    let comando =
        Regex::new(r"(?s)#\[tauri::command[^\]]*\]\s*(?:pub(?:\([a-z]+\))?\s+)?(?:async\s+)?fn\s+\w+([^{]*)\{")
            .unwrap();
    comando
        .captures_iter(texto)
        .filter(|c| {
            let assinatura = &c[1];
            !(assinatura.contains("-> Result<") && assinatura.trim_end().ends_with("ProtecaoErro>"))
        })
        .map(|c| linha_de(texto, c.get(0).map_or(0, |m| m.start())))
        .collect()
}

#[test]
fn protecao_sem_unwrap_expect_panic() {
    let violacoes: Vec<String> = fontes_da_protecao()
        .iter()
        .flat_map(|(arquivo, texto)| {
            achados_de_panico(texto).into_iter().map(move |linha| format!("{arquivo}:{linha}"))
        })
        .collect();
    assert!(
        violacoes.is_empty(),
        "unwrap/expect/panic em código de produção da Proteção — devolva `ProtecaoErro`: {violacoes:#?}"
    );
}

#[test]
fn protecao_comandos_devolvem_erro_tipado() {
    let violacoes: Vec<String> = fontes_da_protecao()
        .iter()
        .flat_map(|(arquivo, texto)| {
            comandos_sem_erro_tipado(texto).into_iter().map(move |linha| format!("{arquivo}:{linha}"))
        })
        .collect();
    assert!(violacoes.is_empty(), "comando da Proteção sem `Result<_, ProtecaoErro>`: {violacoes:#?}");
}

/// O vermelho dos dois guardiões: contra rascunhos ruins eles têm de acusar; contra o bom, não.
#[test]
fn guardioes_da_protecao_acusam_o_rascunho_ruim_e_aceitam_o_bom() {
    let ruim = "fn a() {\n    let x = leitura().unwrap();\n    let y = leitura().expect(\"x\");\n    panic!(\"x\");\n    todo!();\n}\n";
    assert_eq!(achados_de_panico(ruim), vec![2, 3, 4, 5]);
    assert!(achados_de_panico("fn a() { leitura().unwrap_or_default(); b.expect_err(\"x\"); }").is_empty());

    let comando_ruim =
        "#[tauri::command]\npub async fn protecao_status(db: State<'_, Db>) -> Result<Dto, String> {\n}\n";
    assert_eq!(comandos_sem_erro_tipado(comando_ruim), vec![1]);
    let sem_result = "#[tauri::command]\nfn protecao_x() -> u8 {\n}\n";
    assert_eq!(comandos_sem_erro_tipado(sem_result), vec![1]);
    let comando_bom =
        "#[tauri::command]\npub async fn protecao_status(db: State<'_, Db>) -> Result<Dto, ProtecaoErro> {\n}\n";
    assert!(comandos_sem_erro_tipado(comando_bom).is_empty());
}

fn corpo_da_funcao<'a>(texto: &'a str, nome_fn: &str) -> &'a str {
    let padrao = format!("fn {nome_fn}(");
    let inicio = texto.find(&padrao).unwrap_or_else(|| panic!("função {nome_fn} não encontrada"));
    let resto = &texto[inicio..];
    let abre = resto.find('{').unwrap_or_else(|| panic!("abertura da função {nome_fn} não encontrada"));
    let bytes = resto.as_bytes();
    let mut profundidade = 0usize;
    let mut dentro_de_texto = false;
    let mut fim = abre;
    let mut i = abre;
    while i < bytes.len() {
        let c = bytes[i];
        if dentro_de_texto {
            if c == b'\\' {
                i += 1;
            } else if c == b'"' {
                dentro_de_texto = false;
            }
        } else if c == b'"' {
            dentro_de_texto = true;
        } else if c == b'{' {
            profundidade += 1;
        } else if c == b'}' {
            profundidade = profundidade.saturating_sub(1);
            if profundidade == 0 {
                fim = i + 1;
                break;
            }
        }
        i += 1;
    }
    &resto[abre..fim]
}

#[test]
fn as_quatro_funcoes_que_gravam_hash_do_pin_seguram_a_tentativas() {
    let fontes = fontes();
    let (_, mod_texto) = fontes
        .iter()
        .find(|(p, _)| {
            let s = p.to_string_lossy().replace('\\', "/");
            s.ends_with("/src/seguranca/mod.rs")
        })
        .expect("seguranca/mod.rs");
    let (_, recup_texto) = fontes
        .iter()
        .find(|(p, _)| {
            let s = p.to_string_lossy().replace('\\', "/");
            s.ends_with("/src/seguranca/recuperacao.rs")
        })
        .expect("seguranca/recuperacao.rs");

    let mod_limpo = crate::protecao::guardioes::sem_testes(mod_texto);
    let recup_limpo = crate::protecao::guardioes::sem_testes(recup_texto);

    for nome in ["definir_seguranca", "desativar_seguranca"] {
        let corpo = corpo_da_funcao(&mod_limpo, nome);
        assert!(
            corpo.contains("TENTATIVAS.lock().await"),
            "{nome} em seguranca/mod.rs deve segurar TENTATIVAS.lock().await"
        );
    }

    for nome in ["gerar_recuperacao", "desativar_recuperacao"] {
        let corpo = corpo_da_funcao(&recup_limpo, nome);
        assert!(
            corpo.contains("TENTATIVAS.lock().await"),
            "{nome} em seguranca/recuperacao.rs deve segurar TENTATIVAS.lock().await"
        );
    }
}
