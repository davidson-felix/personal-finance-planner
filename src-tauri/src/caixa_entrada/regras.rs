//! Regras aprendidas (`caixa_regras`) e consultas ao histórico de movimentos.

use super::decisao::{TipoRegra, Visto};
use super::nome::{chave_destinatario, eh_nome_seguro, CARACTERES_PROIBIDOS};
use sqlx::SqlitePool;
use std::collections::hash_map::Entry;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct Regra {
    pub chave: String,
    pub nome: String,
    pub tipo: TipoRegra,
}

/// Só movimentos que valem: `mover` ainda não desfeito. Macro (e não
/// `format!`) para o SQL continuar literal, montado em compilação.
macro_rules! movimento_ativo {
    () => {
        "operacao = 'mover' AND id NOT IN \
         (SELECT movimento_desfeito_id FROM caixa_movimentos WHERE operacao = 'desfazer')"
    };
}
pub(crate) use movimento_ativo;

type LinhaRegra = (String, String, String, Option<String>);

/// Regra exata; senão a de maior prefixo, só em fronteira de palavra
/// ("corretora dtvm" vale para "corretora dtvm ltda", "titular" não vale para "titulares").
pub fn resolver<'a>(regras: &'a [Regra], chave: &str) -> Option<&'a Regra> {
    if let Some(r) = regras.iter().find(|r| r.chave == chave) {
        return Some(r);
    }
    regras
        .iter()
        .filter(|r| chave.strip_prefix(r.chave.as_str()).is_some_and(|resto| resto.starts_with(' ')))
        .max_by_key(|r| r.chave.len())
}

pub async fn listar(pool: &SqlitePool) -> Result<Vec<Regra>, String> {
    let linhas: Vec<LinhaRegra> =
        sqlx::query_as("SELECT destinatario_chave, destinatario_nome, tipo, categoria FROM caixa_regras")
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
    Ok(linhas
        .into_iter()
        .map(|(chave, nome, tipo, categoria)| Regra {
            chave,
            nome,
            tipo: match (tipo.as_str(), categoria) {
                ("gasto", Some(c)) => TipoRegra::Gasto { categoria: c },
                _ => TipoRegra::NaoGasto,
            },
        })
        .collect())
}

/// A categoria vira nome de pasta: mesma regra de tamanho do Extrato e nada
/// que o Windows recuse como nome.
pub(crate) fn categoria_valida(categoria: &str) -> Result<String, String> {
    let c = categoria.trim();
    if c.is_empty() {
        return Err("escolha uma categoria".into());
    }
    if let Some(erro) = crate::avulsos::categoria_fora_da_regra(c) {
        return Err(erro.into());
    }
    if !eh_nome_seguro(c) {
        let proibidos: Vec<String> = CARACTERES_PROIBIDOS.iter().map(char::to_string).collect();
        return Err(format!(
            "a categoria vira nome de pasta: sem {}, sem ponto no fim e sem nomes reservados do Windows",
            proibidos.join(" ")
        ));
    }
    Ok(c.to_string())
}

pub async fn gravar(pool: &SqlitePool, nome_exibicao: &str, tipo: &TipoRegra) -> Result<(), String> {
    let chave = chave_destinatario(nome_exibicao);
    if chave.is_empty() {
        return Err("destinatário ilegível: não dá para lembrar".into());
    }
    let (tipo_txt, categoria) = match tipo {
        TipoRegra::Gasto { categoria } => ("gasto", Some(categoria_valida(categoria)?)),
        TipoRegra::NaoGasto => ("nao_gasto", None),
    };
    sqlx::query(
        "INSERT INTO caixa_regras (destinatario_chave, destinatario_nome, tipo, categoria) VALUES (?, ?, ?, ?) \
         ON CONFLICT(destinatario_chave) DO UPDATE SET destinatario_nome = excluded.destinatario_nome, \
           tipo = excluded.tipo, categoria = excluded.categoria, \
           alterada_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    )
    .bind(&chave)
    .bind(nome_exibicao.trim())
    .bind(tipo_txt)
    .bind(categoria)
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

pub async fn maior_pago(pool: &SqlitePool, chave: &str) -> Result<Option<i64>, String> {
    sqlx::query_scalar(concat!(
        "SELECT MAX(valor_centavos) FROM caixa_movimentos WHERE ",
        movimento_ativo!(),
        " AND tipo = 'gasto' AND destinatario_chave = ?"
    ))
    .bind(chave)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())
}

/// Usos ativos mínimos de um nome antes de a Caixa mover a foto sozinha.
const USOS_MINIMOS_DO_NOME: usize = 2;

enum EstadoNome {
    Unica { categoria: String, maior: i64, usos: usize },
    Ambigua,
}

/// Índice pré-carregado de `chave_do_nome` -> `(categoria, maior_valor)` a partir dos
/// movimentos ativos. Evita varrer `caixa_movimentos` a cada arquivo da Caixa (N+1).
#[derive(Default)]
pub struct IndiceCategoriasPorNome(HashMap<String, EstadoNome>);

impl IndiceCategoriasPorNome {
    pub fn construir(linhas: Vec<(String, String, Option<String>, Option<i64>)>) -> Self {
        let mut mapa: HashMap<String, EstadoNome> = HashMap::new();
        for (origem, tipo, cat, valor) in linhas {
            let arquivo = origem.rsplit(['/', '\\']).next().unwrap_or(&origem);
            let stem = arquivo.rsplit_once('.').map_or(arquivo, |(s, _)| s);
            let Some(chave) = super::nome::chave_do_nome(stem) else { continue };
            match mapa.entry(chave) {
                Entry::Occupied(mut ocupado) => {
                    let virar_ambigua = match ocupado.get_mut() {
                        EstadoNome::Ambigua => false,
                        EstadoNome::Unica { categoria, maior, usos } => match cat.filter(|_| tipo == "gasto") {
                            Some(c) if c == *categoria => {
                                *maior = (*maior).max(valor.unwrap_or(0));
                                *usos += 1;
                                false
                            }
                            _ => true,
                        },
                    };
                    if virar_ambigua {
                        ocupado.insert(EstadoNome::Ambigua);
                    }
                }
                Entry::Vacant(vago) => {
                    let estado = match cat.filter(|_| tipo == "gasto") {
                        Some(c) => EstadoNome::Unica { categoria: c, maior: valor.unwrap_or(0), usos: 1 },
                        None => EstadoNome::Ambigua,
                    };
                    vago.insert(estado);
                }
            }
        }
        Self(mapa)
    }

    pub fn consultar(&self, chave: &str) -> Option<(String, i64)> {
        match self.0.get(chave) {
            Some(EstadoNome::Unica { categoria, maior, usos }) if *usos >= USOS_MINIMOS_DO_NOME => {
                Some((categoria.clone(), *maior))
            }
            _ => None,
        }
    }
}

/// Pré-carrega o índice de categorias por nome de foto numa única consulta.
pub async fn indice_categorias_por_nome(pool: &SqlitePool) -> Result<IndiceCategoriasPorNome, String> {
    let linhas: Vec<(String, String, Option<String>, Option<i64>)> = sqlx::query_as(concat!(
        "SELECT origem, tipo, categoria, valor_centavos FROM caixa_movimentos WHERE ",
        movimento_ativo!(),
        " AND tipo IN ('gasto', 'nao_gasto')"
    ))
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(IndiceCategoriasPorNome::construir(linhas))
}

/// Categoria que o usuário já deu a fotos com este nome (`chave_do_nome`) e o maior valor pago nelas.
/// Só vale com pelo menos dois usos ativos, todos para a mesma categoria e nenhum como «não é gasto»;
/// movimento desfeito não conta.
#[cfg(test)]
pub async fn categoria_pelo_nome(pool: &SqlitePool, chave: &str) -> Result<Option<(String, i64)>, String> {
    Ok(indice_categorias_por_nome(pool).await?.consultar(chave))
}

fn nome_do(destino: &str) -> String {
    destino.rsplit('/').next().unwrap_or(destino).to_string()
}

/// Último movimento ativo com a mesma impressão digital. A data é o dia
/// do registro na hora local (o banco guarda UTC).
pub async fn por_hash(pool: &SqlitePool, hash: &str) -> Result<Option<Visto>, String> {
    let linha: Option<(String, String)> = sqlx::query_as(concat!(
        "SELECT destino, registrado_em FROM caixa_movimentos WHERE ",
        movimento_ativo!(),
        " AND hash_sha256 = ? ORDER BY id DESC LIMIT 1"
    ))
    .bind(hash)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(linha.and_then(|(destino, registrado_em)| {
        super::dia_local(&registrado_em).map(|data| Visto { arquivo: nome_do(&destino), data })
    }))
}

/// O usuário desfez o último movimento deste arquivo: há um `desfazer` do hash
/// mais novo que qualquer `mover` ativo. A triagem não o move de novo sozinha.
pub async fn desfeito(pool: &SqlitePool, hash: &str) -> Result<bool, String> {
    sqlx::query_scalar(concat!(
        "SELECT EXISTS (SELECT 1 FROM caixa_movimentos WHERE operacao = 'desfazer' AND hash_sha256 = ? \
           AND id > COALESCE((SELECT MAX(id) FROM caixa_movimentos WHERE ",
        movimento_ativo!(),
        " AND hash_sha256 = ?), 0))"
    ))
    .bind(hash)
    .bind(hash)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())
}

/// Nome do arquivo de um movimento ativo com mesmo valor, data e destinatário.
pub async fn por_assinatura(pool: &SqlitePool, valor: i64, data: &str, chave: &str) -> Result<Option<String>, String> {
    let destino: Option<String> = sqlx::query_scalar(concat!(
        "SELECT destino FROM caixa_movimentos WHERE ",
        movimento_ativo!(),
        " AND valor_centavos = ? AND data_pagamento = ? AND destinatario_chave = ? ORDER BY id DESC LIMIT 1"
    ))
    .bind(valor)
    .bind(data)
    .bind(chave)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(destino.map(|d| nome_do(&d)))
}

/// Categorias conhecidas: entram no seletor do painel mesmo antes de qualquer uso.
const CATEGORIAS_CONHECIDAS: [&str; 12] = [
    "Alimentação",
    "Mercado",
    "Transporte",
    "Casa",
    "Saúde",
    "Lazer",
    "Assinaturas",
    "Compras",
    "Vestuário",
    "Educação",
    "Cuidados pessoais",
    "Pets",
];

fn empurrar_unica(lista: &mut Vec<String>, cat: String) {
    if !lista.iter().any(|c| c.to_lowercase() == cat.to_lowercase()) {
        lista.push(cat);
    }
}

/// Lista do seletor do painel: as mais usadas primeiro (Extrato + regras + metas),
/// depois dicionário e conhecidas que ainda não apareceram.
pub async fn categorias(pool: &SqlitePool) -> Result<Vec<String>, String> {
    let brutas: Vec<String> = sqlx::query_scalar(
        "SELECT categoria FROM ( \
           SELECT categoria FROM contas_historico WHERE categoria <> 'Outros' \
           UNION ALL SELECT categoria FROM caixa_regras WHERE categoria IS NOT NULL \
           UNION ALL SELECT categoria FROM orcamento_metas WHERE categoria <> 'Outros') \
         GROUP BY categoria ORDER BY COUNT(*) DESC, categoria",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut lista = Vec::new();
    for cat in brutas {
        empurrar_unica(&mut lista, cat);
    }
    let do_dic: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT categoria FROM dic_entidades WHERE categoria <> 'Outros' ORDER BY categoria",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    for cat in do_dic {
        empurrar_unica(&mut lista, cat);
    }
    for conhecida in CATEGORIAS_CONHECIDAS {
        empurrar_unica(&mut lista, conhecida.to_string());
    }
    Ok(lista)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> SqlitePool {
        let p = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&p).await.unwrap();
        p
    }

    fn r(chave: &str) -> Regra {
        Regra { chave: chave.into(), nome: chave.into(), tipo: TipoRegra::NaoGasto }
    }

    async fn movimento(p: &SqlitePool, op: &str, desfeito: Option<i64>, valor: i64, data: &str, hash: &str) {
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, movimento_desfeito_id, origem, destino, hash_sha256, valor_centavos, \
             data_pagamento, destinatario_chave, tipo, motivo, automatico) \
             VALUES (?, ?, 'o', ?, ?, ?, ?, 'ifood', 'gasto', 'm', 1)",
        )
        .bind(op)
        .bind(desfeito)
        .bind(format!("2026/Contas/OUT/Alimentação/iFood {valor}.jpg"))
        .bind(hash.repeat(64))
        .bind(valor)
        .bind(data)
        .execute(p)
        .await
        .unwrap();
    }

    #[test]
    fn resolver_exata_depois_maior_prefixo_por_palavra() {
        let regras = vec![r("titular"), r("corretora"), r("corretora dtvm")];
        assert_eq!(resolver(&regras, "titular s teste").unwrap().chave, "titular");
        assert_eq!(resolver(&regras, "corretora dtvm ltda").unwrap().chave, "corretora dtvm");
        assert!(resolver(&regras, "titulares").is_none(), "prefixo só em fronteira de palavra");
        assert!(resolver(&regras, "padaria").is_none());
    }

    #[tokio::test]
    async fn gravar_cria_e_corrige_a_regra() {
        let p = pool().await;
        gravar(&p, "Ifood", &TipoRegra::Gasto { categoria: "Alimentação".into() }).await.unwrap();
        gravar(&p, "IFOOD", &TipoRegra::Gasto { categoria: "Lazer".into() }).await.unwrap();
        let regras = listar(&p).await.unwrap();
        let i = resolver(&regras, "ifood").unwrap();
        assert_eq!(i.tipo, TipoRegra::Gasto { categoria: "Lazer".into() });
    }

    #[tokio::test]
    async fn gravar_recusa_categoria_suja() {
        let p = pool().await;
        for ruim in ["a/b", "  ", "a\\b", "a:b", ".", "..", "CON", "Casa."] {
            assert!(gravar(&p, "X", &TipoRegra::Gasto { categoria: ruim.into() }).await.is_err(), "{ruim:?}");
        }
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM caixa_regras WHERE destinatario_chave = 'x'")
            .fetch_one(&p)
            .await
            .unwrap();
        assert_eq!(n, 0);
    }

    #[tokio::test]
    async fn maior_pago_ignora_movimento_desfeito() {
        let p = pool().await;
        movimento(&p, "mover", None, 5_000, "2026-10-01", "a").await;
        movimento(&p, "mover", None, 9_000, "2026-10-02", "b").await;
        movimento(&p, "desfazer", Some(2), 9_000, "2026-10-02", "b").await;
        assert_eq!(maior_pago(&p, "ifood").await.unwrap(), Some(5_000));
        assert_eq!(maior_pago(&p, "outro").await.unwrap(), None);
    }

    #[tokio::test]
    async fn por_hash_so_ve_movimento_ativo() {
        let p = pool().await;
        movimento(&p, "mover", None, 5_000, "2026-10-01", "a").await;
        movimento(&p, "mover", None, 9_000, "2026-10-02", "b").await;
        movimento(&p, "desfazer", Some(2), 9_000, "2026-10-02", "b").await;
        let visto = por_hash(&p, &"a".repeat(64)).await.unwrap().unwrap();
        assert_eq!(visto.arquivo, "iFood 5000.jpg");
        assert!(por_hash(&p, &"b".repeat(64)).await.unwrap().is_none(), "desfeito não conta como duplicado");
    }

    #[tokio::test]
    async fn desfeito_so_quando_o_desfazer_e_o_mais_recente() {
        let p = pool().await;
        let hash = "a".repeat(64);
        assert!(!desfeito(&p, &hash).await.unwrap(), "nunca movido");
        movimento(&p, "mover", None, 5_000, "2026-10-01", "a").await;
        assert!(!desfeito(&p, &hash).await.unwrap(), "movido e ativo");
        movimento(&p, "desfazer", Some(1), 5_000, "2026-10-01", "a").await;
        assert!(desfeito(&p, &hash).await.unwrap(), "voltou para a caixa");
        movimento(&p, "mover", None, 5_000, "2026-10-01", "a").await;
        assert!(!desfeito(&p, &hash).await.unwrap(), "confirmado de novo depois do desfazer");
        assert!(!desfeito(&p, &"b".repeat(64)).await.unwrap(), "outro arquivo");
    }

    #[tokio::test]
    async fn por_hash_mostra_o_dia_em_hora_local() {
        let p = pool().await;
        // 01h30 UTC de 11/10 ainda é 10/10 no Brasil.
        let utc = "2026-10-11T01:30:00.000Z";
        sqlx::query(
            "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, motivo, automatico, registrado_em) \
             VALUES ('mover', 'o', 'd/iFood pago.jpg', ?, 'm', 1, ?)",
        )
        .bind("a".repeat(64))
        .bind(utc)
        .execute(&p)
        .await
        .unwrap();
        let visto = por_hash(&p, &"a".repeat(64)).await.unwrap().unwrap();
        let local = chrono::DateTime::parse_from_rfc3339(utc).unwrap().with_timezone(&chrono::Local).date_naive();
        assert_eq!(visto.data, local);
    }

    #[tokio::test]
    async fn por_assinatura_casa_valor_data_e_destinatario_ativos() {
        let p = pool().await;
        movimento(&p, "mover", None, 5_000, "2026-10-01", "a").await;
        movimento(&p, "mover", None, 9_000, "2026-10-02", "b").await;
        movimento(&p, "desfazer", Some(2), 9_000, "2026-10-02", "b").await;
        assert_eq!(por_assinatura(&p, 5_000, "2026-10-01", "ifood").await.unwrap().as_deref(), Some("iFood 5000.jpg"));
        assert!(por_assinatura(&p, 5_000, "2026-10-02", "ifood").await.unwrap().is_none(), "outra data");
        assert!(por_assinatura(&p, 5_001, "2026-10-01", "ifood").await.unwrap().is_none(), "outro valor");
        assert!(por_assinatura(&p, 5_000, "2026-10-01", "outro").await.unwrap().is_none(), "outro destinatário");
        assert!(por_assinatura(&p, 9_000, "2026-10-02", "ifood").await.unwrap().is_none(), "desfeito não conta");
    }

    #[tokio::test]
    async fn categorias_usadas_primeiro_depois_as_conhecidas_sem_repetir() {
        let p = pool().await;
        for (nome, mes, categoria) in [
            ("Luz", "JAN", "Casa"),
            ("Luz", "FEV", "Casa"),
            ("Pet", "JAN", "Pet"),
            ("Pet", "FEV", "Pet"),
            ("Pet", "MAR", "Pet"),
            ("Avulso", "JAN", "Outros"),
            ("Avulso", "FEV", "Outros"),
            ("Avulso", "MAR", "Outros"),
            ("Avulso", "ABR", "Outros"),
        ] {
            sqlx::query(
                "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos) \
                 VALUES (?, ?, '2026', ?, 100)",
            )
            .bind(nome)
            .bind(categoria)
            .bind(mes)
            .execute(&p)
            .await
            .unwrap();
        }
        gravar(&p, "Padaria", &TipoRegra::Gasto { categoria: "Lazer".into() }).await.unwrap();
        let lista = categorias(&p).await.unwrap();
        assert_eq!(&lista[..3], ["Pet", "Casa", "Lazer"], "mais usadas primeiro, regras contam");
        assert!(!lista.iter().any(|c| c == "Outros"), "{lista:?}");
        let resto: Vec<&str> = CATEGORIAS_CONHECIDAS.into_iter().filter(|c| !["Casa", "Lazer"].contains(c)).collect();
        assert_eq!(&lista[3..], resto.as_slice(), "conhecidas depois, sem repetir");
    }

    #[tokio::test]
    async fn categorias_sem_uso_sao_so_as_conhecidas() {
        let p = pool().await;
        assert_eq!(categorias(&p).await.unwrap(), CATEGORIAS_CONHECIDAS);
    }

    #[tokio::test]
    async fn categorias_sem_uso_oferecem_vestuario_logo_depois_de_compras() {
        let p = pool().await;
        let lista = categorias(&p).await.unwrap();
        let compras = lista.iter().position(|c| c == "Compras").expect("Compras");
        assert_eq!(lista.get(compras + 1).map(String::as_str), Some("Vestuário"), "{lista:?}");
        assert_eq!(lista.len(), 12);
    }

    #[tokio::test]
    async fn categorias_inclui_orcamento_metas_e_dicionario_mesmo_sem_historico() {
        let p = pool().await;
        crate::scanner::dicionario::semear_se_vazio(&p).await.unwrap();
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Seguro Exemplo', 25000)")
            .execute(&p)
            .await
            .unwrap();
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Viagem', 50000)")
            .execute(&p)
            .await
            .unwrap();

        let lista = categorias(&p).await.unwrap();
        assert!(lista.iter().any(|c| c == "Seguro Exemplo"), "{lista:?}");
        assert!(lista.iter().any(|c| c == "Viagem"), "{lista:?}");
        assert_eq!(
            lista.iter().filter(|c| c.eq_ignore_ascii_case("Seguro Exemplo")).count(),
            1,
            "não deve duplicar categoria presente em orcamento_metas e dic_entidades: {lista:?}"
        );
    }

    #[tokio::test]
    async fn categorias_inclui_pets_mesmo_sem_uso() {
        let p = pool().await;
        let lista = categorias(&p).await.unwrap();
        assert!(lista.iter().any(|c| c == "Pets"), "Pets deve constar nas categorias: {lista:?}");
    }

    #[test]
    fn indice_categorias_por_nome_respeita_minimo_maior_e_ambiguidade() {
        let indice = IndiceCategoriasPorNome::construir(vec![
            ("C:/docs/Combustivel.jpg".into(), "gasto".into(), Some("Combustível".into()), Some(6_800)),
            ("C:/docs/Combustivel (1).jpg".into(), "gasto".into(), Some("Combustível".into()), Some(7_200)),
            ("C:/docs/SoUma.jpg".into(), "gasto".into(), Some("Lazer".into()), Some(1_000)),
            ("C:/docs/Mista.jpg".into(), "gasto".into(), Some("Mercado".into()), Some(500)),
            ("C:/docs/Mista (2).jpg".into(), "gasto".into(), Some("Alimentação".into()), Some(700)),
            ("C:/docs/Troca.jpg".into(), "gasto".into(), Some("Outros".into()), Some(400)),
            ("C:/docs/Troca (1).jpg".into(), "nao_gasto".into(), None, Some(400)),
            ("C:/docs/IMG-123.jpg".into(), "gasto".into(), Some("Mercado".into()), Some(300)),
            ("C:/docs/IMG-456.jpg".into(), "gasto".into(), Some("Mercado".into()), Some(300)),
        ]);

        assert_eq!(indice.consultar("combustivel"), Some(("Combustível".into(), 7_200)));
        assert_eq!(indice.consultar("souma"), None);
        assert_eq!(indice.consultar("mista"), None);
        assert_eq!(indice.consultar("troca"), None);
        assert_eq!(indice.consultar("img 123"), None);
    }

    #[tokio::test]
    async fn categoria_pelo_nome_usa_indice_pre_carregado() {
        let p = pool().await;
        for (origem, hash, valor) in [("C:/docs/Cafe.jpg", "a", 1_500), ("C:/docs/Cafe (2).jpg", "b", 2_000)] {
            sqlx::query(
                "INSERT INTO caixa_movimentos (operacao, origem, destino, hash_sha256, valor_centavos, data_pagamento, \
                 tipo, categoria, motivo, automatico) VALUES ('mover', ?, 'd/x.jpg', ?, ?, '2026-10-01', 'gasto', \
                 'Alimentação', 'm', 0)",
            )
            .bind(origem)
            .bind(hash.repeat(64))
            .bind(valor)
            .execute(&p)
            .await
            .unwrap();
        }
        assert_eq!(categoria_pelo_nome(&p, "cafe").await.unwrap(), Some(("Alimentação".into(), 2_000)));
    }
}
