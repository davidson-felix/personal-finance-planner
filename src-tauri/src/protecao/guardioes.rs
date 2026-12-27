//! Guardiões de logs da Proteção (P6 item 11): leem o código-fonte e capturam o `tracing` de verdade para
//! reprovar qualquer caminho que deixe dinheiro, CPF/CNPJ, PIN, frase, chave ou caminho de pasta num log.
//! Os de panic e erro tipado ficam em `seguranca/guardioes.rs`; aqui é só o que sai para log e para a tela.

use std::io::Write;
use std::sync::{Arc, Mutex};

use regex::Regex;

use crate::seguranca::guardioes::{fontes, linha_de};

/// Nomes que, citados num log, carregam segredo ou dado pessoal. Literal «PIN» solto em texto não conta:
/// só o identificador (`pin`, `%pin`) e a captura inline (`{pin}`).
const PROIBIDOS: &str = "pin|senha|senha_nova|senha_atual|frase|frase_senha|chave|segredo|hash|salt|token|cpf|cnpj|valor|valores|centavos|saldo|caminho|caminhos";

/// Troca por linhas em branco o que vem depois de `#[cfg(test)]` (módulo, função, `use`), para o número das
/// linhas continuar valendo. Cortar no primeiro `#[cfg(test)]` perderia o resto de arquivos com uma função
/// de teste no meio (`Senha::de`).
pub(crate) fn sem_testes(texto: &str) -> String {
    let marca = "#[cfg(test)]";
    let bytes = texto.as_bytes();
    let mut saida = String::with_capacity(texto.len());
    let mut cursor = 0;
    while let Some(achado) = texto[cursor..].find(marca) {
        let inicio = cursor + achado;
        saida.push_str(&texto[cursor..inicio]);
        let mut fim = inicio + marca.len();
        // O item vai até o `;` (use) ou até o `}` que fecha o primeiro `{`.
        let mut profundidade = 0usize;
        let mut dentro_de_texto = false;
        let mut i = fim;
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
            } else if c == b';' && profundidade == 0 {
                fim = i + 1;
                break;
            }
            i += 1;
        }
        if i >= bytes.len() {
            fim = bytes.len();
        }
        saida.extend(texto[inicio..fim].chars().filter(|c| *c == '\n'));
        cursor = fim;
    }
    saida.push_str(&texto[cursor..]);
    saida
}

/// Fontes de produção de `protecao/`, `seguranca/` e `db/mod.rs`, sem testes e sem os próprios guardiões.
fn fontes_de_producao() -> Vec<(String, String)> {
    fontes()
        .into_iter()
        .filter_map(|(arquivo, texto)| {
            let caminho = arquivo.to_string_lossy().replace('\\', "/");
            let nome = arquivo.file_name()?.to_string_lossy().into_owned();
            let na_frente = caminho.contains("/src/protecao/")
                || caminho.contains("/src/seguranca/")
                || caminho.ends_with("/src/db/mod.rs");
            if !na_frente || nome.starts_with("tests") || nome == "guardioes.rs" {
                return None;
            }
            Some((caminho, sem_testes(&texto)))
        })
        .collect()
}

/// `(início, fim)` de cada chamada `tracing::nivel!( … )`, com o parêntese fechado de verdade (texto entre
/// aspas não conta).
fn chamadas_de_log(texto: &str) -> Vec<(usize, usize)> {
    let abertura = Regex::new(r"\b(?:tracing::)?(?:trace|debug|info|warn|error)!\s*\(").unwrap();
    let bytes = texto.as_bytes();
    abertura
        .find_iter(texto)
        .map(|achado| {
            let mut profundidade = 0usize;
            let mut dentro_de_texto = false;
            let mut i = achado.end() - 1;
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
                } else if c == b'(' {
                    profundidade += 1;
                } else if c == b')' {
                    profundidade -= 1;
                    if profundidade == 0 {
                        break;
                    }
                }
                i += 1;
            }
            (achado.start(), (i + 1).min(bytes.len()))
        })
        .collect()
}

/// Separa a chamada em texto entre aspas e o resto (o resto é o que o Rust avalia: campos e argumentos).
fn separar_texto_e_codigo(chamada: &str) -> (String, String) {
    let (mut texto, mut codigo) = (String::new(), String::new());
    let mut dentro_de_texto = false;
    let mut caracteres = chamada.chars();
    while let Some(c) = caracteres.next() {
        match (dentro_de_texto, c) {
            (true, '\\') => {
                texto.push(c);
                if let Some(proximo) = caracteres.next() {
                    texto.push(proximo);
                }
            }
            (true, '"') => dentro_de_texto = false,
            (true, _) => texto.push(c),
            (false, '"') => dentro_de_texto = true,
            (false, _) => codigo.push(c),
        }
    }
    (texto, codigo)
}

/// Por que uma chamada de log é proibida; `None` quando está limpa.
fn motivo_do_log(chamada: &str) -> Option<String> {
    let (texto, codigo) = separar_texto_e_codigo(chamada);
    let identificador = Regex::new(&format!(r"\b(?:{PROIBIDOS})\b")).unwrap();
    if let Some(achado) = identificador.find(&codigo) {
        return Some(format!("cita `{}` nos argumentos", achado.as_str()));
    }
    let captura = Regex::new(&format!(r"\{{\s*(?:{PROIBIDOS})\b")).unwrap();
    if let Some(achado) = captura.find(&texto) {
        return Some(format!("captura `{}` no texto", achado.as_str()));
    }
    let reais = Regex::new(r"R\$|\d,\d{2}\b").unwrap();
    if reais.is_match(&texto) {
        return Some("escreve valor em reais no texto".to_owned());
    }
    let cpf = Regex::new(r"\d{3}\.?\d{3}\.?\d{3}-?\d{2}").unwrap();
    let cnpj = Regex::new(r"\d{2}\.?\d{3}\.?\d{3}/\d{4}-?\d{2}").unwrap();
    if cpf.is_match(&texto) || cnpj.is_match(&texto) {
        return Some("escreve CPF ou CNPJ no texto".to_owned());
    }
    None
}

/// Linhas com `println!`, `eprintln!`, `print!`, `eprint!` ou `dbg!`.
fn achados_de_saida_direta(texto: &str) -> Vec<usize> {
    let saida = Regex::new(r"\b(?:println|eprintln|print|eprint|dbg)!\s*[(\[{]").unwrap();
    saida.find_iter(texto).map(|achado| linha_de(texto, achado.start())).collect()
}

/// `pin`, `senha*`, `frase*` ou `chave*` declarados como `String`/`&str`: o segredo só trafega em `Senha`,
/// que mascara o `Debug` e zera a memória.
fn segredos_em_texto_puro(texto: &str) -> Vec<usize> {
    let declarado =
        Regex::new(r"\b(?:pin|senha\w*|frase\w*|chave\w*)\s*:\s*(?:Option<\s*)?&?\s*(?:'\w+\s+)?(?:str|String)\b")
            .unwrap();
    declarado.find_iter(texto).map(|achado| linha_de(texto, achado.start())).collect()
}

#[test]
fn protecao_e_seguranca_nao_imprimem_direto() {
    let violacoes: Vec<String> = fontes_de_producao()
        .iter()
        .flat_map(|(arquivo, texto)| {
            achados_de_saida_direta(texto).into_iter().map(move |linha| format!("{arquivo}:{linha}"))
        })
        .collect();
    assert!(
        violacoes.is_empty(),
        "println/dbg em código de produção — use `tracing` com código, não valor: {violacoes:#?}"
    );
}

#[test]
fn nenhum_tracing_do_modulo_protecao_recebe_senha_ou_caminho_do_usuario() {
    let mut chamadas_vistas = 0;
    let mut violacoes = Vec::new();
    for (arquivo, texto) in fontes_de_producao() {
        for (inicio, fim) in chamadas_de_log(&texto) {
            chamadas_vistas += 1;
            if let Some(motivo) = motivo_do_log(&texto[inicio..fim]) {
                violacoes.push(format!("{arquivo}:{} {motivo}", linha_de(&texto, inicio)));
            }
        }
    }
    // Um guardião que não acha nada para olhar passaria sempre: hoje há mais de uma dezena de chamadas.
    assert!(chamadas_vistas >= 10, "o guardião só encontrou {chamadas_vistas} chamadas de log");
    assert!(violacoes.is_empty(), "log com dado sensível: {violacoes:#?}");
}

#[test]
fn segredo_so_trafega_como_senha_no_codigo_de_producao() {
    let violacoes: Vec<String> = fontes_de_producao()
        .iter()
        .flat_map(|(arquivo, texto)| {
            segredos_em_texto_puro(texto).into_iter().map(move |linha| format!("{arquivo}:{linha}"))
        })
        .collect();
    assert!(violacoes.is_empty(), "PIN, frase ou chave em String/&str — use `Senha`: {violacoes:#?}");
}

/// Linhas com semáforo próprio, `block_on(` ou `std::sync::Mutex` (importado ou escrito por extenso).
fn achados_de_ordem(texto: &str) -> Vec<(usize, &'static str)> {
    let regras = [
        (r"\bSemaphore::new\(", "Semaphore::new: o limite de vagas é de `concorrencia.rs`"),
        (r"\bblock_on\(", "block_on em código chamado pela UI (R-C5)"),
        (r"std::sync::(?:Mutex\b|\{[^}]*\bMutex\b)", "std::sync::Mutex: use `tokio::sync::Mutex` (R-C3)"),
    ];
    let mut achados = Vec::new();
    for (padrao, motivo) in regras {
        for achado in Regex::new(padrao).unwrap().find_iter(texto) {
            achados.push((linha_de(texto, achado.start()), motivo));
        }
    }
    achados.sort_unstable();
    achados
}

/// P10 item 10 (R-C2, R-C3, R-C5): a ordem das travas não se decide com um semáforo novo, um `block_on` na
/// thread da UI nem um `std::sync::Mutex` que atravesse `.await`. **Exceção única e conferida:** o campo
/// `pastas_afetadas` de `ProtecaoState` (`status.rs`) é um `std::sync::Mutex<Vec<String>>` de trava curta, que
/// nunca atravessa `.await` (o clippy `await_holding_lock` do portão garante); mover para `tokio` não ganharia nada.
#[test]
fn protecao_sem_semaforo_proprio_block_on_nem_mutex_std() {
    let mut violacoes = Vec::new();
    for (arquivo, texto) in fontes_de_producao().iter().filter(|(arquivo, _)| arquivo.contains("/src/protecao/")) {
        let linhas: Vec<&str> = texto.lines().collect();
        for (linha, motivo) in achados_de_ordem(texto) {
            let linha_do_achado = linhas.get(linha - 1).copied().unwrap_or_default();
            let excecao = arquivo.ends_with("/protecao/status.rs")
                && motivo.starts_with("std::sync::Mutex")
                && linha_do_achado.contains("pastas_afetadas: std::sync::Mutex<Vec<String>>");
            if !excecao {
                violacoes.push(format!("{arquivo}:{linha} {motivo}"));
            }
        }
    }
    assert!(violacoes.is_empty(), "ordem das travas: {violacoes:#?}");
}

#[test]
fn guardiao_de_ordem_acusa_o_rascunho_ruim_e_aceita_o_bom() {
    // O nome do semáforo vem de `format!` para este arquivo não acusar a si mesmo no guardião de `seguranca`.
    let ruim = format!(
        "use std::sync::Mutex;\nuse std::sync::{{Arc, Mutex}};\nfn a() {{ let s = {}::new(2); rt.block_on(f()); }}\nstatic X: std::sync::Mutex<u8> = x;\n",
        "Semaphore"
    );
    let achados: Vec<usize> = achados_de_ordem(&ruim).iter().map(|(linha, _)| *linha).collect();
    assert_eq!(achados, vec![1, 2, 3, 3, 4]);
    let bom = "use tokio::sync::Mutex;\nuse std::sync::Arc;\nfn a() { concorrencia::bloqueante_com_vaga(f).await; }\n";
    assert!(achados_de_ordem(bom).is_empty());
}

/// Onde `AssertSqlSafe` aparece em código de produção e o que cada uso recebe. Gate de SQL do item 9: o
/// `PRAGMA … user_version = N` e a contagem por tabela não aceitam `bind`, então só `banco_cifrado.rs` monta SQL, e só
/// com um `i64` (`sql_versao_do_usuario`) ou um identificador validado (`sql_de_contagem`). Texto de usuário não entra.
fn achados_de_sql_dinamico(arquivo: &str, texto: &str) -> Vec<(usize, String)> {
    let uso = Regex::new(r"AssertSqlSafe\(\s*([A-Za-z_:]+\(?)").unwrap();
    let mut achados = Vec::new();
    for captura in uso.captures_iter(texto) {
        let inicio = captura.get(0).map_or(0, |m| m.start());
        let argumento = captura.get(1).map_or("", |m| m.as_str());
        let linha = linha_de(texto, inicio);
        if !arquivo.ends_with("/protecao/banco_cifrado.rs") {
            achados.push((linha, format!("`AssertSqlSafe` fora de banco_cifrado.rs: {argumento}")));
        } else if argumento != "sql_versao_do_usuario(" && argumento != "sql_de_contagem" {
            achados.push((
                linha,
                format!("`AssertSqlSafe` só aceita sql_versao_do_usuario(i64) ou sql_de_contagem: {argumento}"),
            ));
        }
    }
    if arquivo.ends_with("/protecao/banco_cifrado.rs") {
        for obrigatorio in ["fn sql_versao_do_usuario(versao: i64) -> String", "identificador_seguro(tabela).then("] {
            if !texto.contains(obrigatorio) {
                achados.push((1, format!("faltou `{obrigatorio}`: o SQL dinâmico perdeu a trava de tipo")));
            }
        }
    }
    achados
}

#[test]
fn sql_dinamico_so_em_banco_cifrado_e_so_com_inteiro_ou_identificador_validado() {
    let mut violacoes = Vec::new();
    for (arquivo, texto) in fontes() {
        let caminho = arquivo.to_string_lossy().replace('\\', "/");
        let nome = arquivo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if nome == "guardioes.rs" || nome.starts_with("tests") {
            continue;
        }
        for (linha, motivo) in achados_de_sql_dinamico(&caminho, &sem_testes(&texto)) {
            violacoes.push(format!("{caminho}:{linha} {motivo}"));
        }
    }
    assert!(violacoes.is_empty(), "SQL dinâmico fora do gate: {violacoes:#?}");
}

#[test]
fn guardiao_de_sql_dinamico_acusa_o_rascunho_ruim_e_aceita_o_bom() {
    let banco = "/x/src/protecao/banco_cifrado.rs";
    let bom = "fn sql_versao_do_usuario(versao: i64) -> String { format!(\"PRAGMA x.user_version = {versao}\") }\n\
               fn sql_contagem(tabela: &str) -> Option<String> { identificador_seguro(tabela).then(|| String::new()) }\n\
               fn f() { sqlx::query(sqlx::AssertSqlSafe(sql_versao_do_usuario(v))); sqlx::query_scalar(sqlx::AssertSqlSafe(sql_de_contagem)); }";
    assert!(achados_de_sql_dinamico(banco, bom).is_empty());

    let texto_de_usuario =
        format!("{bom}\nfn g() {{ sqlx::query(sqlx::AssertSqlSafe(format!(\"SELECT {{nome}}\"))); }}");
    assert_eq!(achados_de_sql_dinamico(banco, &texto_de_usuario).len(), 1, "format! com texto solto no arquivo certo");
    let outro_arquivo = "fn g() { sqlx::query(sqlx::AssertSqlSafe(sql_versao_do_usuario(1))); }";
    assert_eq!(achados_de_sql_dinamico("/x/src/contas/mod.rs", outro_arquivo).len(), 1, "fora de banco_cifrado.rs");
    let sem_trava = "fn f() { sqlx::query(sqlx::AssertSqlSafe(sql_de_contagem)); }";
    assert_eq!(achados_de_sql_dinamico(banco, sem_trava).len(), 2, "sem o i64 nem o identificador validado");
}

/// Remoção de arquivo em `protecao/`. O apagar de cópias em claro é o comando mais destrutivo da frente, então em
/// `copias_claras.rs` só existe um `remove_file` (dentro de `remover_arquivo`), um `remove_dir` (a pasta datada do
/// banco que acabou de sair) e `remover(…)` só recebe o caminho do banco ou um satélite vindos da lista. Em nenhum
/// arquivo de `protecao/` há `remove_dir_all`.
fn achados_de_remocao(arquivo: &str, texto: &str) -> Vec<(usize, String)> {
    let mut achados = Vec::new();
    for achado in Regex::new(r"\bremove_dir_all\b").unwrap().find_iter(texto) {
        achados.push((linha_de(texto, achado.start()), "remove_dir_all em protecao/".to_owned()));
    }
    if !arquivo.ends_with("/protecao/copias_claras.rs") {
        return achados;
    }
    let chamadas = |padrao: &str| -> Vec<(usize, String)> {
        Regex::new(padrao)
            .unwrap()
            .captures_iter(texto)
            .map(|c| (linha_de(texto, c.get(0).map_or(0, |m| m.start())), c[1].trim().to_owned()))
            .collect()
    };
    let arquivos = chamadas(r"\bremove_file\(([^)]*)\)");
    if arquivos.len() != 1 || arquivos[0].1 != "alvo" {
        achados.push((arquivos.first().map_or(1, |a| a.0), "só um remove_file, com `alvo`, em remover_arquivo".into()));
    }
    let pastas = chamadas(r"\bremove_dir\(([^)]*)\)");
    if pastas.len() != 1 || pastas[0].1 != "pasta" || !texto.contains("copia.caminho.parent()") {
        achados.push((pastas.first().map_or(1, |a| a.0), "só um remove_dir, com a pasta do banco listado".into()));
    }
    for (linha, argumento) in chamadas(r"\bremover\(([^)]*)\)") {
        if argumento != "&copia.caminho" && argumento != "satelite" {
            achados.push((linha, format!("remover({argumento}): só o banco ou um satélite da lista")));
        }
    }
    achados
}

#[test]
fn remocao_de_arquivo_so_em_copias_claras_e_so_com_caminho_da_lista() {
    let mut violacoes = Vec::new();
    let mut viu_o_modulo = false;
    for (arquivo, texto) in fontes_de_producao().iter().filter(|(arquivo, _)| arquivo.contains("/src/protecao/")) {
        viu_o_modulo |= arquivo.ends_with("/protecao/copias_claras.rs");
        for (linha, motivo) in achados_de_remocao(arquivo, texto) {
            violacoes.push(format!("{arquivo}:{linha} {motivo}"));
        }
    }
    assert!(viu_o_modulo, "o guardião não olhou copias_claras.rs");
    assert!(violacoes.is_empty(), "remoção fora do contrato das cópias em claro: {violacoes:#?}");
}

#[test]
fn guardiao_de_remocao_acusa_o_rascunho_ruim_e_aceita_o_bom() {
    let modulo = "/x/src/protecao/copias_claras.rs";
    let bom = "fn remover_arquivo(alvo: &Path) -> R { std::fs::remove_file(alvo) }\n\
               fn f() { remover(&copia.caminho); remover(satelite); let _ = std::fs::remove_dir(pasta); copia.caminho.parent(); }";
    assert!(achados_de_remocao(modulo, bom).is_empty());

    let caminho_montado = bom.replace("remover(satelite)", "remover(&dados.join(nome))");
    assert_eq!(achados_de_remocao(modulo, &caminho_montado).len(), 1, "caminho que não veio da lista");
    let segundo = format!("{bom}\nfn g() {{ std::fs::remove_file(outro); }}");
    assert_eq!(achados_de_remocao(modulo, &segundo).len(), 1, "um segundo remove_file");
    let pasta_inteira = format!("{bom}\nfn h() {{ std::fs::remove_dir_all(x); }}");
    assert_eq!(
        achados_de_remocao("/x/src/protecao/disco.rs", &pasta_inteira).len(),
        1,
        "remove_dir_all em qualquer arquivo"
    );
    assert!(achados_de_remocao("/x/src/protecao/disco.rs", bom).is_empty(), "outros arquivos têm suas regras");
}

/// Chave do banco em texto comum no heap. A chave em texto só deve trafegar protegida por `Zeroizing`.
/// Em `banco_cifrado.rs`:
/// (a) nenhuma `fn` com retorno `-> String` ou `-> Option<String>` cujo corpo chame `.literal()` ou `.texto_hex()`;
/// (b) nenhum `format!(` que receba `.literal()` ou `.texto_hex()`;
/// (c) `get_password()` só pode aparecer embrulhado: a linha ou a seguinte contém `Zeroizing`;
/// (d) `.bind(` com `literal`: no máximo 1 chamada (ponto único documentado de `exportar_para`), qualquer chamada adicional é reprovada.
fn achados_de_chave_em_texto(arquivo: &str, texto: &str) -> Vec<(usize, String)> {
    let mut achados = Vec::new();
    if !arquivo.ends_with("/protecao/banco_cifrado.rs") {
        return achados;
    }

    let bytes = texto.as_bytes();

    // (a) nenhuma `fn` com retorno `-> String` ou `-> Option<String>` cujo corpo chame `.literal()` ou `.texto_hex()`
    let re_fn = Regex::new(r"\bfn\s+([a-zA-Z0-9_]+)").unwrap();
    for achado in re_fn.find_iter(texto) {
        let fn_start = achado.start();
        let Some(abertura_paren) = texto[achado.end()..].find('(').map(|idx| achado.end() + idx) else {
            continue;
        };
        let mut profundidade_paren = 0usize;
        let mut dentro_de_texto = false;
        let mut i = abertura_paren;
        let mut fechamento_paren = None;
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
            } else if c == b'(' {
                profundidade_paren += 1;
            } else if c == b')' {
                profundidade_paren -= 1;
                if profundidade_paren == 0 {
                    fechamento_paren = Some(i + 1);
                    break;
                }
            }
            i += 1;
        }
        let Some(fechamento_paren) = fechamento_paren else {
            continue;
        };
        let Some(abertura_corpo) = texto[fechamento_paren..].find('{').map(|idx| fechamento_paren + idx) else {
            continue;
        };
        if let Some(pos_ponto_e_virgula) = texto[fechamento_paren..].find(';') {
            if fechamento_paren + pos_ponto_e_virgula < abertura_corpo {
                continue;
            }
        }
        let retorno_parte = &texto[fechamento_paren..abertura_corpo];
        let mut eh_string = false;
        if let Some(pos_seta) = retorno_parte.find("->") {
            let depois_seta = retorno_parte[pos_seta + 2..].trim();
            let tipo = depois_seta.split_whitespace().take_while(|w| *w != "where").collect::<Vec<_>>().join("");
            if tipo == "String" || tipo == "Option<String>" {
                eh_string = true;
            }
        }
        if !eh_string {
            continue;
        }

        let mut profundidade_corpo = 0usize;
        dentro_de_texto = false;
        i = abertura_corpo;
        let mut fechamento_corpo = None;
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
                profundidade_corpo += 1;
            } else if c == b'}' {
                profundidade_corpo -= 1;
                if profundidade_corpo == 0 {
                    fechamento_corpo = Some(i + 1);
                    break;
                }
            }
            i += 1;
        }
        let Some(fechamento_corpo) = fechamento_corpo else {
            continue;
        };
        let corpo = &texto[abertura_corpo..fechamento_corpo];
        if corpo.contains(".literal()") || corpo.contains(".texto_hex()") {
            achados.push((
                linha_de(texto, fn_start),
                "função com retorno `-> String` ou `-> Option<String>` chama `.literal()` ou `.texto_hex()`".to_owned(),
            ));
        }
    }

    // (b) nenhum `format!(` que receba `.literal()` ou `.texto_hex()`
    let abertura_format = Regex::new(r"\bformat!\s*\(").unwrap();
    for achado in abertura_format.find_iter(texto) {
        let mut profundidade = 0usize;
        let mut dentro_de_texto = false;
        let mut i = achado.end() - 1;
        let mut format_fim = achado.end();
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
            } else if c == b'(' {
                profundidade += 1;
            } else if c == b')' {
                profundidade -= 1;
                if profundidade == 0 {
                    format_fim = i + 1;
                    break;
                }
            }
            i += 1;
        }
        let chamada = &texto[achado.start()..format_fim];
        if chamada.contains(".literal()") || chamada.contains(".texto_hex()") {
            achados.push((
                linha_de(texto, achado.start()),
                "`format!` não pode receber `.literal()` nem `.texto_hex()`".to_owned(),
            ));
        }
    }

    // (c) `get_password()` só pode aparecer embrulhado: a linha ou a seguinte contém `Zeroizing`
    let re_get_password = Regex::new(r"\bget_password\s*\(\)").unwrap();
    let linhas: Vec<&str> = texto.lines().collect();
    for achado in re_get_password.find_iter(texto) {
        let num_linha = linha_de(texto, achado.start());
        let idx = num_linha.saturating_sub(1);
        let linha_atual = linhas.get(idx).copied().unwrap_or_default();
        let linha_seguinte = linhas.get(idx + 1).copied().unwrap_or_default();
        if !linha_atual.contains("Zeroizing") && !linha_seguinte.contains("Zeroizing") {
            achados.push((num_linha, "`get_password()` deve ter `Zeroizing` na mesma linha ou na seguinte".to_owned()));
        }
    }

    // (d) `.bind(` com `literal`: no máximo 1 chamada (ponto único documentado de `exportar_para`), qualquer chamada adicional é reprovada
    let re_bind_literal = Regex::new(r"\.bind\s*\([^)]*\bliteral\b").unwrap();
    let binds: Vec<usize> = re_bind_literal.find_iter(texto).map(|m| linha_de(texto, m.start())).collect();
    if binds.len() > 1 {
        for linha in &binds[1..] {
            achados.push((
                *linha,
                "segundo `.bind` com `literal`: o resíduo em String só é aceito no ponto documentado".to_owned(),
            ));
        }
    }

    achados.sort_by_key(|(linha, _)| *linha);
    achados
}

#[test]
fn chave_do_banco_em_texto_so_trafega_em_zeroizing() {
    let mut violacoes = Vec::new();
    let mut viu_o_modulo = false;
    let re_bind_literal = Regex::new(r"\.bind\s*\([^)]*\bliteral\b").unwrap();
    for (arquivo, texto) in fontes_de_producao().iter().filter(|(arquivo, _)| arquivo.contains("/src/protecao/")) {
        if arquivo.ends_with("/protecao/banco_cifrado.rs") {
            viu_o_modulo = true;
            for (linha, motivo) in achados_de_chave_em_texto(arquivo, texto) {
                violacoes.push(format!("{arquivo}:{linha} {motivo}"));
            }
            let binds = re_bind_literal.find_iter(texto).count();
            assert_eq!(binds, 1, "esperado exatamente 1 .bind com literal em banco_cifrado.rs");
            assert!(
                texto.contains("não dá para zerar daqui"),
                "o resíduo do bind da chave deve estar documentado em banco_cifrado.rs"
            );
        }
    }
    assert!(viu_o_modulo, "o guardião não olhou banco_cifrado.rs");
    assert!(violacoes.is_empty(), "chave do banco em texto comum fora de Zeroizing: {violacoes:#?}");
}

#[test]
fn guardiao_de_chave_em_texto_acusa_o_rascunho_ruim_e_aceita_o_bom() {
    let modulo = "/x/src/protecao/banco_cifrado.rs";
    let bom = "fn valor_do_pragma(&self) -> Zeroizing<String> { self.literal() }\n\
               fn f() { let senha = entry.get_password().map(Zeroizing::new); }\n\
               fn g() { let s = format!(\"x\"); }";
    assert!(achados_de_chave_em_texto(modulo, bom).is_empty(), "rascunho bom deve passar");

    let bom_c2 = "fn e() {\n    let x = entry.get_password();\n    let z = Zeroizing::new(x);\n}";
    assert!(achados_de_chave_em_texto(modulo, bom_c2).is_empty(), "Zeroizing na linha seguinte passa");

    let ruim_a1 = format!("{bom}\nfn a(&self) -> String {{ self.literal().to_string() }}");
    assert_eq!(achados_de_chave_em_texto(modulo, &ruim_a1).len(), 1, "fn com -> String chamando .literal()");

    let ruim_a2 = format!("{bom}\nfn b(&self) -> Option<String> {{ Some(self.texto_hex().to_string()) }}");
    assert_eq!(achados_de_chave_em_texto(modulo, &ruim_a2).len(), 1, "fn com -> Option<String> chamando .texto_hex()");

    let ruim_b1 = format!("{bom}\nfn c(&self) {{ format!(\"{{}}\", self.literal().as_str()); }}");
    assert_eq!(achados_de_chave_em_texto(modulo, &ruim_b1).len(), 1, "format! recebendo .literal()");

    let ruim_b2 = format!("{bom}\nfn d(&self) {{ format!(\"{{}}\", self.texto_hex().as_str()); }}");
    assert_eq!(achados_de_chave_em_texto(modulo, &ruim_b2).len(), 1, "format! recebendo .texto_hex()");

    let ruim_c = format!("{bom}\nfn e() {{\n    let x = entry.get_password();\n    let y = 1;\n}}");
    assert_eq!(achados_de_chave_em_texto(modulo, &ruim_c).len(), 1, "get_password() sem Zeroizing");

    let ruim_d = format!("{bom}\nfn h() {{\n    q.bind(literal.as_str());\n    q.bind(literal.as_str());\n}}");
    assert_eq!(achados_de_chave_em_texto(modulo, &ruim_d).len(), 1, "um segundo .bind(literal.as_str())");

    assert!(achados_de_chave_em_texto("/x/src/protecao/disco.rs", &ruim_a1).is_empty(), "outro arquivo é ignorado");
}

/// T-G2: o detector acusa valor em reais (com e sem símbolo), CPF, CNPJ, PIN e frase.
#[test]
fn guardiao_de_log_acusa_valor_em_reais_cpf_cnpj_pin_e_frase() {
    let ruins = [
        r#"tracing::warn!("pin errado: {pin}")"#.to_owned(),
        r#"tracing::info!(frase = %frase, "conferindo")"#.to_owned(),
        r#"warn!(origem = "pin", caminho = ?caminho, "falha")"#.to_owned(),
        format!(r#"tracing::error!("saldo de {} negativo")"#, reais()),
        r#"tracing::error!("saldo de 1234,56 negativo")"#.to_owned(),
        format!(r#"tracing::debug!("titular {}")"#, cpf()),
        format!(r#"tracing::debug!("empresa {}")"#, cnpj()),
        r#"tracing::warn!(valor, "falha")"#.to_owned(),
    ];
    for ruim in ruins {
        assert!(motivo_do_log(&ruim).is_some(), "devia acusar: {ruim}");
    }
}

/// T-G3: controle de falso positivo — código, data e contagem passam.
#[test]
fn guardiao_de_log_nao_acusa_codigo_data_nem_contagem() {
    let bons = [
        r#"tracing::warn!(origem = "pin", %detalhe, "falha ao conferir o PIN")"#,
        r#"tracing::warn!(codigo = erro.codigo, "varredura de pastas sincronizadas falhou")"#,
        r#"tracing::warn!(origem = "io", tipo = ?erro.kind(), "falha interna na Proteção")"#,
        r#"tracing::warn!("afinidade da janela não pegou (pedida {afinidade}, lida {lida})")"#,
        r#"tracing::info!("pasta_sincronizada_onedrive")"#,
        r#"tracing::info!("verificado em 2026-10-15T12:00:00.000Z")"#,
        r#"tracing::info!("camadas: 8 de 8")"#,
    ];
    for bom in bons {
        assert_eq!(motivo_do_log(bom), None, "não devia acusar: {bom}");
    }
}

/// Os outros três guardiões (saída direta, segredo em texto puro, fechamento da chamada) contra rascunhos.
#[test]
fn guardioes_de_saida_segredo_e_chamada_acusam_o_rascunho_ruim_e_aceitam_o_bom() {
    assert_eq!(achados_de_saida_direta("fn a() {\n    println!(\"x\");\n    dbg!(y);\n}\n"), vec![2, 3]);
    assert!(achados_de_saida_direta("fn a() { reprintln(); sprint_x(); }").is_empty());

    assert_eq!(segredos_em_texto_puro("fn a(pin: &str, frase: Option<String>, chave: &'a str) {}"), vec![1, 1, 1]);
    assert!(segredos_em_texto_puro("fn a(pin: Option<Senha>, frase: Senha, pinos: u8) {}").is_empty());

    // A chamada fecha no parêntese certo mesmo com `)` dentro do texto.
    let texto = "a(); tracing::warn!(\"fecha ) aqui\", x = f(1)); depois(pin);";
    let chamadas = chamadas_de_log(texto);
    assert_eq!(chamadas.len(), 1);
    assert_eq!(&texto[chamadas[0].0..chamadas[0].1], "tracing::warn!(\"fecha ) aqui\", x = f(1))");
}

#[test]
fn sem_testes_tira_o_teste_e_mantem_o_resto_e_as_linhas() {
    let texto = "fn a() {}\n#[cfg(test)]\nfn de() { \"}\"; }\nfn b() { println!(\"x\"); }\n#[cfg(test)]\nmod tests {\n    fn c() { dbg!(1); }\n}\nfn d() {}\n";
    let limpo = sem_testes(texto);
    assert_eq!(limpo.lines().count(), texto.lines().count());
    assert!(limpo.contains("fn a()") && limpo.contains("fn b()") && limpo.contains("fn d()"));
    assert!(!limpo.contains("fn de") && !limpo.contains("dbg!") && !limpo.contains("fn c"));
    assert_eq!(achados_de_saida_direta(&limpo), vec![4]);
}

// ── Captura de verdade ──────────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Default)]
struct Captura(Arc<Mutex<Vec<u8>>>);

impl Write for Captura {
    fn write(&mut self, dados: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(dados);
        Ok(dados.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Roda `f` com um `tracing` que escreve num buffer e devolve o texto logado.
fn logado_durante(f: impl FnOnce()) -> String {
    let captura = Captura::default();
    let escritor = captura.clone();
    let assinante = tracing_subscriber::fmt()
        .with_writer(move || escritor.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .finish();
    tracing::subscriber::with_default(assinante, f);
    let bytes = captura.0.lock().unwrap().clone();
    String::from_utf8_lossy(&bytes).into_owned()
}

// Os textos fictícios são montados em tempo de execução: a trava anti-vazamento barra `R$` com número e CPF
// escritos por extenso, e nenhum arquivo do repositório deve ter essa forma.
fn reais() -> String {
    format!("R{} 1.234,56", '$')
}

fn cpf() -> String {
    format!("{}-09", ["123", "456", "789"].join("."))
}

fn cnpj() -> String {
    format!("{}/0001-95", ["12", "345", "678"].join("."))
}

/// Texto que uma falha de verdade carregaria: PIN, dinheiro, CPF, caminho de pasta do usuário e frase.
fn segredos() -> [String; 5] {
    ["4827".to_owned(), reais(), cpf(), "Perfis".to_owned(), "frase-do-backup".to_owned()]
}

fn texto_de_segredos() -> String {
    format!("PIN 4827 saldo {} cpf {} em C:\\Perfis\\Teste\\planejador.db frase-do-backup", reais(), cpf())
}

fn sem_segredo(onde: &str, texto: &str) {
    for segredo in segredos() {
        assert!(!texto.contains(&segredo), "{onde} vazou `{segredo}`: {texto}");
    }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime de teste")
}

#[test]
fn conversao_de_erro_nao_leva_o_texto_de_origem_nem_para_o_log_nem_para_a_tela() {
    use crate::protecao::erro::ProtecaoErro;

    let sqlx_erro = sqlx::Error::Protocol(texto_de_segredos());
    let io_erro = std::io::Error::other(texto_de_segredos());
    let join_erro =
        runtime().block_on(async { tokio::spawn(async { panic!("{}", texto_de_segredos()) }).await }).unwrap_err();

    let mut devolvidos = Vec::new();
    let log = logado_durante(|| {
        devolvidos.push(ProtecaoErro::from(sqlx_erro));
        devolvidos.push(ProtecaoErro::from(io_erro));
        devolvidos.push(ProtecaoErro::from(join_erro));
    });

    // Sem log nenhum o teste provaria pouco: cada conversão registra o fato.
    assert_eq!(log.matches("falha interna na Proteção").count(), 3, "log capturado: {log}");
    sem_segredo("o log", &log);
    for erro in devolvidos {
        sem_segredo("o erro devolvido à tela", &serde_json::to_string(&erro).unwrap());
    }
}

#[test]
fn pin_errado_nao_deixa_o_pin_no_log() {
    use crate::protecao::apoio_de_teste::pool_migrado;
    use crate::protecao::autorizacao::exigir_pin;
    use crate::seguranca::{definir_seguranca, Parametros, SegurancaDefinir, Senha};

    let rt = runtime();
    let parametros = Parametros { iteracoes: 1_000, espera_senha_errada: std::time::Duration::ZERO };
    let pool = rt.block_on(async {
        let pool = pool_migrado(1).await;
        let dados = SegurancaDefinir { senha_nova: Senha::de("4827"), senha_atual: None };
        definir_seguranca(&pool, dados, &parametros).await.expect("PIN de teste grava");
        pool
    });

    let mut resultado = None;
    let log = logado_durante(|| {
        resultado = Some(rt.block_on(exigir_pin(&pool, Some(Senha::de("9999")), &parametros)));
    });
    let erro = resultado.expect("rodou").expect_err("PIN errado recusa");
    assert_eq!(erro.codigo, "PIN_INCORRETO");
    sem_segredo("o log", &log);
    assert!(!log.contains("9999"), "o log vazou o PIN digitado: {log}");
}

#[test]
fn senha_nao_mostra_caracteres_no_debug_de_nenhum_dto() {
    use crate::protecao::contrato::{ExportarBackupCifradoDto, TestarBackupCifradoDto};

    let frase = "frase-do-backup-Zx9!";
    let exportar: ExportarBackupCifradoDto =
        serde_json::from_str(&format!(r#"{{"fraseSenha":"{frase}"}}"#)).expect("DTO de exportar");
    let testar: TestarBackupCifradoDto =
        serde_json::from_str(&format!(r#"{{"nome":"a.planbak","fraseSenha":"{frase}"}}"#)).expect("DTO de testar");
    for (nome, simples, bonito) in [
        ("exportar", format!("{exportar:?}"), format!("{exportar:#?}")),
        ("testar", format!("{testar:?}"), format!("{testar:#?}")),
    ] {
        for saida in [simples, bonito] {
            assert!(!saida.contains(frase), "{nome}: a frase apareceu no Debug: {saida}");
            assert!(!saida.contains("Zx9"), "{nome}: pedaço da frase no Debug: {saida}");
            assert!(saida.contains("Senha(***)"), "{nome}: sem a máscara: {saida}");
        }
    }
}

#[test]
fn nenhum_atalho_global_registrado() {
    let lib = sem_testes(include_str!("../lib.rs"));
    assert!(!lib.contains("global_shortcut"));
    assert!(!lib.contains("atalho_global"));
}
