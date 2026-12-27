use serde::Serialize;
use sqlx::{SqliteConnection, SqlitePool};
use std::collections::HashMap;
use tauri::State;

use crate::db::Db;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrcamentoLeitura {
    /// categoria -> meta em centavos
    pub metas: HashMap<String, i64>,
    pub receita_mensal_prevista: Option<i64>,
}

/// Toda gravação devolve o orçamento já atualizado: o hook grava direto no
/// cache do TanStack Query, sem um `orcamento_read` de volta. Validação que
/// falha é `ok: false` com o estado intacto, nunca `Err` — mesma convenção de
/// `avulso_criar`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrcamentoSalvarResultado {
    pub ok: bool,
    pub erro: Option<&'static str>,
    pub orcamento: OrcamentoLeitura,
}

/// Metas e receita lidas na mesma conexão — dentro de uma transação, as duas
/// consultas veem o mesmo instante do banco.
async fn ler_orcamento_em(conn: &mut SqliteConnection) -> Result<OrcamentoLeitura, String> {
    let metas: Vec<(String, i64)> = sqlx::query_as("SELECT categoria, valor_centavos FROM orcamento_metas")
        .fetch_all(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;

    let receita_mensal_prevista = sqlx::query_scalar("SELECT valor_centavos FROM orcamento_receita WHERE id = 1")
        .fetch_optional(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;

    Ok(OrcamentoLeitura { metas: metas.into_iter().collect(), receita_mensal_prevista })
}

async fn ler_orcamento(pool: &SqlitePool) -> Result<OrcamentoLeitura, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let leitura = ler_orcamento_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(leitura)
}

/// Grava e relê na MESMA transação: a resposta é exatamente o estado gravado
/// (vira o cache da tela via `setQueryData`), e um erro em qualquer passo
/// desfaz tudo — se a tela recebe `Err`, o banco não mudou.
async fn gravar_e_reler<'q>(
    pool: &SqlitePool,
    consulta: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
) -> Result<OrcamentoSalvarResultado, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    consulta.execute(&mut *tx).await.map_err(|e| e.to_string())?;
    let orcamento = ler_orcamento_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(OrcamentoSalvarResultado { ok: true, erro: None, orcamento })
}

/// Acima do teto o JSON perde precisão no JS e as somas das views
/// `vw_orcamento_*` podem estourar — mesmo limite do Extrato.
fn validar_valor(valor_centavos: Option<i64>) -> Option<&'static str> {
    match valor_centavos {
        Some(v) if v < 0 => Some("valor negativo"),
        Some(v) if v > crate::contas::VALOR_MAX_CENTAVOS => Some("valor acima do limite"),
        _ => None,
    }
}

async fn recusar(pool: &SqlitePool, erro: &'static str) -> Result<OrcamentoSalvarResultado, String> {
    Ok(OrcamentoSalvarResultado { ok: false, erro: Some(erro), orcamento: ler_orcamento(pool).await? })
}

/// `valor_centavos: None` remove a meta da categoria — contrato de
/// `orcamento:save` do app original (`ipc-metas.js`), onde `valor: null`
/// apaga a chave em vez de gravar zero.
async fn salvar_meta(
    pool: &SqlitePool,
    categoria: &str,
    valor_centavos: Option<i64>,
) -> Result<OrcamentoSalvarResultado, String> {
    let categoria = categoria.trim();
    // Remover só exige uma chave: uma meta antiga com nome fora da regra
    // (gravada antes dela) nunca fica presa. A regra vale para gravar.
    let erro = match valor_centavos {
        _ if categoria.is_empty() => Some("categoria ausente"),
        None => None,
        Some(_) => crate::avulsos::categoria_fora_da_regra(categoria).or_else(|| validar_valor(valor_centavos)),
    };
    if let Some(erro) = erro {
        return recusar(pool, erro).await;
    }

    let consulta = match valor_centavos {
        None => sqlx::query("DELETE FROM orcamento_metas WHERE categoria = ?").bind(categoria),
        Some(v) => sqlx::query(
            "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES (?, ?) \
             ON CONFLICT(categoria) DO UPDATE SET valor_centavos = excluded.valor_centavos",
        )
        .bind(categoria)
        .bind(v),
    };
    gravar_e_reler(pool, consulta).await
}

async fn gravar_config_em(conn: &mut SqliteConnection, chave: &str, valor: Option<&str>) -> Result<(), String> {
    match valor {
        Some(v) => {
            sqlx::query(
                "INSERT INTO app_config (chave, valor) VALUES (?, ?) \
                 ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor",
            )
            .bind(chave)
            .bind(v)
            .execute(&mut *conn)
            .await
            .map_err(|e| e.to_string())?;
        }
        None => {
            sqlx::query("DELETE FROM app_config WHERE chave = ?")
                .bind(chave)
                .execute(&mut *conn)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// `valor_centavos: None` remove a receita configurada — mesmo contrato
/// "ausência apaga" de [`salvar_meta`].
pub(crate) async fn salvar_receita_com_opcoes(
    pool: &SqlitePool,
    valor_centavos: Option<i64>,
    desfazendo: bool,
) -> Result<OrcamentoSalvarResultado, String> {
    if let Some(erro) = validar_valor(valor_centavos) {
        return recusar(pool, erro).await;
    }

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let valor_anterior: Option<i64> = sqlx::query_scalar("SELECT valor_centavos FROM orcamento_receita WHERE id = 1")
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let prevista_em_antes = crate::renda::prevista_digitada_em_em(&mut tx).await.map_err(|e| e.to_string())?;

    match valor_centavos {
        None => {
            sqlx::query("DELETE FROM orcamento_receita WHERE id = 1")
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
        Some(v) => {
            sqlx::query(
                "INSERT INTO orcamento_receita (id, valor_centavos) VALUES (1, ?) \
                 ON CONFLICT(id) DO UPDATE SET valor_centavos = excluded.valor_centavos",
            )
            .bind(v)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            // Regravar o mesmo valor da prevista (ex.: para sobrepor o último contracheque) não dispara
            // o gatilho AFTER UPDATE; registramos a confirmação no log para atualizar a vigência.
            if !desfazendo && valor_anterior == Some(v) {
                sqlx::query("INSERT INTO orcamento_receita_log (operacao, valor_centavos) VALUES ('update', ?)")
                    .bind(v)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    let ultimo_log: Option<(i64, String)> =
        sqlx::query_as("SELECT id, registrado_em FROM orcamento_receita_log ORDER BY id DESC LIMIT 1")
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let ref_id_str = ultimo_log.as_ref().map(|(id, _)| *id).unwrap_or(0).to_string();

    if desfazendo {
        let anterior_em: Option<String> = sqlx::query_scalar(
            "SELECT NULLIF(valor, '') FROM app_config WHERE chave = 'orcamento_receita_anterior_em'",
        )
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?
        .flatten();
        gravar_config_em(&mut tx, "orcamento_receita_digitada_em", anterior_em.as_deref()).await?;
        gravar_config_em(&mut tx, "orcamento_receita_anterior_em", None).await?;
    } else {
        gravar_config_em(&mut tx, "orcamento_receita_anterior_em", prevista_em_antes.as_deref()).await?;
        let nova_em = if valor_centavos.is_some() { ultimo_log.as_ref().map(|(_, em)| em.as_str()) } else { None };
        gravar_config_em(&mut tx, "orcamento_receita_digitada_em", nova_em).await?;
    }
    gravar_config_em(&mut tx, "orcamento_receita_log_id_ref", Some(&ref_id_str)).await?;

    let orcamento = ler_orcamento_em(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(OrcamentoSalvarResultado { ok: true, erro: None, orcamento })
}

#[cfg(test)]
pub(crate) async fn salvar_receita(
    pool: &SqlitePool,
    valor_centavos: Option<i64>,
) -> Result<OrcamentoSalvarResultado, String> {
    salvar_receita_com_opcoes(pool, valor_centavos, false).await
}

#[tauri::command]
pub async fn orcamento_read(db: State<'_, Db>) -> Result<OrcamentoLeitura, String> {
    ler_orcamento(&db.0).await
}

#[tauri::command]
pub async fn orcamento_save(
    db: State<'_, Db>,
    categoria: String,
    valor_centavos: Option<i64>,
) -> Result<OrcamentoSalvarResultado, String> {
    salvar_meta(&db.0, &categoria, valor_centavos).await
}

#[tauri::command]
pub async fn orcamento_receita_save(
    db: State<'_, Db>,
    valor_centavos: Option<i64>,
    desfazendo: Option<bool>,
) -> Result<OrcamentoSalvarResultado, String> {
    salvar_receita_com_opcoes(&db.0, valor_centavos, desfazendo.unwrap_or(false)).await
}

const MESES_SIGLAS: [&str; 12] = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];

fn interpretar_competencia(ano: &str, mes: &str) -> Option<(i32, usize)> {
    let ano_trim = ano.trim();
    if ano_trim.len() != 4 || !ano_trim.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let ano_num: i32 = ano_trim.parse().ok()?;
    let mes_trim = mes.trim();
    let mes_idx = if let Some(idx) = MESES_SIGLAS.iter().position(|s| s.eq_ignore_ascii_case(mes_trim)) {
        idx
    } else if !mes_trim.is_empty() && mes_trim.chars().all(|c| c.is_ascii_digit()) {
        let n: usize = mes_trim.parse().ok()?;
        if (1..=12).contains(&n) {
            n - 1
        } else {
            return None;
        }
    } else {
        return None;
    };
    Some((ano_num, mes_idx))
}

fn tres_meses_anteriores(ano_num: i32, mes_idx: usize) -> [(String, &'static str); 3] {
    let par = |offset: i32| {
        let total = ano_num * 12 + mes_idx as i32 - offset;
        let a = total.div_euclid(12);
        let m = total.rem_euclid(12) as usize;
        (a.to_string(), MESES_SIGLAS[m])
    };
    [par(1), par(2), par(3)]
}

pub(crate) async fn calcular_medias_3m(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
) -> Result<HashMap<String, i64>, String> {
    let Some((ano_num, mes_idx)) = interpretar_competencia(ano, mes) else {
        return Ok(HashMap::new());
    };
    let [(a1, m1), (a2, m2), (a3, m3)] = tres_meses_anteriores(ano_num, mes_idx);

    let linhas: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT categoria, competencia_ano, competencia_mes, \
                SUM(COALESCE(valor_centavos, previsto_centavos)) AS total_mes \
         FROM contas_historico \
         WHERE TRIM(categoria) <> '' \
           AND COALESCE(valor_centavos, previsto_centavos) > 0 \
           AND ( \
             (competencia_ano = ? AND competencia_mes = ?) \
             OR (competencia_ano = ? AND competencia_mes = ?) \
             OR (competencia_ano = ? AND competencia_mes = ?) \
           ) \
         GROUP BY categoria, competencia_ano, competencia_mes",
    )
    .bind(&a1)
    .bind(m1)
    .bind(&a2)
    .bind(m2)
    .bind(&a3)
    .bind(m3)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut por_categoria: HashMap<String, (i128, i128)> = HashMap::new();
    for (categoria, _ano, _mes, total_mes) in linhas {
        if total_mes > 0 {
            let entry = por_categoria.entry(categoria).or_insert((0, 0));
            entry.0 += i128::from(total_mes);
            entry.1 += 1;
        }
    }

    let mut resultado = HashMap::new();
    for (categoria, (soma_total, k)) in por_categoria {
        if k > 0 && soma_total > 0 {
            if let Ok(media) = i64::try_from((soma_total + k / 2) / k) {
                if media > 0 {
                    resultado.insert(categoria, media);
                }
            }
        }
    }
    Ok(resultado)
}

#[tauri::command]
pub async fn orcamento_medias_3m(db: State<'_, Db>, ano: String, mes: String) -> Result<HashMap<String, i64>, String> {
    calcular_medias_3m(&db.0, &ano, &mes).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::collections::BTreeSet;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    fn chaves(valor: &serde_json::Value) -> BTreeSet<String> {
        valor.as_object().expect("deve ser objeto json").keys().cloned().collect()
    }

    #[tokio::test]
    async fn sem_metas_nem_receita_devolve_vazio() {
        let pool = pool_migrado().await;

        let resultado = ler_orcamento(&pool).await.expect("leitura não deve falhar");

        assert!(resultado.metas.is_empty());
        assert_eq!(resultado.receita_mensal_prevista, None);
    }

    #[tokio::test]
    async fn contrato_json_tem_so_os_campos_que_a_tela_le() {
        let pool = pool_migrado().await;
        salvar_meta(&pool, "Mercado", Some(150_000)).await.unwrap();
        let resultado = salvar_receita(&pool, Some(565_000)).await.unwrap();

        let json = serde_json::to_value(&resultado).unwrap();

        assert_eq!(chaves(&json), ["erro", "ok", "orcamento"].map(String::from).into());
        assert_eq!(chaves(&json["orcamento"]), ["metas", "receitaMensalPrevista"].map(String::from).into());
        assert!(json["orcamento"]["metas"]["Mercado"].is_i64(), "meta é inteiro de centavos, nunca float");
        assert!(json["orcamento"]["receitaMensalPrevista"].is_i64(), "receita é inteiro de centavos, nunca float");
    }

    #[tokio::test]
    async fn salvar_meta_cria_atualiza_e_devolve_o_orcamento_novo() {
        let pool = pool_migrado().await;

        let criado = salvar_meta(&pool, "Mercado", Some(100_000)).await.expect("criar não deve falhar");
        assert!(criado.ok);
        assert_eq!(criado.orcamento.metas.get("Mercado"), Some(&100_000));

        let atualizado = salvar_meta(&pool, "Mercado", Some(120_000)).await.expect("atualizar não deve falhar");
        assert_eq!(atualizado.orcamento.metas.get("Mercado"), Some(&120_000), "upsert sobrescreve, nunca soma");
    }

    #[tokio::test]
    async fn salvar_meta_sem_valor_remove_a_categoria() {
        let pool = pool_migrado().await;
        salvar_meta(&pool, "Lazer", Some(30_000)).await.unwrap();

        let resultado = salvar_meta(&pool, "Lazer", None).await.expect("remover não deve falhar");

        assert!(resultado.ok);
        assert!(!resultado.orcamento.metas.contains_key("Lazer"));
    }

    #[tokio::test]
    async fn remover_meta_inexistente_nao_falha() {
        let pool = pool_migrado().await;

        let resultado = salvar_meta(&pool, "Nunca existiu", None).await.expect("não deve ser Err");

        assert!(resultado.ok);
    }

    #[tokio::test]
    async fn salvar_meta_grava_categoria_apos_trim() {
        let pool = pool_migrado().await;

        let resultado = salvar_meta(&pool, "  Mercado  ", Some(50_000)).await.expect("não deve falhar");

        assert_eq!(resultado.orcamento.metas.get("Mercado"), Some(&50_000));
    }

    #[tokio::test]
    async fn categoria_vazia_e_falha_de_negocio_sem_gravar() {
        let pool = pool_migrado().await;

        let resultado = salvar_meta(&pool, "   ", Some(1000)).await.expect("não deve ser Err");

        assert!(!resultado.ok);
        assert_eq!(resultado.erro, Some("categoria ausente"));
        assert!(resultado.orcamento.metas.is_empty(), "nada deve ter sido gravado");
    }

    #[tokio::test]
    async fn meta_negativa_e_recusada_e_mantem_a_anterior() {
        let pool = pool_migrado().await;
        salvar_meta(&pool, "Mercado", Some(40_000)).await.unwrap();

        let resultado = salvar_meta(&pool, "Mercado", Some(-1)).await.expect("não deve ser Err");

        assert!(!resultado.ok);
        assert_eq!(resultado.erro, Some("valor negativo"));
        assert_eq!(resultado.orcamento.metas.get("Mercado"), Some(&40_000));
    }

    #[tokio::test]
    async fn resposta_da_gravacao_e_o_estado_que_a_leitura_seguinte_ve() {
        let pool = pool_migrado().await;
        let leitura_json = |l: &OrcamentoLeitura| serde_json::to_value(l).unwrap();

        let meta = salvar_meta(&pool, "Mercado", Some(150_000)).await.unwrap();
        assert_eq!(leitura_json(&meta.orcamento), leitura_json(&ler_orcamento(&pool).await.unwrap()));

        let receita = salvar_receita(&pool, Some(565_000)).await.unwrap();
        assert_eq!(leitura_json(&receita.orcamento), leitura_json(&ler_orcamento(&pool).await.unwrap()));

        let remocao = salvar_meta(&pool, "Mercado", None).await.unwrap();
        assert!(remocao.orcamento.metas.is_empty());
        assert_eq!(leitura_json(&remocao.orcamento), leitura_json(&ler_orcamento(&pool).await.unwrap()));
    }

    #[tokio::test]
    async fn meta_antiga_com_categoria_fora_da_regra_ainda_pode_ser_removida() {
        // Gravada antes da validação (ou vinda de um avulso antigo): o contrato
        // "ausência apaga" não pode deixar a linha presa para sempre.
        let pool = pool_migrado().await;
        let longa = "z".repeat(150);
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES (?, 100)")
            .bind(&longa)
            .execute(&pool)
            .await
            .unwrap();

        let r = salvar_meta(&pool, &longa, None).await.unwrap();

        assert!(r.ok, "remover não depende da regra de nome: {:?}", r.erro);
        assert!(r.orcamento.metas.is_empty());
    }

    async fn linhas_no_log_de_metas(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM orcamento_metas_log").fetch_one(pool).await.unwrap()
    }

    #[tokio::test]
    async fn valor_acima_do_teto_e_recusado_e_o_limite_exato_passa() {
        let pool = pool_migrado().await;
        let teto = crate::contas::VALOR_MAX_CENTAVOS;
        salvar_meta(&pool, "Mercado", Some(100)).await.unwrap();
        salvar_receita(&pool, Some(200)).await.unwrap();

        let meta = salvar_meta(&pool, "Mercado", Some(teto + 1)).await.unwrap();
        let receita = salvar_receita(&pool, Some(teto + 1)).await.unwrap();

        assert!(!meta.ok && !receita.ok, "acima do teto o JS perde precisão: recusar");
        assert_eq!(receita.orcamento.metas.get("Mercado"), Some(&100), "meta anterior intacta");
        assert_eq!(receita.orcamento.receita_mensal_prevista, Some(200), "receita anterior intacta");

        assert!(salvar_meta(&pool, "Mercado", Some(teto)).await.unwrap().ok);
        assert!(salvar_receita(&pool, Some(teto)).await.unwrap().ok);
    }

    #[tokio::test]
    async fn categoria_longa_ou_com_controle_e_recusada_sem_gravar_no_log() {
        let pool = pool_migrado().await;
        let longa = "x".repeat(101);
        for categoria in [longa.as_str(), "Mercado\nFalso", "Luz\u{0}"] {
            let r = salvar_meta(&pool, categoria, Some(100)).await.unwrap();
            assert!(!r.ok, "{categoria:?} deveria ser recusada");
            assert!(r.orcamento.metas.is_empty());
        }
        assert_eq!(linhas_no_log_de_metas(&pool).await, 0, "nada recusado entra no log append-only");
        assert!(salvar_meta(&pool, &"y".repeat(100), Some(100)).await.unwrap().ok, "100 caracteres ainda passa");
    }

    #[tokio::test]
    async fn salvar_receita_cria_atualiza_e_remove() {
        let pool = pool_migrado().await;

        assert_eq!(
            salvar_receita(&pool, Some(500_000)).await.unwrap().orcamento.receita_mensal_prevista,
            Some(500_000)
        );
        assert_eq!(
            salvar_receita(&pool, Some(600_000)).await.unwrap().orcamento.receita_mensal_prevista,
            Some(600_000),
            "upsert sobrescreve, nunca soma"
        );
        assert_eq!(salvar_receita(&pool, None).await.unwrap().orcamento.receita_mensal_prevista, None);
    }

    #[tokio::test]
    async fn receita_negativa_e_recusada() {
        let pool = pool_migrado().await;
        salvar_receita(&pool, Some(500_000)).await.unwrap();

        let resultado = salvar_receita(&pool, Some(-500)).await.expect("não deve ser Err");

        assert!(!resultado.ok);
        assert_eq!(resultado.orcamento.receita_mensal_prevista, Some(500_000));
    }

    #[tokio::test]
    async fn banco_recusa_float_e_negativo_mesmo_fora_do_comando() {
        let pool = pool_migrado().await;

        let meta_float =
            sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 10.5)")
                .execute(&pool)
                .await;
        let meta_negativa =
            sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', -100)")
                .execute(&pool)
                .await;
        let receita_float =
            sqlx::query("INSERT INTO orcamento_receita (id, valor_centavos) VALUES (1, 10.5)").execute(&pool).await;
        let segunda_receita =
            sqlx::query("INSERT INTO orcamento_receita (id, valor_centavos) VALUES (2, 100)").execute(&pool).await;

        assert!(meta_float.is_err(), "meta em REAL deveria ser recusada");
        assert!(meta_negativa.is_err(), "meta negativa deveria ser recusada");
        assert!(receita_float.is_err(), "receita em REAL deveria ser recusada");
        assert!(segunda_receita.is_err(), "receita é uma linha só (id = 1)");
    }

    /// Banco na versão 6 com a receita em `app_config` como TEXT: a 0007
    /// move o valor para `orcamento_receita` como INTEGER e apaga a chave.
    #[tokio::test]
    async fn migration_7_move_a_receita_de_texto_para_inteiro() {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        let mut ate_6 = sqlx::migrate!("./migrations");
        ate_6.migrations.to_mut().retain(|m| m.version <= 6);
        ate_6.run(&pool).await.expect("migrations até a 6");
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('receita_mensal_prevista', '565000')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 90000)")
            .execute(&pool)
            .await
            .unwrap();

        sqlx::migrate!("./migrations").run(&pool).await.expect("migration 7 deve rodar");

        let lido = ler_orcamento(&pool).await.unwrap();
        assert_eq!(lido.receita_mensal_prevista, Some(565_000));
        assert_eq!(lido.metas.get("Mercado"), Some(&90_000), "metas sobrevivem à reconstrução da tabela");
        let sobrou: Option<String> =
            sqlx::query_scalar("SELECT valor FROM app_config WHERE chave = 'receita_mensal_prevista'")
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert_eq!(sobrou, None, "a chave TEXT antiga sai de app_config");
    }

    /// O teto da receita já está em `valor_acima_do_teto_e_recusado_e_o_limite_exato_passa`
    /// e a categoria só com espaços em `categoria_vazia_e_falha_de_negocio_sem_gravar`.
    #[tokio::test]
    async fn categoria_com_acento_ou_emoji_grava_e_volta_igual_pela_leitura() {
        let pool = pool_migrado().await;
        let categorias = ["Saúde e Educação", "Água", "Lazer 🎮"];
        for (i, categoria) in categorias.iter().enumerate() {
            let r = salvar_meta(&pool, categoria, Some(1_000 * (i as i64 + 1))).await.unwrap();
            assert!(r.ok, "{categoria:?} deveria gravar: {:?}", r.erro);
        }

        let lido = ler_orcamento(&pool).await.unwrap();
        assert_eq!(lido.metas.len(), 3);
        for (i, categoria) in categorias.iter().enumerate() {
            assert_eq!(lido.metas.get(*categoria), Some(&(1_000 * (i as i64 + 1))), "{categoria:?} volta igual");
        }
    }

    #[tokio::test]
    async fn meta_e_receita_em_sequencia_a_resposta_da_receita_traz_a_meta() {
        let pool = pool_migrado().await;

        let meta = salvar_meta(&pool, "Mercado", Some(90_000)).await.unwrap();
        let receita = salvar_receita(&pool, Some(565_000)).await.unwrap();

        assert_eq!(meta.orcamento.receita_mensal_prevista, None, "a meta foi gravada antes da receita");
        assert_eq!(receita.orcamento.metas.get("Mercado"), Some(&90_000));
        assert_eq!(receita.orcamento.receita_mensal_prevista, Some(565_000));
        let lido = ler_orcamento(&pool).await.unwrap();
        assert_eq!(lido.metas, receita.orcamento.metas, "a resposta é o que a leitura seguinte vê");
        assert_eq!(lido.receita_mensal_prevista, receita.orcamento.receita_mensal_prevista);
    }

    async fn inserir_historico(
        pool: &SqlitePool,
        entidade: &str,
        categoria: &str,
        ano: &str,
        mes: &str,
        valor: Option<i64>,
        previsto: Option<i64>,
    ) {
        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos, previsto_centavos) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(entidade)
        .bind(categoria)
        .bind(ano)
        .bind(mes)
        .bind(valor)
        .bind(previsto)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn medias_3m_calcula_media_dos_tres_meses_anteriores_sem_incluir_mes_atual() {
        let pool = pool_migrado().await;
        // Alvo: 2026 ABR -> janela JAN, FEV, MAR de 2026 (não inclui ABR nem DEZ/2025).
        inserir_historico(&pool, "Mercado A", "Mercado", "2025", "DEZ", Some(999_999), None).await;
        inserir_historico(&pool, "Mercado A", "Mercado", "2026", "JAN", Some(10_000), None).await;
        inserir_historico(&pool, "Mercado B", "Mercado", "2026", "JAN", Some(2_000), None).await;
        inserir_historico(&pool, "Mercado A", "Mercado", "2026", "FEV", Some(20_000), None).await;
        inserir_historico(&pool, "Mercado A", "Mercado", "2026", "MAR", None, Some(30_000)).await;
        inserir_historico(&pool, "Mercado A", "Mercado", "2026", "ABR", Some(500_000), None).await;

        let medias = calcular_medias_3m(&pool, "2026", "ABR").await.unwrap();
        // (12_000 + 20_000 + 30_000) / 3 = 62_000 / 3 = 20_667 (arredondado: (62_000 + 1) / 3 = 20_667)
        assert_eq!(medias.get("Mercado"), Some(&20_667));
    }

    #[tokio::test]
    async fn medias_3m_vira_ano_corretamente_em_janeiro() {
        let pool = pool_migrado().await;
        // Alvo: 2026 JAN -> janela OUT, NOV, DEZ de 2025.
        inserir_historico(&pool, "Luz", "Casa", "2025", "SET", Some(90_000), None).await;
        inserir_historico(&pool, "Luz", "Casa", "2025", "OUT", Some(10_000), None).await;
        inserir_historico(&pool, "Luz", "Casa", "2025", "NOV", Some(20_000), None).await;
        inserir_historico(&pool, "Luz", "Casa", "2025", "DEZ", Some(30_000), None).await;
        inserir_historico(&pool, "Luz", "Casa", "2026", "JAN", Some(80_000), None).await;

        let medias_sigla = calcular_medias_3m(&pool, "2026", "jan").await.unwrap();
        assert_eq!(medias_sigla.get("Casa"), Some(&20_000));

        let medias_num = calcular_medias_3m(&pool, "2026", "01").await.unwrap();
        assert_eq!(medias_num.get("Casa"), Some(&20_000));
    }

    #[tokio::test]
    async fn medias_3m_divide_pelos_meses_com_gasto_e_ignora_valores_nulos_ou_zero() {
        let pool = pool_migrado().await;
        // Alvo: 2026 MAI -> janela FEV, MAR, ABR de 2026.
        // Saúde teve gasto apenas em FEV (10_000) e ABR (20_001); MAR teve 0 e NULL.
        inserir_historico(&pool, "Farmacia", "Saúde", "2026", "FEV", Some(10_000), None).await;
        inserir_historico(&pool, "Consulta", "Saúde", "2026", "MAR", Some(0), Some(5_000)).await;
        inserir_historico(&pool, "Exame", "Saúde", "2026", "MAR", None, None).await;
        inserir_historico(&pool, "Dentista", "Saúde", "2026", "ABR", Some(20_001), None).await;
        // Lazer teve apenas valor 0 e NULL, não entra no resultado.
        inserir_historico(&pool, "Cinema", "Lazer", "2026", "FEV", Some(0), None).await;
        inserir_historico(&pool, "Parque", "Lazer", "2026", "MAR", None, Some(0)).await;
        // Categoria em branco deve ser ignorada.
        inserir_historico(&pool, "Sem cat", "   ", "2026", "FEV", Some(10_000), None).await;

        let medias = calcular_medias_3m(&pool, "2026", "5").await.unwrap();
        // k = 2 -> (30_001 + 2/2) / 2 = 30_002 / 2 = 15_001
        assert_eq!(medias.get("Saúde"), Some(&15_001));
        assert!(!medias.contains_key("Lazer"));
        assert!(!medias.contains_key("   "));
        assert!(calcular_medias_3m(&pool, "2026", "13").await.unwrap().is_empty());
        assert!(calcular_medias_3m(&pool, "abcd", "JAN").await.unwrap().is_empty());
    }
}
