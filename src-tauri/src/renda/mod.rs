//! Renda mensal ( ): receitas extras e a receita do mês. A regra de
//! "qual é a receita do mês" mora só em `combinar_renda`; nenhuma tela soma por
//! conta própria. Valor de renda é sensível: fixture sintética nos testes.

pub mod contracheque;
pub mod tipos;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_contracheque;

use sqlx::{Row, SqliteConnection, SqlitePool};
use std::str::FromStr;
use tauri::State;

use crate::db::Db;
use crate::proventos::erro::{CodigoErroProventos, ErroProventos};
use crate::renda::tipos::{BaseRenda, ContrachequeDoAnoDto, LinhaReceitaExtraDto, RendaDoMesDto, TipoReceitaExtra};

const VALOR_MAXIMO_CENTAVOS: i64 = 1_000_000_000_000;
const DESCRICAO_MAXIMA: usize = 80;

fn erro_banco() -> ErroProventos {
    ErroProventos::novo(CodigoErroProventos::Banco)
}

fn data_de_calendario_valida(data: &str) -> bool {
    chrono::NaiveDate::parse_from_str(data, "%Y-%m-%d").is_ok_and(|d| d.format("%Y-%m-%d").to_string() == data)
}

fn linha_de(row: &sqlx::sqlite::SqliteRow) -> Result<LinhaReceitaExtraDto, ErroProventos> {
    let tipo: String = row.try_get("tipo").map_err(|_| erro_banco())?;
    Ok(LinhaReceitaExtraDto {
        id: row.try_get("id").map_err(|_| erro_banco())?,
        data_recebimento: row.try_get("data_recebimento").map_err(|_| erro_banco())?,
        valor_centavos: row.try_get("valor_centavos").map_err(|_| erro_banco())?,
        descricao: row.try_get("descricao").map_err(|_| erro_banco())?,
        tipo: TipoReceitaExtra::from_str(&tipo)?,
        criado_em: row.try_get("criado_em").map_err(|_| erro_banco())?,
    })
}

pub async fn registrar_extra_no_banco(
    pool: &SqlitePool,
    data: &str,
    valor_centavos: i64,
    descricao: &str,
    tipo: TipoReceitaExtra,
) -> Result<LinhaReceitaExtraDto, ErroProventos> {
    let descricao = descricao.trim();
    let tamanho = descricao.chars().count();
    if !data_de_calendario_valida(data)
        || !(1..=VALOR_MAXIMO_CENTAVOS).contains(&valor_centavos)
        || !(1..=DESCRICAO_MAXIMA).contains(&tamanho)
    {
        return Err(ErroProventos::novo(CodigoErroProventos::ReceitaExtraInvalida));
    }

    let row = sqlx::query(
        "INSERT INTO receitas_extras (data_recebimento, valor_centavos, descricao, tipo) VALUES (?, ?, ?, ?) \
         RETURNING id, data_recebimento, valor_centavos, descricao, tipo, criado_em",
    )
    .bind(data)
    .bind(valor_centavos)
    .bind(descricao)
    .bind(tipo.como_str())
    .fetch_one(pool)
    .await
    .map_err(|_| erro_banco())?;

    linha_de(&row)
}

#[cfg(test)]
pub async fn listar_extras_no_banco(pool: &SqlitePool, ano: &str) -> Result<Vec<LinhaReceitaExtraDto>, ErroProventos> {
    if !crate::scanner::ano_valido(ano) {
        return Err(ErroProventos::novo(CodigoErroProventos::Interno));
    }
    let rows = sqlx::query(
        "SELECT id, data_recebimento, valor_centavos, descricao, tipo, criado_em FROM receitas_extras \
         WHERE desfeito_em IS NULL AND substr(data_recebimento, 1, 4) = ? \
         ORDER BY data_recebimento, id",
    )
    .bind(ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;

    rows.iter().map(linha_de).collect()
}

pub async fn desfazer_extra_no_banco(pool: &SqlitePool, id: i64) -> Result<(), ErroProventos> {
    sqlx::query(
        "UPDATE receitas_extras SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE id = ? AND desfeito_em IS NULL",
    )
    .bind(id)
    .execute(pool)
    .await
    .map_err(|_| erro_banco())?;
    Ok(())
}

/// Contracheque ativo de um mês: competência «AAAA-MM», líquido e quando foi guardado.
pub struct ContrachequeGuardado {
    pub competencia: String,
    pub liquido_centavos: i64,
    pub confirmado_em: String,
}

/// Estimativa para um mês sem contracheque: o líquido do último contracheque anterior a `competencia`, desde que ele
/// tenha sido guardado depois da última vez em que a prevista foi digitada (`prevista_em`). A informação
/// mais nova vence: prevista digitada depois do contracheque continua valendo; prevista velha não esconde aumento.
pub fn estimativa_do_ultimo_contracheque(
    contracheques: &[ContrachequeGuardado],
    competencia: &str,
    prevista: Option<i64>,
    prevista_em: Option<&str>,
) -> Option<i64> {
    let ultimo = contracheques
        .iter()
        .filter(|b| b.competencia.as_str() < competencia)
        .max_by(|a, b| a.competencia.cmp(&b.competencia))?;
    let prevista_mais_nova = prevista.is_some() && prevista_em.is_some_and(|em| em >= ultimo.confirmado_em.as_str());
    if prevista_mais_nova {
        None
    } else {
        Some(ultimo.liquido_centavos)
    }
}

/// Contracheques ativos até o fim de `ano` (inclui anos anteriores: janeiro estima pelo dezembro passado).
async fn contracheques_ate_o_ano(pool: &SqlitePool, ano: &str) -> Result<Vec<ContrachequeGuardado>, ErroProventos> {
    let rows = sqlx::query(
        "SELECT ano, mes, valor_liquido_centavos, confirmado_em FROM proventos_historico          WHERE ano <= ? AND desfeito_em IS NULL ORDER BY id",
    )
    .bind(ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;
    rows.iter()
        .map(|row| {
            let ano: String = row.try_get("ano").map_err(|_| erro_banco())?;
            let mes: String = row.try_get("mes").map_err(|_| erro_banco())?;
            Ok(ContrachequeGuardado {
                competencia: format!("{ano}-{mes}"),
                liquido_centavos: row.try_get("valor_liquido_centavos").map_err(|_| erro_banco())?,
                confirmado_em: row.try_get("confirmado_em").map_err(|_| erro_banco())?,
            })
        })
        .collect()
}

/// Quando a prevista do Orçamento foi digitada pela última vez.
/// Usa a referência em `app_config` (que preserva a data anterior em caso de Desfazer),
/// caindo no `MAX(registrado_em)` de `orcamento_receita_log` se houver registro mais novo fora do comando.
pub(crate) async fn prevista_digitada_em_em(conn: &mut SqliteConnection) -> Result<Option<String>, sqlx::Error> {
    let log_id_ref: Option<i64> = sqlx::query_scalar(
        "SELECT CAST(valor AS INTEGER) FROM app_config WHERE chave = 'orcamento_receita_log_id_ref'",
    )
    .fetch_optional(&mut *conn)
    .await?;

    if let Some(ref_id) = log_id_ref {
        let mais_novo: Option<String> =
            sqlx::query_scalar("SELECT MAX(registrado_em) FROM orcamento_receita_log WHERE id > ?")
                .bind(ref_id)
                .fetch_one(&mut *conn)
                .await?;
        if mais_novo.is_some() {
            return Ok(mais_novo);
        }
        let salvo: Option<String> = sqlx::query_scalar(
            "SELECT NULLIF(valor, '') FROM app_config WHERE chave = 'orcamento_receita_digitada_em'",
        )
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
        return Ok(salvo);
    }

    sqlx::query_scalar("SELECT MAX(registrado_em) FROM orcamento_receita_log").fetch_one(&mut *conn).await
}

async fn prevista_digitada_em(pool: &SqlitePool) -> Result<Option<String>, ErroProventos> {
    let mut conn = pool.acquire().await.map_err(|_| erro_banco())?;
    prevista_digitada_em_em(&mut conn).await.map_err(|_| erro_banco())
}

/// Regra pura de combinação da renda do mês: contracheque guardado; senão, do mês atual em diante, a estimativa
/// pelo último contracheque (`ultimo_contracheque`, já decidida por `estimativa_do_ultimo_contracheque`) ou a prevista do
/// Orçamento; mais as extras. Sem salário/prevista, o total é `None` (as extras aparecem à parte).
pub fn combinar_renda(
    ano: &str,
    mes: &str,
    contracheque: Option<i64>,
    extras: i64,
    prevista_base: Option<i64>,
    ultimo_contracheque: Option<i64>,
    mes_atual_ou_futuro: bool,
) -> RendaDoMesDto {
    let prevista_centavos = if mes_atual_ou_futuro { prevista_base } else { None };
    let ultimo_contracheque = if mes_atual_ou_futuro { ultimo_contracheque } else { None };

    let (base, total_centavos) = match (contracheque, ultimo_contracheque, prevista_centavos) {
        (Some(b), _, _) => (BaseRenda::Contracheque, Some(b + extras)),
        (None, Some(u), _) => (BaseRenda::UltimoContracheque, Some(u + extras)),
        (None, None, Some(p)) => (BaseRenda::Prevista, Some(p + extras)),
        (None, None, None) => (BaseRenda::Nenhuma, None),
    };

    RendaDoMesDto {
        ano: ano.to_string(),
        mes: mes.to_string(),
        contracheque_centavos: contracheque,
        extras_centavos: extras,
        prevista_centavos,
        base,
        total_centavos,
        renda_extra_centavos: 0,
    }
}

/// Receita do mês: contracheque guardado, senão a prevista do Orçamento (só do mês
/// atual em diante), mais as extras. Sem base conhecida o total é `None`, mesmo
/// havendo extras: sem salário o saldo enganaria, e a tela mostra as extras à parte.
/// Só os testes a chamam: é a referência de 3 consultas por mês contra a leitura do ano inteiro.
#[cfg(test)]
pub async fn renda_do_mes(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
    hoje_ano: &str,
    hoje_mes: &str,
) -> Result<RendaDoMesDto, ErroProventos> {
    let contracheque_centavos: Option<i64> = sqlx::query_scalar(
        "SELECT valor_liquido_centavos FROM proventos_historico WHERE ano = ? AND mes = ? AND desfeito_em IS NULL",
    )
    .bind(ano)
    .bind(mes)
    .fetch_optional(pool)
    .await
    .map_err(|_| erro_banco())?;

    let extras_centavos: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(valor_centavos), 0) FROM receitas_extras \
         WHERE desfeito_em IS NULL AND substr(data_recebimento, 1, 7) = ?",
    )
    .bind(format!("{ano}-{mes}"))
    .fetch_one(pool)
    .await
    .map_err(|_| erro_banco())?;

    // Texto "AAAA-MM" com zero à esquerda compara na ordem do calendário.
    let mes_atual_ou_futuro = format!("{ano}-{mes}") >= format!("{hoje_ano}-{hoje_mes}");
    let prevista_base: Option<i64> = if mes_atual_ou_futuro {
        sqlx::query_scalar("SELECT valor_centavos FROM orcamento_receita WHERE id = 1")
            .fetch_optional(pool)
            .await
            .map_err(|_| erro_banco())?
            .filter(|&valor| valor > 0)
    } else {
        None
    };

    let contracheques = contracheques_ate_o_ano(pool, ano).await?;
    let prevista_em = prevista_digitada_em(pool).await?;
    let ultimo =
        estimativa_do_ultimo_contracheque(&contracheques, &format!("{ano}-{mes}"), prevista_base, prevista_em.as_deref());
    let mut renda =
        combinar_renda(ano, mes, contracheque_centavos, extras_centavos, prevista_base, ultimo, mes_atual_ou_futuro);
    renda.renda_extra_centavos =
        crate::renda_extra::total_renda_extra_mes(pool, ano, mes).await.map_err(|_| erro_banco())?;
    Ok(renda)
}

pub async fn renda_do_ano_no_banco(
    pool: &SqlitePool,
    ano: &str,
    hoje_ano: &str,
    hoje_mes: &str,
) -> Result<Vec<RendaDoMesDto>, ErroProventos> {
    if !crate::scanner::ano_valido(ano) {
        return Err(ErroProventos::novo(CodigoErroProventos::Interno));
    }

    // 1. Contracheques ativos do ano
    let contracheques_rows = sqlx::query(
        "SELECT mes, valor_liquido_centavos FROM proventos_historico \
         WHERE ano = ? AND desfeito_em IS NULL ORDER BY id",
    )
    .bind(ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;

    let mut contracheques_por_mes: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for row in contracheques_rows {
        let mes: String = row.try_get("mes").map_err(|_| erro_banco())?;
        let valor: i64 = row.try_get("valor_liquido_centavos").map_err(|_| erro_banco())?;
        contracheques_por_mes.entry(mes).or_insert(valor);
    }

    // 2. Extras do ano somadas por mês (intervalo sargável usa idx_receitas_extras_data_ativas)
    let ano_num: i32 = ano.parse().map_err(|_| ErroProventos::novo(CodigoErroProventos::Interno))?;
    let proximo_ano = ano_num.checked_add(1).ok_or_else(|| ErroProventos::novo(CodigoErroProventos::Interno))?;
    let inicio_ano = format!("{ano_num:04}-01-01");
    let fim_ano = format!("{proximo_ano:04}-01-01");
    let extras_rows = sqlx::query(
        "SELECT substr(data_recebimento, 6, 2), COALESCE(SUM(valor_centavos), 0) FROM receitas_extras \
         WHERE desfeito_em IS NULL AND data_recebimento >= ? AND data_recebimento < ? \
         GROUP BY substr(data_recebimento, 6, 2)",
    )
    .bind(&inicio_ano)
    .bind(&fim_ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;

    let mut extras_por_mes: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for row in extras_rows {
        let mes: String = row.try_get(0).map_err(|_| erro_banco())?;
        let soma: i64 = row.try_get(1).map_err(|_| erro_banco())?;
        extras_por_mes.insert(mes, soma);
    }

    // 3. Receita prevista do orçamento
    let prevista_row = sqlx::query("SELECT valor_centavos FROM orcamento_receita WHERE id = 1")
        .fetch_optional(pool)
        .await
        .map_err(|_| erro_banco())?;
    let prevista_base: Option<i64> = match prevista_row {
        Some(row) => {
            let valor: i64 = row.try_get("valor_centavos").map_err(|_| erro_banco())?;
            if valor > 0 {
                Some(valor)
            } else {
                None
            }
        }
        None => None,
    };

    // 4. Último contracheque guardado (qualquer ano até este) para estimar mês sem contracheque
    let contracheques = contracheques_ate_o_ano(pool, ano).await?;
    let prevista_em = prevista_digitada_em(pool).await?;

    // 5. Renda extra ativa somada por mês
    let renda_extra_rows = sqlx::query(
        "SELECT mes, COALESCE(SUM(valor_liquido_centavos), 0) FROM renda_extra \
         WHERE ano = ? AND desfeito_em IS NULL GROUP BY mes",
    )
    .bind(ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;
    let mut renda_extra_por_mes: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for row in renda_extra_rows {
        let mes: String = row.try_get(0).map_err(|_| erro_banco())?;
        let soma: i64 = row.try_get(1).map_err(|_| erro_banco())?;
        renda_extra_por_mes.insert(mes, soma);
    }

    let mut meses = Vec::with_capacity(12);
    for numero in 1..=12 {
        let mes_str = format!("{numero:02}");
        let contracheque = contracheques_por_mes.get(&mes_str).copied();
        let extras = extras_por_mes.get(&mes_str).copied().unwrap_or(0);
        let mes_atual_ou_futuro = format!("{ano}-{mes_str}") >= format!("{hoje_ano}-{hoje_mes}");
        let competencia = format!("{ano}-{mes_str}");
        let ultimo = estimativa_do_ultimo_contracheque(&contracheques, &competencia, prevista_base, prevista_em.as_deref());
        let mut renda = combinar_renda(ano, &mes_str, contracheque, extras, prevista_base, ultimo, mes_atual_ou_futuro);
        renda.renda_extra_centavos = renda_extra_por_mes.get(&mes_str).copied().unwrap_or(0);
        meses.push(renda);
    }
    Ok(meses)
}

#[tauri::command]
pub async fn receitas_extras_desfazer(db: State<'_, Db>, id: i64) -> Result<(), ErroProventos> {
    desfazer_extra_no_banco(&db.0, id).await
}

#[tauri::command]
pub async fn renda_do_ano(db: State<'_, Db>, ano: String) -> Result<Vec<RendaDoMesDto>, ErroProventos> {
    let agora = chrono::Local::now();
    renda_do_ano_no_banco(&db.0, &ano, &agora.format("%Y").to_string(), &agora.format("%m").to_string()).await
}

#[tauri::command]
pub async fn contracheque_do_ano(db: State<'_, Db>, ano: String) -> Result<ContrachequeDoAnoDto, ErroProventos> {
    contracheque::contracheque_do_ano_no_banco(&db.0, &ano).await
}
