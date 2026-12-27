//! Materialização de `contas_historico` — snapshot analítico do histórico
//! de contas, reaproveitando `contas::escanear_meses` (mesma fusão
//! scan+avulsos+overrides das telas ao vivo, sem lógica de
//! merge paralela). Nunca lido pelo caminho ao vivo da app — só pelo
//! comando `migracao_historico_gastos_mensais` (gráfico "Evolução de
//! Gastos") e por ferramentas externas de análise (BigQuery/Power BI).
//!
//! Cada mês é gravado na sua própria transação curta (em vez de uma única
//! transação cobrindo o histórico inteiro) para não segurar um lock de
//! escrita no SQLite enquanto `escanear_mes_completo` faz suas próprias
//! leituras via outra conexão do mesmo pool — evita contenção sem abrir mão
//! de atomicidade por mês.

use crate::contas::ContaSaida;
use serde::Serialize;
use sqlx::{Sqlite, SqlitePool, Transaction};

#[derive(Debug, Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MaterializacaoResultado {
    pub anos_processados: usize,
    pub meses_processados: usize,
    pub contas_gravadas: usize,
}

pub async fn materializar_historico(pool: &SqlitePool) -> Result<MaterializacaoResultado, String> {
    // Um ContextoScan só para a materialização inteira (todos os anos, não só
    // um): a janela do snapshot é maior que numa chamada de tela ao vivo
    // (comparar com o comentário de "Semântica de snapshot" em
    // `contas::totais_do_ano`), mas esse endpoint nunca está no caminho ao
    // vivo da UI — é rodado sob demanda em Configurações — então a janela
    // mais larga é um tradeoff aceitável, não um bug.
    let ctx = crate::contas::ContextoScan::carregar(pool).await?;
    let raiz = ctx.raiz.clone().ok_or_else(|| "nenhuma pasta de documentos configurada".to_string())?;
    // Mesma união da tela (pasta ∪ avulso): mês ou ano que só tem lançamento
    // avulso também entra no gráfico de Evolução de Gastos.
    let anos = crate::contas::listar_anos(pool, Some(raiz.to_path_buf())).await?;

    let mut resultado = MaterializacaoResultado::default();
    let agora = chrono::Utc::now();
    let lote = carimbo_do_lote(agora);
    // Pendente com faixas entra pelo valor do dia, o mesmo da tela nesse dia.
    let hoje = agora.with_timezone(&chrono::Local).date_naive().to_string();

    for ano in &anos {
        let meses = crate::contas::listar_meses_do_ano(pool, Some(&raiz), ano).await?;
        // O ano inteiro numa varredura: 1 consulta de valores e 1 de avulsos
        // por ano (não por mês), 2 meses no disco ao mesmo tempo pela vaga. A
        // varredura não segura transação; cada mês grava depois, na sua.
        for (mes, contas) in crate::contas::escanear_meses(pool, &ctx, ano, meses).await? {
            // O mês é substituído inteiro, não só upsertado: a chave do
            // upsert é o nome da entidade, então conta renomeada ou removida
            // da pasta deixava a linha velha e o mês somava em dobro no
            // gráfico. Mesma transação — o mês nunca fica vazio pela metade.
            let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
            sqlx::query("DELETE FROM contas_historico WHERE competencia_ano = ? AND competencia_mes = ?")
                .bind(ano)
                .bind(&mes)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            for c in &contas {
                gravar_conta_historico(&mut tx, c, &lote, &hoje).await?;
            }
            let gravadas_mes: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM contas_historico WHERE competencia_ano = ? AND competencia_mes = ?",
            )
            .bind(ano)
            .bind(&mes)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
            tx.commit().await.map_err(|e| e.to_string())?;

            resultado.contas_gravadas += gravadas_mes.max(0) as usize;
            resultado.meses_processados += 1;
        }
    }
    resultado.anos_processados = anos.len();

    Ok(resultado)
}

/// `materializado_em` do lote: ISO-8601 com segundos e milissegundos, o mesmo
/// formato do resto do app (`portfolio::agora_utc`). Ordena como texto, e é
/// por ele que `vw_materializacoes` separa e ordena os lotes.
fn carimbo_do_lote(instante: chrono::DateTime<chrono::Utc>) -> String {
    instante.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

async fn gravar_conta_historico(
    tx: &mut Transaction<'_, Sqlite>,
    c: &ContaSaida,
    lote: &str,
    hoje: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO contas_historico \
         (entidade_chave, entidade_nome, categoria, competencia_ano, competencia_mes, parcela, \
          valor_centavos, previsto_centavos, vencimento, status, origem, avulso, materializado_em) \
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) \
         ON CONFLICT (entidade_chave, competencia_ano, competencia_mes, COALESCE(parcela, 0)) \
         DO UPDATE SET entidade_nome=excluded.entidade_nome, categoria=excluded.categoria, \
           valor_centavos=excluded.valor_centavos, previsto_centavos=excluded.previsto_centavos, \
           vencimento=excluded.vencimento, status=excluded.status, origem=excluded.origem, \
           avulso=excluded.avulso, materializado_em=excluded.materializado_em",
    )
    .bind(&c.entidade_chave)
    .bind(&c.entidade_nome)
    .bind(&c.categoria)
    .bind(&c.competencia_ano)
    .bind(&c.competencia_mes)
    .bind(c.parcela.map(|p| p as i64))
    .bind(crate::contas::valor_exibido(c, hoje))
    .bind(c.previsto_centavos)
    .bind(&c.vencimento)
    .bind(c.status_manual.as_deref())
    .bind(&c.origem)
    .bind(c.avulso as i64)
    .bind(lote)
    .execute(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::fs;
    use std::path::Path;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    async fn definir_raiz(pool: &SqlitePool, raiz: &Path) {
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('raiz_documentos', ?)")
            .bind(raiz.to_string_lossy().to_string())
            .execute(pool)
            .await
            .expect("definir raiz_documentos não deve falhar");
    }

    #[test]
    fn carimbo_do_lote_tem_segundos_e_ordena_como_texto() {
        use chrono::TimeZone;
        let antes =
            chrono::Utc.with_ymd_and_hms(2026, 10, 3, 12, 34, 56).unwrap() + chrono::Duration::milliseconds(990);
        let depois = antes + chrono::Duration::milliseconds(20);
        assert_eq!(carimbo_do_lote(antes), "2026-10-03T12:34:56.990Z");
        assert!(carimbo_do_lote(depois) > carimbo_do_lote(antes), "lote mais novo tem de ordenar depois");
    }

    #[tokio::test]
    async fn materializar_historico_sem_raiz_configurada_retorna_erro_claro() {
        let pool = pool_migrado().await;

        let erro = materializar_historico(&pool).await.expect_err("deve falhar sem raiz configurada");

        assert_eq!(erro, "nenhuma pasta de documentos configurada");
    }

    async fn avulso(pool: &SqlitePool, id: &str, valor: i64, ano: &str, mes: &str) {
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, 'Mercado', ?, ?, ?, 'Compra', '2025-01-05T10:00:00.000Z')",
        )
        .bind(id)
        .bind(valor)
        .bind(ano)
        .bind(mes)
        .execute(pool)
        .await
        .expect("insert de fixture não deve falhar");
    }

    #[tokio::test]
    async fn materializar_historico_inclui_mes_e_ano_que_so_tem_avulso() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("JAN")).unwrap();
        definir_raiz(&pool, tmp.path()).await;
        avulso(&pool, "avulso:1", 15_000, "2025", "JAN").await;
        // Sem pasta: FEV/2025 e o ano 2024 inteiro só existem como avulso.
        avulso(&pool, "avulso:2", 4_000, "2025", "FEV").await;
        avulso(&pool, "avulso:3", 7_000, "2024", "DEZ").await;

        let res = materializar_historico(&pool).await.expect("materialização não deve falhar");

        assert_eq!(res.anos_processados, 2);
        assert_eq!(res.meses_processados, 3);
        assert_eq!(res.contas_gravadas, 3);
        let meses: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT competencia_ano, competencia_mes, valor_centavos FROM contas_historico \
             ORDER BY competencia_ano, competencia_mes",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            meses,
            vec![
                ("2024".to_string(), "DEZ".to_string(), 7_000),
                ("2025".to_string(), "FEV".to_string(), 4_000),
                ("2025".to_string(), "JAN".to_string(), 15_000),
            ]
        );
    }

    #[tokio::test]
    async fn materializar_historico_reaproveita_escanear_mes_completo() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("JAN")).unwrap();
        definir_raiz(&pool, tmp.path()).await;

        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES ('avulso:1', 'Mercado', 15000, '2025', 'JAN', 'Compra do mês', '2025-01-05T10:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .expect("insert de fixture não deve falhar");

        // override por cima do avulso, mesma fusão usada pelas telas ao vivo
        sqlx::query("INSERT INTO conta_overrides (id, valor_centavos) VALUES ('avulso:1', 20000)")
            .execute(&pool)
            .await
            .expect("insert de fixture não deve falhar");

        let resultado = materializar_historico(&pool).await.expect("materialização não deve falhar");

        assert_eq!(resultado.contas_gravadas, 1);
        let valor: i64 = sqlx::query_scalar(
            "SELECT valor_centavos FROM contas_historico WHERE competencia_ano = '2025' AND competencia_mes = 'JAN'",
        )
        .fetch_one(&pool)
        .await
        .expect("conta deve ter sido gravada");
        assert_eq!(valor, 20_000, "valor gravado deve refletir o override, não o avulso bruto");
    }

    #[tokio::test]
    async fn materializar_historico_e_idempotente_ao_rodar_duas_vezes() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("JAN")).unwrap();
        definir_raiz(&pool, tmp.path()).await;

        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES ('avulso:1', 'Mercado', 15000, '2025', 'JAN', 'Compra do mês', '2025-01-05T10:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .expect("insert de fixture não deve falhar");

        materializar_historico(&pool).await.expect("primeira execução não deve falhar");
        materializar_historico(&pool).await.expect("segunda execução não deve falhar");

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM contas_historico").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 1, "reexecutar não deve duplicar linhas");
    }

    #[tokio::test]
    async fn rematerializar_troca_o_mes_inteiro_sem_deixar_conta_renomeada_ou_removida() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("JAN")).unwrap();
        definir_raiz(&pool, tmp.path()).await;
        for (id, descricao) in [("avulso:1", "Compra do mês"), ("avulso:2", "Farmácia")] {
            sqlx::query(
                "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
                 VALUES (?, 'Mercado', 15000, '2025', 'JAN', ?, '2025-01-05T10:00:00.000Z')",
            )
            .bind(id)
            .bind(descricao)
            .execute(&pool)
            .await
            .unwrap();
        }
        materializar_historico(&pool).await.unwrap();

        sqlx::query("UPDATE lancamentos_avulsos SET descricao = 'Supermercado' WHERE id = 'avulso:1'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM lancamentos_avulsos WHERE id = 'avulso:2'").execute(&pool).await.unwrap();
        materializar_historico(&pool).await.unwrap();

        let linhas: Vec<(String, i64)> = sqlx::query_as("SELECT entidade_nome, valor_centavos FROM contas_historico")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(linhas, vec![("Supermercado".to_string(), 15_000)], "o mês não pode somar a conta velha junto");
    }

    #[tokio::test]
    async fn gravar_conta_historico_upsert_atualiza_valor_em_re_execucao() {
        let pool = pool_migrado().await;
        let conta = ContaSaida {
            id: "energia|2025-01".into(),
            entidade_chave: Some("energia".into()),
            entidade_nome: "Energia".into(),
            categoria: "Casa".into(),
            competencia_ano: "2025".into(),
            competencia_mes: "JAN".into(),
            competencia_origem: "pasta".into(),
            parcela: None,
            arquivos: Vec::new(),
            valor_final: Some(1000),
            previsto_centavos: None,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: Some("scanner".into()),
            consolidado: true,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            valor_manual: false,
            observacao: None,
            observacao_manual: None,
            status_manual: None,
            nao_classificado: false,
            avulso: false,
        };

        let lote = "2026-09-27T12:00:00.000Z";
        let mut tx = pool.begin().await.unwrap();
        gravar_conta_historico(&mut tx, &conta, lote, "2026-09-27").await.unwrap();
        tx.commit().await.unwrap();

        let mut conta2 = conta.clone();
        conta2.valor_final = Some(2000);
        let mut tx = pool.begin().await.unwrap();
        gravar_conta_historico(&mut tx, &conta2, lote, "2026-09-27").await.unwrap();
        tx.commit().await.unwrap();

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM contas_historico").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 1, "upsert deve atualizar a mesma linha, não duplicar");
        let valor: i64 =
            sqlx::query_scalar("SELECT valor_centavos FROM contas_historico").fetch_one(&pool).await.unwrap();
        assert_eq!(valor, 2000);

        // Pendente com faixas grava o valor do dia da materialização, o mesmo
        // da linha do Extrato naquele dia — não o valor_final da fatura.
        use crate::scanner::faixas::{FaixaPagamento, TipoFaixa};
        let mut multa = conta;
        multa.valor_final = Some(8000);
        multa.faixas = Some(vec![
            FaixaPagamento {
                ate: Some("2026-05-20".into()),
                valor_centavos: 8000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento { ate: None, valor_centavos: 10000, tipo: TipoFaixa::Encargo, regra: None },
        ]);
        let mut tx = pool.begin().await.unwrap();
        gravar_conta_historico(&mut tx, &multa, lote, "2026-06-27").await.unwrap();
        tx.commit().await.unwrap();
        let valor: i64 =
            sqlx::query_scalar("SELECT valor_centavos FROM contas_historico").fetch_one(&pool).await.unwrap();
        assert_eq!(valor, 10000);
    }

    async fn inserir_historico(pool: &SqlitePool, nome: &str, cat: &str, ano: &str, mes: &str, valor: Option<i64>) {
        sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos, origem)              VALUES (?,?,?,?,?,'pdf')",
        )
        .bind(nome)
        .bind(cat)
        .bind(ano)
        .bind(mes)
        .bind(valor)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn vw_gastos_mensais_usa_competencia_iso_e_ignora_mes_sem_valor() {
        let pool = pool_migrado().await;
        inserir_historico(&pool, "Luz", "Moradia", "2025", "MAR", Some(10_000)).await;
        inserir_historico(&pool, "Água", "Moradia", "2025", "MAR", Some(5_050)).await;
        inserir_historico(&pool, "Luz", "Moradia", "2025", "DEZ", Some(0)).await;
        inserir_historico(&pool, "Luz", "Moradia", "2025", "ABR", None).await;

        let linhas: Vec<(String, i64, i64, i64)> = sqlx::query_as(
            "SELECT competencia, mes, total_centavos, contas FROM vw_gastos_mensais ORDER BY competencia",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(linhas, vec![("2025-03-01".into(), 3, 15_050, 2), ("2025-12-01".into(), 12, 0, 1)]);
        let tipo: String = sqlx::query_scalar("SELECT typeof(total_centavos) FROM vw_gastos_mensais LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tipo, "integer", "centavos nunca podem virar REAL na view");
    }

    /// xorshift com semente fixa: o mesmo sorteio a cada execução.
    struct Rng(u64);

    impl Rng {
        fn next_u64(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn gen_range(&mut self, min: i64, max: i64) -> i64 {
            min + (self.next_u64() % (max - min + 1) as u64) as i64
        }
    }

    #[tokio::test]
    async fn vw_gastos_mensais_fecha_com_a_soma_do_historico_de_valor_conhecido() {
        const MESES: [&str; 12] = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];
        let pool = pool_migrado().await;
        let mut rng = Rng(42);
        let mut esperado: Vec<(String, i64)> = Vec::new();
        let (mut com_estorno, mut com_zero, mut so_nulo) = (0, 0, 0);

        // 100 meses seguidos a partir de JAN/2023, de 0 a 5 contas cada.
        for i in 0..100 {
            let (ano, mes_idx) = ((2023 + i / 12).to_string(), i % 12);
            let mut soma: Option<i64> = None;
            let contas = rng.gen_range(0, 5);
            for c in 0..contas {
                let valor = match rng.gen_range(0, 9) {
                    0 | 1 => None,
                    2 => Some(0),
                    3 => Some(-rng.gen_range(1, 50_000)),
                    _ => Some(rng.gen_range(1, 500_000)),
                };
                com_estorno += i64::from(valor.is_some_and(|v| v < 0));
                com_zero += i64::from(valor == Some(0));
                if let Some(v) = valor {
                    soma = Some(soma.unwrap_or(0) + v);
                }
                inserir_historico(&pool, &format!("Conta {c}"), "Moradia", &ano, MESES[mes_idx as usize], valor).await;
            }
            match soma {
                Some(total) => esperado.push((format!("{ano}-{:02}-01", mes_idx + 1), total)),
                None => so_nulo += i64::from(contas > 0),
            }
        }
        assert!(com_estorno > 0 && com_zero > 0 && so_nulo > 0, "o sorteio tem de cobrir estorno, zero e mês só nulo");

        let linhas: Vec<(String, i64)> =
            sqlx::query_as("SELECT competencia, total_centavos FROM vw_gastos_mensais ORDER BY competencia")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(linhas, esperado, "mês só com NULL fica fora; o resto soma o valor conhecido");
        let soma_view: i64 = linhas.iter().map(|(_, t)| t).sum();
        let soma_tabela: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(valor_centavos), 0) FROM contas_historico WHERE valor_centavos IS NOT NULL",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(soma_view, soma_tabela);
    }

    #[tokio::test]
    async fn materializar_historico_ignora_pasta_de_mes_e_de_ano_invalidos() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        for pasta in [["2025", "Contas", "Janeiro"], ["22023", "Contas", "JAN"]] {
            let dir = tmp.path().join(pasta[0]).join(pasta[1]).join(pasta[2]);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("fatura-agua.pdf"), b"conteudo").unwrap();
        }
        definir_raiz(&pool, tmp.path()).await;
        avulso(&pool, "avulso:1", 15_000, "2025", "JAN").await;

        let res = materializar_historico(&pool).await.expect("materialização não deve falhar");

        assert_eq!((res.anos_processados, res.meses_processados, res.contas_gravadas), (1, 1, 1));
        let meses: Vec<(String, String)> =
            sqlx::query_as("SELECT competencia_ano, competencia_mes FROM contas_historico")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(meses, vec![("2025".to_string(), "JAN".to_string())], "só o avulso entra");
    }

    #[tokio::test]
    async fn vw_gastos_categoria_mensal_separa_por_categoria_com_proveniencia() {
        let pool = pool_migrado().await;
        inserir_historico(&pool, "Luz", "Moradia", "2024", "JAN", Some(100)).await;
        inserir_historico(&pool, "Cinema", "Lazer", "2024", "JAN", Some(40)).await;

        let linhas: Vec<(String, i64, bool)> = sqlx::query_as(
            "SELECT categoria, total_centavos, materializado_em IS NOT NULL FROM vw_gastos_categoria_mensal ORDER BY categoria",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(linhas, vec![("Lazer".into(), 40, true), ("Moradia".into(), 100, true)]);
    }

    #[tokio::test]
    async fn contas_historico_recusa_centavos_fracionarios() {
        let pool = pool_migrado().await;
        let erro = sqlx::query(
            "INSERT INTO contas_historico (entidade_nome, categoria, competencia_ano, competencia_mes, valor_centavos)              VALUES ('Luz','Moradia','2025','JAN', 10.5)",
        )
        .execute(&pool)
        .await;
        assert!(erro.is_err(), "REAL em coluna de centavos deve ser recusado");
    }

    #[tokio::test]
    async fn vw_cotacoes_fechamento_mensal_pega_a_ultima_do_mes_com_fonte() {
        let pool = pool_migrado().await;
        for (preco, quando) in [(1000, "2025-05-02T10:00:00Z"), (1200, "2025-05-30T10:00:00Z"), (900, "lixo")] {
            sqlx::query(
                "INSERT INTO portfolio_cotacoes (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url)                  VALUES ('PETR4', ?, 'BRL', ?, 'brapi', 'https://brapi.dev')",
            )
            .bind(preco)
            .bind(quando)
            .execute(&pool)
            .await
            .unwrap();
        }

        let linhas: Vec<(String, i64, String)> =
            sqlx::query_as("SELECT competencia, preco_centavos, fonte_nome FROM vw_cotacoes_fechamento_mensal")
                .fetch_all(&pool)
                .await
                .unwrap();

        assert_eq!(linhas, vec![("2025-05-01".into(), 1200, "brapi".into())]);
    }

    #[tokio::test]
    async fn rematerializar_um_mes_preserva_a_versao_anterior_em_contas_historico_log() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("JAN")).unwrap();
        definir_raiz(&pool, tmp.path()).await;

        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES ('avulso:1', 'Mercado', 15000, '2025', 'JAN', 'Compra do mês', '2025-01-05T10:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        materializar_historico(&pool).await.unwrap();

        let total_inserts_1: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM contas_historico_log WHERE operacao = 'insert' AND competencia_ano = '2025' AND competencia_mes = 'JAN'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(total_inserts_1, 1);

        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        materializar_historico(&pool).await.unwrap();

        let total_deletes: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM contas_historico_log WHERE operacao = 'delete' AND competencia_ano = '2025' AND competencia_mes = 'JAN'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(total_deletes, 1, "a versão anterior deve ser preservada como delete no log");

        let total_inserts_2: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM contas_historico_log WHERE operacao = 'insert' AND competencia_ano = '2025' AND competencia_mes = 'JAN'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(total_inserts_2, 2, "deve ter dois registros de insert no log");

        // Confere que vw_materializacoes enxerga o substituiu_contas no segundo lote
        let substituiu: i64 = sqlx::query_scalar(
            "SELECT substituiu_contas FROM vw_materializacoes ORDER BY materializado_em DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(substituiu > 0, "o segundo lote deve registrar contas substituídas");
    }

    #[tokio::test]
    async fn todas_as_contas_de_uma_materializacao_tem_o_mesmo_materializado_em() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("2025").join("Contas").join("JAN")).unwrap();
        definir_raiz(&pool, tmp.path()).await;

        for (id, desc) in [("avulso:1", "Conta 1"), ("avulso:2", "Conta 2"), ("avulso:3", "Conta 3")] {
            sqlx::query(
                "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
                 VALUES (?, 'Mercado', 10000, '2025', 'JAN', ?, '2025-01-05T10:00:00.000Z')",
            )
            .bind(id)
            .bind(desc)
            .execute(&pool)
            .await
            .unwrap();
        }

        materializar_historico(&pool).await.unwrap();

        let lotes: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT materializado_em FROM contas_historico WHERE competencia_ano = '2025' AND competencia_mes = 'JAN'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        assert_eq!(lotes.len(), 1, "todas as contas da materialização devem ter o mesmo timestamp de lote");
    }

    #[tokio::test]
    async fn totais_de_vw_materializacoes_sao_integer() {
        let pool = pool_migrado().await;
        inserir_historico(&pool, "Luz", "Moradia", "2025", "MAR", Some(10_000)).await;

        let tipos: (String, String, String, String) = sqlx::query_as(
            "SELECT typeof(total_centavos), typeof(previsto_centavos), typeof(contas), typeof(substituiu_contas) \
             FROM vw_materializacoes LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(tipos.0, "integer", "total_centavos deve ser integer");
        assert_eq!(tipos.1, "integer", "previsto_centavos deve ser integer");
        assert_eq!(tipos.2, "integer", "contas deve ser integer");
        assert_eq!(tipos.3, "integer", "substituiu_contas deve ser integer");
    }

    #[tokio::test]
    async fn contas_historico_log_recusa_update_e_delete() {
        let pool = pool_migrado().await;
        inserir_historico(&pool, "Luz", "Moradia", "2025", "MAR", Some(10_000)).await;

        let err_upd = sqlx::query("UPDATE contas_historico_log SET categoria = 'Outro'").execute(&pool).await;
        assert!(err_upd.is_err(), "contas_historico_log deve recusar UPDATE");

        let err_del = sqlx::query("DELETE FROM contas_historico_log").execute(&pool).await;
        assert!(err_del.is_err(), "contas_historico_log deve recusar DELETE");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn materializar_historico_lista_pastas_na_vaga_sem_prender_a_runtime() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        for ano in ["2025", "2026"] {
            for mes in ["JAN", "FEV"] {
                fs::create_dir_all(tmp.path().join(ano).join("Contas").join(mes)).unwrap();
            }
        }
        definir_raiz(&pool, tmp.path()).await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(materializar_historico(&pool)).await;
        let terminou = std::time::Instant::now();

        let res = res.expect("materialização deve rodar");
        assert_eq!(res.anos_processados, 2);
        assert_eq!(res.meses_processados, 4);
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante a materialização: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn b_rust_1_materializar_preserva_dois_avulsos_sem_descricao_e_dois_nao_conta() {
        let pool = pool_migrado().await;
        crate::scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let jan = tmp.path().join("2025").join("Contas").join("JAN");
        fs::create_dir_all(&jan).unwrap();
        definir_raiz(&pool, tmp.path()).await;

        // 2 avulsos na mesma categoria/mês sem descrição -> ambos ficam com entidade_nome = "Mercado".
        for (id, valor) in [("avulso:1", 10_000_i64), ("avulso:2", 5_000_i64)] {
            sqlx::query(
                "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
                 VALUES (?, 'Mercado', ?, '2025', 'JAN', NULL, '2025-01-05T10:00:00.000Z')",
            )
            .bind(id)
            .bind(valor)
            .execute(&pool)
            .await
            .unwrap();
        }

        // 2 arquivos nao_conta no mesmo mês -> ambos com entidade_nome = "Não classificado".
        for (nome, valor) in [("manual de instrucoes.pdf", 1_000_i64), ("inspecao veicular.pdf", 2_000_i64)] {
            let arq = jan.join(nome);
            fs::write(&arq, b"pdf").unwrap();
            let chave = crate::scanner::chave_cache(tmp.path(), &arq);
            sqlx::query(
                "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo) \
                 VALUES (?, ?, 'alta', 3, 1, ?)",
            )
            .bind(chave)
            .bind(valor)
            .bind(nome)
            .execute(&pool)
            .await
            .unwrap();
        }

        let res = materializar_historico(&pool).await.expect("materialização não deve falhar");
        assert_eq!(res.contas_gravadas, 4, "todas as 4 linhas devem ser gravadas");

        let (qtd_avulsos, soma_avulsos): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COALESCE(SUM(valor_centavos), 0) FROM contas_historico \
             WHERE competencia_ano = '2025' AND competencia_mes = 'JAN' AND avulso = 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(qtd_avulsos, 2, "dois avulsos sem descrição devem permanecer separados");
        assert_eq!(soma_avulsos, 15_000);

        let (qtd_nao_conta, soma_nao_conta): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COALESCE(SUM(valor_centavos), 0) FROM contas_historico \
             WHERE competencia_ano = '2025' AND competencia_mes = 'JAN' AND entidade_nome = 'Não classificado'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(qtd_nao_conta, 2, "dois arquivos nao_conta devem permanecer separados");
        assert_eq!(soma_nao_conta, 3_000);
    }
}
