//! Histórico de proventos pelos holerites ( ). Reaproveita a Caixa de
//! entrada para o vigia mensal (sem watcher novo) e guarda o confirmado em
//! `proventos_historico` (migração 0034). Documento de renda nunca entra
//! em commit, teste ou log com conteúdo real — fixture sintética sempre
//! (, adendo de 22/10).

pub mod erro;
pub mod tipos;

#[cfg(test)]
mod tests_comandos;
#[cfg(test)]
mod tests_contrato;
#[cfg(test)]
mod tests_migracao;

use sqlx::{Row, SqlitePool};
use tauri::State;

use crate::db::Db;
use crate::proventos::erro::{CodigoErroProventos, ErroProventos};
use crate::proventos::tipos::{
    ItemLoteHolerite, LinhaProventosHistoricoDto, OrigemProvento, RecusaLote, ResultadoLoteHolerite,
};

fn origem_de_str(s: &str) -> Result<OrigemProvento, ErroProventos> {
    match s {
        "holerite" => Ok(OrigemProvento::Holerite),
        _ => Err(ErroProventos::novo(CodigoErroProventos::Interno)),
    }
}

fn origem_para_str(origem: OrigemProvento) -> &'static str {
    match origem {
        OrigemProvento::Holerite => "holerite",
    }
}

fn normalizar_mes(mes: &str) -> Option<String> {
    if mes.len() == 2
        && matches!(mes, "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12")
    {
        Some(mes.to_string())
    } else {
        crate::scanner::descoberta::mes_num(mes).map(|n| format!("{n:02}"))
    }
}

fn erro_banco() -> ErroProventos {
    ErroProventos::novo(CodigoErroProventos::Banco)
}

/// Mês em dois dígitos e ano de quatro, ou `Interno` (a tela nunca manda outra coisa).
fn validar_mes_e_ano(ano: &str, mes: &str) -> Result<String, ErroProventos> {
    let Some(mes) = normalizar_mes(mes) else {
        return Err(ErroProventos::novo(CodigoErroProventos::Interno));
    };
    if !crate::scanner::ano_valido(ano) {
        return Err(ErroProventos::novo(CodigoErroProventos::Interno));
    }
    Ok(mes)
}

async fn inserir_linha(
    conn: &mut sqlx::SqliteConnection,
    ano: &str,
    mes: &str,
    valor_centavos: i64,
    origem: OrigemProvento,
    caminho: &Option<String>,
    hash: &Option<String>,
) -> Result<LinhaProventosHistoricoDto, ErroProventos> {
    let row = match sqlx::query(
        "INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256) \
         VALUES (?, ?, ?, ?, ?, ?) \
         RETURNING id, ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256, confirmado_em, desfeito_em",
    )
    .bind(ano)
    .bind(mes)
    .bind(valor_centavos)
    .bind(origem_para_str(origem))
    .bind(caminho)
    .bind(hash)
    .fetch_one(&mut *conn)
    .await
    {
        Ok(r) => r,
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ErroProventos::novo(CodigoErroProventos::MesJaConfirmado));
        }
        Err(_) => return Err(erro_banco()),
    };

    let origem_str: String = row.try_get("origem").map_err(|_| erro_banco())?;
    Ok(LinhaProventosHistoricoDto {
        id: row.try_get("id").map_err(|_| erro_banco())?,
        ano: row.try_get("ano").map_err(|_| erro_banco())?,
        mes: row.try_get("mes").map_err(|_| erro_banco())?,
        valor_liquido_centavos: row.try_get("valor_liquido_centavos").map_err(|_| erro_banco())?,
        origem: origem_de_str(&origem_str)?,
        caminho_documento: row.try_get("caminho_documento").map_err(|_| erro_banco())?,
        hash_sha256: row.try_get("hash_sha256").map_err(|_| erro_banco())?,
        confirmado_em: row.try_get("confirmado_em").map_err(|_| erro_banco())?,
        desfeito_em: row.try_get("desfeito_em").map_err(|_| erro_banco())?,
    })
}

/// Teto de `valor_liquido_centavos` no CHECK da migração 0034.
const TETO_CENTAVOS: i64 = 1_000_000_000_000;

pub async fn confirmar_lote_no_banco(
    pool: &SqlitePool,
    itens: Vec<ItemLoteHolerite>,
) -> Result<ResultadoLoteHolerite, ErroProventos> {
    if itens.is_empty() {
        return Ok(ResultadoLoteHolerite { guardados: Vec::new(), recusados: Vec::new() });
    }

    let mut guardados = Vec::new();
    let mut recusados = Vec::new();

    let mut tx = pool.begin().await.map_err(|_| erro_banco())?;

    for item in itens {
        // Mesmas regras do CHECK da 0034: violá-las no INSERT viraria erro de banco e desfaria o lote inteiro.
        let sem_caminho = item.caminho.as_deref().is_none_or(str::is_empty);
        if item.valor_centavos <= 0 || item.valor_centavos > TETO_CENTAVOS || sem_caminho {
            recusados.push(RecusaLote { caminho: item.caminho, codigo: CodigoErroProventos::Interno });
            continue;
        }

        let mes = match validar_mes_e_ano(&item.ano, &item.mes) {
            Ok(m) => m,
            Err(_) => {
                recusados.push(RecusaLote { caminho: item.caminho, codigo: CodigoErroProventos::Interno });
                continue;
            }
        };

        match inserir_linha(
            &mut tx,
            &item.ano,
            &mes,
            item.valor_centavos,
            OrigemProvento::Holerite,
            &item.caminho,
            &None,
        )
        .await
        {
            Ok(linha) => guardados.push(linha),
            Err(e) if e.codigo == CodigoErroProventos::MesJaConfirmado => {
                recusados.push(RecusaLote { caminho: item.caminho, codigo: CodigoErroProventos::MesJaConfirmado });
            }
            Err(e) => {
                let _ = tx.rollback().await;
                return Err(e);
            }
        }
    }

    tx.commit().await.map_err(|_| erro_banco())?;

    Ok(ResultadoLoteHolerite { guardados, recusados })
}

#[tauri::command]
pub async fn proventos_historico_confirmar_lote(
    db: State<'_, Db>,
    itens: Vec<ItemLoteHolerite>,
) -> Result<ResultadoLoteHolerite, ErroProventos> {
    confirmar_lote_no_banco(&db.0, itens).await
}

// apoio de teste: semeia e desfaz linha de proventos_historico; o app grava só pelos comandos em lote (L-EX-5)
#[cfg(test)]
pub async fn confirmar_no_banco(
    pool: &SqlitePool,
    ano: String,
    mes: String,
    valor_centavos: i64,
    origem: OrigemProvento,
    caminho: Option<String>,
    hash: Option<String>,
) -> Result<LinhaProventosHistoricoDto, ErroProventos> {
    let mes = validar_mes_e_ano(&ano, &mes)?;
    let mut conn = pool.acquire().await.map_err(|_| erro_banco())?;
    inserir_linha(&mut conn, &ano, &mes, valor_centavos, origem, &caminho, &hash).await
}

#[cfg(test)]
pub async fn listar_no_banco(
    pool: &SqlitePool,
    ano: Option<String>,
) -> Result<Vec<LinhaProventosHistoricoDto>, ErroProventos> {
    let rows = match ano {
        Some(ano_filtro) => {
            sqlx::query(
                "SELECT id, ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256, confirmado_em, desfeito_em \
                 FROM proventos_historico \
                 WHERE ano = ? \
                 ORDER BY ano, mes, id",
            )
            .bind(ano_filtro)
            .fetch_all(pool)
            .await
        }
        None => {
            sqlx::query(
                "SELECT id, ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256, confirmado_em, desfeito_em \
                 FROM proventos_historico \
                 ORDER BY ano, mes, id",
            )
            .fetch_all(pool)
            .await
        }
    }
    .map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;

    let mut resultado = Vec::with_capacity(rows.len());
    for row in rows {
        let id: i64 = row.try_get("id").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let ano: String = row.try_get("ano").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let mes: String = row.try_get("mes").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let valor_liquido_centavos: i64 =
            row.try_get("valor_liquido_centavos").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let origem_str: String = row.try_get("origem").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let caminho_documento: Option<String> =
            row.try_get("caminho_documento").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let hash_sha256: Option<String> =
            row.try_get("hash_sha256").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let confirmado_em: String =
            row.try_get("confirmado_em").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;
        let desfeito_em: Option<String> =
            row.try_get("desfeito_em").map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;

        let origem = origem_de_str(&origem_str)?;

        resultado.push(LinhaProventosHistoricoDto {
            id,
            ano,
            mes,
            valor_liquido_centavos,
            origem,
            caminho_documento,
            hash_sha256,
            confirmado_em,
            desfeito_em,
        });
    }

    Ok(resultado)
}

// apoio de teste: semeia e desfaz linha de proventos_historico; o app grava só pelos comandos em lote (L-EX-5)
#[cfg(test)]
pub async fn desfazer_no_banco(pool: &SqlitePool, id: i64) -> Result<(), ErroProventos> {
    sqlx::query(
        "UPDATE proventos_historico \
         SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE id = ? AND desfeito_em IS NULL",
    )
    .bind(id)
    .execute(pool)
    .await
    .map_err(|_| ErroProventos::novo(CodigoErroProventos::Banco))?;

    Ok(())
}

pub async fn desfazer_lote_no_banco(pool: &SqlitePool, ids: Vec<i64>) -> Result<(), ErroProventos> {
    if ids.is_empty() {
        return Ok(());
    }

    let mut tx = pool.begin().await.map_err(|_| erro_banco())?;
    for id in ids {
        sqlx::query(
            "UPDATE proventos_historico \
             SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
             WHERE id = ? AND desfeito_em IS NULL",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| erro_banco())?;
    }
    tx.commit().await.map_err(|_| erro_banco())?;

    Ok(())
}

#[tauri::command]
pub async fn proventos_historico_desfazer_lote(db: State<'_, Db>, ids: Vec<i64>) -> Result<(), ErroProventos> {
    desfazer_lote_no_banco(&db.0, ids).await
}
