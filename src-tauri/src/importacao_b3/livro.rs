//! Gravação e leitura do livro de movimentações da B3. Uma transação por
//! arquivo: ou todas as linhas novas entram, ou nenhuma.

use std::collections::BTreeMap;

use chrono::NaiveDate;
use sqlx::{SqliteConnection, SqlitePool};

use super::normalizar::{ClasseB3, MovimentacaoNova};
use crate::portfolio::lotes::{Evento, Movimento};

pub enum Origem<'a> {
    Arquivo { nome: &'a str, sha256: &'a str },
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Gravacao {
    pub novas: i64,
    pub ja_existiam: i64,
}

pub(crate) async fn gravar(
    pool: &SqlitePool,
    movs: &[MovimentacaoNova],
    origem: Origem<'_>,
) -> Result<Gravacao, String> {
    let (origem_txt, nome, sha) = match origem {
        Origem::Arquivo { nome, sha256 } => ("b3_xlsx", Some(nome), Some(sha256)),
        Origem::Manual => ("manual", None, None),
    };
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;
    let mut novas = 0i64;
    for m in movs {
        // ON CONFLICT só na unicidade do hash: violação de CHECK continua sendo erro.
        let r = sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, movimento_b3, produto_b3, instituicao, \
             ativo_chave, classe_b3, quantidade_micros, valor_centavos, preco_unitario_texto, origem, arquivo_nome, \
             arquivo_sha256, linha_arquivo, hash_linha) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(hash_linha) DO NOTHING",
        )
        .bind(m.data.format("%Y-%m-%d").to_string())
        .bind(m.sentido)
        .bind(m.evento.como_texto())
        .bind(m.movimento_b3.as_deref())
        .bind(&m.produto_b3)
        .bind(m.instituicao.as_deref())
        .bind(&m.ativo_chave)
        .bind(m.classe_b3.como_texto())
        .bind(m.quantidade_micros)
        .bind(m.valor_centavos)
        .bind(m.preco_unitario_texto.as_deref())
        .bind(origem_txt)
        .bind(nome)
        .bind(sha)
        .bind(m.linha_arquivo)
        .bind(&m.hash_linha)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        novas += r.rows_affected() as i64;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(Gravacao { novas, ja_existiam: movs.len() as i64 - novas })
}

pub(crate) async fn registrar_importacao(
    pool: &SqlitePool,
    nome: &str,
    sha256: &str,
    g: &Gravacao,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO portfolio_importacoes_b3 (arquivo_nome, arquivo_sha256, novas, ja_existiam) VALUES (?, ?, ?, ?)",
    )
    .bind(nome)
    .bind(sha256)
    .bind(g.novas)
    .bind(g.ja_existiam)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// `Some(linhas desse arquivo no livro)` quando o SHA-256 já passou por uma importação.
pub(crate) async fn arquivo_conhecido(pool: &SqlitePool, sha256: &str) -> Result<Option<i64>, String> {
    let ja: Option<i64> = sqlx::query_scalar("SELECT 1 FROM portfolio_importacoes_b3 WHERE arquivo_sha256 = ? LIMIT 1")
        .bind(sha256)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    if ja.is_none() {
        return Ok(None);
    }
    let linhas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_movimentacoes WHERE arquivo_sha256 = ?")
        .bind(sha256)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(Some(linhas))
}

#[derive(sqlx::FromRow)]
struct LinhaLivro {
    id: i64,
    ativo_chave: String,
    data: String,
    evento: String,
    quantidade_micros: i64,
    valor_centavos: i64,
}

#[derive(sqlx::FromRow)]
struct LinhaLivroCompleta {
    id: i64,
    ativo_chave: String,
    data: String,
    evento: String,
    quantidade_micros: i64,
    valor_centavos: i64,
    produto_b3: String,
    classe_b3: String,
}

pub(crate) struct LivroCompleto {
    pub movimentos: BTreeMap<String, Vec<Movimento>>,
    pub info: BTreeMap<String, InfoChave>,
}

/// Lê movimentos e informações mais recentes de cada chave em uma única
/// varredura de `portfolio_movimentacoes`.
pub(crate) async fn ler_livro_completo(conn: &mut SqliteConnection) -> Result<LivroCompleto, String> {
    let linhas: Vec<LinhaLivroCompleta> = sqlx::query_as(
        "SELECT id, ativo_chave, data, evento, quantidade_micros, valor_centavos, produto_b3, classe_b3 \
         FROM portfolio_movimentacoes ORDER BY ativo_chave, data, id",
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;

    let mut movimentos: BTreeMap<String, Vec<Movimento>> = BTreeMap::new();
    let mut info: BTreeMap<String, InfoChave> = BTreeMap::new();
    for l in linhas {
        let (Ok(data), Some(evento)) = (NaiveDate::parse_from_str(&l.data, "%Y-%m-%d"), Evento::de_texto(&l.evento))
        else {
            return Err(format!("Movimentação {} da B3 com data ou evento ilegível no banco", l.id));
        };
        let mov = Movimento {
            id: l.id,
            data,
            evento,
            quantidade_micros: l.quantidade_micros,
            valor_centavos: l.valor_centavos,
        };
        if let Some(classe_b3) = ClasseB3::de_texto(&l.classe_b3) {
            movimentos.entry(l.ativo_chave.clone()).or_default().push(mov);
            info.insert(l.ativo_chave, InfoChave { produto_b3: l.produto_b3, classe_b3 });
        } else {
            movimentos.entry(l.ativo_chave).or_default().push(mov);
        }
    }
    Ok(LivroCompleto { movimentos, info })
}

/// Movimentos agrupados por `ativo_chave`, na ordem de data e id. `chaves`
/// = `None` lê o livro inteiro.
pub(crate) async fn movimentos_por_chave(
    conn: &mut SqliteConnection,
    chaves: Option<&[String]>,
) -> Result<BTreeMap<String, Vec<Movimento>>, String> {
    // Com `chaves`, o filtro vai ao banco: ler o livro inteiro para usar
    // poucas chaves custava 95 ms com 1.000 linhas (item 11 do plano da B3).
    let mut sql = sqlx::QueryBuilder::new(
        "SELECT id, ativo_chave, data, evento, quantidade_micros, valor_centavos FROM portfolio_movimentacoes",
    );
    if let Some(chaves) = chaves {
        if chaves.is_empty() {
            return Ok(BTreeMap::new());
        }
        sql.push(" WHERE ativo_chave IN (");
        let mut lista = sql.separated(", ");
        for chave in chaves {
            lista.push_bind(chave);
        }
        sql.push(")");
    }
    sql.push(" ORDER BY ativo_chave, data, id");
    let linhas: Vec<LinhaLivro> = sql.build_query_as().fetch_all(&mut *conn).await.map_err(|e| e.to_string())?;

    let mut mapa: BTreeMap<String, Vec<Movimento>> = BTreeMap::new();
    for l in linhas {
        // O CHECK da data só confere o formato ("2026-13-45" entra): pular a linha esconderia a movimentação da posição.
        let (Ok(data), Some(evento)) = (NaiveDate::parse_from_str(&l.data, "%Y-%m-%d"), Evento::de_texto(&l.evento))
        else {
            return Err(format!("Movimentação {} da B3 com data ou evento ilegível no banco", l.id));
        };
        mapa.entry(l.ativo_chave).or_default().push(Movimento {
            id: l.id,
            data,
            evento,
            quantidade_micros: l.quantidade_micros,
            valor_centavos: l.valor_centavos,
        });
    }
    Ok(mapa)
}

pub(crate) struct InfoChave {
    pub produto_b3: String,
    pub classe_b3: ClasseB3,
}

/// Nome mais recente que a B3 usou para cada chave, e a classe dela. O
/// `collect` em `BTreeMap` fica com a última linha de cada chave.
pub(crate) async fn info_das_chaves(conn: &mut SqliteConnection) -> Result<BTreeMap<String, InfoChave>, String> {
    let linhas: Vec<(String, String, String)> =
        sqlx::query_as("SELECT ativo_chave, produto_b3, classe_b3 FROM portfolio_movimentacoes ORDER BY data, id")
            .fetch_all(&mut *conn)
            .await
            .map_err(|e| e.to_string())?;
    Ok(linhas
        .into_iter()
        .filter_map(|(chave, produto_b3, classe)| {
            Some((chave, InfoChave { produto_b3, classe_b3: ClasseB3::de_texto(&classe)? }))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::importacao_b3::normalizar::{normalizar, LinhaBruta};
    use crate::portfolio::teste::pool_migrado;

    fn linhas() -> Vec<LinhaBruta> {
        let l = |q: f64, v: f64, data: &str| LinhaBruta {
            entrada_saida: "Credito".into(),
            data: data.into(),
            movimentacao: "Compra".into(),
            produto: "Tesouro IPCA+ 2050".into(),
            instituicao: "X".into(),
            quantidade: q,
            preco_unitario: "1".into(),
            valor: v,
        };
        vec![l(0.22, 196.85, "13/07/2026"), l(0.22, 190.46, "04/08/2026")]
    }
    const ARQ: Origem<'static> = Origem::Arquivo { nome: "mov.xlsx", sha256: "abc" };

    #[tokio::test]
    async fn gravar_duas_vezes_nao_duplica() {
        let pool = pool_migrado().await;
        let movs = normalizar(&linhas()).unwrap();
        let a = gravar(&pool, &movs, ARQ).await.unwrap();
        assert_eq!((a.novas, a.ja_existiam), (2, 0));
        let b = gravar(&pool, &movs, ARQ).await.unwrap();
        assert_eq!((b.novas, b.ja_existiam), (0, 2));
    }

    #[tokio::test]
    async fn periodos_que_se_sobrepoem_so_somam_o_que_e_novo() {
        let pool = pool_migrado().await;
        let todas = normalizar(&linhas()).unwrap();
        gravar(&pool, &todas[..1], ARQ).await.unwrap();
        let r = gravar(&pool, &todas, Origem::Arquivo { nome: "b.xlsx", sha256: "def" }).await.unwrap();
        assert_eq!((r.novas, r.ja_existiam), (1, 1));
    }

    #[tokio::test]
    async fn linha_invalida_no_meio_nao_grava_nada() {
        let pool = pool_migrado().await;
        let mut movs = normalizar(&linhas()).unwrap();
        movs[1].quantidade_micros = -1; // fura o CHECK da tabela
        assert!(gravar(&pool, &movs, ARQ).await.is_err());
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_movimentacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0, "a transação inteira volta");
    }

    #[tokio::test]
    async fn arquivo_conhecido_e_movimentos_por_chave() {
        let pool = pool_migrado().await;
        assert_eq!(arquivo_conhecido(&pool, "abc").await.unwrap(), None);
        let g = gravar(&pool, &normalizar(&linhas()).unwrap(), ARQ).await.unwrap();
        registrar_importacao(&pool, "mov.xlsx", "abc", &g).await.unwrap();
        assert_eq!(arquivo_conhecido(&pool, "abc").await.unwrap(), Some(2));

        let mut conn = pool.acquire().await.unwrap();
        let mapa = movimentos_por_chave(&mut conn, None).await.unwrap();
        assert_eq!(mapa["TESOURO IPCA+ 2050"].len(), 2);
        let info = info_das_chaves(&mut conn).await.unwrap();
        assert_eq!(info["TESOURO IPCA+ 2050"].produto_b3, "Tesouro IPCA+ 2050");
    }

    #[tokio::test]
    async fn info_das_chaves_preserva_produto_b3_e_usa_o_mais_recente_para_mesma_chave() {
        // Trava que a InfoChave preserva produto_b3 original e que para múltiplos movimentos prevalece o mais recente
        let pool = pool_migrado().await;
        let l1 = LinhaBruta {
            entrada_saida: "Credito".into(),
            data: "10/01/2026".into(),
            movimentacao: "Compra".into(),
            produto: "CDB - CDBFICT001 - NOME ANTIGO".into(),
            instituicao: "X".into(),
            quantidade: 100.0,
            preco_unitario: "1".into(),
            valor: 1000.0,
        };
        let l2 = LinhaBruta {
            entrada_saida: "Credito".into(),
            data: "15/02/2026".into(),
            movimentacao: "Compra".into(),
            produto: "CDB - CDBFICT001 - BANCO EXEMPLO S.A.".into(),
            instituicao: "X".into(),
            quantidade: 200.0,
            preco_unitario: "1".into(),
            valor: 2000.0,
        };
        let movs = normalizar(&[l1, l2]).unwrap();
        gravar(&pool, &movs, ARQ).await.unwrap();

        let mut conn = pool.acquire().await.unwrap();
        let info = info_das_chaves(&mut conn).await.unwrap();
        let item = info.get("CDB:CDBFICT001").expect("chave CDB presente");
        assert_eq!(item.produto_b3, "CDB - CDBFICT001 - BANCO EXEMPLO S.A.");
        assert_eq!(item.classe_b3, ClasseB3::RendaFixa);
    }

    #[tokio::test]
    async fn movimentos_por_chave_falha_quando_tabela_inexistente_devolve_err() {
        // Trava que falhas de leitura SQL em movimentos_por_chave sobem Err em vez de valor vazio
        let pool = pool_migrado().await;
        let mut conn = pool.acquire().await.unwrap();
        sqlx::query("DROP TABLE portfolio_movimentacoes").execute(&mut *conn).await.unwrap();
        let r = movimentos_por_chave(&mut conn, None).await;
        assert!(r.is_err(), "deve subir Err e não Ok vazio");
    }

    #[tokio::test]
    async fn info_das_chaves_falha_quando_tabela_inexistente_devolve_err() {
        // Trava que falhas de leitura SQL em info_das_chaves sobem Err em vez de valor vazio
        let pool = pool_migrado().await;
        let mut conn = pool.acquire().await.unwrap();
        sqlx::query("DROP TABLE portfolio_movimentacoes").execute(&mut *conn).await.unwrap();
        let r = info_das_chaves(&mut conn).await;
        assert!(r.is_err(), "deve subir Err e não Ok vazio");
    }

    #[tokio::test]
    async fn arquivo_conhecido_falha_quando_tabela_inexistente_devolve_err() {
        // Trava que falhas de leitura SQL em arquivo_conhecido sobem Err em vez de valor vazio
        let pool = pool_migrado().await;
        sqlx::query("DROP TABLE portfolio_importacoes_b3").execute(&pool).await.unwrap();
        let r = arquivo_conhecido(&pool, "qualquer_sha").await;
        assert!(r.is_err(), "deve subir Err e não Ok vazio");
    }

    #[tokio::test]
    async fn movimentos_por_chave_com_data_ilegivel_no_banco_sobe_err() {
        // O CHECK só confere o formato 0000-00-00, então "2026-13-45" entra; pular a linha em silêncio esconderia a compra da posição.
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, arquivo_sha256, hash_linha) \
             VALUES ('2026-13-45', 'credito', 'compra', 'CDB - X', 'CDB:X', 'renda_fixa', 1000000, 100000, 'b3_xlsx', 'sha', 'hash-data-ilegivel')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let mut conn = pool.acquire().await.unwrap();
        let r = movimentos_por_chave(&mut conn, None).await;
        assert!(r.is_err(), "data ilegível tem de subir Err, veio {r:?}");
    }

    #[tokio::test]
    async fn ler_livro_completo_bate_com_movimentos_e_info_das_chaves() {
        let pool = pool_migrado().await;
        let l1 = LinhaBruta {
            entrada_saida: "Credito".into(),
            data: "10/01/2026".into(),
            movimentacao: "Compra".into(),
            produto: "CDB - CDBFICT001 - NOME ANTIGO".into(),
            instituicao: "X".into(),
            quantidade: 100.0,
            preco_unitario: "1".into(),
            valor: 1000.0,
        };
        let l2 = LinhaBruta {
            entrada_saida: "Credito".into(),
            data: "15/02/2026".into(),
            movimentacao: "Compra".into(),
            produto: "CDB - CDBFICT001 - BANCO EXEMPLO S.A.".into(),
            instituicao: "X".into(),
            quantidade: 200.0,
            preco_unitario: "1".into(),
            valor: 2000.0,
        };
        let l3 = LinhaBruta {
            entrada_saida: "Credito".into(),
            data: "20/02/2026".into(),
            movimentacao: "Compra".into(),
            produto: "Tesouro Selic 2031".into(),
            instituicao: "X".into(),
            quantidade: 1.0,
            preco_unitario: "1".into(),
            valor: 15_000.0,
        };
        let movs = normalizar(&[l1, l2, l3]).unwrap();
        gravar(&pool, &movs, ARQ).await.unwrap();

        let mut conn = pool.acquire().await.unwrap();
        let completo = ler_livro_completo(&mut conn).await.unwrap();
        let esperado_movs = movimentos_por_chave(&mut conn, None).await.unwrap();
        let esperado_info = info_das_chaves(&mut conn).await.unwrap();

        assert_eq!(completo.movimentos, esperado_movs);
        assert_eq!(completo.info.len(), esperado_info.len());
        for (chave, info) in esperado_info {
            let atual = completo.info.get(&chave).expect("chave deve existir em completo.info");
            assert_eq!(atual.produto_b3, info.produto_b3);
            assert_eq!(atual.classe_b3, info.classe_b3);
        }
    }

    #[tokio::test]
    async fn ler_livro_completo_com_data_ilegivel_sobe_err() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, arquivo_sha256, hash_linha) \
             VALUES ('2026-99-99', 'credito', 'compra', 'CDB - X', 'CDB:X', 'renda_fixa', 1000000, 100000, 'b3_xlsx', 'sha', 'hash-completo-ilegivel')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let mut conn = pool.acquire().await.unwrap();
        assert!(ler_livro_completo(&mut conn).await.is_err());
    }
}
