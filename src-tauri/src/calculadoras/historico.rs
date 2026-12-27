//! Histórico curto das simulações (`calculadora_simulacoes`, migration 0015):
//! o botão "Recentes" de cada calculadora. Guarda só o que o usuário
//! simulou — quem decide *quando* gravar é a tela (resultado parado 2 s ou
//! foco saindo da calculadora, nunca os valores iniciais intocados); aqui
//! ficam a validação na fronteira, o upsert e a retenção.
//!
//! Retenção é a política, não um acidente: mais de 30 dias sai (na
//! abertura do app e a cada gravação) e cada calculadora fica com as 20
//! mais recentes. Por isso a tabela não é append-only.
//!
//! Simulação **fixada** (★, migration 0016, `fixados.rs`) fica fora das
//! duas regras: não expira e não conta no teto de 20. Toda consulta daqui
//! que apaga ou limita filtra `fixado_em IS NULL`.

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{SqliteConnection, SqlitePool};
use tauri::State;

use super::{taxa, VALOR_MAXIMO_CENTAVOS};
use crate::db::Db;

pub mod fixados;

/// As cinco calculadoras com histórico — o mesmo `CHECK` da tabela. Cada
/// uma com as chaves exatas da sua entrada (`*Entrada`, camelCase).
const CALCULADORAS: [(&str, &[&str]); 5] = [
    ("juros_compostos", &["aporteCentavos", "inflacaoAnualBp", "inicialCentavos", "meses", "taxaAnualBp"]),
    ("sac_price", &["meses", "principalCentavos", "taxaAnualBp"]),
    (
        "amortizar_investir",
        &[
            "aliquotaIrBp",
            "meses",
            "modo",
            "rendimentoAnualBp",
            "saldoDevedorCentavos",
            "taxaDividaAnualBp",
            "valorExtraCentavos",
        ],
    ),
    (
        "idade_do_milhao",
        &[
            "aporteMensalCentavos",
            "idadeAtualAnos",
            "inflacaoAnualBp",
            "metaCentavos",
            "patrimonioAtualCentavos",
            "taxaAnualBp",
        ],
    ),
    (
        "independencia_financeira",
        &["aporteMensalCentavos", "gastoMensalCentavos", "patrimonioAtualCentavos", "taxaAnualBp", "taxaRetiradaBp"],
    ),
];

/// Única entrada que não é inteiro: o modo de Amortizar ou Investir.
const CHAVE_MODO: &str = "modo";
const MODOS: [&str; 2] = ["prazo", "parcela"];

/// Retenção: recente com mais de 30 dias sai. Compartilhada com o guardião de
/// `EXPLAIN` em `db::tests` (índice parcial `idx_calculadora_simulacoes_expira`).
pub(crate) const SQL_RETENCAO: &str = "DELETE FROM calculadora_simulacoes WHERE simulado_em < ? AND fixado_em IS NULL";

/// Teto: tudo que passa das `TETO_POR_CALCULADORA` mais recentes (não fixadas)
/// da calculadora sai. Percorre `idx_calculadora_simulacoes_recentes` já na
/// ordem do `ORDER BY`, sem ordenar em disco temporário.
pub(crate) const SQL_TETO: &str = "DELETE FROM calculadora_simulacoes WHERE id IN (\
     SELECT id FROM calculadora_simulacoes WHERE calculadora = ? AND fixado_em IS NULL \
     ORDER BY simulado_em DESC, id DESC LIMIT -1 OFFSET ?)";

/// Teto do JSON canônico da entrada (mesmo `CHECK` da tabela).
const TAMANHO_MAXIMO_ENTRADA: usize = 4_096;
/// Simulação mais velha que isso sai.
const RETENCAO_DIAS: i64 = 30;
/// Máximo de recentes (não fixadas) por calculadora; a mais antiga sai primeiro.
const TETO_POR_CALCULADORA: i64 = 20;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulacaoNova {
    pub calculadora: String,
    pub entrada: Value,
    pub resultado_centavos: i64,
    pub resultado_meses: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SimulacaoSalva {
    pub id: i64,
    pub calculadora: String,
    pub entrada: Value,
    pub resultado_centavos: i64,
    pub resultado_meses: Option<i64>,
    pub simulado_em: String,
    /// Quando foi fixada (★); `None` = recente, sai em 30 dias.
    pub fixado_em: Option<String>,
    /// Nome dado ao fixar; `None` exatamente quando `fixado_em` é `None`.
    pub nome: Option<String>,
}

type LinhaSimulacao = (i64, String, String, i64, Option<i64>, String, Option<String>, Option<String>);

/// ISO-8601 UTC com milissegundos — o formato de todos os `*_em` do banco.
/// Largura fixa: comparar como texto é comparar no tempo.
fn iso(instante: DateTime<Utc>) -> String {
    instante.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

fn corte(agora: DateTime<Utc>) -> String {
    iso(agora - Duration::days(RETENCAO_DIAS))
}

fn chaves_da(calculadora: &str) -> Result<&'static [&'static str], String> {
    CALCULADORAS
        .iter()
        .find(|(nome, _)| *nome == calculadora)
        .map(|(_, chaves)| *chaves)
        .ok_or_else(|| format!("Calculadora desconhecida: \"{calculadora}\"."))
}

fn valor_aceito(chave: &str, valor: &Value) -> bool {
    if chave == CHAVE_MODO {
        return valor.as_str().is_some_and(|m| MODOS.contains(&m));
    }
    valor.is_i64()
}

/// Nenhum campo de uma entrada válida passa do maior valor em dinheiro
/// (R$ 100 bilhões, bem abaixo de 2^53): acima disso o valor não volta
/// exato do JS para o formulário.
fn valor_dentro_do_limite(chave: &str, valor: &Value) -> bool {
    chave == CHAVE_MODO || valor.as_i64().is_some_and(|v| v.unsigned_abs() <= VALOR_MAXIMO_CENTAVOS.unsigned_abs())
}

/// Confere que `entrada` é exatamente a entrada da calculadora (mesmas
/// chaves, inteiros e o `modo`) e devolve o JSON canônico: `serde_json`
/// sem `preserve_order` guarda o objeto em `BTreeMap`, então as chaves
/// saem em ordem alfabética — a mesma simulação vira sempre o mesmo texto.
fn canonizar_entrada(calculadora: &str, entrada: &Value) -> Result<String, String> {
    let esperadas = chaves_da(calculadora)?;
    let objeto = entrada.as_object().ok_or("Simulação: a entrada precisa ser um objeto.")?;
    let mesmas_chaves = objeto.len() == esperadas.len() && esperadas.iter().all(|c| objeto.contains_key(*c));
    if !mesmas_chaves {
        return Err(format!("Simulação: a entrada de \"{calculadora}\" não tem os campos esperados."));
    }
    if let Some((chave, _)) = objeto.iter().find(|(chave, valor)| !valor_aceito(chave, valor)) {
        return Err(format!("Simulação: o campo \"{chave}\" precisa ser um número inteiro."));
    }
    if let Some((chave, _)) = objeto.iter().find(|(chave, valor)| !valor_dentro_do_limite(chave, valor)) {
        return Err(format!("Simulação: o campo \"{chave}\" passa do limite aceito."));
    }
    let texto = serde_json::to_string(objeto).map_err(|e| format!("Simulação: entrada ilegível ({e})."))?;
    if texto.len() > TAMANHO_MAXIMO_ENTRADA {
        return Err("Simulação: entrada grande demais para o histórico.".into());
    }
    Ok(texto)
}

fn validar_resultado(nova: &SimulacaoNova) -> Result<(), String> {
    if i128::from(nova.resultado_centavos).abs() > taxa::LIMITE_CENTAVOS {
        return Err("Simulação: o resultado passa do limite aceito.".into());
    }
    match nova.resultado_meses {
        Some(meses) if meses < 0 => Err("Simulação: o prazo do resultado não pode ser negativo.".into()),
        _ => Ok(()),
    }
}

/// Grava (ou reaproveita, se a entrada já existe) e aplica a retenção, tudo
/// numa transação: o histórico nunca fica acima do teto nem por um instante.
async fn salvar_logic(pool: &SqlitePool, nova: &SimulacaoNova, agora: DateTime<Utc>) -> Result<(), String> {
    let entrada = canonizar_entrada(&nova.calculadora, &nova.entrada)?;
    validar_resultado(nova)?;
    let mut tx = pool.begin().await.map_err(|e| format!("histórico: abrir transação: {e}"))?;
    sqlx::query(
        "INSERT INTO calculadora_simulacoes (calculadora, entrada_json, resultado_centavos, resultado_meses, simulado_em) \
         VALUES (?, ?, ?, ?, ?) ON CONFLICT (calculadora, entrada_json) DO UPDATE SET \
         resultado_centavos = excluded.resultado_centavos, resultado_meses = excluded.resultado_meses, \
         simulado_em = excluded.simulado_em",
    )
    .bind(&nova.calculadora)
    .bind(&entrada)
    .bind(nova.resultado_centavos)
    .bind(nova.resultado_meses)
    .bind(iso(agora))
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("histórico: gravar simulação: {e}"))?;
    sqlx::query(SQL_RETENCAO)
        .bind(corte(agora))
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("histórico: apagar simulações antigas: {e}"))?;
    aplicar_teto(&mut tx, &nova.calculadora).await?;
    tx.commit().await.map_err(|e| format!("histórico: confirmar transação: {e}"))
}

/// Deixa a calculadora com no máximo `TETO_POR_CALCULADORA` recentes; as
/// fixadas não contam e nunca saem por aqui.
async fn aplicar_teto(conexao: &mut SqliteConnection, calculadora: &str) -> Result<(), String> {
    sqlx::query(SQL_TETO)
        .bind(calculadora)
        .bind(TETO_POR_CALCULADORA)
        .execute(conexao)
        .await
        .map(|_| ())
        .map_err(|e| format!("histórico: aplicar o teto por calculadora: {e}"))
}

/// Apaga as recentes que passaram de 30 dias, em todas as calculadoras (as
/// fixadas ficam). Roda na abertura do app; devolve quantas saíram.
pub(crate) async fn aplicar_retencao(pool: &SqlitePool, agora: DateTime<Utc>) -> Result<u64, String> {
    sqlx::query(SQL_RETENCAO)
        .bind(corte(agora))
        .execute(pool)
        .await
        .map(|r| r.rows_affected())
        .map_err(|e| format!("histórico das calculadoras: retenção de 30 dias falhou: {e}"))
}

fn montar_salva(linha: LinhaSimulacao) -> Option<SimulacaoSalva> {
    let (id, calculadora, entrada_json, resultado_centavos, resultado_meses, simulado_em, fixado_em, nome) = linha;
    match serde_json::from_str::<Value>(&entrada_json) {
        Ok(entrada) => Some(SimulacaoSalva {
            id,
            calculadora,
            entrada,
            resultado_centavos,
            resultado_meses,
            simulado_em,
            fixado_em,
            nome,
        }),
        Err(e) => {
            tracing::warn!("simulação {id} com entrada ilegível ficou fora da lista: {e}");
            None
        }
    }
}

/// Fixadas primeiro (a fixada por último no topo; renomear ou simular de
/// novo não muda a ordem), depois as recentes, mais nova primeiro — só dos
/// últimos 30 dias (mesmo que a retenção da abertura ainda não tenha
/// rodado). Cada grupo respeita o próprio teto.
async fn listar_logic(
    pool: &SqlitePool,
    calculadora: &str,
    agora: DateTime<Utc>,
) -> Result<Vec<SimulacaoSalva>, String> {
    chaves_da(calculadora)?;
    // As duas listas no mesmo instante do banco: uma gravação entre elas não
    // pode repetir nem sumir com uma simulação.
    let mut tx = pool.begin().await.map_err(|e| format!("histórico: abrir leitura: {e}"))?;
    let mut linhas: Vec<LinhaSimulacao> = sqlx::query_as(
        "SELECT id, calculadora, entrada_json, resultado_centavos, resultado_meses, simulado_em, fixado_em, nome \
         FROM calculadora_simulacoes WHERE calculadora = ? AND fixado_em IS NOT NULL \
         ORDER BY fixado_em DESC, id DESC LIMIT ?",
    )
    .bind(calculadora)
    .bind(fixados::TETO_FIXADOS_POR_CALCULADORA)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("histórico: listar simulações fixadas: {e}"))?;
    let recentes: Vec<LinhaSimulacao> = sqlx::query_as(
        "SELECT id, calculadora, entrada_json, resultado_centavos, resultado_meses, simulado_em, fixado_em, nome \
         FROM calculadora_simulacoes WHERE calculadora = ? AND fixado_em IS NULL AND simulado_em >= ? \
         ORDER BY simulado_em DESC, id DESC LIMIT ?",
    )
    .bind(calculadora)
    .bind(corte(agora))
    .bind(TETO_POR_CALCULADORA)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("histórico: listar simulações: {e}"))?;
    tx.commit().await.map_err(|e| format!("histórico: fechar leitura: {e}"))?;
    linhas.extend(recentes);
    Ok(linhas.into_iter().filter_map(montar_salva).collect())
}

async fn apagar_logic(pool: &SqlitePool, id: i64) -> Result<bool, String> {
    sqlx::query("DELETE FROM calculadora_simulacoes WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map(|r| r.rows_affected() > 0)
        .map_err(|e| format!("histórico: apagar simulação: {e}"))
}

/// "Limpar recentes": apaga só as não fixadas; as fixadas ficam.
async fn limpar_logic(pool: &SqlitePool, calculadora: &str) -> Result<u64, String> {
    chaves_da(calculadora)?;
    sqlx::query("DELETE FROM calculadora_simulacoes WHERE calculadora = ? AND fixado_em IS NULL")
        .bind(calculadora)
        .execute(pool)
        .await
        .map(|r| r.rows_affected())
        .map_err(|e| format!("histórico: limpar simulações: {e}"))
}

#[tauri::command]
pub async fn calculadora_historico_listar(
    db: State<'_, Db>,
    calculadora: String,
) -> Result<Vec<SimulacaoSalva>, String> {
    listar_logic(&db.0, &calculadora, Utc::now()).await
}

#[tauri::command]
pub async fn calculadora_historico_salvar(db: State<'_, Db>, simulacao: SimulacaoNova) -> Result<(), String> {
    salvar_logic(&db.0, &simulacao, Utc::now()).await
}

/// `true` se havia a simulação; `false` se já tinha saído (outra janela, retenção).
#[tauri::command]
pub async fn calculadora_historico_apagar(db: State<'_, Db>, id: i64) -> Result<bool, String> {
    apagar_logic(&db.0, id).await
}

/// Quantas simulações recentes saíram (as fixadas ficam).
#[tauri::command]
pub async fn calculadora_historico_limpar(db: State<'_, Db>, calculadora: String) -> Result<u64, String> {
    limpar_logic(&db.0, &calculadora).await
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::calculadoras::{
        AmortizarOuInvestirEntrada, FinanciamentoEntrada, IdadeDoMilhaoEntrada, IndependenciaEntrada,
        JurosCompostosEntrada,
    };
    use crate::contrato_teste::assert_contrato;
    use crate::portfolio::teste::pool_migrado;
    use serde_json::json;

    pub(super) fn instante(texto: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(texto).expect("instante de teste válido").with_timezone(&Utc)
    }

    pub(super) fn juros(aporte: i64) -> SimulacaoNova {
        SimulacaoNova {
            calculadora: "juros_compostos".into(),
            entrada: json!({"inicialCentavos": 0, "aporteCentavos": aporte, "taxaAnualBp": 1_000,
                            "meses": 240, "inflacaoAnualBp": 450}),
            resultado_centavos: 35_912_961,
            resultado_meses: None,
        }
    }

    async fn linhas(pool: &SqlitePool) -> Vec<(String, String, i64, String)> {
        sqlx::query_as(
            "SELECT calculadora, entrada_json, resultado_centavos, simulado_em FROM calculadora_simulacoes ORDER BY id",
        )
        .fetch_all(pool)
        .await
        .expect("leitura do histórico")
    }

    #[tokio::test]
    async fn mesma_entrada_simulada_de_novo_atualiza_a_data_e_nao_duplica() {
        let pool = pool_migrado().await;
        let primeira = juros(50_000);
        let mut repetida = juros(50_000);
        // Outra ordem de chaves, mesmo conteúdo: o JSON canônico é o mesmo.
        repetida.entrada = json!({"meses": 240, "taxaAnualBp": 1_000, "inflacaoAnualBp": 450,
                                  "aporteCentavos": 50_000, "inicialCentavos": 0});
        repetida.resultado_centavos = 35_912_962;

        salvar_logic(&pool, &primeira, instante("2026-09-20T10:00:00Z")).await.unwrap();
        salvar_logic(&pool, &repetida, instante("2026-09-26T12:30:00Z")).await.unwrap();

        let gravadas = linhas(&pool).await;
        assert_eq!(gravadas.len(), 1, "upsert, não duplicata: {gravadas:?}");
        assert_eq!(
            gravadas[0].1,
            r#"{"aporteCentavos":50000,"inflacaoAnualBp":450,"inicialCentavos":0,"meses":240,"taxaAnualBp":1000}"#
        );
        assert_eq!((gravadas[0].2, gravadas[0].3.as_str()), (35_912_962, "2026-09-26T12:30:00.000Z"));
    }

    #[tokio::test]
    async fn simulacao_com_mais_de_30_dias_sai_ao_gravar_e_na_abertura() {
        let pool = pool_migrado().await;
        salvar_logic(&pool, &juros(1), instante("2026-08-01T00:00:00Z")).await.unwrap();
        salvar_logic(&pool, &juros(2), instante("2026-08-27T13:00:00Z")).await.unwrap();

        salvar_logic(&pool, &juros(3), instante("2026-09-26T12:00:00Z")).await.unwrap();
        let datas: Vec<String> = linhas(&pool).await.into_iter().map(|l| l.3).collect();
        assert_eq!(datas, vec!["2026-08-27T13:00:00.000Z", "2026-09-26T12:00:00.000Z"], "01/08 passou dos 30 dias");

        let saiu = aplicar_retencao(&pool, instante("2026-09-27T14:00:00Z")).await.unwrap();
        assert_eq!(saiu, 1, "na abertura de 27/09 14h, a de 27/08 13h já tem mais de 30 dias");
        assert_eq!(linhas(&pool).await.len(), 1);
    }

    #[tokio::test]
    async fn cada_calculadora_guarda_as_20_mais_recentes() {
        let pool = pool_migrado().await;
        let mut outra = juros(0);
        outra.calculadora = "sac_price".into();
        outra.entrada = json!({"principalCentavos": 30_000_000, "taxaAnualBp": 1_100, "meses": 360});
        salvar_logic(&pool, &outra, instante("2026-09-01T00:00:00Z")).await.unwrap();

        let base = instante("2026-09-10T00:00:00Z");
        for aporte in 1..=22 {
            salvar_logic(&pool, &juros(aporte), base + Duration::minutes(aporte)).await.unwrap();
        }

        let agora = instante("2026-09-26T00:00:00Z");
        let lista = listar_logic(&pool, "juros_compostos", agora).await.unwrap();
        let aportes: Vec<i64> = lista.iter().map(|s| s.entrada["aporteCentavos"].as_i64().unwrap()).collect();
        assert_eq!(aportes, (3..=22).rev().collect::<Vec<_>>(), "as duas mais antigas saíram; mais recente primeiro");
        assert_eq!(linhas(&pool).await.len(), 21, "o teto também vale no banco, não só na lista");
        let sac = listar_logic(&pool, "sac_price", agora).await.unwrap();
        assert_eq!(sac.len(), 1, "o teto é por calculadora");
    }

    #[tokio::test]
    async fn lista_esconde_o_que_passou_de_30_dias_mesmo_antes_da_retencao() {
        let pool = pool_migrado().await;
        salvar_logic(&pool, &juros(1), instante("2026-08-20T00:00:00Z")).await.unwrap();
        salvar_logic(&pool, &juros(2), instante("2026-09-20T00:00:00Z")).await.unwrap();

        let lista = listar_logic(&pool, "juros_compostos", instante("2026-09-25T00:00:00Z")).await.unwrap();

        assert_eq!(lista.len(), 1);
        assert_eq!(lista[0].entrada["aporteCentavos"], json!(2));
        assert_eq!(lista[0].simulado_em, "2026-09-20T00:00:00.000Z");
    }

    #[tokio::test]
    async fn apagar_um_item_e_limpar_uma_calculadora() {
        let pool = pool_migrado().await;
        let agora = instante("2026-09-26T00:00:00Z");
        for aporte in 1..=3 {
            salvar_logic(&pool, &juros(aporte), agora - Duration::hours(aporte)).await.unwrap();
        }
        let id = listar_logic(&pool, "juros_compostos", agora).await.unwrap()[0].id;

        assert!(apagar_logic(&pool, id).await.unwrap());
        assert!(!apagar_logic(&pool, id).await.unwrap(), "segunda vez: já não existe");
        assert_eq!(limpar_logic(&pool, "juros_compostos").await.unwrap(), 2);
        assert!(listar_logic(&pool, "juros_compostos", agora).await.unwrap().is_empty());
        assert!(limpar_logic(&pool, "conversor").await.is_err(), "Conversor não tem histórico");
    }

    #[test]
    fn entrada_fora_do_contrato_e_recusada_na_fronteira() {
        let valida = juros(1).entrada;
        assert!(canonizar_entrada("juros_compostos", &valida).is_ok());
        assert!(canonizar_entrada("conversor", &valida).unwrap_err().contains("desconhecida"));
        assert!(canonizar_entrada("juros_compostos", &json!([1, 2])).is_err());
        let mut sem_campo = valida.clone();
        sem_campo.as_object_mut().unwrap().remove("meses");
        assert!(canonizar_entrada("juros_compostos", &sem_campo).is_err());
        let mut campo_a_mais = valida.clone();
        campo_a_mais["extra"] = json!(1);
        assert!(canonizar_entrada("juros_compostos", &campo_a_mais).is_err());
        for sujo in [json!(1.5), json!("500"), json!(null), json!({"a": 1})] {
            let mut entrada = valida.clone();
            entrada["aporteCentavos"] = sujo.clone();
            assert!(canonizar_entrada("juros_compostos", &entrada).unwrap_err().contains("inteiro"), "{sujo}");
        }
        let mut negativo = juros(1);
        negativo.resultado_meses = Some(-1);
        assert!(validar_resultado(&negativo).is_err());
    }

    #[test]
    fn modo_de_amortizar_e_a_unica_entrada_em_texto() {
        let mut entrada = json!({"saldoDevedorCentavos": 1, "taxaDividaAnualBp": 1, "meses": 1,
                                 "valorExtraCentavos": 1, "rendimentoAnualBp": 1, "aliquotaIrBp": 1, "modo": "prazo"});
        assert!(canonizar_entrada("amortizar_investir", &entrada).is_ok());
        entrada["modo"] = json!("outro");
        assert!(canonizar_entrada("amortizar_investir", &entrada).is_err());
    }

    /// As chaves daqui são as mesmas dos `*Entrada` do Rust (e do espelho TS).
    #[test]
    fn chaves_de_cada_calculadora_desserializam_na_entrada_dela() {
        let exemplo = |nome: &str| -> Value {
            let campos = chaves_da(nome).unwrap().iter().map(|c| {
                let valor = if *c == CHAVE_MODO { json!("prazo") } else { json!(1) };
                ((*c).to_string(), valor)
            });
            Value::Object(campos.collect())
        };
        serde_json::from_value::<JurosCompostosEntrada>(exemplo("juros_compostos")).unwrap();
        serde_json::from_value::<FinanciamentoEntrada>(exemplo("sac_price")).unwrap();
        serde_json::from_value::<AmortizarOuInvestirEntrada>(exemplo("amortizar_investir")).unwrap();
        serde_json::from_value::<IdadeDoMilhaoEntrada>(exemplo("idade_do_milhao")).unwrap();
        serde_json::from_value::<IndependenciaEntrada>(exemplo("independencia_financeira")).unwrap();
    }

    #[test]
    fn contrato_da_simulacao_salva_so_inteiros() {
        let salva = SimulacaoSalva {
            id: 1,
            calculadora: "juros_compostos".into(),
            entrada: juros(1).entrada,
            resultado_centavos: 10,
            resultado_meses: Some(2),
            simulado_em: "2026-09-26T00:00:00.000Z".into(),
            fixado_em: Some("2026-09-26T00:00:01.000Z".into()),
            nome: Some("Aposentadoria".into()),
        };
        assert_contrato(
            &salva,
            &["calculadora", "entrada", "fixadoEm", "id", "nome", "resultadoCentavos", "resultadoMeses", "simuladoEm"],
        );
    }

    #[tokio::test]
    async fn numero_que_o_js_nao_guarda_exato_nao_entra_no_historico() {
        let pool = pool_migrado().await;
        let agora = instante("2026-09-26T12:00:00Z");
        let teto_resultado = i64::try_from(crate::calculadoras::taxa::LIMITE_CENTAVOS).expect("teto cabe em i64");

        let mut aporte_grande = juros(50_000);
        aporte_grande.entrada["aporteCentavos"] = json!(crate::calculadoras::VALOR_MAXIMO_CENTAVOS + 1);
        assert!(salvar_logic(&pool, &aporte_grande, agora).await.is_err());

        let mut resultado_grande = juros(50_000);
        resultado_grande.resultado_centavos = teto_resultado + 1;
        assert!(salvar_logic(&pool, &resultado_grande, agora).await.is_err());
        resultado_grande.resultado_centavos = -teto_resultado - 1;
        assert!(salvar_logic(&pool, &resultado_grande, agora).await.is_err());
        assert!(linhas(&pool).await.is_empty(), "recusado não grava nada");

        let mut no_limite = juros(50_000);
        no_limite.entrada["aporteCentavos"] = json!(crate::calculadoras::VALOR_MAXIMO_CENTAVOS);
        no_limite.resultado_centavos = teto_resultado;
        salvar_logic(&pool, &no_limite, agora).await.unwrap();
        assert_eq!(linhas(&pool).await.len(), 1, "o limite exato é aceito");
    }

    #[tokio::test]
    async fn retencao_na_fronteira_de_30_dias_exatos_mantem_e_um_milissegundo_a_mais_remove() {
        let pool = pool_migrado().await;
        let agora = instante("2026-09-30T12:00:00.000Z");
        let exatamente_30_dias = agora - Duration::days(RETENCAO_DIAS);
        let trinta_dias_e_1ms = exatamente_30_dias - Duration::milliseconds(1);

        salvar_logic(&pool, &juros(1), exatamente_30_dias).await.unwrap();
        salvar_logic(&pool, &juros(2), trinta_dias_e_1ms).await.unwrap();

        let lista = listar_logic(&pool, "juros_compostos", agora).await.unwrap();
        assert_eq!(lista.len(), 1, "só a de 30 dias exatos fica visível na lista");
        assert_eq!(lista[0].entrada["aporteCentavos"], json!(1));

        let apagadas = aplicar_retencao(&pool, agora).await.unwrap();
        assert_eq!(apagadas, 1, "apenas a de 30 dias + 1 ms deve ser removida");

        let restantes = linhas(&pool).await;
        assert_eq!(restantes.len(), 1, "a de 30 dias exatos permanece no banco");
        assert_eq!(restantes[0].3, iso(exatamente_30_dias));
    }

    #[tokio::test]
    async fn retencao_na_virada_de_mes_mantem_apos_trinta_dias_exatos() {
        let pool = pool_migrado().await;
        let gravada_em = instante("2026-01-31T23:59:59.999Z");
        let agora = instante("2026-03-02T23:59:59.999Z");
        assert_eq!(agora - Duration::days(30), gravada_em);

        salvar_logic(&pool, &juros(10), gravada_em).await.unwrap();

        let lista = listar_logic(&pool, "juros_compostos", agora).await.unwrap();
        assert_eq!(lista.len(), 1, "virada de mês: 30 dias exatos fica na lista");

        let apagadas = aplicar_retencao(&pool, agora).await.unwrap();
        assert_eq!(apagadas, 0, "virada de mês: 30 dias exatos não é apagada");
        assert_eq!(linhas(&pool).await.len(), 1);
    }

    #[tokio::test]
    async fn desempate_por_id_decrescente_quando_simulado_em_e_igual() {
        let pool = pool_migrado().await;
        let agora = instante("2026-09-26T12:00:00.000Z");

        salvar_logic(&pool, &juros(100), agora).await.unwrap();
        salvar_logic(&pool, &juros(200), agora).await.unwrap();

        let lista = listar_logic(&pool, "juros_compostos", agora).await.unwrap();
        assert_eq!(lista.len(), 2);
        assert!(lista[0].id > lista[1].id, "desempate por id decrescente");
        assert_eq!(lista[0].entrada["aporteCentavos"], json!(200));
        assert_eq!(lista[1].entrada["aporteCentavos"], json!(100));
    }

    #[tokio::test]
    async fn calculadora_desconhecida_retorna_erro_com_desconhecida_e_nao_grava() {
        let pool = pool_migrado().await;
        let agora = instante("2026-09-26T12:00:00.000Z");

        let err_listar = listar_logic(&pool, "desconhecida_calc", agora).await.unwrap_err();
        assert!(err_listar.contains("desconhecida"), "{err_listar}");

        let err_limpar = limpar_logic(&pool, "desconhecida_calc").await.unwrap_err();
        assert!(err_limpar.contains("desconhecida"), "{err_limpar}");

        let mut nova = juros(50);
        nova.calculadora = "desconhecida_calc".into();
        let err_salvar = salvar_logic(&pool, &nova, agora).await.unwrap_err();
        assert!(err_salvar.contains("desconhecida"), "{err_salvar}");

        assert!(linhas(&pool).await.is_empty(), "nenhuma linha gravada");
    }

    #[tokio::test]
    async fn entrada_com_valor_negativo_e_aceita_pelo_historico() {
        let pool = pool_migrado().await;
        let agora = instante("2026-09-26T12:00:00.000Z");

        // Caracterização: quem recusa valor negativo é a calculadora;
        // o histórico apenas valida se os campos são inteiros e não passam de VALOR_MAXIMO_CENTAVOS.
        let mut negativa = juros(0);
        negativa.entrada["aporteCentavos"] = json!(-1);

        assert!(canonizar_entrada("juros_compostos", &negativa.entrada).is_ok());
        salvar_logic(&pool, &negativa, agora).await.unwrap();

        let gravadas = linhas(&pool).await;
        assert_eq!(gravadas.len(), 1);
        assert_eq!(gravadas[0].1, canonizar_entrada("juros_compostos", &negativa.entrada).unwrap());
    }

    #[tokio::test]
    async fn entrada_canonica_do_historico_vai_e_volta_igual() {
        use crate::calculadoras::sorteio::Sorteio;

        let pool = pool_migrado().await;
        let mut s = Sorteio::novo(42);
        let agora = instante("2026-09-26T12:00:00.000Z");

        for (calc, chaves) in CALCULADORAS {
            for _ in 0..300 {
                let mut obj = serde_json::Map::new();
                for &chave in chaves {
                    if chave == "modo" {
                        let modo = if s.entre(0, 1) == 0 { "prazo" } else { "parcela" };
                        obj.insert(chave.to_string(), json!(modo));
                    } else {
                        obj.insert(chave.to_string(), json!(s.entre(0, VALOR_MAXIMO_CENTAVOS)));
                    }
                }
                let entrada = Value::Object(obj);

                let mut inv = serde_json::Map::new();
                for &chave in chaves.iter().rev() {
                    inv.insert(chave.to_string(), entrada[chave].clone());
                }
                let entrada_inv = Value::Object(inv);

                // (a) canonizar_entrada dá o mesmo texto para a entrada e para a mesma entrada com as chaves inseridas em ordem invertida
                let texto = canonizar_entrada(calc, &entrada).unwrap();
                let texto_inv = canonizar_entrada(calc, &entrada_inv).unwrap();
                assert_eq!(texto, texto_inv, "ordem das chaves não muda o canônico");

                // (b) serde_json::from_str::<Value>(&texto) == entrada (ida e volta)
                let de_volta: Value = serde_json::from_str(&texto).unwrap();
                assert_eq!(de_volta, entrada, "ida e volta preserva a entrada");

                // (c) com banco real, salvar a entrada e depois a invertida deixa 1 linha por entrada (não duplica)
                let nova1 = SimulacaoNova {
                    calculadora: calc.to_string(),
                    entrada: entrada.clone(),
                    resultado_centavos: 100,
                    resultado_meses: None,
                };
                salvar_logic(&pool, &nova1, agora).await.unwrap();

                let mut nova2 = nova1;
                nova2.entrada = entrada_inv;
                nova2.resultado_centavos = 200;
                salvar_logic(&pool, &nova2, agora).await.unwrap();

                let count: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM calculadora_simulacoes WHERE calculadora = ? AND entrada_json = ?",
                )
                .bind(calc)
                .bind(&texto)
                .fetch_one(&pool)
                .await
                .unwrap();
                assert_eq!(count, 1, "upsert não duplica a mesma entrada");
            }
        }
    }
}
