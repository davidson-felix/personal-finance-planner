//! Migração de dados do app v1 (Electron) para o v2. O v1 nunca teve banco
//! de dados — só JSON solto (`legado.rs`) + varredura de pastas ao vivo,
//! igual a este app. Este módulo cobre duas operações independentes:
//! (1) trazer os 3 JSONs de dados manuais do v1 para as tabelas SQLite já
//! existentes no v2, e (2) materializar o histórico de contas (2023+) numa
//! tabela nova, pensada pra consumo analítico externo (`historico.rs`).

pub mod extracao_historica;
mod historico;
mod legado;
mod views_calculadoras;
mod views_carteira;
mod views_extrato;
mod views_metas;
mod views_orcamento;
mod views_protecao;
mod views_simulacoes;
mod views_taxas;

use legado::{centavos_do_json, AvulsosLegado, DadosFinanceirosLegado, OrcamentoLegado};
use serde::Serialize;
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::path::Path;
use tauri::{AppHandle, State};

use crate::caminhos::escolher_pasta;
use crate::db::Db;

pub use historico::MaterializacaoResultado;

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MigracaoJsonResultado {
    pub overrides_migrados: usize,
    pub avulsos_migrados: usize,
    pub metas_orcamento_migradas: usize,
    pub avisos: Vec<String>,
}

/// Lê os 3 JSONs de `pasta_legado` (cada um é opcional — ausência de um
/// arquivo vira um aviso em `avisos`, nunca erro fatal) e faz upsert em
/// `conta_overrides`, `lancamentos_avulsos`, `orcamento_metas`. Tudo dentro
/// de uma única transação: se algum JSON presente tiver conteúdo
/// malformado, a transação inteira dá rollback (nenhuma tabela fica
/// parcialmente migrada). Um registro individual com dado de negócio
/// inválido (ex.: avulso com ano/mês/valor inválido) não aborta o lote —
/// só é pulado com aviso, já que isso não é falha de parsing do arquivo.
/// Acima disso o arquivo não é um JSON do app antigo (os reais têm KB): recusa em vez de carregar tudo na memória.
const TETO_JSON_LEGADO: u64 = 8 * 1024 * 1024;

struct ArquivosLegado {
    overrides: Option<String>,
    avulsos: Option<String>,
    orcamento: Option<String>,
}

/// `Ok(None)` = ausente/ilegível (vira aviso); `Err` = grande demais.
fn ler_json_legado(pasta: &Path, nome: &str) -> Result<Option<String>, String> {
    let caminho = pasta.join(nome);
    match std::fs::metadata(&caminho) {
        Ok(meta) if meta.len() > TETO_JSON_LEGADO => {
            Err(format!("{nome} tem mais de 8 MiB: não parece um JSON do app antigo"))
        }
        Ok(_) => Ok(std::fs::read_to_string(&caminho).ok()),
        Err(_) => Ok(None),
    }
}

pub async fn migrar_json_legado(pool: &SqlitePool, pasta_legado: &Path) -> Result<MigracaoJsonResultado, String> {
    // Disco primeiro, na vaga e SEM transação: a pasta é do usuário (OneDrive, pendrive) e conexão/lock de escrita
    // não podem ficar presos durante a leitura.
    let pasta = pasta_legado.to_path_buf();
    let arquivos = crate::concorrencia::bloqueante_com_vaga(move || -> Result<ArquivosLegado, String> {
        Ok(ArquivosLegado {
            overrides: ler_json_legado(&pasta, "dados_financeiros.json")?,
            avulsos: ler_json_legado(&pasta, "lancamentos-avulsos.json")?,
            orcamento: ler_json_legado(&pasta, "orcamento.json")?,
        })
    })
    .await??;

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let mut resultado = MigracaoJsonResultado::default();
    migrar_overrides(&mut tx, arquivos.overrides.as_deref(), &mut resultado).await?;
    migrar_avulsos(&mut tx, arquivos.avulsos.as_deref(), &mut resultado).await?;
    migrar_orcamento(&mut tx, arquivos.orcamento.as_deref(), &mut resultado).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(resultado)
}

async fn migrar_overrides(
    tx: &mut Transaction<'_, Sqlite>,
    conteudo: Option<&str>,
    resultado: &mut MigracaoJsonResultado,
) -> Result<(), String> {
    let Some(conteudo) = conteudo else {
        resultado.avisos.push("dados_financeiros.json não encontrado, pulado".to_string());
        return Ok(());
    };
    let dados: DadosFinanceirosLegado =
        serde_json::from_str(conteudo).map_err(|e| format!("dados_financeiros.json inválido: {e}"))?;

    // OR IGNORE, nunca OR REPLACE: overrides já editados diretamente em v2
    // são mais confiáveis que o JSON legado — a migração nunca deve pisar
    // em edição já feita em v2.
    for (id, over) in dados.0 {
        let valor = over.valor.as_deref().map(centavos_do_json).transpose();
        let previsto = over.previsto.as_deref().map(centavos_do_json).transpose();
        let (valor_centavos, previsto_centavos) = match (valor, previsto) {
            (Ok(v), Ok(p)) => (v, p),
            (Err(erro), _) | (_, Err(erro)) => {
                resultado.avisos.push(format!("edição legada '{id}' ignorada: {erro}"));
                continue;
            }
        };
        let inserido = sqlx::query(
            "INSERT OR IGNORE INTO conta_overrides (id, valor_centavos, previsto_centavos, status, observacao, vencimento) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(valor_centavos)
        .bind(previsto_centavos)
        .bind(&over.status)
        .bind(&over.observacao)
        .bind(&over.vencimento)
        .execute(&mut **tx)
        .await
        .map_err(|e| e.to_string())?;
        if inserido.rows_affected() > 0 {
            resultado.overrides_migrados += 1;
        }
    }
    Ok(())
}

async fn migrar_avulsos(
    tx: &mut Transaction<'_, Sqlite>,
    conteudo: Option<&str>,
    resultado: &mut MigracaoJsonResultado,
) -> Result<(), String> {
    let Some(conteudo) = conteudo else {
        resultado.avisos.push("lancamentos-avulsos.json não encontrado, pulado".to_string());
        return Ok(());
    };
    let dados: AvulsosLegado =
        serde_json::from_str(conteudo).map_err(|e| format!("lancamentos-avulsos.json inválido: {e}"))?;

    for item in dados.lancamentos {
        let mes = item.mes.to_uppercase();
        let valor_centavos = match centavos_do_json(&item.valor) {
            Ok(c) => c,
            Err(erro) => {
                resultado.avisos.push(format!("avulso legado '{}' ignorado: {erro}", item.id));
                continue;
            }
        };
        if !crate::scanner::descoberta::ano_valido(&item.ano)
            || !crate::scanner::descoberta::mes_valido(&mes)
            || valor_centavos <= 0
        {
            resultado.avisos.push(format!("avulso legado '{}' ignorado: ano/mês/valor inválido", item.id));
            continue;
        }
        // O OR IGNORE abaixo também engole a violação do CHECK de 200 caracteres (length() do SQLite conta
        // caracteres): sem este filtro o registro sumiria sem aviso.
        if item.descricao.as_deref().is_some_and(|d| d.chars().count() > 200) {
            resultado.avisos.push(format!("avulso legado '{}' ignorado: descrição acima de 200 caracteres", item.id));
            continue;
        }

        // prefixado pra nunca colidir com o formato avulso:<uuid> gerado
        // nativamente pelo v2 (avulsos::montar_registro).
        let id = format!("avulso-legado:{}", item.id);
        let inserido = sqlx::query(
            "INSERT OR IGNORE INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&item.categoria)
        .bind(valor_centavos)
        .bind(&item.ano)
        .bind(&mes)
        .bind(&item.descricao)
        .bind(&item.criado_em)
        .execute(&mut **tx)
        .await
        .map_err(|e| e.to_string())?;
        if inserido.rows_affected() > 0 {
            resultado.avulsos_migrados += 1;
        }
    }
    Ok(())
}

async fn migrar_orcamento(
    tx: &mut Transaction<'_, Sqlite>,
    conteudo: Option<&str>,
    resultado: &mut MigracaoJsonResultado,
) -> Result<(), String> {
    let Some(conteudo) = conteudo else {
        resultado.avisos.push("orcamento.json não encontrado, pulado".to_string());
        return Ok(());
    };
    let dados: OrcamentoLegado = serde_json::from_str(conteudo).map_err(|e| format!("orcamento.json inválido: {e}"))?;

    // DO NOTHING, nunca upsert: a meta que já existe foi ajustada no Orçamentos do v2 e vale mais que o
    // JSON legado — reimportar não pode desfazer edição.
    for (categoria, valor) in dados.0 {
        // Mesma normalização de `orcamento_save`; o gatilho da 0011 recusaria
        // " Mercado" e desfaria a importação inteira.
        let categoria = categoria.trim();
        if categoria.is_empty() {
            resultado.avisos.push("meta sem categoria ignorada".to_string());
            continue;
        }
        let centavos = match centavos_do_json(&valor) {
            Ok(c) => c,
            Err(erro) => {
                resultado.avisos.push(format!("meta de \"{categoria}\" ignorada: {erro}"));
                continue;
            }
        };
        // O CHECK de `orcamento_metas` recusa negativo; sem este filtro, uma
        // meta estranha no JSON do v1 desfaria a importação inteira.
        if centavos < 0 {
            resultado.avisos.push(format!("meta negativa de \"{categoria}\" ignorada"));
            continue;
        }
        let inserido = sqlx::query(
            "INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES (?, ?) ON CONFLICT(categoria) DO NOTHING",
        )
        .bind(categoria)
        .bind(centavos)
        .execute(&mut **tx)
        .await
        .map_err(|e| e.to_string())?;
        if inserido.rows_affected() > 0 {
            resultado.metas_orcamento_migradas += 1;
        } else {
            resultado.avisos.push(format!("meta de \"{categoria}\" mantida: já existe no Orçamentos"));
        }
    }
    Ok(())
}

/// Abre diálogo nativo de pasta e espera a pasta `dados/` do v1. Diálogo
/// cancelado devolve `None` — nada foi importado, e o front não mostra aviso.
#[tauri::command]
pub async fn migracao_importar_json_legado(
    app: AppHandle,
    db: State<'_, Db>,
) -> Result<Option<MigracaoJsonResultado>, String> {
    let Some(caminho) = escolher_pasta(&app, "Selecionar pasta 'dados' do app antigo", None).await? else {
        return Ok(None);
    };
    migrar_json_legado(&db.0, &caminho).await.map(Some)
}

/// Materializa `contas_historico` a partir da `raiz_documentos` já
/// configurada — não abre diálogo nenhum, reaproveita a pasta que a app já
/// usa pro scan ao vivo.
#[tauri::command]
pub async fn migracao_materializar_historico(db: State<'_, Db>) -> Result<MaterializacaoResultado, String> {
    historico::materializar_historico(&db.0).await
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GastoMensal {
    pub ano: String,
    pub mes: String,
    pub total_centavos: i64,
}

/// Compartilhada com o guardião de `EXPLAIN` em `db::tests` (índice cobrindo
/// `idx_contas_historico_competencia`).
pub(crate) const SQL_GASTOS_MENSAIS: &str = "SELECT competencia_ano AS ano, competencia_mes AS mes, \
     SUM(valor_centavos) AS total_centavos FROM contas_historico WHERE valor_centavos IS NOT NULL \
     GROUP BY competencia_ano, competencia_mes ORDER BY competencia_ano, competencia_mes";

/// Agregado mensal para o gráfico "Evolução de Gastos". Ordem do mês é
/// alfabética ("ABR" antes de "JAN"), não cronológica — a reordenação
/// cronológica acontece no frontend (`src/lib/historico.ts`).
#[tauri::command]
pub async fn migracao_historico_gastos_mensais(db: State<'_, Db>) -> Result<Vec<GastoMensal>, String> {
    sqlx::query_as::<_, GastoMensal>(SQL_GASTOS_MENSAIS).fetch_all(&db.0).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::fs;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn migrar_json_legado_ignora_arquivo_ausente_sem_falhar() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();

        let resultado = migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar com pasta vazia");

        assert_eq!(resultado.overrides_migrados, 0);
        assert_eq!(resultado.avulsos_migrados, 0);
        assert_eq!(resultado.metas_orcamento_migradas, 0);
        assert_eq!(resultado.avisos.len(), 3);
    }

    #[tokio::test]
    async fn migrar_json_legado_reverte_tudo_em_json_malformado() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("dados_financeiros.json"), r#"{"energia|2026-09": {"valor": 189.90}}"#).unwrap();
        fs::write(tmp.path().join("lancamentos-avulsos.json"), "{ isso nao e json valido").unwrap();

        let erro = migrar_json_legado(&pool, tmp.path()).await;

        assert!(erro.is_err());
        let overrides: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert_eq!(overrides, 0, "rollback deve desfazer até os overrides já processados antes do arquivo malformado");
    }

    #[tokio::test]
    async fn migrar_overrides_nao_pisa_em_override_ja_existente_em_v2() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO conta_overrides (id, valor_centavos) VALUES ('energia|2026-09', 5000)")
            .execute(&pool)
            .await
            .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("dados_financeiros.json"), r#"{"energia|2026-09": {"valor": 189.90}}"#).unwrap();

        let resultado = migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar");

        assert_eq!(resultado.overrides_migrados, 0, "override já existente não deve ser contado como migrado");
        let valor: i64 = sqlx::query_scalar("SELECT valor_centavos FROM conta_overrides WHERE id = 'energia|2026-09'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(valor, 5000, "valor de v2 deve prevalecer sobre o JSON legado");
    }

    #[tokio::test]
    async fn migrar_avulsos_prefixa_id_pra_nao_colidir_com_avulso_nativo() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(
            tmp.path().join("lancamentos-avulsos.json"),
            r#"{"lancamentos": [{"id": "abc123", "categoria": "Mercado", "valor": 150.0, "ano": "2025", "mes": "JAN", "criadoEm": "2025-01-05T10:00:00.000Z"}]}"#,
        )
        .unwrap();

        let resultado = migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar");

        assert_eq!(resultado.avulsos_migrados, 1);
        let id: String = sqlx::query_scalar("SELECT id FROM lancamentos_avulsos").fetch_one(&pool).await.unwrap();
        assert_eq!(id, "avulso-legado:abc123");
    }

    #[tokio::test]
    async fn migrar_avulsos_ignora_registro_com_valor_invalido_sem_abortar_lote() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(
            tmp.path().join("lancamentos-avulsos.json"),
            r#"{"lancamentos": [
                {"id": "invalido", "categoria": "Mercado", "valor": 0, "ano": "2025", "mes": "JAN", "criadoEm": "2025-01-05T10:00:00.000Z"},
                {"id": "valido", "categoria": "Lazer", "valor": 50.0, "ano": "2025", "mes": "FEV", "criadoEm": "2025-02-05T10:00:00.000Z"}
            ]}"#,
        )
        .unwrap();

        let resultado = migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar");

        assert_eq!(resultado.avulsos_migrados, 1, "só o registro válido deve ser migrado");
        assert_eq!(
            resultado.avisos.len(),
            3,
            "1 aviso do registro inválido + 2 dos JSONs ausentes (overrides e orcamento)"
        );
    }

    fn json_avulsos_com_descricao(id: &str, descricao: &str) -> String {
        format!(
            r#"{{"lancamentos": [
                {{"id": "{id}", "categoria": "Mercado", "valor": 10.0, "ano": "2025", "mes": "JAN", "descricao": "{descricao}", "criadoEm": "2025-01-05T10:00:00.000Z"}},
                {{"id": "valido", "categoria": "Lazer", "valor": 50.0, "ano": "2025", "mes": "FEV", "criadoEm": "2025-02-05T10:00:00.000Z"}}
            ]}}"#
        )
    }

    #[tokio::test]
    async fn avulso_legado_com_descricao_de_201_caracteres_e_pulado_sem_derrubar_o_lote() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("lancamentos-avulsos.json"), json_avulsos_com_descricao("longo", &"é".repeat(201)))
            .unwrap();

        let r = migrar_json_legado(&pool, tmp.path()).await;

        let r = r.expect("o lote segue");
        assert_eq!(r.avulsos_migrados, 1, "o válido entra");
        assert!(
            r.avisos.iter().any(|a| a.contains("'longo'") && a.contains("200 caracteres")),
            "B13: avulso com descrição longa sumiu sem aviso: {:?}",
            r.avisos
        );
    }

    #[tokio::test]
    async fn avulso_legado_com_descricao_de_200_caracteres_e_importado() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("lancamentos-avulsos.json"), json_avulsos_com_descricao("limite", &"é".repeat(200)))
            .unwrap();

        let r = migrar_json_legado(&pool, tmp.path()).await.expect("200 caracteres cabem no CHECK");

        assert_eq!(r.avulsos_migrados, 2);
        let descricao: String =
            sqlx::query_scalar("SELECT descricao FROM lancamentos_avulsos WHERE id = 'avulso-legado:limite'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(descricao.chars().count(), 200);
    }

    async fn meta(pool: &SqlitePool, categoria: &str) -> Option<i64> {
        sqlx::query_scalar("SELECT valor_centavos FROM orcamento_metas WHERE categoria = ?")
            .bind(categoria)
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn importar_orcamento_antigo_mantem_meta_ja_editada_no_v2() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 150000)")
            .execute(&pool)
            .await
            .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("orcamento.json"), r#"{"Mercado": 2000.0}"#).unwrap();

        let r = migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar");

        assert_eq!(meta(&pool, "Mercado").await, Some(150_000), "B14: a meta editada no v2 foi sobrescrita");
        assert_eq!(r.metas_orcamento_migradas, 0, "B14: meta mantida não conta como migrada");
        assert!(r.avisos.iter().any(|a| a.contains("Mercado")), "B14: aviso da meta mantida: {:?}", r.avisos);
    }

    #[tokio::test]
    async fn importar_orcamento_antigo_traz_categoria_nova() {
        let pool = pool_migrado().await;
        sqlx::query("INSERT INTO orcamento_metas (categoria, valor_centavos) VALUES ('Mercado', 150000)")
            .execute(&pool)
            .await
            .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("orcamento.json"), r#"{"Mercado": 2000.0, "Lazer": 300.0}"#).unwrap();

        migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar");

        assert_eq!(meta(&pool, "Lazer").await, Some(30_000));
    }

    #[tokio::test]
    async fn migrar_orcamento_reimportado_nao_troca_meta_existente() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("orcamento.json"), r#"{"Mercado": 1500.0}"#).unwrap();

        migrar_json_legado(&pool, tmp.path()).await.expect("primeira execução não deve falhar");
        fs::write(tmp.path().join("orcamento.json"), r#"{"Mercado": 2000.0}"#).unwrap();
        let segunda = migrar_json_legado(&pool, tmp.path()).await.expect("segunda execução não deve falhar");

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM orcamento_metas").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 1, "reimportar não deve duplicar a categoria");
        assert_eq!(meta(&pool, "Mercado").await, Some(150_000), "a 2ª importação não troca o valor");
        assert_eq!(segunda.metas_orcamento_migradas, 0);
    }

    #[tokio::test]
    async fn migrar_orcamento_ignora_meta_negativa_sem_desfazer_as_outras() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("orcamento.json"), r#"{"Mercado": 1500.0, "Lazer": -10.0}"#).unwrap();

        let resultado = migrar_json_legado(&pool, tmp.path()).await.expect("não deve falhar");

        assert_eq!(resultado.metas_orcamento_migradas, 1);
        assert!(resultado.avisos.iter().any(|a| a.contains("Lazer")));
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM orcamento_metas").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn importar_o_legado_le_o_disco_na_vaga() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("dados_financeiros.json"), r#"{"energia|2026-09": {"valor": 189.90}}"#).unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let r = migrar_json_legado(&pool, tmp.path()).await.unwrap();
        assert!(
            std::time::Instant::now() >= presas.liberam_em,
            "a leitura dos JSONs só podia rodar com uma vaga em mãos"
        );
        presas.devolver().await;
        assert_eq!(r.overrides_migrados, 1);
    }

    #[tokio::test]
    async fn json_legado_acima_do_teto_e_recusado() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let grande = vec![b' '; (TETO_JSON_LEGADO + 1) as usize];
        fs::write(tmp.path().join("dados_financeiros.json"), grande).unwrap();

        let erro = migrar_json_legado(&pool, tmp.path()).await.unwrap_err();
        assert!(erro.contains("dados_financeiros.json") && erro.contains("8 MiB"), "{erro}");
    }

    #[test]
    fn contrato_migracao_json_so_inteiros() {
        let resultado = MigracaoJsonResultado {
            overrides_migrados: 2,
            avulsos_migrados: 1,
            metas_orcamento_migradas: 3,
            avisos: vec!["aviso".into()],
        };
        assert_contrato(&resultado, &["overridesMigrados", "avulsosMigrados", "metasOrcamentoMigradas", "avisos"]);
    }

    // P12 parte 2, item 10 — golden dos 3 JSONs do app antigo (sintéticos) ──────
    const GOLDEN: [(&str, &str); 3] = [
        ("dados_financeiros.json", include_str!("golden/dados_financeiros.json")),
        ("lancamentos-avulsos.json", include_str!("golden/lancamentos-avulsos.json")),
        ("orcamento.json", include_str!("golden/orcamento.json")),
    ];

    fn pasta_golden() -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        for (nome, conteudo) in GOLDEN {
            fs::write(tmp.path().join(nome), conteudo).unwrap();
        }
        tmp
    }

    #[tokio::test]
    async fn golden_do_app_antigo_importa_contagens_e_valores_esperados() {
        let pool = pool_migrado().await;
        let pasta = pasta_golden();

        let r = migrar_json_legado(&pool, pasta.path()).await.unwrap();

        assert_eq!((r.overrides_migrados, r.avulsos_migrados, r.metas_orcamento_migradas), (5, 2, 3));
        assert_eq!(r.avisos, vec!["avulso legado 'a2' ignorado: ano/mês/valor inválido".to_string()], "Janeiro");

        type Override = (String, Option<i64>, Option<i64>, Option<String>);
        let overrides: Vec<Override> =
            sqlx::query_as("SELECT id, valor_centavos, previsto_centavos, status FROM conta_overrides ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();
        let s = |t: &str| Some(t.to_string());
        assert_eq!(
            overrides,
            vec![
                ("agua|2026-09".into(), Some(0), None, None),
                ("condominio|2026-09".into(), Some(50_000), Some(48_000), s("aguardando-boleto")),
                ("energia|2026-09".into(), Some(18_990), None, s("pago")),
                ("gas|2026-09".into(), Some(9_000), Some(9_000), None),
                ("internet|2026-09".into(), Some(-1_550), None, s("pago")),
            ],
            "1e-7 vira 0, ruído arredonda para o centavo, estorno fica negativo, status desconhecido entra como veio"
        );

        let avulsos: Vec<(String, i64, String, Option<String>)> =
            sqlx::query_as("SELECT id, valor_centavos, mes, descricao FROM lancamentos_avulsos ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            avulsos,
            vec![
                ("avulso-legado:a1".into(), 15_000, "JAN".into(), s("Feira do sábado")),
                ("avulso-legado:a3".into(), 9_000, "FEV".into(), None),
            ],
            "jan minúsculo aceito; id repetido no lote fica com o primeiro"
        );

        let metas: Vec<(String, i64)> =
            sqlx::query_as("SELECT categoria, valor_centavos FROM orcamento_metas ORDER BY categoria")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(metas, vec![("Lazer".into(), 30_050), ("Mercado".into(), 150_000), ("Transporte".into(), 30)]);
    }

    #[tokio::test]
    async fn reimportar_o_golden_nao_traz_override_nem_avulso_novo() {
        let pool = pool_migrado().await;
        let pasta = pasta_golden();
        migrar_json_legado(&pool, pasta.path()).await.unwrap();

        let r = migrar_json_legado(&pool, pasta.path()).await.unwrap();

        assert_eq!((r.overrides_migrados, r.avulsos_migrados), (0, 0));
        let avulsos: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM lancamentos_avulsos").fetch_one(&pool).await.unwrap();
        assert_eq!(avulsos, 2);
    }

    #[tokio::test]
    async fn json_com_bom_utf8_e_recusado_como_invalido() {
        let pool = pool_migrado().await;
        let pasta = pasta_golden();
        let com_bom = format!("\u{FEFF}{}", GOLDEN[0].1);
        fs::write(pasta.path().join("dados_financeiros.json"), com_bom).unwrap();

        let erro = migrar_json_legado(&pool, pasta.path()).await.unwrap_err();

        assert!(erro.starts_with("dados_financeiros.json inválido"), "{erro}");
        let metas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM orcamento_metas").fetch_one(&pool).await.unwrap();
        assert_eq!(metas, 0, "nada entra quando um arquivo é recusado");
    }

    #[tokio::test]
    async fn json_com_byte_invalido_vira_aviso_de_nao_encontrado() {
        let pool = pool_migrado().await;
        let pasta = pasta_golden();
        let mut bytes = GOLDEN[1].1.as_bytes().to_vec();
        bytes.extend_from_slice(&[0xFF, 0xFE]);
        fs::write(pasta.path().join("lancamentos-avulsos.json"), bytes).unwrap();

        let r = migrar_json_legado(&pool, pasta.path()).await.unwrap();

        assert_eq!(r.avulsos_migrados, 0);
        assert!(
            r.avisos.contains(&"lancamentos-avulsos.json não encontrado, pulado".to_string()),
            "caracterização (ver pendências): {:?}",
            r.avisos
        );
        assert_eq!(r.overrides_migrados, 5, "os outros arquivos seguem");
    }
}
