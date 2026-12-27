//! "Fixar cenário" ★ (migration 0016): o usuário dá um nome a uma simulação
//! do histórico e ela sai das regras de "Recentes" — não expira em 30 dias
//! e não conta no teto de 20. Fixar é marcar a linha que já existe
//! (`fixado_em` + `nome`); o upsert de `salvar_logic` não toca essas
//! colunas, então simular de novo uma entrada fixada só atualiza a data e o
//! resultado.
//!
//! Decisões:
//! - `calculadora_historico_fixar` numa simulação já fixada só troca o nome
//!   (idempotente, mantém `fixado_em` e a posição na lista). Existe também
//!   `calculadora_historico_renomear`, que recusa o que não está fixado —
//!   a tela usa ele para deixar claro que nada muda além do nome.
//! - O teto de fixados é conferido aqui e **nunca** apaga uma fixada: ao
//!   chegar nele, fixar devolve erro e a tela avisa.
//! - Desfixar devolve a simulação ao topo de "Recentes" (`simulado_em` =
//!   agora): a partir dali vale a regra dos 30 dias e do teto de 20, em vez
//!   de uma fixada antiga sumir no mesmo clique.

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;
use tauri::State;

use super::{aplicar_teto, iso};
use crate::db::Db;

/// Máximo de cenários fixados por calculadora. Ao chegar nele, fixar é
/// recusado — o app nunca desfixa nem apaga uma fixada sozinho.
pub(super) const TETO_FIXADOS_POR_CALCULADORA: i64 = 30;
/// Tamanho do nome depois de aparado (mesmo `CHECK` da 0016), em caracteres.
const NOME_MAXIMO_CARACTERES: usize = 60;

/// Apara as pontas e confere 1–60 caracteres, sem quebra de linha nem
/// outro caractere de controle. Devolve o nome que vai para o banco.
fn validar_nome(nome: &str) -> Result<String, String> {
    let aparado = nome.trim();
    if aparado.is_empty() {
        return Err("Dê um nome ao cenário.".into());
    }
    if aparado.chars().count() > NOME_MAXIMO_CARACTERES {
        return Err(format!("O nome pode ter até {NOME_MAXIMO_CARACTERES} caracteres."));
    }
    // U+2028/U+2029 não são de controle, mas quebram a linha na lista de Fixados.
    if aparado.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}') {
        return Err("O nome não pode ter quebra de linha nem tabulação.".into());
    }
    Ok(aparado.to_string())
}

/// Fixa (ou só renomeia, se já fixada) numa única instrução: o teto é
/// conferido no mesmo `UPDATE`, sem janela entre contar e gravar.
async fn fixar_logic(pool: &SqlitePool, id: i64, nome: &str, agora: DateTime<Utc>) -> Result<(), String> {
    let nome = validar_nome(nome)?;
    let gravou = sqlx::query(
        "UPDATE calculadora_simulacoes SET nome = ?, fixado_em = COALESCE(fixado_em, ?) \
         WHERE id = ? AND (fixado_em IS NOT NULL OR (SELECT COUNT(*) FROM calculadora_simulacoes AS f \
         WHERE f.calculadora = calculadora_simulacoes.calculadora AND f.fixado_em IS NOT NULL) < ?)",
    )
    .bind(&nome)
    .bind(iso(agora))
    .bind(id)
    .bind(TETO_FIXADOS_POR_CALCULADORA)
    .execute(pool)
    .await
    .map_err(|e| format!("histórico: fixar simulação: {e}"))?
    .rows_affected();
    if gravou > 0 {
        return Ok(());
    }
    let existe: Option<i64> = sqlx::query_scalar("SELECT id FROM calculadora_simulacoes WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("histórico: conferir simulação: {e}"))?;
    match existe {
        None => Err("Essa simulação já saiu do histórico.".into()),
        Some(_) => Err(format!(
            "Você já tem {TETO_FIXADOS_POR_CALCULADORA} cenários fixados nesta calculadora. Desfixe um para fixar outro."
        )),
    }
}

/// Troca o nome de um cenário fixado; recusa o que não está fixado.
async fn renomear_logic(pool: &SqlitePool, id: i64, nome: &str) -> Result<(), String> {
    let nome = validar_nome(nome)?;
    let gravou = sqlx::query("UPDATE calculadora_simulacoes SET nome = ? WHERE id = ? AND fixado_em IS NOT NULL")
        .bind(&nome)
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("histórico: renomear cenário: {e}"))?
        .rows_affected();
    if gravou == 0 {
        return Err("Esse cenário não está mais fixado.".into());
    }
    Ok(())
}

/// Tira o nome e a ★ e põe a simulação no topo de "Recentes" (`simulado_em`
/// = agora), aplicando o teto de 20 na mesma transação. `false` se ela não
/// estava fixada (ou já não existe).
async fn desfixar_logic(pool: &SqlitePool, id: i64, agora: DateTime<Utc>) -> Result<bool, String> {
    let mut tx = pool.begin().await.map_err(|e| format!("histórico: abrir transação: {e}"))?;
    let calculadora: Option<String> = sqlx::query_scalar(
        "UPDATE calculadora_simulacoes SET fixado_em = NULL, nome = NULL, simulado_em = ? \
         WHERE id = ? AND fixado_em IS NOT NULL RETURNING calculadora",
    )
    .bind(iso(agora))
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("histórico: desfixar cenário: {e}"))?;
    let Some(calculadora) = calculadora else {
        return Ok(false);
    };
    aplicar_teto(&mut tx, &calculadora).await?;
    tx.commit().await.map_err(|e| format!("histórico: confirmar transação: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn calculadora_historico_fixar(db: State<'_, Db>, id: i64, nome: String) -> Result<(), String> {
    fixar_logic(&db.0, id, &nome, Utc::now()).await
}

#[tauri::command]
pub async fn calculadora_historico_renomear(db: State<'_, Db>, id: i64, nome: String) -> Result<(), String> {
    renomear_logic(&db.0, id, &nome).await
}

/// `true` se estava fixada.
#[tauri::command]
pub async fn calculadora_historico_desfixar(db: State<'_, Db>, id: i64) -> Result<bool, String> {
    desfixar_logic(&db.0, id, Utc::now()).await
}

#[cfg(test)]
mod tests {
    use super::super::tests::{instante, juros};
    use super::super::{apagar_logic, aplicar_retencao, limpar_logic, listar_logic, salvar_logic, SimulacaoSalva};
    use super::*;
    use crate::portfolio::teste::pool_migrado;
    use chrono::Duration;

    const AGORA: &str = "2026-09-26T12:00:00Z";

    /// Grava a simulação e devolve o id dela.
    async fn gravar(pool: &SqlitePool, aporte: i64, quando: DateTime<Utc>) -> i64 {
        salvar_logic(pool, &juros(aporte), quando).await.unwrap();
        sqlx::query_scalar(
            "SELECT id FROM calculadora_simulacoes WHERE json_extract(entrada_json, '$.aporteCentavos') = ?",
        )
        .bind(aporte)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn lista(pool: &SqlitePool) -> Vec<SimulacaoSalva> {
        listar_logic(pool, "juros_compostos", instante(AGORA)).await.unwrap()
    }

    async fn contar(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM calculadora_simulacoes").fetch_one(pool).await.unwrap()
    }

    #[tokio::test]
    async fn fixada_nao_expira_nem_conta_no_teto_de_20_recentes() {
        let pool = pool_migrado().await;
        let antiga = gravar(&pool, 1, instante("2026-06-01T00:00:00Z")).await;
        fixar_logic(&pool, antiga, "Aposentadoria", instante("2026-06-01T00:01:00Z")).await.unwrap();
        let base = instante("2026-09-10T00:00:00Z");
        for aporte in 100..122 {
            salvar_logic(&pool, &juros(aporte), base + Duration::minutes(aporte)).await.unwrap();
        }
        assert_eq!(aplicar_retencao(&pool, instante(AGORA)).await.unwrap(), 0, "a fixada de junho fica");

        let itens = lista(&pool).await;
        assert_eq!(itens.len(), 21, "1 fixada + 20 recentes");
        assert_eq!(itens[0].id, antiga, "fixadas primeiro");
        assert_eq!(itens[0].nome.as_deref(), Some("Aposentadoria"));
        assert_eq!(itens[0].fixado_em.as_deref(), Some("2026-06-01T00:01:00.000Z"));
        assert!(itens[1..].iter().all(|s| s.fixado_em.is_none() && s.nome.is_none()));
        assert_eq!(itens[1].entrada["aporteCentavos"], serde_json::json!(121), "recentes: mais nova primeiro");
        assert_eq!(contar(&pool).await, 21, "o teto de 20 não apagou a fixada nem contou com ela");
    }

    #[tokio::test]
    async fn teto_de_fixados_recusa_o_seguinte_e_nunca_apaga_uma_fixada() {
        let pool = pool_migrado().await;
        let agora = instante(AGORA);
        let teto = TETO_FIXADOS_POR_CALCULADORA;
        for aporte in 1..=teto {
            let id = gravar(&pool, aporte, agora - Duration::minutes(aporte)).await;
            fixar_logic(&pool, id, &format!("Cenário {aporte}"), agora).await.unwrap();
        }
        let sobra = gravar(&pool, 999, agora).await;

        let erro = fixar_logic(&pool, sobra, "Mais um", agora).await.unwrap_err();
        assert!(erro.contains(&teto.to_string()) && erro.contains("Desfixe"), "{erro}");
        let fixadas: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM calculadora_simulacoes WHERE fixado_em IS NOT NULL")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(fixadas, teto);
        let primeira = lista(&pool).await[0].id;
        fixar_logic(&pool, primeira, "Renomeado pelo fixar", agora).await.expect("já fixada: só renomeia, sem teto");

        let mut outra = juros(1);
        outra.calculadora = "sac_price".into();
        outra.entrada = serde_json::json!({"principalCentavos": 1, "taxaAnualBp": 1, "meses": 1});
        salvar_logic(&pool, &outra, agora).await.unwrap();
        let id_sac: i64 = sqlx::query_scalar("SELECT id FROM calculadora_simulacoes WHERE calculadora = 'sac_price'")
            .fetch_one(&pool)
            .await
            .unwrap();
        fixar_logic(&pool, id_sac, "Imóvel", agora).await.expect("o teto é por calculadora");
    }

    #[tokio::test]
    async fn nome_invalido_e_recusado_e_o_valido_sai_aparado() {
        let pool = pool_migrado().await;
        let id = gravar(&pool, 1, instante(AGORA)).await;
        let longo = "á".repeat(NOME_MAXIMO_CARACTERES + 1);
        for ruim in ["", "   ", "linha\nquebrada", "com\ttab", longo.as_str()] {
            assert!(fixar_logic(&pool, id, ruim, instante(AGORA)).await.is_err(), "{ruim:?}");
        }
        assert!(lista(&pool).await[0].fixado_em.is_none(), "nada foi fixado");

        let no_limite = format!("  {}  ", "ê".repeat(NOME_MAXIMO_CARACTERES));
        fixar_logic(&pool, id, &no_limite, instante(AGORA)).await.expect("60 caracteres acentuados cabem");
        fixar_logic(&pool, id, "  Financiamento imóvel — Banco Exemplo ", instante(AGORA)).await.unwrap();
        assert_eq!(lista(&pool).await[0].nome.as_deref(), Some("Financiamento imóvel — Banco Exemplo"));
        assert!(renomear_logic(&pool, id, " ").await.is_err());
        assert!(fixar_logic(&pool, 9_999, "Fantasma", instante(AGORA)).await.unwrap_err().contains("saiu"));
    }

    #[tokio::test]
    async fn simular_de_novo_uma_fixada_atualiza_a_data_e_nao_desfixa() {
        let pool = pool_migrado().await;
        let id = gravar(&pool, 7, instante("2026-09-01T00:00:00Z")).await;
        fixar_logic(&pool, id, "Plano A", instante("2026-09-01T00:05:00Z")).await.unwrap();

        let mut de_novo = juros(7);
        de_novo.resultado_centavos = 1;
        salvar_logic(&pool, &de_novo, instante(AGORA)).await.unwrap();

        let itens = lista(&pool).await;
        assert_eq!(itens.len(), 1, "mesma linha (UNIQUE), sem duplicar");
        let fixada = &itens[0];
        assert_eq!((fixada.id, fixada.resultado_centavos), (id, 1));
        assert_eq!(fixada.simulado_em, "2026-09-26T12:00:00.000Z");
        assert_eq!(fixada.fixado_em.as_deref(), Some("2026-09-01T00:05:00.000Z"));
        assert_eq!(fixada.nome.as_deref(), Some("Plano A"));
    }

    #[tokio::test]
    async fn limpar_apaga_so_as_recentes_e_apagar_tira_uma_fixada() {
        let pool = pool_migrado().await;
        let agora = instante(AGORA);
        let fixada = gravar(&pool, 1, agora).await;
        fixar_logic(&pool, fixada, "Guardar", agora).await.unwrap();
        gravar(&pool, 2, agora).await;
        gravar(&pool, 3, agora).await;

        assert_eq!(limpar_logic(&pool, "juros_compostos").await.unwrap(), 2);
        let itens = lista(&pool).await;
        assert_eq!(itens.iter().map(|s| s.id).collect::<Vec<_>>(), vec![fixada]);
        assert!(apagar_logic(&pool, fixada).await.unwrap(), "apagar (com confirmação na tela) tira a fixada");
        assert_eq!(contar(&pool).await, 0);
    }

    #[tokio::test]
    async fn desfixar_volta_ao_topo_dos_recentes_e_renomear_exige_fixada() {
        let pool = pool_migrado().await;
        let id = gravar(&pool, 1, instante("2026-06-01T00:00:00Z")).await;
        fixar_logic(&pool, id, "Velho", instante("2026-06-01T00:00:00Z")).await.unwrap();
        renomear_logic(&pool, id, "Novo nome").await.unwrap();
        assert_eq!(lista(&pool).await[0].nome.as_deref(), Some("Novo nome"));

        assert!(desfixar_logic(&pool, id, instante(AGORA)).await.unwrap());
        assert!(!desfixar_logic(&pool, id, instante(AGORA)).await.unwrap(), "segunda vez: já não está fixada");
        let itens = lista(&pool).await;
        assert_eq!(itens.len(), 1, "não sumiu por ter sido simulada em junho");
        assert_eq!((itens[0].fixado_em.as_deref(), itens[0].nome.as_deref()), (None, None));
        assert_eq!(itens[0].simulado_em, "2026-09-26T12:00:00.000Z");
        assert!(renomear_logic(&pool, id, "Outro").await.unwrap_err().contains("não está"));
    }

    #[test]
    fn validar_nome_conta_caracteres_e_nao_bytes() {
        assert_eq!(validar_nome("  Imóvel  ").unwrap(), "Imóvel");
        assert!(validar_nome(&"ç".repeat(NOME_MAXIMO_CARACTERES)).is_ok());
        assert!(validar_nome(&"ç".repeat(NOME_MAXIMO_CARACTERES + 1)).is_err());
        assert!(validar_nome("\u{00A0}\u{00A0}").is_err(), "espaço inseparável também é aparado");
    }

    #[tokio::test]
    async fn desfixar_com_vinte_recentes_ja_gravadas_mantem_teto_de_vinte_e_poe_desfixada_no_topo() {
        let pool = pool_migrado().await;
        let base = instante("2026-09-10T00:00:00Z");

        // Grava e fixa um cenário primeiro
        let fixada_id = gravar(&pool, 999, base - Duration::hours(1)).await;
        fixar_logic(&pool, fixada_id, "Fixada Especial", base - Duration::hours(1)).await.unwrap();

        // 20 recentes gravadas depois (a fixada não conta no teto de 20)
        for aporte in 1..=20 {
            salvar_logic(&pool, &juros(aporte), base + Duration::minutes(aporte)).await.unwrap();
        }

        assert_eq!(contar(&pool).await, 21, "20 recentes + 1 fixada");

        let agora = instante(AGORA);
        assert!(desfixar_logic(&pool, fixada_id, agora).await.unwrap());

        let itens = lista(&pool).await;
        assert_eq!(itens.len(), 20, "o total de recentes respeita o teto de 20");
        assert_eq!(itens[0].id, fixada_id, "desfixada fica no topo de Recentes");
        assert_eq!(itens[0].simulado_em, iso(agora));
        assert!(itens[0].fixado_em.is_none());
        assert!(itens[0].nome.is_none());

        let aportes: Vec<i64> = itens[1..].iter().map(|s| s.entrada["aporteCentavos"].as_i64().unwrap()).collect();
        assert!(!aportes.contains(&1), "o mais antigo (aporte 1) saiu");
        assert_eq!(contar(&pool).await, 20, "no banco também são exatamente 20");
    }

    #[tokio::test]
    async fn nome_com_separador_de_linha_unicode_e_recusado() {
        let pool = pool_migrado().await;
        let id = gravar(&pool, 1, instante(AGORA)).await;
        for nome in ["Plano\u{2028}A", "Plano\u{2029}A"] {
            let res = fixar_logic(&pool, id, nome, instante(AGORA)).await;
            assert_eq!(res, Err("O nome não pode ter quebra de linha nem tabulação.".into()), "B21: {nome:?}");
        }
        assert!(lista(&pool).await[0].fixado_em.is_none(), "nada foi fixado");
    }
}
