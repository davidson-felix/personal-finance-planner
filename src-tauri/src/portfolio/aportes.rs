//! Quanto foi aportado na carteira num mês: é o que a sobra do mês desconta
//! para a Carteira mostrar o que ainda está disponível. Ativo lançado à mão
//! conta pelo log de alterações; ativo ligado à B3 conta pelas compras do
//! livro. Venda não devolve valor.

use serde::Serialize;
use sqlx::{Row, SqliteConnection, SqlitePool};
use std::collections::{HashMap, HashSet};
use tauri::State;

use super::{aplicar_micros, SQL_TAXA_MAIS_RECENTE};
use crate::db::Db;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AportadoNoMes {
    pub total_centavos: i64,
    /// Aportes em dólar sem câmbio no banco: ficam fora do total e a tela avisa.
    pub ativos_sem_cambio: i64,
}

/// Como o ativo estava depois de uma linha do log.
#[derive(Default, Clone, Copy)]
struct Retrato {
    quantidade: i64,
    preco_medio: i64,
    custo_centavos: i64,
    aportado_centavos: i64,
    removido: bool,
    /// A última linha foi uma venda que continua valendo (não desfeita até o mês consultado).
    por_venda_viva: bool,
    sem_cambio: bool,
}

/// Estado de um ativo enquanto o log é percorrido em ordem.
#[derive(Default)]
struct Andamento {
    atual: Retrato,
    /// Retrato de antes da última linha: a linha que volta a ele é um Desfazer.
    anterior: Option<Retrato>,
}

fn periodo_valido(ano: &str, mes: &str) -> bool {
    let so_digitos = |texto: &str| texto.bytes().all(|b| b.is_ascii_digit());
    ano.len() == 4
        && so_digitos(ano)
        && mes.len() == 2
        && so_digitos(mes)
        && mes.parse::<u8>().is_ok_and(|m| (1..=12).contains(&m))
}

fn intervalo_mes(ano: &str, mes: &str) -> Result<(String, String), String> {
    if !periodo_valido(ano, mes) {
        return Err("período inválido".into());
    }
    let ano_n: i32 = ano.parse().map_err(|_| "período inválido".to_string())?;
    let mes_n: u32 = mes.parse().map_err(|_| "período inválido".to_string())?;
    let (prox_ano, prox_mes) = if mes_n == 12 { (ano_n + 1, 1) } else { (ano_n, mes_n + 1) };
    Ok((format!("{ano_n:04}-{mes_n:02}-01"), format!("{prox_ano:04}-{prox_mes:02}-01")))
}

pub(crate) async fn aportado_no_mes_em(
    conn: &mut SqliteConnection,
    ano: &str,
    mes: &str,
) -> Result<AportadoNoMes, String> {
    let (inicio_mes, inicio_proximo_mes) = intervalo_mes(ano, mes)?;
    let competencia = format!("{ano}-{mes}");

    let ligados_b3: HashSet<String> =
        sqlx::query_scalar("SELECT ativo_id FROM portfolio_vinculos WHERE ativo_id IS NOT NULL")
            .fetch_all(&mut *conn)
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .collect();

    let taxa_usd_brl: Option<i64> = sqlx::query_scalar(SQL_TAXA_MAIS_RECENTE)
        .bind("USD")
        .bind("BRL")
        .fetch_optional(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;

    // O log guarda a hora em UTC; o mês da sobra é o do relógio de quem usa.
    let linhas = sqlx::query(
        "SELECT ativo_id, operacao, moeda, quantidade_micros, preco_medio_centavos, registrado_em, \
                strftime('%Y-%m', registrado_em, 'localtime') AS competencia \
         FROM portfolio_ativos_log \
         WHERE strftime('%Y-%m', registrado_em, 'localtime') <= ? \
         ORDER BY id",
    )
    .bind(&competencia)
    .fetch_all(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;

    // Vendas até o fim do mês consultado, na ordem em que foram gravadas, para casar cada
    // redução do log com a sua venda (nunca com remoção ou edição anterior à venda).
    // Venda que só foi desfeita depois do mês consultado ainda valia naquele mês.
    let vendas = sqlx::query(
        "SELECT v.ativo_id, v.quantidade_micros, v.vendido_em, \
                NOT EXISTS (SELECT 1 FROM portfolio_vendas_desfeitas d \
                            WHERE d.venda_id = v.id AND strftime('%Y-%m', d.desfeita_em, 'localtime') <= ?) AS viva \
         FROM portfolio_vendas v \
         WHERE strftime('%Y-%m', v.vendido_em, 'localtime') <= ? \
         ORDER BY v.id",
    )
    .bind(&competencia)
    .bind(&competencia)
    .fetch_all(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;
    let mut vendas_por_ativo: HashMap<String, Vec<(i64, String, bool)>> = HashMap::new();
    for venda in &vendas {
        let ativo_id: String = venda.try_get("ativo_id").map_err(|e| e.to_string())?;
        let quantidade: i64 = venda.try_get("quantidade_micros").map_err(|e| e.to_string())?;
        let vendido_em: String = venda.try_get("vendido_em").map_err(|e| e.to_string())?;
        let viva: bool = venda.try_get("viva").map_err(|e| e.to_string())?;
        vendas_por_ativo.entry(ativo_id).or_default().push((quantidade, vendido_em, viva));
    }

    let mut por_ativo: HashMap<String, Andamento> = HashMap::new();
    for linha in &linhas {
        let ativo_id: String = linha.try_get("ativo_id").map_err(|e| e.to_string())?;
        if ligados_b3.contains(&ativo_id) {
            continue;
        }
        let operacao: String = linha.try_get("operacao").map_err(|e| e.to_string())?;
        let moeda: String = linha.try_get("moeda").map_err(|e| e.to_string())?;
        let quantidade: i64 = linha.try_get("quantidade_micros").map_err(|e| e.to_string())?;
        let preco_medio: i64 = linha.try_get("preco_medio_centavos").map_err(|e| e.to_string())?;
        let registrado_em: String = linha.try_get("registrado_em").map_err(|e| e.to_string())?;
        let linha_competencia: Option<String> = linha.try_get("competencia").map_err(|e| e.to_string())?;
        let no_mes = linha_competencia.as_deref() == Some(competencia.as_str());

        let removendo = operacao == "delete";
        let atual = por_ativo.get(&ativo_id).map(|a| a.atual).unwrap_or_default();

        // Editar só nome, tipo ou moeda grava linha igual: não é movimento.
        if !removendo && !atual.removido && quantidade == atual.quantidade && preco_medio == atual.preco_medio {
            continue;
        }

        // A redução é venda quando a próxima venda ainda não casada do ativo tem a mesma quantidade
        // e já existia no instante da linha do log (`vendido_em <= registrado_em`).
        let baixa = if removendo { atual.quantidade } else { atual.quantidade.saturating_sub(quantidade) };
        let por_venda_viva = baixa > 0
            && vendas_por_ativo.get_mut(&ativo_id).is_some_and(|vendas_do_ativo| {
                vendas_do_ativo
                    .iter()
                    .position(|(vendida, vendido_em, _)| {
                        *vendida == baixa && vendido_em.as_str() <= registrado_em.as_str()
                    })
                    .is_some_and(|indice| vendas_do_ativo.remove(indice).2)
            });

        let andamento = por_ativo.entry(ativo_id).or_default();

        if removendo {
            andamento.anterior = Some(atual);
            andamento.atual = Retrato { quantidade: 0, custo_centavos: 0, removido: true, por_venda_viva, ..atual };
            continue;
        }

        // Voltar exatamente ao retrato de antes da última linha é Desfazer (edição, venda ou
        // remoção desfeita). Com venda que continua valendo não é: vender o que acabou de comprar
        // não devolve valor, e recomprar o que vendeu é aporte.
        if let Some(anterior) = andamento.anterior {
            let volta = quantidade == anterior.quantidade && preco_medio == anterior.preco_medio;
            if volta && !anterior.removido && !por_venda_viva && !atual.por_venda_viva {
                andamento.atual = anterior;
                andamento.anterior = None;
                continue;
            }
        }

        let custo_na_moeda = aplicar_micros(preco_medio, quantidade);
        let custo = if moeda == "USD" {
            taxa_usd_brl.map(|taxa| aplicar_micros(custo_na_moeda, taxa))
        } else {
            Some(custo_na_moeda)
        };

        // Só aumento de quantidade é aporte: corrigir o preço médio não conta, nem o retrato
        // de abertura, que já estava na carteira.
        let mut novo = Retrato {
            quantidade,
            preco_medio,
            custo_centavos: custo.unwrap_or(0),
            aportado_centavos: atual.aportado_centavos,
            removido: false,
            por_venda_viva,
            sem_cambio: atual.sem_cambio,
        };
        if no_mes && operacao != "snapshot_inicial" && quantidade > atual.quantidade {
            match custo {
                Some(custo) => {
                    novo.aportado_centavos =
                        novo.aportado_centavos.saturating_add(custo.saturating_sub(atual.custo_centavos).max(0));
                }
                None => novo.sem_cambio = true,
            }
        }
        andamento.anterior = Some(atual);
        andamento.atual = novo;
    }

    // Remover é corrigir lançamento errado; quem sai por venda continua contando o que aportou.
    let mut total: i64 = 0;
    let mut ativos_sem_cambio: i64 = 0;
    for andamento in por_ativo.values() {
        let retrato = andamento.atual;
        if retrato.removido && !retrato.por_venda_viva {
            continue;
        }
        total = total.saturating_add(retrato.aportado_centavos);
        if retrato.sem_cambio {
            ativos_sem_cambio += 1;
        }
    }

    // Só chave ligada a um ativo: compra de chave solta pode ser a mesma de um ativo lançado à mão.
    let compras_b3: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(valor_centavos), 0) FROM portfolio_movimentacoes \
         WHERE evento = 'compra' AND sentido = 'credito' AND data >= ? AND data < ? \
           AND ativo_chave IN (SELECT ativo_chave FROM portfolio_vinculos WHERE ativo_id IS NOT NULL)",
    )
    .bind(&inicio_mes)
    .bind(&inicio_proximo_mes)
    .fetch_one(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;

    Ok(AportadoNoMes { total_centavos: total.saturating_add(compras_b3), ativos_sem_cambio })
}

pub(crate) async fn aportado_no_mes_logic(pool: &SqlitePool, ano: &str, mes: &str) -> Result<AportadoNoMes, String> {
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    aportado_no_mes_em(&mut conn, ano, mes).await
}

/// `mes` com dois dígitos («11»), como em `renda_do_ano`.
#[tauri::command]
pub async fn portfolio_aportado_no_mes(db: State<'_, Db>, ano: String, mes: String) -> Result<AportadoNoMes, String> {
    aportado_no_mes_logic(&db.0, &ano, &mes).await
}

#[cfg(test)]
mod tests {
    use super::super::teste::{pool_migrado, taxa};
    use super::super::MICRO;
    use super::*;

    /// Linha do log com data escolhida (meio do mês e meio-dia: longe de qualquer virada por fuso).
    async fn log(pool: &SqlitePool, ativo: &str, operacao: &str, moeda: &str, quantidade: i64, preco: i64, dia: &str) {
        sqlx::query(
            "INSERT INTO portfolio_ativos_log \
             (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em, registrado_em) \
             VALUES (?, ?, 'acao', ?, ?, ?, ?, ?, ?)",
        )
        .bind(ativo)
        .bind(operacao)
        .bind(ativo.to_uppercase())
        .bind(moeda)
        .bind(quantidade)
        .bind(preco)
        .bind(format!("{dia}T12:00:00.000Z"))
        .bind(format!("{dia}T12:00:00.000Z"))
        .execute(pool)
        .await
        .unwrap();
    }

    async fn compra_b3(pool: &SqlitePool, chave: &str, evento: &str, sentido: &str, valor: i64, dia: &str) {
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes \
             (data, sentido, evento, produto_b3, ativo_chave, classe_b3, quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES (?, ?, ?, 'Produto', ?, 'renda_variavel', 1000000, ?, 'manual', ?)",
        )
        .bind(dia)
        .bind(sentido)
        .bind(evento)
        .bind(chave)
        .bind(valor)
        .bind(format!("{chave}-{dia}-{evento}-{valor}"))
        .execute(pool)
        .await
        .unwrap();
    }

    /// Venda viva de `ativo` no dia; devolve o id para o teste poder desfazê-la.
    async fn venda(pool: &SqlitePool, ativo: &str, quantidade: i64, zerou: bool, dia: &str) -> i64 {
        sqlx::query(
            "INSERT INTO portfolio_vendas \
             (ativo_id, tipo, ticker, moeda, quantidade_micros, preco_venda_centavos, preco_medio_centavos, \
              valor_venda_centavos, custo_baixado_centavos, zerou_posicao, vendido_em) \
             VALUES (?, 'acao', ?, 'BRL', ?, 1200, 1000, ?, ?, ?, ?)",
        )
        .bind(ativo)
        .bind(ativo.to_uppercase())
        .bind(quantidade)
        .bind(aplicar_micros(1_200, quantidade))
        .bind(aplicar_micros(1_000, quantidade))
        .bind(zerou)
        .bind(format!("{dia}T12:00:00.000Z"))
        .execute(pool)
        .await
        .unwrap()
        .last_insert_rowid()
    }

    async fn total(pool: &SqlitePool) -> i64 {
        aportado_no_mes_logic(pool, "2026", "11").await.unwrap().total_centavos
    }

    #[tokio::test]
    async fn ativo_novo_no_mes_conta_quantidade_vezes_preco_medio() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_500, "2026-11-10").await;
        assert_eq!(total(&pool).await, 15_000);
    }

    #[tokio::test]
    async fn aumento_de_posicao_conta_so_a_diferenca_de_custo() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_200, "2026-11-10").await;
        assert_eq!(total(&pool).await, 18_000 - 10_000);
    }

    #[tokio::test]
    async fn mes_anterior_e_snapshot_inicial_nao_entram() {
        let pool = pool_migrado().await;
        log(&pool, "a", "snapshot_inicial", "BRL", 10 * MICRO, 1_000, "2026-09-10").await;
        log(&pool, "b", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-20").await;
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn correcao_de_preco_medio_sem_mudar_quantidade_nao_e_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_300, "2026-11-10").await;
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn lancamento_criado_e_removido_no_mes_se_anula() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-10").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-11").await;
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn venda_parcial_nao_devolve_valor_e_venda_desfeita_nao_vira_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "update", "BRL", 4 * MICRO, 1_000, "2026-11-10").await;
        let venda_id = venda(&pool, "a", 6 * MICRO, false, "2026-11-10").await;
        assert_eq!(total(&pool).await, 10_000, "a venda não devolve valor à sobra");
        sqlx::query(
            "INSERT INTO portfolio_vendas_desfeitas (venda_id, desfeita_em) VALUES (?, '2026-11-11T12:00:00.000Z')",
        )
        .bind(venda_id)
        .execute(&pool)
        .await
        .unwrap();
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-11").await;
        assert_eq!(total(&pool).await, 10_000, "voltar à quantidade de antes da venda não é aporte novo");
    }

    #[tokio::test]
    async fn ativo_restaurado_depois_de_remover_nao_conta_duas_vezes() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        assert_eq!(total(&pool).await, 10_000);
    }

    #[tokio::test]
    async fn aporte_em_dolar_converte_pelo_cambio_e_sem_cambio_fica_fora_com_aviso() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "USD", 2 * MICRO, 10_000, "2026-11-10").await;
        let sem = aportado_no_mes_logic(&pool, "2026", "11").await.unwrap();
        assert_eq!(sem, AportadoNoMes { total_centavos: 0, ativos_sem_cambio: 1 });

        taxa(&pool, 5 * MICRO, "2026-11-10T10:00:00.000Z").await;
        let com = aportado_no_mes_logic(&pool, "2026", "11").await.unwrap();
        assert_eq!(com, AportadoNoMes { total_centavos: 100_000, ativos_sem_cambio: 0 });
    }

    #[tokio::test]
    async fn compra_da_b3_no_mes_entra_e_ativo_ligado_nao_conta_de_novo_pelo_log() {
        let pool = pool_migrado().await;
        compra_b3(&pool, "chave-1", "compra", "credito", 30_000, "2026-11-12").await;
        compra_b3(&pool, "chave-1", "compra", "credito", 99_000, "2026-10-12").await;
        compra_b3(&pool, "chave-1", "juros", "credito", 7_000, "2026-11-13").await;
        compra_b3(&pool, "chave-1", "resgate", "debito", 5_000, "2026-11-14").await;
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('chave-1', 'ligado')")
            .execute(&pool)
            .await
            .unwrap();
        log(&pool, "ligado", "insert", "BRL", MICRO, 30_000, "2026-11-12").await;
        assert_eq!(total(&pool).await, 30_000);
    }

    #[tokio::test]
    async fn posicao_zerada_por_venda_no_mes_continua_contando_o_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-20").await;
        venda(&pool, "a", 10 * MICRO, true, "2026-11-20").await;
        assert_eq!(total(&pool).await, 10_000);
    }

    #[tokio::test]
    async fn compra_depois_de_venda_parcial_conta_a_diferenca_inteira() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-05").await;
        log(&pool, "a", "update", "BRL", 4 * MICRO, 1_000, "2026-10-20").await;
        venda(&pool, "a", 6 * MICRO, false, "2026-10-20").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_000, "2026-11-10").await;
        assert_eq!(total(&pool).await, 15_000 - 4_000);
    }

    #[tokio::test]
    async fn edicao_desfeita_nao_deixa_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_200, "2026-11-10").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-10").await;
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn vender_no_mes_o_que_acabou_de_comprar_nao_devolve_valor() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_000, "2026-11-10").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-12").await;
        venda(&pool, "a", 5 * MICRO, false, "2026-11-12").await;
        assert_eq!(total(&pool).await, 5_000);
    }

    #[tokio::test]
    async fn compra_desfeita_nao_conta_mesmo_com_venda_do_ativo_depois_no_mes() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_000, "2026-11-03").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-04").await;
        log(&pool, "a", "update", "BRL", 7 * MICRO, 1_000, "2026-11-20").await;
        venda(&pool, "a", 3 * MICRO, false, "2026-11-20").await;
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn recompra_depois_de_venda_que_continua_valendo_conta() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 6 * MICRO, 1_000, "2026-11-05").await;
        venda(&pool, "a", 4 * MICRO, false, "2026-11-05").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-20").await;
        assert_eq!(total(&pool).await, 4_000);
    }

    #[tokio::test]
    async fn edicao_so_de_nome_nao_atrapalha_o_desfazer_da_compra() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-10-10").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_000, "2026-11-10").await;
        log(&pool, "a", "update", "BRL", 15 * MICRO, 1_000, "2026-11-10").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-10").await;
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn compra_da_b3_sem_vinculo_fica_fora_para_nao_contar_em_dobro() {
        let pool = pool_migrado().await;
        compra_b3(&pool, "chave-solta", "compra", "credito", 30_000, "2026-11-12").await;
        compra_b3(&pool, "chave-pendente", "compra", "credito", 20_000, "2026-11-12").await;
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('chave-pendente', NULL)")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(total(&pool).await, 0);
    }

    #[tokio::test]
    async fn venda_desfeita_em_mes_posterior_nao_apaga_o_aporte_do_mes() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-20").await;
        let venda_id = venda(&pool, "a", 10 * MICRO, true, "2026-11-20").await;
        sqlx::query(
            "INSERT INTO portfolio_vendas_desfeitas (venda_id, desfeita_em) VALUES (?, '2026-12-02T12:00:00.000Z')",
        )
        .bind(venda_id)
        .execute(&pool)
        .await
        .unwrap();
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-12-02").await;
        assert_eq!(total(&pool).await, 10_000);
    }

    #[tokio::test]
    async fn snapshot_inicial_dentro_do_mes_nao_e_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "snapshot_inicial", "BRL", 10 * MICRO, 1_000, "2026-11-10").await;
        assert_eq!(total(&pool).await, 0, "o retrato de abertura já estava na carteira");
        log(&pool, "a", "update", "BRL", 12 * MICRO, 1_000, "2026-11-12").await;
        assert_eq!(total(&pool).await, 2_000, "a compra depois do retrato conta");
    }

    #[tokio::test]
    async fn mes_com_sinal_devolve_erro() {
        let pool = pool_migrado().await;
        assert!(aportado_no_mes_logic(&pool, "2026", "+1").await.is_err());
    }

    #[tokio::test]
    async fn periodo_invalido_devolve_erro() {
        let pool = pool_migrado().await;
        assert!(aportado_no_mes_logic(&pool, "2026", "13").await.is_err());
        assert!(aportado_no_mes_logic(&pool, "26", "11").await.is_err());
        assert!(aportado_no_mes_logic(&pool, "2026", "NOV").await.is_err());
    }

    #[tokio::test]
    async fn remocao_desfeita_antes_de_venda_total_no_mes_preserva_o_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-20").await;
        venda(&pool, "a", 10 * MICRO, true, "2026-11-20").await;
        assert_eq!(total(&pool).await, 10_000);
    }

    #[tokio::test]
    async fn edicao_reduzida_desfeita_antes_de_venda_parcial_nao_duplica_aporte() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "update", "BRL", 6 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "update", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "update", "BRL", 12 * MICRO, 1_000, "2026-11-15").await;
        log(&pool, "a", "update", "BRL", 8 * MICRO, 1_000, "2026-11-20").await;
        venda(&pool, "a", 4 * MICRO, false, "2026-11-20").await;
        assert_eq!(total(&pool).await, 12_000);
    }

    #[tokio::test]
    async fn venda_em_mes_posterior_nao_contamina_baixa_manual_do_mes_consultado() {
        let pool = pool_migrado().await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-05").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "insert", "BRL", 10 * MICRO, 1_000, "2026-11-06").await;
        log(&pool, "a", "delete", "BRL", 10 * MICRO, 1_000, "2026-12-05").await;
        venda(&pool, "a", 10 * MICRO, true, "2026-12-05").await;
        assert_eq!(total(&pool).await, 10_000);
    }

    #[tokio::test]
    async fn compra_b3_respeita_fronteiras_de_dezembro_e_janeiro() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO portfolio_vinculos (ativo_chave, ativo_id) VALUES ('chave-dez', 'ligado-dez')")
            .execute(&pool)
            .await
            .unwrap();
        compra_b3(&pool, "chave-dez", "compra", "credito", 1_000, "2026-11-30").await;
        compra_b3(&pool, "chave-dez", "compra", "credito", 2_000, "2026-12-01").await;
        compra_b3(&pool, "chave-dez", "compra", "credito", 3_000, "2026-12-31").await;
        compra_b3(&pool, "chave-dez", "compra", "credito", 4_000, "2027-01-01").await;

        assert_eq!(aportado_no_mes_logic(&pool, "2026", "12").await.unwrap().total_centavos, 5_000);
        assert_eq!(aportado_no_mes_logic(&pool, "2027", "01").await.unwrap().total_centavos, 4_000);
    }
}
