//! Lançamentos avulsos: contas 100% manuais, sem PDF por trás (o comando
//! "Lançar conta manual" da paleta Ctrl+K, Passo 17). Porte de
//! `ipc-avulso.js` + `criarRegistroAvulso`/`lerAvulsos` (`main.js`).

use std::collections::HashMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

use crate::db::Db;
use crate::scanner::descoberta::{ano_valido, mes_valido};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Avulso {
    pub id: String,
    pub categoria: String,
    pub valor_centavos: i64,
    pub ano: String,
    pub mes: String,
    pub descricao: Option<String>,
    pub criado_em: String,
}

/// Monta o registro a partir do que a paleta manda, ou devolve o motivo da
/// rejeição — pura, não toca em disco/banco. Porte de `criarRegistroAvulso`
/// (`main.js:654-673`). O formato do `id` é uma simplificação deliberada:
/// `avulso:<uuid v4>` em vez de `avulso:<timestamp>-<sufixo aleatório>` — o
/// id é tratado como opaco em todo o resto do app, então a troca não muda
/// nenhum contrato observável.
pub const VALOR_MAX_CENTAVOS: i64 = crate::contas::VALOR_MAX_CENTAVOS;

const MAX_CARACTERES_CATEGORIA: usize = 100;

/// Regra única de nome de categoria, para o avulso e para a meta do Orçamento:
/// a categoria de um avulso vira linha na tabela de metas, então o que um
/// aceita o outro tem de aceitar. Vazio é tratado por quem chama (o avulso cai
/// em "Outros"; a meta recusa).
pub(crate) fn categoria_fora_da_regra(categoria: &str) -> Option<&'static str> {
    if categoria.chars().nth(MAX_CARACTERES_CATEGORIA).is_some() {
        Some("categoria longa demais")
    } else if categoria.chars().any(char::is_control) {
        Some("categoria com caractere inválido")
    } else {
        None
    }
}

fn montar_registro(
    valor_centavos: i64,
    categoria: Option<String>,
    ano: &str,
    mes: &str,
    descricao: Option<String>,
) -> Result<Avulso, String> {
    if !ano_valido(ano) || !mes_valido(mes) {
        return Err("ano ou mês inválido".to_string());
    }
    if valor_centavos <= 0 || valor_centavos > VALOR_MAX_CENTAVOS {
        return Err("valor precisa ser maior que zero e dentro do teto permitido".to_string());
    }

    let categoria =
        categoria.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).unwrap_or_else(|| "Outros".to_string());
    if let Some(erro) = categoria_fora_da_regra(&categoria) {
        return Err(erro.to_string());
    }

    let descricao = descricao.map(|d| d.trim().chars().take(200).collect::<String>()).filter(|d| !d.is_empty());

    Ok(Avulso {
        id: format!("avulso:{}", Uuid::new_v4()),
        categoria,
        valor_centavos,
        ano: ano.to_string(),
        mes: mes.to_uppercase(),
        descricao,
        criado_em: Utc::now().to_rfc3339(),
    })
}

async fn inserir(pool: &SqlitePool, a: &Avulso) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&a.id)
    .bind(&a.categoria)
    .bind(a.valor_centavos)
    .bind(&a.ano)
    .bind(&a.mes)
    .bind(&a.descricao)
    .bind(&a.criado_em)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
async fn buscar(pool: &SqlitePool, id: &str) -> Result<Option<Avulso>, String> {
    sqlx::query_as(
        "SELECT id, categoria, valor_centavos, ano, mes, descricao, criado_em FROM lancamentos_avulsos WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvulsoCriarResultado {
    pub ok: bool,
    pub erro: Option<String>,
    pub id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvulsoRemoverResultado {
    pub ok: bool,
    pub erro: Option<String>,
}

/// Lança uma conta 100% manual. Falha de validação de negócio (ano/mês
/// inválido, valor <= 0) nunca é `Err` — só falha de infraestrutura
/// (escrita no banco) é, mesma convenção do resto do app.
#[tauri::command]
pub async fn avulso_criar(
    db: State<'_, Db>,
    valor_centavos: i64,
    categoria: Option<String>,
    ano: String,
    mes: String,
    descricao: Option<String>,
) -> Result<AvulsoCriarResultado, String> {
    match montar_registro(valor_centavos, categoria, &ano, &mes, descricao) {
        Ok(avulso) => {
            inserir(&db.0, &avulso).await?;
            Ok(AvulsoCriarResultado { ok: true, erro: None, id: Some(avulso.id) })
        }
        Err(erro) => Ok(AvulsoCriarResultado { ok: false, erro: Some(erro), id: None }),
    }
}

pub(crate) async fn avulso_remover_core(pool: &SqlitePool, id: &str) -> Result<AvulsoRemoverResultado, String> {
    let res = sqlx::query("DELETE FROM lancamentos_avulsos WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    if res.rows_affected() == 0 {
        Ok(AvulsoRemoverResultado { ok: false, erro: Some("lançamento não encontrado".to_string()) })
    } else {
        Ok(AvulsoRemoverResultado { ok: true, erro: None })
    }
}

#[tauri::command]
pub async fn avulso_remover(db: State<'_, Db>, id: String) -> Result<AvulsoRemoverResultado, String> {
    avulso_remover_core(&db.0, &id).await
}

pub(crate) const SQL_AVULSOS_MES: &str = "SELECT id, categoria, valor_centavos, ano, mes, descricao, criado_em \
     FROM lancamentos_avulsos WHERE ano = ? AND mes = ?";

pub(crate) const SQL_AVULSOS_ANO: &str = "SELECT id, categoria, valor_centavos, ano, mes, descricao, criado_em \
     FROM lancamentos_avulsos WHERE ano = ?";

pub(crate) const SQL_ANOS_AVULSOS: &str = "SELECT DISTINCT ano FROM lancamentos_avulsos";

pub(crate) const SQL_MESES_AVULSOS: &str = "SELECT DISTINCT mes FROM lancamentos_avulsos WHERE ano = ?";

/// Lançamentos avulsos de um mês — usado por `contas::scan_month` para
/// misturá-los com as contas vindas do scanner de pastas.
pub(crate) async fn avulsos_do_mes(pool: &SqlitePool, ano: &str, mes: &str) -> Result<Vec<Avulso>, String> {
    sqlx::query_as(SQL_AVULSOS_MES).bind(ano).bind(mes.to_uppercase()).fetch_all(pool).await.map_err(|e| e.to_string())
}

/// Avulsos do ano numa consulta só, por mês (maiúsculas). Só a primeira
/// ocorrência de cada mês aloca a chave.
pub(crate) async fn avulsos_do_ano(pool: &SqlitePool, ano: &str) -> Result<HashMap<String, Vec<Avulso>>, String> {
    let linhas: Vec<Avulso> =
        sqlx::query_as(SQL_AVULSOS_ANO).bind(ano).fetch_all(pool).await.map_err(|e| e.to_string())?;

    let mut por_mes: HashMap<String, Vec<Avulso>> = HashMap::new();
    for a in linhas {
        match por_mes.get_mut(a.mes.as_str()) {
            Some(lista) => lista.push(a),
            None => {
                por_mes.insert(a.mes.clone(), vec![a]);
            }
        }
    }
    Ok(por_mes)
}

/// Anos que só têm lançamento avulso, sem pasta física nenhuma — união com
/// `scanner::listar_anos` em `contas::scan_list_years` (senão um lançamento
/// no primeiro mês de uso do app, antes de qualquer PDF existir, ficaria
/// invisível no seletor de período). Porte de `anosComAvulsos`
/// (`main.js:587-591`).
pub(crate) async fn anos_distintos(pool: &SqlitePool) -> Result<Vec<String>, String> {
    sqlx::query_scalar(SQL_ANOS_AVULSOS).fetch_all(pool).await.map_err(|e| e.to_string())
}

/// Mesma união que [`anos_distintos`], só que por mês dentro de um ano.
/// Porte de `mesesComAvulsos` (`main.js:593-599`).
pub(crate) async fn meses_distintos(pool: &SqlitePool, ano: &str) -> Result<Vec<String>, String> {
    sqlx::query_scalar(SQL_MESES_AVULSOS).bind(ano).fetch_all(pool).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[test]
    fn montar_registro_rejeita_categoria_que_o_orcamento_nao_aceitaria() {
        // A categoria do avulso vira linha no Orçamento: se a meta não pudesse
        // ser gravada para ela, a linha ficaria sem saída.
        for categoria in ["x".repeat(101), "Mercado\tCasa".to_string()] {
            assert!(montar_registro(1000, Some(categoria.clone()), "2025", "JAN", None).is_err(), "{categoria:?}");
        }
        assert!(montar_registro(1000, Some("y".repeat(100)), "2025", "JAN", None).is_ok());
    }

    #[test]
    fn montar_registro_rejeita_ano_ou_mes_invalido() {
        let r = montar_registro(1000, None, "205", "JAN", None);
        assert!(r.is_err());
        let r = montar_registro(1000, None, "2025", "NAOEXISTE", None);
        assert!(r.is_err());
    }

    #[test]
    fn montar_registro_rejeita_valor_zero_ou_negativo() {
        assert!(montar_registro(0, None, "2025", "JAN", None).is_err());
        assert!(montar_registro(-100, None, "2025", "JAN", None).is_err());
    }

    #[test]
    fn montar_registro_rejeita_valor_acima_do_teto() {
        assert!(montar_registro(i64::MAX, None, "2025", "JAN", None).is_err());
        assert!(montar_registro(VALOR_MAX_CENTAVOS + 1, None, "2025", "JAN", None).is_err());
    }

    #[test]
    fn montar_registro_valido_usa_categoria_outros_por_padrao() {
        let a =
            montar_registro(15000, None, "2025", "jan", Some("  Mercado do mês  ".to_string())).expect("deve montar");
        assert_eq!(a.categoria, "Outros");
        assert_eq!(a.mes, "JAN");
        assert_eq!(a.descricao.as_deref(), Some("Mercado do mês"));
    }

    #[tokio::test]
    async fn avulsos_do_mes_filtra_por_competencia() {
        let pool = pool_migrado().await;
        let a = montar_registro(15000, Some("Mercado".to_string()), "2025", "JAN", None).unwrap();
        let b = montar_registro(9000, Some("Lazer".to_string()), "2025", "FEV", None).unwrap();
        inserir(&pool, &a).await.unwrap();
        inserir(&pool, &b).await.unwrap();

        let jan = avulsos_do_mes(&pool, "2025", "JAN").await.unwrap();
        assert_eq!(jan.len(), 1);
        assert_eq!(jan[0].categoria, "Mercado");
    }

    #[tokio::test]
    async fn buscar_e_remover_por_id() {
        let pool = pool_migrado().await;
        let a = montar_registro(15000, None, "2025", "JAN", None).unwrap();
        inserir(&pool, &a).await.unwrap();

        let encontrado = buscar(&pool, &a.id).await.unwrap();
        assert_eq!(encontrado, Some(a.clone()));

        sqlx::query("DELETE FROM lancamentos_avulsos WHERE id = ?").bind(&a.id).execute(&pool).await.unwrap();
        assert_eq!(buscar(&pool, &a.id).await.unwrap(), None);
    }

    #[tokio::test]
    async fn restaurar_reinsere_o_mesmo_item() {
        let pool = pool_migrado().await;
        let a = montar_registro(15000, None, "2025", "JAN", None).unwrap();
        inserir(&pool, &a).await.unwrap();
        sqlx::query("DELETE FROM lancamentos_avulsos WHERE id = ?").bind(&a.id).execute(&pool).await.unwrap();
        assert_eq!(buscar(&pool, &a.id).await.unwrap(), None);

        inserir(&pool, &a).await.expect("reinserir não deve falhar");
        assert_eq!(buscar(&pool, &a.id).await.unwrap(), Some(a));
    }

    #[tokio::test]
    async fn anos_e_meses_distintos_cobrem_so_o_que_tem_avulso() {
        let pool = pool_migrado().await;
        let a = montar_registro(15000, None, "2025", "JAN", None).unwrap();
        let b = montar_registro(9000, None, "2026", "FEV", None).unwrap();
        inserir(&pool, &a).await.unwrap();
        inserir(&pool, &b).await.unwrap();

        let mut anos = anos_distintos(&pool).await.unwrap();
        anos.sort();
        assert_eq!(anos, vec!["2025".to_string(), "2026".to_string()]);

        let meses_2025 = meses_distintos(&pool, "2025").await.unwrap();
        assert_eq!(meses_2025, vec!["JAN".to_string()]);
    }

    #[tokio::test]
    async fn avulso_remover_apaga_so_o_pedido() {
        let pool = pool_migrado().await;
        let a = montar_registro(15000, None, "2025", "JAN", None).unwrap();
        let b = montar_registro(20000, None, "2025", "JAN", None).unwrap();
        inserir(&pool, &a).await.unwrap();
        inserir(&pool, &b).await.unwrap();

        let res = avulso_remover_core(&pool, &a.id).await.unwrap();
        assert!(res.ok);
        assert_eq!(buscar(&pool, &a.id).await.unwrap(), None);
        assert_eq!(buscar(&pool, &b.id).await.unwrap(), Some(b));
    }

    #[tokio::test]
    async fn avulso_remover_id_inexistente_nao_apaga_nada() {
        let pool = pool_migrado().await;
        let a = montar_registro(15000, None, "2025", "JAN", None).unwrap();
        inserir(&pool, &a).await.unwrap();

        let res = avulso_remover_core(&pool, "id-que-nao-existe").await.unwrap();
        assert!(!res.ok);
        assert_eq!(res.erro.as_deref(), Some("lançamento não encontrado"));
        assert_eq!(buscar(&pool, &a.id).await.unwrap(), Some(a));
    }
}
