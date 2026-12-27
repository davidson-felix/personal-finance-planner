//! Motor de alocação-alvo: compara o peso de cada classe com a meta e
//! aponta a classe mais abaixo dela para o aporte do mês. Percentuais em
//! pontos-base inteiros (10000 = 100%); a escolha usa multiplicação
//! cruzada exata, sem arredondar nada no caminho.

use serde::{Deserialize, Serialize};
use sqlx::{SqliteConnection, SqlitePool};
use tauri::State;

use super::{listar_logic_sem_b3_em, PosicaoComCotacao};
use crate::db::Db;

/// 100% em pontos-base.
const BP_TOTAL: i64 = 10_000;

/// Ordem canônica de exibição — usada tanto pra ordenar a resposta quanto
/// como último critério de desempate da classe prioritária.
const ORDEM_CLASSES: [&str; 5] = ["Renda Fixa", "Ações BR", "FIIs", "Internacional", "Cripto"];

#[derive(sqlx::FromRow)]
struct MetaAlocacaoRow {
    classe: String,
    alvo_bp: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClasseAlocacaoDetalhe {
    pub classe: String,
    pub valor_atual_centavos_brl: i64,
    /// Peso atual na carteira, truncado. 0 quando a carteira está vazia.
    pub atual_bp: i64,
    pub alvo_bp: i64,
    /// `atual_bp - alvo_bp`. Negativo = abaixo da meta.
    pub desvio_bp: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SugestaoAporteResultado {
    /// Todas as classes da meta, na ordem de `ORDEM_CLASSES`, mesmo com valor zero.
    pub classes: Vec<ClasseAlocacaoDetalhe>,
    /// `None` sem capacidade de aporte positiva (não há o que sugerir).
    pub classe_prioritaria: Option<String>,
    /// Igual à capacidade recebida quando há classe prioritária: 100% do
    /// aporte vai para uma única classe, nunca fraciona.
    pub valor_sugerido_centavos: Option<i64>,
}

/// Classe patrimonial de cada tipo de ativo. `None` é só defensivo (o
/// CHECK de `portfolio_ativos.tipo` já fecha o universo).
pub(crate) fn classe_por_tipo(tipo: &str) -> Option<&'static str> {
    match tipo {
        "tesouro_direto" => Some("Renda Fixa"),
        "acao" => Some("Ações BR"),
        "fii" => Some("FIIs"),
        "bdr" | "etf_global" | "acao_us" | "etf_us" => Some("Internacional"),
        "cripto" => Some("Cripto"),
        _ => None,
    }
}

fn indice_ordem_canonica(classe: &str) -> usize {
    ORDEM_CLASSES.iter().position(|c| *c == classe).unwrap_or(usize::MAX)
}

/// Classe mais abaixo da meta — nunca sugere venda, só olha quem está
/// faltando. A distância exata é `valor×10000 − total×alvo` (o desvio vezes
/// o total, sem divisão). Empates, como a carteira vazia, vão para a maior
/// meta e depois para a ordem canônica (`classes` já vem ordenada e
/// `min_by_key` devolve o primeiro mínimo).
fn escolher_classe_prioritaria(classes: &[ClasseAlocacaoDetalhe], total: i64) -> Option<String> {
    classes
        .iter()
        .min_by_key(|c| {
            let distancia = i128::from(c.valor_atual_centavos_brl) * i128::from(BP_TOTAL)
                - i128::from(total) * i128::from(c.alvo_bp);
            (distancia, -c.alvo_bp)
        })
        .map(|c| c.classe.clone())
}

async fn metas_listar_logic(conn: &mut SqliteConnection) -> Result<Vec<MetaAlocacaoRow>, String> {
    sqlx::query_as::<_, MetaAlocacaoRow>("SELECT classe, alvo_bp FROM portfolio_metas")
        .fetch_all(conn)
        .await
        .map_err(|e| e.to_string())
}

/// Reaproveita `listar_logic` (mesmo valor em BRL da listagem). Ativo sem
/// cotação, ou em dólar sem PTAX, conta como 0 na classe até ter valor.
pub(crate) async fn calcular_sugestao_aportes_logic(
    pool: &SqlitePool,
    capacidade_aporte_centavos: Option<i64>,
) -> Result<SugestaoAporteResultado, String> {
    // Metas e posições lidas no mesmo instante do banco.
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let sugestao = calcular_sugestao_em(&mut tx, capacidade_aporte_centavos).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(sugestao)
}

/// Soma as posições por classe patrimonial, calcula os pesos atuais e desvios
/// em pontos-base e devolve as classes ordenadas na ordem canônica.
pub(crate) fn somar_por_classe<'a>(
    metas: impl IntoIterator<Item = (String, i64)>,
    valores: impl Iterator<Item = (&'a str, i64)>,
) -> Vec<ClasseAlocacaoDetalhe> {
    let mut classes: Vec<ClasseAlocacaoDetalhe> = metas
        .into_iter()
        .map(|(classe, alvo_bp)| ClasseAlocacaoDetalhe {
            classe,
            valor_atual_centavos_brl: 0,
            atual_bp: 0,
            alvo_bp,
            desvio_bp: 0,
        })
        .collect();

    for (classe, valor) in valores {
        if let Some(detalhe) = classes.iter_mut().find(|c| c.classe == classe) {
            // Cada posição pode chegar ao clamp de `aplicar_micros`: soma saturada.
            detalhe.valor_atual_centavos_brl = detalhe.valor_atual_centavos_brl.saturating_add(valor);
        }
    }

    let total: i64 = classes.iter().fold(0i64, |soma, c| soma.saturating_add(c.valor_atual_centavos_brl));
    for detalhe in &mut classes {
        if total > 0 {
            detalhe.atual_bp =
                (i128::from(detalhe.valor_atual_centavos_brl) * i128::from(BP_TOTAL) / i128::from(total)) as i64;
        }
        detalhe.desvio_bp = detalhe.atual_bp - detalhe.alvo_bp;
    }
    classes.sort_by(|a, b| {
        indice_ordem_canonica(&a.classe).cmp(&indice_ordem_canonica(&b.classe)).then_with(|| a.classe.cmp(&b.classe))
    });

    classes
}

/// [`calcular_sugestao_aportes_logic`] numa conexão/transação já aberta: quem
/// grava as metas recalcula aqui, antes do `commit`.
async fn calcular_sugestao_em(
    conn: &mut SqliteConnection,
    capacidade_aporte_centavos: Option<i64>,
) -> Result<SugestaoAporteResultado, String> {
    let metas = metas_listar_logic(conn).await?;
    let posicoes: Vec<PosicaoComCotacao> = listar_logic_sem_b3_em(conn).await?;

    let valores = posicoes.iter().filter_map(|p| {
        let classe = classe_por_tipo(&p.tipo)?;
        Some((classe, p.valor_atual_centavos_brl.unwrap_or(0)))
    });

    let classes = somar_por_classe(metas.into_iter().map(|m| (m.classe, m.alvo_bp)), valores);

    let total: i64 = classes.iter().fold(0i64, |soma, c| soma.saturating_add(c.valor_atual_centavos_brl));
    let capacidade = capacidade_aporte_centavos.filter(|c| *c > 0);
    let classe_prioritaria = capacidade.and_then(|_| escolher_classe_prioritaria(&classes, total));
    let valor_sugerido_centavos = classe_prioritaria.as_ref().and(capacidade);

    Ok(SugestaoAporteResultado { classes, classe_prioritaria, valor_sugerido_centavos })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaAlocacao {
    pub classe: String,
    pub alvo_bp: i64,
}

/// `sugestao` já recalculada com as metas novas (ou as antigas, intactas,
/// quando `ok: false`): a tela grava no cache sem reler.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetasSalvarResultado {
    pub ok: bool,
    pub erro: Option<String>,
    pub sugestao: SugestaoAporteResultado,
}

/// Uma meta por classe conhecida, cada uma entre 0% e 100%, somando 100%.
fn validar_metas(metas: &[MetaAlocacao]) -> Option<&'static str> {
    let cobre_cada_classe_uma_vez = metas.len() == ORDEM_CLASSES.len()
        && ORDEM_CLASSES.iter().all(|classe| metas.iter().filter(|m| m.classe == *classe).count() == 1);
    if !cobre_cada_classe_uma_vez {
        return Some("informe uma meta para cada classe");
    }
    if metas.iter().any(|m| !(0..=BP_TOTAL).contains(&m.alvo_bp)) {
        return Some("cada meta precisa ficar entre 0% e 100%");
    }
    if metas.iter().map(|m| m.alvo_bp).sum::<i64>() != BP_TOTAL {
        return Some("as metas precisam somar 100%");
    }
    None
}

pub(crate) async fn salvar_metas_logic(
    pool: &SqlitePool,
    metas: &[MetaAlocacao],
    capacidade_aporte_centavos: Option<i64>,
) -> Result<MetasSalvarResultado, String> {
    let erro = validar_metas(metas);
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    if erro.is_none() {
        for meta in metas {
            sqlx::query(
                "INSERT INTO portfolio_metas (classe, alvo_bp) VALUES (?, ?) \
                 ON CONFLICT(classe) DO UPDATE SET alvo_bp = excluded.alvo_bp, \
                 atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            )
            .bind(&meta.classe)
            .bind(meta.alvo_bp)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
    }
    let sugestao = calcular_sugestao_em(&mut tx, capacidade_aporte_centavos).await?;
    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(MetasSalvarResultado { ok: erro.is_none(), erro: erro.map(str::to_string), sugestao })
}

#[tauri::command]
pub async fn portfolio_metas_salvar(
    db: State<'_, Db>,
    metas: Vec<MetaAlocacao>,
    capacidade_aporte_centavos: Option<i64>,
) -> Result<MetasSalvarResultado, String> {
    salvar_metas_logic(&db.0, &metas, capacidade_aporte_centavos).await
}

/// `capacidadeAporteCentavos: null` = sem receita configurada: o radar
/// (classes) vem igual, só não há sugestão de aporte.
#[tauri::command]
pub async fn calcular_sugestao_aportes(
    db: State<'_, Db>,
    capacidade_aporte_centavos: Option<i64>,
) -> Result<SugestaoAporteResultado, String> {
    calcular_sugestao_aportes_logic(&db.0, capacidade_aporte_centavos).await
}

#[cfg(test)]
mod tests {
    use super::super::ativos::{criar_logic, NovoPortfolioAtivo};
    use super::super::teste::{cotar, pool_migrado};
    use super::super::MICRO;
    use super::*;
    use std::collections::BTreeSet;

    /// Um ativo de 1 unidade já cotado a `valor_centavos`, para que
    /// `valor_atual_centavos_brl` seja exatamente esse valor.
    async fn ativo_com_valor(pool: &SqlitePool, tipo: &str, ticker: &str, valor_centavos: i64) {
        let moeda = if tipo == "cripto" { "USD" } else { "BRL" };
        criar_logic(
            pool,
            NovoPortfolioAtivo {
                tipo: tipo.into(),
                ticker: ticker.into(),
                ticker_global: None,
                quantidade_micros: MICRO,
                preco_medio_centavos: valor_centavos,
                moeda: moeda.into(),
            },
        )
        .await
        .unwrap();
        cotar(pool, &ticker.to_uppercase(), valor_centavos, moeda, "2026-09-01T10:00:00.000Z").await;
    }

    fn metas(alvos: [i64; 5]) -> Vec<MetaAlocacao> {
        ORDEM_CLASSES
            .iter()
            .zip(alvos)
            .map(|(classe, alvo_bp)| MetaAlocacao { classe: classe.to_string(), alvo_bp })
            .collect()
    }

    #[tokio::test]
    async fn sugestao_com_posicoes_no_limite_nao_estoura_a_soma() {
        // Cada posição pode valer até o clamp de `aplicar_micros` (i64::MAX):
        // somar duas delas com `+` estourava (pânico em debug, valor que dá a
        // volta em release).
        let pool = pool_migrado().await;
        for ticker in ["AAAA3", "BBBB3"] {
            let novo = NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: ticker.into(),
                ticker_global: None,
                quantidade_micros: super::super::ativos::QUANTIDADE_MAX_MICROS,
                preco_medio_centavos: 100,
                moeda: "BRL".into(),
            };
            assert!(criar_logic(&pool, novo).await.unwrap().ok);
            cotar(&pool, ticker, crate::contas::VALOR_MAX_CENTAVOS, "BRL", "2026-10-01T12:00:00.000Z").await;
        }

        let r = calcular_sugestao_aportes_logic(&pool, Some(100_000)).await.expect("não pode estourar");
        let acoes = r.classes.iter().find(|c| c.valor_atual_centavos_brl > 0).expect("classe das ações");
        assert_eq!(acoes.valor_atual_centavos_brl, i64::MAX, "satura em vez de dar a volta");
    }

    #[tokio::test]
    async fn salvar_metas_grava_e_devolve_a_sugestao_recalculada() {
        let pool = pool_migrado().await;

        let r = salvar_metas_logic(&pool, &metas([2000, 5000, 1000, 1000, 1000]), Some(30_000)).await.unwrap();

        assert!(r.ok, "{:?}", r.erro);
        assert_eq!(classe(&r.sugestao, "Ações BR").alvo_bp, 5000);
        assert_eq!(classe(&r.sugestao, "Cripto").alvo_bp, 1000);
        assert_eq!(r.sugestao.classe_prioritaria.as_deref(), Some("Ações BR"), "carteira vazia: maior meta");
        let persistido: i64 = sqlx::query_scalar("SELECT alvo_bp FROM portfolio_metas WHERE classe = 'Ações BR'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(persistido, 5000);
    }

    #[tokio::test]
    async fn salvar_metas_invalidas_nao_grava_nada() {
        let pool = pool_migrado().await;
        let mut duplicada = metas([4000, 3000, 2000, 1000, 0]);
        duplicada[4].classe = "Renda Fixa".into();
        let mut desconhecida = metas([4000, 3000, 2000, 1000, 0]);
        desconhecida[4].classe = "Imóveis".into();
        let casos = [
            (metas([4000, 3000, 2000, 1000, 1]), "as metas precisam somar 100%"),
            (metas([11000, -1000, 0, 0, 0]), "cada meta precisa ficar entre 0% e 100%"),
            (
                metas([4000, 3000, 2000, 1000, 0])[..4]
                    .iter()
                    .map(|m| MetaAlocacao { classe: m.classe.clone(), alvo_bp: m.alvo_bp })
                    .collect(),
                "informe uma meta para cada classe",
            ),
            (duplicada, "informe uma meta para cada classe"),
            (desconhecida, "informe uma meta para cada classe"),
        ];
        for (tentativa, esperado) in casos {
            let r = salvar_metas_logic(&pool, &tentativa, None).await.unwrap();
            assert!(!r.ok);
            assert_eq!(r.erro.as_deref(), Some(esperado));
            assert_eq!(classe(&r.sugestao, "Renda Fixa").alvo_bp, 4000, "metas antigas intactas");
        }
    }

    #[tokio::test]
    async fn contrato_json_de_salvar_metas() {
        let pool = pool_migrado().await;
        let json =
            serde_json::to_value(salvar_metas_logic(&pool, &metas([4000, 3000, 2000, 1000, 0]), None).await.unwrap())
                .unwrap();
        let chaves: BTreeSet<String> = json.as_object().unwrap().keys().cloned().collect();
        assert_eq!(chaves, ["erro", "ok", "sugestao"].map(String::from).into());
    }

    fn classe<'a>(r: &'a SugestaoAporteResultado, nome: &str) -> &'a ClasseAlocacaoDetalhe {
        r.classes.iter().find(|c| c.classe == nome).unwrap()
    }

    #[test]
    fn classe_por_tipo_mapeia_os_8_tipos_conhecidos() {
        assert_eq!(classe_por_tipo("tesouro_direto"), Some("Renda Fixa"));
        assert_eq!(classe_por_tipo("acao"), Some("Ações BR"));
        assert_eq!(classe_por_tipo("fii"), Some("FIIs"));
        for tipo in ["bdr", "etf_global", "acao_us", "etf_us"] {
            assert_eq!(classe_por_tipo(tipo), Some("Internacional"), "{tipo}");
        }
        assert_eq!(classe_por_tipo("cripto"), Some("Cripto"));
        assert_eq!(classe_por_tipo(""), None);
    }

    #[tokio::test]
    async fn contrato_json_so_tem_inteiros_e_os_campos_que_a_tela_le() {
        let pool = pool_migrado().await;
        ativo_com_valor(&pool, "acao", "ACAO", 1_000).await;

        let json = serde_json::to_value(calcular_sugestao_aportes_logic(&pool, Some(5_000)).await.unwrap()).unwrap();

        let chaves = |v: &serde_json::Value| v.as_object().unwrap().keys().cloned().collect::<BTreeSet<String>>();
        assert_eq!(chaves(&json), ["classePrioritaria", "classes", "valorSugeridoCentavos"].map(String::from).into());
        let primeira = &json["classes"][0];
        assert_eq!(
            chaves(primeira),
            ["alvoBp", "atualBp", "classe", "desvioBp", "valorAtualCentavosBrl"].map(String::from).into()
        );
        for campo in ["alvoBp", "atualBp", "desvioBp", "valorAtualCentavosBrl"] {
            assert!(primeira[campo].is_i64(), "{campo} é inteiro, nunca float");
        }
    }

    #[tokio::test]
    async fn seed_das_5_classes_soma_100_por_cento() {
        let pool = pool_migrado().await;
        let metas = metas_listar_logic(&mut pool.acquire().await.unwrap()).await.unwrap();
        assert_eq!(metas.len(), 5);
        assert_eq!(metas.iter().map(|m| m.alvo_bp).sum::<i64>(), BP_TOTAL);
    }

    #[tokio::test]
    async fn carteira_vazia_prioriza_a_maior_meta() {
        let pool = pool_migrado().await;
        let r = calcular_sugestao_aportes_logic(&pool, Some(50_000)).await.unwrap();
        assert_eq!(r.classe_prioritaria.as_deref(), Some("Renda Fixa"));
        assert_eq!(r.valor_sugerido_centavos, Some(50_000));
    }

    #[tokio::test]
    async fn sem_capacidade_o_radar_vem_mas_sem_sugestao() {
        let pool = pool_migrado().await;
        for capacidade in [None, Some(0), Some(-1_000)] {
            let r = calcular_sugestao_aportes_logic(&pool, capacidade).await.unwrap();
            assert_eq!(r.classe_prioritaria, None, "{capacidade:?}");
            assert_eq!(r.valor_sugerido_centavos, None, "{capacidade:?}");
            assert_eq!(r.classes.len(), 5, "radar mostra todas as classes mesmo sem sugestão");
        }
    }

    #[tokio::test]
    async fn todas_as_classes_na_meta_exata_prioriza_a_maior_meta() {
        let pool = pool_migrado().await;
        ativo_com_valor(&pool, "tesouro_direto", "TESOURO-TESTE", 400_000).await;
        ativo_com_valor(&pool, "acao", "ACAO-TESTE", 300_000).await;
        ativo_com_valor(&pool, "fii", "FII-TESTE", 200_000).await;
        ativo_com_valor(&pool, "bdr", "BDR-TESTE", 100_000).await;

        let r = calcular_sugestao_aportes_logic(&pool, Some(10_000)).await.unwrap();

        assert!(r.classes.iter().all(|c| c.desvio_bp == 0));
        assert_eq!(classe(&r, "Renda Fixa").atual_bp, 4000);
        assert_eq!(r.classe_prioritaria.as_deref(), Some("Renda Fixa"));
    }

    #[tokio::test]
    async fn direciona_100_por_cento_para_a_classe_mais_defasada() {
        let pool = pool_migrado().await;
        ativo_com_valor(&pool, "acao", "ACAO-TESTE", 1_000_000).await;

        let r = calcular_sugestao_aportes_logic(&pool, Some(75_000)).await.unwrap();

        assert_eq!(r.classe_prioritaria.as_deref(), Some("Renda Fixa"));
        assert_eq!(r.valor_sugerido_centavos, Some(75_000));
    }

    #[tokio::test]
    async fn nunca_sugere_classe_acima_da_meta_quando_existe_outra_abaixo() {
        let pool = pool_migrado().await;
        ativo_com_valor(&pool, "acao", "ACAO-TESTE", 60_000).await;
        ativo_com_valor(&pool, "tesouro_direto", "TESOURO-TESTE", 40_000).await;
        ativo_com_valor(&pool, "fii", "FII-TESTE", 5_000).await;
        ativo_com_valor(&pool, "bdr", "BDR-TESTE", 5_000).await;

        let r = calcular_sugestao_aportes_logic(&pool, Some(20_000)).await.unwrap();

        assert_eq!(r.classe_prioritaria.as_deref(), Some("FIIs"));
    }

    /// Renda Fixa (10001) e Ações BR (10000) truncam ambas para 3333 bp com
    /// meta 3334: o desvio truncado empata em −1 e a ordem canônica
    /// escolheria Renda Fixa. A distância exata mostra que Ações BR está
    /// mais longe da meta.
    #[tokio::test]
    async fn prioridade_usa_a_distancia_exata_e_nao_o_percentual_truncado() {
        let pool = pool_migrado().await;
        sqlx::query("UPDATE portfolio_metas SET alvo_bp = 0").execute(&pool).await.unwrap();
        for (classe, alvo) in [("Renda Fixa", 3334), ("Ações BR", 3334), ("FIIs", 3332)] {
            sqlx::query("UPDATE portfolio_metas SET alvo_bp = ? WHERE classe = ?")
                .bind(alvo)
                .bind(classe)
                .execute(&pool)
                .await
                .unwrap();
        }
        ativo_com_valor(&pool, "tesouro_direto", "TESOURO-TESTE", 10_001).await;
        ativo_com_valor(&pool, "acao", "ACAO-TESTE", 10_000).await;
        ativo_com_valor(&pool, "fii", "FII-TESTE", 9_999).await;

        let r = calcular_sugestao_aportes_logic(&pool, Some(100)).await.unwrap();

        assert_eq!(classe(&r, "Renda Fixa").desvio_bp, classe(&r, "Ações BR").desvio_bp, "truncado empata");
        assert_eq!(r.classe_prioritaria.as_deref(), Some("Ações BR"));
    }

    #[tokio::test]
    async fn cripto_soma_na_propria_classe() {
        let pool = pool_migrado().await;
        ativo_com_valor(&pool, "cripto", "BTC-USD", 5_000).await;
        sqlx::query(
            "INSERT INTO taxas_cambio (moeda_origem, moeda_destino, taxa_micros, data_hora, fonte_nome, fonte_url) \
             VALUES ('USD', 'BRL', 5000000, '2026-09-01T10:00:00.000Z', 't', 'u')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let r = calcular_sugestao_aportes_logic(&pool, None).await.unwrap();

        assert_eq!(classe(&r, "Cripto").valor_atual_centavos_brl, 25_000);
        assert_eq!(classe(&r, "Internacional").valor_atual_centavos_brl, 0);
    }

    #[tokio::test]
    async fn ativo_sem_cotacao_conta_como_zero_na_classe() {
        let pool = pool_migrado().await;
        criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "SEM-COTACAO".into(),
                ticker_global: None,
                quantidade_micros: MICRO,
                preco_medio_centavos: 1_000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap();

        let r = calcular_sugestao_aportes_logic(&pool, Some(10_000)).await.unwrap();

        assert_eq!(classe(&r, "Ações BR").valor_atual_centavos_brl, 0);
    }

    #[tokio::test]
    async fn classes_vem_na_ordem_canonica_independente_da_ordem_no_banco() {
        let pool = pool_migrado().await;
        sqlx::query("DELETE FROM portfolio_metas").execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO portfolio_metas (classe, alvo_bp) VALUES \
             ('Cripto', 0), ('Internacional', 1000), ('FIIs', 2000), ('Ações BR', 3000), ('Renda Fixa', 4000)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let r = calcular_sugestao_aportes_logic(&pool, None).await.unwrap();

        let ordem: Vec<&str> = r.classes.iter().map(|c| c.classe.as_str()).collect();
        assert_eq!(ordem, ORDEM_CLASSES);
    }

    struct Lcg(u64);
    impl Lcg {
        fn new(seed: u64) -> Self {
            Self(seed)
        }
        fn next_u32(&mut self) -> u32 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            (self.0 >> 32) as u32
        }
        fn gen_range(&mut self, min: i64, max: i64) -> i64 {
            let diff = (max - min + 1) as u64;
            min + (self.next_u32() as u64 % diff) as i64
        }
    }

    #[tokio::test]
    async fn propriedades_da_alocacao_alvo_com_lcg() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO taxas_cambio (moeda_origem, moeda_destino, taxa_micros, data_hora, fonte_nome, fonte_url) \
             VALUES ('USD', 'BRL', 5000000, '2026-09-01T10:00:00.000Z', 't', 'u')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let tipos = ["tesouro_direto", "acao", "fii", "bdr", "etf_global", "acao_us", "etf_us", "cripto"];
        let mut rng = Lcg::new(0x1234_5678_DEAD_BEEF);

        for caso in 0..200 {
            sqlx::query("DELETE FROM portfolio_ativos").execute(&pool).await.unwrap();
            sqlx::query("DELETE FROM portfolio_cotacao_atual").execute(&pool).await.unwrap();

            let num_ativos = rng.gen_range(0, 6);
            for i in 0..num_ativos {
                let tipo_idx = rng.gen_range(0, tipos.len() as i64 - 1) as usize;
                let tipo = tipos[tipo_idx];
                let ticker = format!("ATV{}{}", caso, i);
                let valor = rng.gen_range(100, 500_000);
                let moeda = if matches!(tipo, "acao_us" | "etf_us" | "cripto") { "USD" } else { "BRL" };
                criar_logic(
                    &pool,
                    NovoPortfolioAtivo {
                        tipo: tipo.into(),
                        ticker: ticker.clone(),
                        ticker_global: None,
                        quantidade_micros: MICRO,
                        preco_medio_centavos: valor,
                        moeda: moeda.into(),
                    },
                )
                .await
                .unwrap();
                cotar(&pool, &ticker, valor, moeda, "2026-09-01T10:00:00.000Z").await;
            }

            let capacidade = match rng.gen_range(0, 2) {
                0 => None,
                1 => Some(0),
                _ => Some(rng.gen_range(1, 10_000_000)),
            };

            let r = calcular_sugestao_aportes_logic(&pool, capacidade).await.unwrap();

            // 1. Classes sempre 5 na ordem canônica
            let ordem: Vec<&str> = r.classes.iter().map(|c| c.classe.as_str()).collect();
            assert_eq!(ordem, ORDEM_CLASSES, "caso {}: ordem canônica violada", caso);

            // 2. Σ atual_bp entre 10000 - 5 e 10000 (quando carteira tem valor) ou 0
            let soma_atual_bp: i64 = r.classes.iter().map(|c| c.atual_bp).sum();
            let total_valor: i64 = r.classes.iter().map(|c| c.valor_atual_centavos_brl).sum();
            if total_valor > 0 {
                assert!(
                    (9995..=10000).contains(&soma_atual_bp),
                    "caso {}: soma atual_bp fora da faixa [9995, 10000]: {}",
                    caso,
                    soma_atual_bp
                );
            } else {
                assert_eq!(soma_atual_bp, 0, "caso {}: carteira vazia deve ter soma_atual_bp = 0", caso);
            }

            // 3. desvio_bp = atual_bp - alvo_bp em toda classe
            for c in &r.classes {
                assert_eq!(
                    c.desvio_bp,
                    c.atual_bp - c.alvo_bp,
                    "caso {}: desvio incorreto na classe {}",
                    caso,
                    c.classe
                );
            }

            // 4. classe_prioritaria é Some se e só se capacidade > 0; valor_sugerido = capacidade
            if capacidade.unwrap_or(0) > 0 {
                assert!(
                    r.classe_prioritaria.is_some(),
                    "caso {}: esperava classe_prioritaria para capacidade {:?}",
                    caso,
                    capacidade
                );
                assert_eq!(
                    r.valor_sugerido_centavos, capacidade,
                    "caso {}: valor_sugerido deve ser igual à capacidade",
                    caso
                );
            } else {
                assert!(
                    r.classe_prioritaria.is_none(),
                    "caso {}: classe_prioritaria deve ser None para capacidade {:?}",
                    caso,
                    capacidade
                );
                assert!(
                    r.valor_sugerido_centavos.is_none(),
                    "caso {}: valor_sugerido deve ser None para capacidade {:?}",
                    caso,
                    capacidade
                );
            }
        }
    }

    #[tokio::test]
    async fn salvar_metas_duas_vezes_com_as_mesmas_metas_e_idempotente() {
        let pool = pool_migrado().await;
        let m = metas([3000, 2000, 2000, 1500, 1500]);
        let capacidade = Some(50_000);

        let r1 = salvar_metas_logic(&pool, &m, capacidade).await.unwrap();
        let r2 = salvar_metas_logic(&pool, &m, capacidade).await.unwrap();

        assert!(r1.ok && r2.ok);
        assert_eq!(r1.sugestao, r2.sugestao);
    }

    #[tokio::test]
    async fn salvar_metas_com_cem_por_cento_em_uma_unica_classe_e_valido() {
        let pool = pool_migrado().await;

        let r1 = salvar_metas_logic(&pool, &metas([10000, 0, 0, 0, 0]), Some(10_000)).await.unwrap();
        assert!(r1.ok, "{:?}", r1.erro);
        assert_eq!(r1.sugestao.classes[0].alvo_bp, 10000);

        let r2 = salvar_metas_logic(&pool, &metas([0, 0, 0, 0, 10000]), Some(10_000)).await.unwrap();
        assert!(r2.ok, "{:?}", r2.erro);
        assert_eq!(r2.sugestao.classes[4].alvo_bp, 10000);
    }

    #[tokio::test]
    async fn sugestao_com_capacidade_maxima_de_i64_e_aceita() {
        let pool = pool_migrado().await;
        let r = calcular_sugestao_aportes_logic(&pool, Some(i64::MAX)).await.unwrap();
        assert!(r.classe_prioritaria.is_some());
        assert_eq!(r.valor_sugerido_centavos, Some(i64::MAX));
    }

    #[test]
    fn payload_corrompido_do_ipc_devolve_erro_em_meta_alocacao() {
        assert!(serde_json::from_str::<MetaAlocacao>(r#"{"classe":"Ações BR"}"#).is_err());
        assert!(serde_json::from_str::<MetaAlocacao>(r#"{"alvoBp":3000}"#).is_err());
        assert!(serde_json::from_str::<MetaAlocacao>(r#"{"classe":"Ações BR","alvoBp":"10"}"#).is_err());
        assert!(serde_json::from_str::<MetaAlocacao>(r#"{"classe":"Ações BR","alvoBp":1.5}"#).is_err());
        assert!(serde_json::from_str::<MetaAlocacao>(r#"{"classe":"Ações BR","alvoBp":9223372036854775808}"#).is_err());
        assert!(serde_json::from_str::<MetaAlocacao>(r#"{"classe":"Ações BR","alvo_bp":3000}"#).is_err());
    }

    #[tokio::test]
    async fn classe_fora_da_ordem_canonica_inserida_por_sql_vai_depois_das_cinco_por_nome() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO portfolio_metas (classe, alvo_bp) VALUES ('Imóveis', 0), ('Agronegócio', 0)")
            .execute(&pool)
            .await
            .unwrap();

        let r = calcular_sugestao_aportes_logic(&pool, None).await.unwrap();
        let nomes: Vec<&str> = r.classes.iter().map(|c| c.classe.as_str()).collect();
        assert_eq!(nomes, vec!["Renda Fixa", "Ações BR", "FIIs", "Internacional", "Cripto", "Agronegócio", "Imóveis"]);
    }

    #[tokio::test]
    async fn cripto_em_usd_sem_cambio_conta_zero() {
        let pool = pool_migrado().await;
        ativo_com_valor(&pool, "cripto", "BTC-USD", 50_000).await;
        // Sem inserir taxas_cambio

        let r = calcular_sugestao_aportes_logic(&pool, Some(10_000)).await.unwrap();
        assert_eq!(classe(&r, "Cripto").valor_atual_centavos_brl, 0);
    }

    #[tokio::test]
    async fn todas_as_metas_em_zero_e_carteira_com_valor_prioriza_pela_menor_distancia_sem_divisao_por_zero() {
        let pool = pool_migrado().await;
        sqlx::query("UPDATE portfolio_metas SET alvo_bp = 0").execute(&pool).await.unwrap();
        ativo_com_valor(&pool, "tesouro_direto", "TESOURO-1", 100_000).await;
        ativo_com_valor(&pool, "acao", "ACAO-1", 50_000).await;

        let r = calcular_sugestao_aportes_logic(&pool, Some(10_000)).await.unwrap();
        assert_eq!(r.classe_prioritaria.as_deref(), Some("FIIs"));

        ativo_com_valor(&pool, "fii", "FII-1", 200_000).await;
        ativo_com_valor(&pool, "bdr", "BDR-1", 300_000).await;
        ativo_com_valor(&pool, "cripto", "BTC-USD", 400_000).await;
        sqlx::query(
            "INSERT INTO taxas_cambio (moeda_origem, moeda_destino, taxa_micros, data_hora, fonte_nome, fonte_url) \
             VALUES ('USD', 'BRL', 1000000, '2026-09-01T10:00:00.000Z', 't', 'u')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let r2 = calcular_sugestao_aportes_logic(&pool, Some(10_000)).await.unwrap();
        assert_eq!(r2.classe_prioritaria.as_deref(), Some("Ações BR"));
    }

    #[tokio::test]
    async fn propriedades_soma_por_classe_e_alocacao_alvo() {
        use super::super::listar_logic;
        use super::super::teste::taxa;
        use crate::calculadoras::sorteio::Sorteio;

        const TIPOS: [&str; 8] = ["tesouro_direto", "acao", "fii", "bdr", "etf_global", "acao_us", "etf_us", "cripto"];

        let mut s = Sorteio::novo(42);
        let pool = pool_migrado().await;
        taxa(&pool, 5_000_000, "2026-09-01T10:00:00.000Z").await;

        for i_rodada in 0..200 {
            sqlx::query("DELETE FROM portfolio_ativos").execute(&pool).await.unwrap();
            sqlx::query("DELETE FROM portfolio_cotacao_atual").execute(&pool).await.unwrap();
            sqlx::query("DELETE FROM portfolio_cotacoes").execute(&pool).await.unwrap();

            let n_ativos = s.entre(0, 12);
            for j in 0..n_ativos {
                let tipo = TIPOS[s.entre(0, 7) as usize];
                let valor = s.entre(0, 1_000_000_000);
                let ticker = format!("T_{}_{}", i_rodada, j);
                let moeda = if tipo == "acao_us" || tipo == "etf_us" || tipo == "cripto" { "USD" } else { "BRL" };

                let id = format!("id_{}_{}", i_rodada, j);
                sqlx::query(
                    "INSERT INTO portfolio_ativos (id, tipo, ticker, ticker_global, quantidade_micros, preco_medio_centavos, moeda) \
                     VALUES (?, ?, ?, NULL, 1000000, ?, ?)",
                )
                .bind(id)
                .bind(tipo)
                .bind(&ticker)
                .bind(valor)
                .bind(moeda)
                .execute(&pool)
                .await
                .unwrap();

                if valor > 0 {
                    sqlx::query(
                        "INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url) \
                         VALUES (?, ?, ?, '2026-09-01T10:00:00.000Z', 'teste', 'https://x')",
                    )
                    .bind(&ticker)
                    .bind(valor)
                    .bind(moeda)
                    .execute(&pool)
                    .await
                    .unwrap();
                }
            }

            let r = calcular_sugestao_aportes_logic(&pool, Some(50_000)).await.unwrap();
            let posicoes = listar_logic(&pool).await.unwrap();

            // Σ valor_atual_centavos_brl das classes = Σ do listar_logic por tipo conhecido
            let soma_listar: i64 = posicoes
                .iter()
                .filter(|p| classe_por_tipo(&p.tipo).is_some())
                .map(|p| p.valor_atual_centavos_brl.unwrap_or(0))
                .sum();
            let soma_classes: i64 = r.classes.iter().map(|c| c.valor_atual_centavos_brl).sum();
            assert_eq!(soma_classes, soma_listar, "rodada {i_rodada}: soma das classes != soma do listar_logic");

            for c in &r.classes {
                let soma_classe: i64 = posicoes
                    .iter()
                    .filter(|p| classe_por_tipo(&p.tipo) == Some(c.classe.as_str()))
                    .map(|p| p.valor_atual_centavos_brl.unwrap_or(0))
                    .sum();
                assert_eq!(
                    c.valor_atual_centavos_brl, soma_classe,
                    "rodada {i_rodada}: classe {} com valor divergente",
                    c.classe
                );
            }

            // atual_bp entre 0 e 10 000 e 10 000 − Σ atual_bp < 5 (truncamento) quando o total > 0
            let total = soma_classes;
            if total > 0 {
                for c in &r.classes {
                    assert!(
                        (0..=10_000).contains(&c.atual_bp),
                        "rodada {i_rodada}: atual_bp {} fora de 0..=10000 para {}",
                        c.atual_bp,
                        c.classe
                    );
                }
                let soma_atual_bp: i64 = r.classes.iter().map(|c| c.atual_bp).sum();
                let dif = 10_000 - soma_atual_bp;
                assert!(
                    (0..5).contains(&dif),
                    "rodada {i_rodada}: 10000 - soma_atual_bp ({dif}) fora de 0..5 (soma={soma_atual_bp})"
                );
            } else {
                for c in &r.classes {
                    assert_eq!(c.atual_bp, 0, "rodada {i_rodada}: carteira vazia deve ter atual_bp = 0");
                }
            }

            // desvio_bp = atual_bp − alvo_bp
            for c in &r.classes {
                assert_eq!(
                    c.desvio_bp,
                    c.atual_bp - c.alvo_bp,
                    "rodada {i_rodada}: desvio_bp incorreto para {}",
                    c.classe
                );
            }

            // a classe prioritária tem a menor distância exata (força bruta)
            let menor_chave = r.classes.iter().enumerate().min_by_key(|(idx, c)| {
                let distancia =
                    i128::from(c.valor_atual_centavos_brl) * 10_000 - i128::from(total) * i128::from(c.alvo_bp);
                (distancia, -c.alvo_bp, *idx)
            });
            let esperada_prioritaria = menor_chave.map(|(_, c)| c.classe.clone());
            assert_eq!(
                r.classe_prioritaria, esperada_prioritaria,
                "rodada {i_rodada}: classe prioritaria {:?} != esperada {:?}",
                r.classe_prioritaria, esperada_prioritaria
            );

            // ordem canônica sempre
            let nomes: Vec<&str> = r.classes.iter().map(|c| c.classe.as_str()).collect();
            assert_eq!(nomes, ORDEM_CLASSES, "rodada {i_rodada}: classes fora da ordem canônica");
        }
    }

    #[test]
    fn somar_por_classe_calcula_pesos_desvios_e_ordena_canonicamente() {
        let metas = vec![("Renda Fixa".to_string(), 5000), ("Ações BR".to_string(), 5000)];
        let valores = [("Renda Fixa", 600), ("Ações BR", 400), ("Renda Fixa", 0)];

        let classes = somar_por_classe(metas.clone(), valores.into_iter());
        assert_eq!(classes.len(), 2);
        assert_eq!(classes[0].classe, "Renda Fixa");
        assert_eq!(classes[0].valor_atual_centavos_brl, 600);
        assert_eq!(classes[0].alvo_bp, 5000);
        assert_eq!(classes[0].atual_bp, 6000);
        assert_eq!(classes[0].desvio_bp, 1000);

        assert_eq!(classes[1].classe, "Ações BR");
        assert_eq!(classes[1].valor_atual_centavos_brl, 400);
        assert_eq!(classes[1].alvo_bp, 5000);
        assert_eq!(classes[1].atual_bp, 4000);
        assert_eq!(classes[1].desvio_bp, -1000);

        let vazia = somar_por_classe(metas, std::iter::empty::<(&str, i64)>());
        assert_eq!(vazia.len(), 2);
        assert_eq!(vazia[0].classe, "Renda Fixa");
        assert_eq!(vazia[0].valor_atual_centavos_brl, 0);
        assert_eq!(vazia[0].alvo_bp, 5000);
        assert_eq!(vazia[0].atual_bp, 0);
        assert_eq!(vazia[0].desvio_bp, -5000);

        assert_eq!(vazia[1].classe, "Ações BR");
        assert_eq!(vazia[1].valor_atual_centavos_brl, 0);
        assert_eq!(vazia[1].alvo_bp, 5000);
        assert_eq!(vazia[1].atual_bp, 0);
        assert_eq!(vazia[1].desvio_bp, -5000);
    }
}
