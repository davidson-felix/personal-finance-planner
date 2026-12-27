//! Dicionário de fornecedores usado para classificar arquivos em entidades
//! (Energia, Água, Aluguel, ...) e para os filtros de ruído/anulação.
//!
//! [`Dicionario::exemplo`] espelha `dicionario.exemplo.json` do app original
//! e ainda é usado pelo scanner puro (testes, Passo 4). A partir do Passo 5
//! o dicionário "de verdade" mora no SQLite (`dic_entidades`/`dic_aliases`/
//! `dic_listas`, já criadas na migration `0001_init.sql`): [`semear_se_vazio`]
//! copia `exemplo()` para lá na primeira execução (mesma filosofia do
//! `carregarDicionario()` original, que copiava `dicionario.exemplo.json`
//! para `data/dicionario.json` — só que sem arquivo solto) e [`carregar`] lê
//! de volta as três tabelas.

use sqlx::SqlitePool;
use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};

#[derive(Debug, Clone)]
pub struct Entidade {
    pub nome: String,
    pub categoria: String,
    pub aliases: Vec<String>,
}

type EntidadeAliases = (String, Vec<Vec<String>>);
type AliasesTokenizados = Vec<EntidadeAliases>;

#[derive(Debug, Clone)]
pub struct Dicionario {
    /// chave da entidade -> Entidade
    pub entidades: BTreeMap<String, Entidade>,
    pub marcadores_pagamento: Vec<String>,
    pub tokens_ruido: Vec<String>,
    pub frases_nao_conta: Vec<String>,
    pub extensoes_aceitas: Vec<String>,
    pub marcadores_anulada: Vec<String>,
    #[doc(hidden)]
    pub(crate) re_pagamento: Arc<OnceLock<Option<regex::Regex>>>,
    #[doc(hidden)]
    pub(crate) frases_nao_conta_norm: Arc<OnceLock<Vec<String>>>,
    #[doc(hidden)]
    pub(crate) aliases_tokenizados: Arc<OnceLock<AliasesTokenizados>>,
}

impl Dicionario {
    pub fn casa_pagamento(&self, t: &str) -> bool {
        self.re_pagamento
            .get_or_init(|| {
                if self.marcadores_pagamento.is_empty() {
                    return None; // `\b(?:)\b` casaria tudo
                }
                let alt = self.marcadores_pagamento.iter().map(|m| regex::escape(m)).collect::<Vec<_>>().join("|");
                regex::Regex::new(&format!(r"\b(?:{alt})\b"))
                    .map_err(|e| tracing::error!("marcadores inválidos: {e}"))
                    .ok()
            })
            .as_ref()
            .is_some_and(|re| re.is_match(t))
    }

    pub fn eh_nao_conta(&self, nome_completo: &str) -> bool {
        let t = crate::scanner::normalizacao::sem_acento(nome_completo);
        let frases = self.frases_nao_conta_norm.get_or_init(|| {
            self.frases_nao_conta.iter().map(|f| crate::scanner::normalizacao::sem_acento(f)).collect()
        });
        frases.iter().any(|f| t.contains(f.as_str()))
    }

    fn aliases_tokenizados(&self) -> &[EntidadeAliases] {
        self.aliases_tokenizados.get_or_init(|| {
            self.entidades
                .iter()
                .map(|(chave, entidade)| {
                    let aliases = entidade
                        .aliases
                        .iter()
                        .map(|alias| crate::scanner::normalizacao::tokenizar(alias))
                        .filter(|partes| !partes.is_empty())
                        .collect();
                    (chave.clone(), aliases)
                })
                .collect()
        })
    }

    /// Casa os tokens (já normalizados por `normalizacao::tokenizar`) contra
    /// os aliases pré-tokenizados das entidades (inclusive aliases compostos separados por espaço).
    /// Porte de `classificarEntidade` — `scanner.js:282-290`.
    pub fn classificar_entidade(&self, tokens: &[String]) -> Option<(&str, &Entidade)> {
        for (chave, aliases) in self.aliases_tokenizados() {
            if aliases.iter().any(|partes| partes_casam_tokens(partes, tokens)) {
                if let Some((k, entidade)) = self.entidades.get_key_value(chave) {
                    return Some((k.as_str(), entidade));
                }
            }
        }
        None
    }

    /// Espelha `dicionario.exemplo.json` do app de referência (concessionárias
    /// comuns no Brasil) — não contém nenhum dado pessoal do usuário.
    pub fn exemplo() -> Self {
        let entidade = |nome: &str, categoria: &str, aliases: &[&str]| Entidade {
            nome: nome.to_string(),
            categoria: categoria.to_string(),
            aliases: aliases.iter().map(|s| s.to_string()).collect(),
        };
        let s = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();

        let mut entidades = BTreeMap::new();
        entidades.insert(
            "energia".to_string(),
            entidade(
                "Energia",
                "Energia",
                &["light", "luz", "enel", "cemig", "copel", "energisa", "equatorial", "celesc"],
            ),
        );
        entidades.insert("gas".to_string(), entidade("Gás", "Gás", &["naturgy", "comgas", "gas"]));
        entidades.insert(
            "agua".to_string(),
            entidade("Água", "Água", &["agua", "sabesp", "copasa", "saneamento", "corsan"]),
        );
        entidades.insert(
            "telecom".to_string(),
            entidade("Telecom", "Telecom", &["claro", "vivo", "tim", "oi", "internet", "banda", "larga", "net"]),
        );
        entidades.insert("aluguel".to_string(), entidade("Aluguel", "Moradia", &["aluguel", "locacao"]));
        entidades.insert("condominio".to_string(), entidade("Condomínio", "Moradia", &["condominio"]));
        entidades.insert("iptu".to_string(), entidade("IPTU", "Impostos", &["iptu"]));
        entidades.insert(
            "ipva".to_string(),
            entidade("IPVA", "Veículo", &["ipva", "detran", "crlv", "crlve", "licenciamento"]),
        );
        entidades.insert("seguro_auto".to_string(), entidade("Seguro do carro", "Veículo", &["seguro"]));
        entidades.insert("clube_exemplo".to_string(), entidade("Clube Exemplo", "Seguro Exemplo", &["clube exemplo"]));
        entidades.insert("multa".to_string(), entidade("Multa", "Veículo", &["multa"]));
        entidades.insert(
            "plano_saude".to_string(),
            entidade("Plano de saúde", "Saúde", &["unimed", "amil", "bradesco saude", "sulamerica", "hapvida"]),
        );
        entidades.insert("odonto".to_string(), entidade("Odontológico", "Saúde", &["odonto", "dentista"]));
        entidades.insert(
            "academia".to_string(),
            entidade("Academia", "Academia", &["academia", "gym", "smartfit", "totalpass"]),
        );
        entidades.insert(
            "educacao".to_string(),
            entidade("Educação", "Educação", &["fies", "faculdade", "curso", "mensalidade"]),
        );
        entidades.insert(
            "financiamento".to_string(),
            entidade("Financiamento", "Financiamento", &["financiamento", "amortizacao", "prestacao"]),
        );
        entidades.insert("emprestimo".to_string(), entidade("Empréstimo", "Empréstimo", &["emprestimo"]));
        entidades.insert(
            "cartao".to_string(),
            entidade("Cartão", "Cartão", &["cartao", "nubank", "itau", "santander", "picpay"]),
        );
        entidades.insert(
            "streaming".to_string(),
            entidade("Streaming", "Assinaturas", &["netflix", "spotify", "disney", "prime", "hbo"]),
        );
        entidades.insert(
            "pets".to_string(),
            entidade(
                "Pets",
                "Pets",
                &["pet", "pets", "racao", "sache", "petshop", "petz", "cobasi", "veterinario"],
            ),
        );

        Dicionario {
            entidades,
            marcadores_pagamento: s(&[
                "pago",
                "paga",
                "pagos",
                "pagas",
                "quitado",
                "quitada",
                "recibo",
                "comprovante",
                "comnprovante",
            ]),
            tokens_ruido: s(&[
                "boleto",
                "fatura",
                "comprovante",
                "comnprovante",
                "recibo",
                "2via",
                "via",
                "pago",
                "paga",
                "pagos",
                "pagas",
                "quitado",
                "quitada",
                "de",
                "do",
                "da",
                "dos",
                "das",
                "e",
                "em",
                "no",
                "na",
                "para",
                "com",
                "parcela",
                "cota",
                "referente",
                "proporcional",
                "pro",
                "rata",
                "die",
            ]),
            frases_nao_conta: s(&[
                "video",
                "contrato",
                "termo de responsabilidade",
                "aviso",
                "reserva de viagem",
                "__EXC_CONTRACHEQUE_ELETRONICO__",
                "inspecao",
                "exame",
                "controle financeiro",
                "renovacao",
                "revisao",
                "manual",
                "orcamento",
                "declaracao",
                "certidao",
            ]),
            extensoes_aceitas: s(&[".pdf", ".jpg", ".jpeg", ".png", ".webp", ".docx", ".doc"]),
            marcadores_anulada: s(&["anulada", "anulado", "zerada", "zerado", "cancelada", "cancelado"]),
            re_pagamento: Arc::new(OnceLock::new()),
            frases_nao_conta_norm: Arc::new(OnceLock::new()),
            aliases_tokenizados: Arc::new(OnceLock::new()),
        }
    }
}

const LISTAS: [&str; 5] =
    ["marcadores_pagamento", "tokens_ruido", "frases_nao_conta", "extensoes_aceitas", "marcadores_anulada"];

fn partes_casam_tokens(partes: &[String], tokens: &[String]) -> bool {
    !partes.is_empty()
        && tokens.windows(partes.len()).any(|janela| janela.iter().zip(partes.iter()).all(|(t, p)| t == p))
}

/// Copia [`Dicionario::exemplo`] para `dic_entidades`/`dic_aliases`/
/// `dic_listas` só se `dic_entidades` ainda estiver vazia — mesma filosofia
/// de "semear na primeira execução" do `carregarDicionario()` original
/// (`scanner.js:32-44`), agora contra o banco em vez de um arquivo solto.
/// Chamado uma vez em `db::conectar()`, depois das migrations rodarem.
/// Banco já semeado só recebe as entidades do exemplo cuja chave ainda não
/// existe (ex.: o Clube Exemplo); as existentes e as listas ficam como estão.
pub async fn semear_se_vazio(pool: &SqlitePool) -> Result<(), String> {
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM dic_entidades").fetch_one(pool).await.map_err(|e| e.to_string())?;
    if total > 0 {
        return acrescentar_entidades_novas(pool).await;
    }

    let dic = Dicionario::exemplo();
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    for (chave, entidade) in &dic.entidades {
        sqlx::query("INSERT INTO dic_entidades (chave, nome, categoria) VALUES (?, ?, ?)")
            .bind(chave)
            .bind(&entidade.nome)
            .bind(&entidade.categoria)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

        for alias in &entidade.aliases {
            sqlx::query("INSERT INTO dic_aliases (entidade_chave, alias) VALUES (?, ?)")
                .bind(chave)
                .bind(alias)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    let listas: [&Vec<String>; 5] = [
        &dic.marcadores_pagamento,
        &dic.tokens_ruido,
        &dic.frases_nao_conta,
        &dic.extensoes_aceitas,
        &dic.marcadores_anulada,
    ];
    for (lista, valores) in LISTAS.iter().zip(listas) {
        for valor in valores {
            sqlx::query("INSERT INTO dic_listas (lista, valor) VALUES (?, ?)")
                .bind(*lista)
                .bind(valor)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().await.map_err(|e| e.to_string())
}

async fn acrescentar_entidades_novas(pool: &SqlitePool) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for (chave, entidade) in &Dicionario::exemplo().entidades {
        let inserida = sqlx::query("INSERT OR IGNORE INTO dic_entidades (chave, nome, categoria) VALUES (?, ?, ?)")
            .bind(chave)
            .bind(&entidade.nome)
            .bind(&entidade.categoria)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .rows_affected();
        if inserida == 0 {
            continue;
        }
        for alias in &entidade.aliases {
            sqlx::query("INSERT OR IGNORE INTO dic_aliases (entidade_chave, alias) VALUES (?, ?)")
                .bind(chave)
                .bind(alias)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().await.map_err(|e| e.to_string())
}

/// Lê o dicionário de volta do SQLite. Porte, com a origem trocada, do que
/// era só `JSON.parse(fs.readFileSync(...))` no original.
pub async fn carregar(pool: &SqlitePool) -> Result<Dicionario, String> {
    let entidades_rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT chave, nome, categoria FROM dic_entidades")
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;

    let mut entidades: BTreeMap<String, Entidade> = BTreeMap::new();
    for (chave, nome, categoria) in entidades_rows {
        entidades.insert(chave, Entidade { nome, categoria, aliases: Vec::new() });
    }

    let aliases_rows: Vec<(String, String)> = sqlx::query_as("SELECT entidade_chave, alias FROM dic_aliases")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
    for (entidade_chave, alias) in aliases_rows {
        if let Some(entidade) = entidades.get_mut(&entidade_chave) {
            entidade.aliases.push(alias);
        }
    }

    let listas_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT lista, valor FROM dic_listas").fetch_all(pool).await.map_err(|e| e.to_string())?;

    let mut marcadores_pagamento = Vec::new();
    let mut tokens_ruido = Vec::new();
    let mut frases_nao_conta = Vec::new();
    let mut extensoes_aceitas = Vec::new();
    let mut marcadores_anulada = Vec::new();
    for (lista, valor) in listas_rows {
        match lista.as_str() {
            "marcadores_pagamento" => marcadores_pagamento.push(valor),
            "tokens_ruido" => tokens_ruido.push(valor),
            "frases_nao_conta" => frases_nao_conta.push(valor),
            "extensoes_aceitas" => extensoes_aceitas.push(valor),
            "marcadores_anulada" => marcadores_anulada.push(valor),
            _ => {}
        }
    }

    completar_extensoes(&mut extensoes_aceitas);

    Ok(Dicionario {
        entidades,
        marcadores_pagamento,
        tokens_ruido,
        frases_nao_conta,
        extensoes_aceitas,
        marcadores_anulada,
        re_pagamento: Arc::new(OnceLock::new()),
        frases_nao_conta_norm: Arc::new(OnceLock::new()),
        aliases_tokenizados: Arc::new(OnceLock::new()),
    })
}

fn completar_extensoes(extensoes_aceitas: &mut Vec<String>) {
    if !extensoes_aceitas.is_empty() {
        for ext in &[".docx", ".doc"] {
            if !extensoes_aceitas.iter().any(|e| e.eq_ignore_ascii_case(ext)) {
                extensoes_aceitas.push(ext.to_string());
            }
        }
    }
}

/// Compartilhada com o guardião de `EXPLAIN` em `db::tests` (PK de `dic_listas`).
pub(crate) const SQL_EXTENSOES_ACEITAS: &str = "SELECT valor FROM dic_listas WHERE lista = 'extensoes_aceitas'";

pub async fn extensoes_aceitas(pool: &SqlitePool) -> Result<Vec<String>, String> {
    let mut v: Vec<String> =
        sqlx::query_scalar(SQL_EXTENSOES_ACEITAS).fetch_all(pool).await.map_err(|e| e.to_string())?;
    completar_extensoes(&mut v);
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn extensoes_aceitas_bate_com_dicionario_carregado() {
        let pool = pool_migrado().await;
        semear_se_vazio(&pool).await.expect("semear não deve falhar");

        let mut do_dic = carregar(&pool).await.unwrap().extensoes_aceitas;
        let mut direto = extensoes_aceitas(&pool).await.unwrap();

        assert!(!direto.is_empty());
        assert!(direto.iter().any(|e| e == ".docx"));
        assert!(direto.iter().any(|e| e == ".doc"));
        do_dic.sort();
        direto.sort();
        assert_eq!(direto, do_dic);
    }

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn semear_se_vazio_popula_entidades_aliases_e_listas() {
        let pool = pool_migrado().await;

        semear_se_vazio(&pool).await.expect("semear não deve falhar");

        let total_entidades: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM dic_entidades").fetch_one(&pool).await.unwrap();
        let total_aliases: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM dic_aliases").fetch_one(&pool).await.unwrap();
        let total_listas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM dic_listas").fetch_one(&pool).await.unwrap();

        let exemplo = Dicionario::exemplo();
        assert_eq!(total_entidades as usize, exemplo.entidades.len());
        assert_eq!(total_aliases as usize, exemplo.entidades.values().map(|e| e.aliases.len()).sum::<usize>());
        assert!(total_listas > 0);
    }

    #[tokio::test]
    async fn semear_se_vazio_e_idempotente() {
        let pool = pool_migrado().await;

        semear_se_vazio(&pool).await.expect("primeira chamada não deve falhar");
        semear_se_vazio(&pool).await.expect("segunda chamada não deve falhar nem duplicar");

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM dic_entidades").fetch_one(&pool).await.unwrap();
        assert_eq!(total as usize, Dicionario::exemplo().entidades.len());
    }

    #[tokio::test]
    async fn carregar_depois_de_semear_devolve_dicionario_equivalente_ao_exemplo() {
        let pool = pool_migrado().await;
        semear_se_vazio(&pool).await.expect("semear não deve falhar");

        let dic = carregar(&pool).await.expect("carregar não deve falhar");

        // [REGRESSAO] mesma propriedade do dicionário hardcoded: light e luz
        // continuam caindo na mesma entidade depois do round-trip pelo banco.
        let a = dic.classificar_entidade(&["light".to_string()]);
        let b = dic.classificar_entidade(&["luz".to_string()]);
        assert_eq!(a.map(|(c, _)| c), b.map(|(c, _)| c));

        assert_eq!(dic.entidades.len(), Dicionario::exemplo().entidades.len());
        assert!(dic.extensoes_aceitas.contains(&".pdf".to_string()));
        assert!(dic.extensoes_aceitas.contains(&".docx".to_string()));
        assert!(dic.marcadores_anulada.contains(&"anulada".to_string()));
    }

    #[tokio::test]
    async fn carregar_com_banco_vazio_devolve_dicionario_vazio_sem_falhar() {
        let pool = pool_migrado().await;

        let dic = carregar(&pool).await.expect("carregar não deve falhar mesmo sem seed");

        assert!(dic.entidades.is_empty());
        assert!(dic.classificar_entidade(&["light".to_string()]).is_none());
    }

    #[test]
    fn light_e_luz_sao_a_mesma_entidade() {
        // [REGRESSAO] scanner.test.js — sem o alias, o mês contaria energia
        // duas vezes (uma fatura "Luz", um comprovante "Light").
        let dic = Dicionario::exemplo();
        let a = dic.classificar_entidade(&["light".to_string()]);
        let b = dic.classificar_entidade(&["luz".to_string()]);
        let (chave_a, _) = a.expect("light deve casar");
        let (chave_b, _) = b.expect("luz deve casar");
        assert_eq!(chave_a, chave_b);
        assert_eq!(chave_a, "energia");
    }

    #[test]
    fn token_desconhecido_nao_casa() {
        let dic = Dicionario::exemplo();
        assert!(dic.classificar_entidade(&["xyzabc".to_string()]).is_none());
    }

    #[test]
    fn classificar_entidade_retorna_referencia_sem_clone() {
        let dic = Dicionario::exemplo();
        let tokens = vec!["light".to_string()];
        let (chave, entidade) = dic.classificar_entidade(&tokens).expect("deve encontrar light");
        let esperado = &dic.entidades["energia"];
        assert_eq!(chave, "energia");
        assert!(std::ptr::eq(entidade, esperado));
    }

    #[test]
    fn classificar_entidade_cacheia_aliases_tokenizados_uma_unica_vez() {
        let dic = Dicionario::exemplo();
        assert!(dic.aliases_tokenizados.get().is_none(), "cache nasce vazio (preguiçoso)");

        let t1 = crate::scanner::normalizacao::tokenizar("Fatura Bradesco Saude");
        assert_eq!(dic.classificar_entidade(&t1).map(|(c, _)| c), Some("plano_saude"));
        let ptr_primeira = dic.aliases_tokenizados.get().expect("cache preenchido").as_ptr();

        let t2 = crate::scanner::normalizacao::tokenizar("Conta de luz");
        assert_eq!(dic.classificar_entidade(&t2).map(|(c, _)| c), Some("energia"));
        let ptr_segunda = dic.aliases_tokenizados.get().expect("cache mantido").as_ptr();
        assert_eq!(ptr_primeira, ptr_segunda, "aliases pré-tokenizados são reutilizados sem realocar");
    }

    #[cfg(test)]
    fn casa_pagamento_antigo(t: &str, marcadores: &[String]) -> bool {
        marcadores.iter().any(|m| {
            let re = regex::Regex::new(&format!(r"\b{}\b", regex::escape(m))).unwrap();
            re.is_match(t)
        })
    }

    #[test]
    fn casa_pagamento_equivalente_ao_oraculo() {
        let mut dic = Dicionario::exemplo();
        dic.marcadores_pagamento.push("pago(a)".to_string());
        dic.re_pagamento = Arc::new(OnceLock::new());

        let corpus = [
            "Fatura paga",
            "pagamento", // não casa
            "Recibo",
            "recibo de aluguel",
            "Comprovante de Quitação",
            "quitação",
            "fatura quitada",
            "algo com pago(a) aqui",
            "outro caso qualquer",
            "",
        ];

        for item in corpus {
            let t = crate::scanner::normalizacao::sem_acento(item);
            let esperado = casa_pagamento_antigo(&t, &dic.marcadores_pagamento);
            let obtido = dic.casa_pagamento(&t);
            assert_eq!(obtido, esperado, "falha para item '{item}' (normalizado '{t}')");
        }

        // Teste com lista vazia -> false
        let mut dic_vazio = Dicionario::exemplo();
        dic_vazio.marcadores_pagamento.clear();
        dic_vazio.re_pagamento = Arc::new(OnceLock::new());
        assert!(!dic_vazio.casa_pagamento("Fatura paga"));
        assert!(!dic_vazio.casa_pagamento(""));
    }

    // Fatura do clube de exemplo classifica em Seguro Exemplo.
    #[test]
    fn fatura_do_clube_exemplo_e_seguro_exemplo() {
        let dic = Dicionario::exemplo();
        let tokens: Vec<String> = ["fatura", "clube", "exemplo", "dez25"].iter().map(|s| s.to_string()).collect();
        let (chave, entidade) = dic.classificar_entidade(&tokens).expect("o Clube Exemplo deveria ser reconhecido");
        assert_eq!(chave, "clube_exemplo");
        assert_eq!(entidade.nome, "Clube Exemplo");
        assert_eq!(entidade.categoria, "Seguro Exemplo");
    }

    // Banco já semeado recebe entidade nova do exemplo sem alterar as existentes.
    #[tokio::test]
    async fn banco_ja_semeado_recebe_entidade_nova_do_exemplo_sem_mexer_nas_existentes() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO dic_entidades (chave, nome, categoria) VALUES ('energia', 'Luz de casa', 'Casa')")
            .execute(&pool)
            .await
            .unwrap();

        semear_se_vazio(&pool).await.expect("semear não deve falhar");
        semear_se_vazio(&pool).await.expect("a segunda chamada não deve duplicar");

        let dic = carregar(&pool).await.unwrap();
        let clube = dic.entidades.get("clube_exemplo").expect("o Clube Exemplo deveria entrar no banco já semeado");
        assert_eq!(clube.categoria, "Seguro Exemplo");
        assert_eq!(clube.aliases, vec!["clube exemplo".to_string()]);
        let energia = dic.entidades.get("energia").unwrap();
        assert_eq!((energia.nome.as_str(), energia.categoria.as_str()), ("Luz de casa", "Casa"));
        assert!(energia.aliases.is_empty(), "entidade existente não ganha alias do exemplo");
    }

    // [REGRESSAO] B2-VG-3: alias composto com espaço ("bradesco saude") nunca casava tokens separados.
    #[test]
    fn alias_composto_com_espaco_casa_sequencia_contigua_sem_falsos_positivos() {
        let dic = Dicionario::exemplo();
        let tokens = crate::scanner::normalizacao::tokenizar("Fatura Bradesco Saude OUT26");
        let (chave, entidade) =
            dic.classificar_entidade(&tokens).expect("alias composto 'bradesco saude' deve classificar plano_saude");
        assert_eq!(chave, "plano_saude");
        assert_eq!(entidade.categoria, "Saúde");

        // "bradesco" isolado ou fora de ordem não deve casar plano_saude
        let so_bradesco = crate::scanner::normalizacao::tokenizar("Fatura Bradesco OUT26");
        assert!(dic.classificar_entidade(&so_bradesco).is_none());
        let invertido = crate::scanner::normalizacao::tokenizar("Saude Bradesco OUT26");
        assert!(dic.classificar_entidade(&invertido).is_none());
    }

    #[tokio::test]
    async fn gastos_de_pets_classificam_em_pets() {
        let dic = Dicionario::exemplo();
        for exemplo in ["Racao pet pago", "Sache pet pago", "Racao Petz"] {
            let tokens = crate::scanner::normalizacao::tokenizar(exemplo);
            let (chave, entidade) = dic
                .classificar_entidade(&tokens)
                .unwrap_or_else(|| panic!("'{exemplo}' deveria classificar em pets"));
            assert_eq!(chave, "pets");
            assert_eq!(entidade.nome, "Pets");
            assert_eq!(entidade.categoria, "Pets");
        }

        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO dic_entidades (chave, nome, categoria) VALUES ('energia', 'Energia', 'Energia')")
            .execute(&pool)
            .await
            .unwrap();
        semear_se_vazio(&pool).await.unwrap();
        let carregado = carregar(&pool).await.unwrap();
        let pets = carregado.entidades.get("pets").expect("pets deve ser semeada em banco existente");
        assert_eq!(pets.categoria, "Pets");
    }
}
