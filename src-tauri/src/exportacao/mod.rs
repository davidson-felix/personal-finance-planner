//! "Exportar dados (CSV)" em Configurações (pendência P3 dos planos
//!*.md`). Grava numa pasta escolhida pelo usuário um CSV
//! por view analítica (0009–0017), por log append-only e pelo histórico de
//! simulações das calculadoras, lidos todos na mesma transação — o conjunto
//! é uma foto só do banco, sem uma view de um instante e o log de outro.
//!
//! Formato igual ao de `relatorio_exportar_mes`: UTF-8 com BOM e `;` como
//! separador, que é o que o Excel brasileiro abre direto. Os números saem
//! crus (centavos, micro-unidades, pontos-base), como nas views: quem
//! converte para reais é o Pandas/Power BI, não o arquivo. `NULL` sai vazio.

use serde::Serialize;
use sqlx::sqlite::{SqliteArguments, SqliteRow};
use sqlx::{Row, Sqlite, SqlitePool, TypeInfo, ValueRef};
use std::fmt::Write as _;
use std::path::Path;
use tauri::{AppHandle, State};

use crate::caminhos::escolher_pasta;
use crate::db::Db;
use crate::relatorio::escapar_csv;

type Consulta = sqlx::query::Query<'static, Sqlite, SqliteArguments>;

/// Tabelas cujo CSV não é o `SELECT *` puro: cada uma ganha um braço com SQL literal (o guardião
/// de `sqlx::query` não aceita SQL montado em tempo de execução). Hoje só as vendas desfeitas.
fn consulta_filtrada(nome: &str) -> Option<Consulta> {
    match nome {
        "portfolio_vendas" => Some(sqlx::query(
            "SELECT * FROM portfolio_vendas v \
             WHERE NOT EXISTS (SELECT 1 FROM portfolio_vendas_desfeitas d WHERE d.venda_id = v.id)",
        )),
        _ => None,
    }
}

/// Declara a lista exportada e uma consulta literal por item. O nome da
/// view nunca é interpolado em SQL em tempo de execução: cada `SELECT` é
/// montado por `concat!` em compilação, como exige
/// `seguranca::guardioes::toda_query_sqlx_usa_sql_literal_com_bind`.
macro_rules! exportaveis {
    ($($nome:literal),* $(,)?) => {
        pub(crate) const EXPORTAVEIS: &[&str] = &[$($nome),*];

        fn consulta(nome: &str) -> Option<Consulta> {
            if let Some(filtrada) = consulta_filtrada(nome) {
                return Some(filtrada);
            }
            match nome {
                $($nome => Some(sqlx::query(concat!("SELECT * FROM ", $nome))),)*
                _ => None,
            }
        }
    };
}

exportaveis!(
    // Visão Geral (0009)
    "vw_contas_competencia",
    "vw_gastos_mensais",
    "vw_gastos_categoria_mensal",
    "vw_cotacoes_fechamento_mensal",
    // Extrato (0010)
    "vw_dim_mes",
    "vw_avulsos_competencia",
    "vw_avulsos_mensais",
    "vw_extrato_ajustes",
    "vw_extracao_arquivos",
    "vw_extracao_qualidade_mensal",
    "vw_status_pagamento_mensal",
    "conta_overrides_log",
    "lancamentos_avulsos_log",
    // Orçamentos (0011)
    "vw_orcamento_metas_versoes",
    "vw_orcamento_receita_versoes",
    "vw_orcamento_competencia",
    "vw_orcamento_mensal",
    "orcamento_metas_log",
    "orcamento_receita_log",
    // Carteira (0012, 0013)
    "vw_dim_tipo_ativo",
    "vw_carteira_meses",
    "vw_cambio_fechamento_mensal",
    "vw_carteira_posicao_atual",
    "vw_carteira_posicao_competencia",
    "vw_carteira_patrimonio_mensal",
    "vw_carteira_alocacao_mensal",
    "vw_carteira_ativos_versoes",
    "vw_carteira_metas_versoes",
    "vw_carteira_vendas",
    "portfolio_ativos_log",
    "portfolio_metas_log",
    "portfolio_vendas",
    // Carteira pela B3 (0026): decisões de vínculo entre o nome da B3 e o ativo.
    "portfolio_vinculos_log",
    // Caixa de entrada (0027): regras aprendidas e registro append-only dos movimentos.
    "caixa_regras",
    "caixa_movimentos",
    // Painel de Metas (0028): alvos, viagens, posições, cobertura e Focus.
    "vw_painel_alvos_versoes",
    "vw_painel_viagens",
    "vw_painel_posicoes_versoes",
    "vw_painel_saldo_por_destino",
    "painel_alvos_log",
    "painel_viagens_log",
    "painel_posicoes_log",
    "focus_ipca_12m",
    // Renda (0034, 0036): contracheques guardados e receitas extras; o desfeito sai com `desfeito_em`.
    "proventos_historico",
    "receitas_extras",
    // Calculadoras (0014)
    "vw_conversor_cotacao_diaria",
    "vw_conversor_fechamento_mensal",
    "vw_calculadora_premissas_mensal",
    "conversor_cotacoes",
    // Histórico de simulações das calculadoras (0015; fixadas ★ e colunas
    // `fixadas`/`recentes` na view desde a 0016): não é log append-only
    // (a retenção de 30 dias apaga), mas é dado do usuário e vai junto.
    "vw_calculadora_simulacoes",
    "calculadora_simulacoes",
    // Taxas de referência do Banco Central (0017): proveniência append-only
    // do CDI, da poupança e da Selic meta usados em Juros Compostos.
    "vw_taxas_referencia",
    "taxas_referencia",
    // Configurações (0018)
    "vw_config_atual",
    "vw_config_versoes",
    "vw_config_alteracoes_mensal",
    "vw_backups_mensal",
    "vw_seguranca_versoes",
    "vw_materializacoes",
    "app_config_log",
    "contas_historico_log",
    // Proteção dos dados (0030): estado e histórico só com códigos, sem caminho nem segredo.
    "vw_dim_protecao_camada",
    "vw_protecao_atual",
    "vw_protecao_camadas_versoes",
    "vw_protecao_eventos_mensal",
    "protecao_log",
);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportarDadosResultado {
    pub ok: bool,
    pub cancelado: bool,
    /// Pasta criada com os arquivos; `None` se o usuário cancelou.
    pub pasta: Option<String>,
    pub arquivos: usize,
}

fn escrever_celula(linha: &SqliteRow, indice: usize, saida: &mut String) -> Result<(), String> {
    let valor = linha.try_get_raw(indice).map_err(|e| e.to_string())?;
    if valor.is_null() {
        return Ok(());
    }
    // O tipo é o do valor gravado, não o declarado: coluna de view não tem tipo.
    match valor.type_info().name() {
        "INTEGER" => {
            let n = linha.try_get_unchecked::<i64, _>(indice).map_err(|e| e.to_string())?;
            let _ = write!(saida, "{n}");
        }
        "REAL" => {
            let n = linha.try_get_unchecked::<f64, _>(indice).map_err(|e| e.to_string())?;
            let _ = write!(saida, "{n}");
        }
        "BLOB" => return Err(format!("coluna {indice} é binária e não cabe em CSV")),
        _ => {
            let texto = linha.try_get_unchecked::<String, _>(indice).map_err(|e| e.to_string())?;
            saida.push_str(&escapar_csv(&texto));
        }
    }
    Ok(())
}

fn montar_csv(colunas: &[String], linhas: &[SqliteRow]) -> Result<String, String> {
    let mut csv = colunas.iter().map(|c| escapar_csv(c)).collect::<Vec<_>>().join(";");
    csv.push('\n');
    for linha in linhas {
        for i in 0..linha.columns().len() {
            if i > 0 {
                csv.push(';');
            }
            escrever_celula(linha, i, &mut csv)?;
        }
        csv.push('\n');
    }
    Ok(csv)
}

/// O que a transação devolve para cada view/tabela: nome do arquivo, colunas e linhas.
struct Lido {
    arquivo: String,
    colunas: Vec<String>,
    linhas: Vec<SqliteRow>,
}

/// Lê tudo numa transação (uma foto só do banco) e a encerra ANTES de montar qualquer CSV:
/// a conexão do pool volta para o resto do app enquanto a CPU trabalha.
async fn ler_tudo(pool: &SqlitePool) -> Result<Vec<Lido>, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let mut lidos = Vec::with_capacity(EXPORTAVEIS.len());
    for nome in EXPORTAVEIS {
        let colunas: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
            .bind(nome)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| format!("{nome}: {e}"))?;
        let consulta = consulta(nome).ok_or_else(|| format!("{nome}: sem consulta declarada"))?;
        let linhas = consulta.fetch_all(&mut *tx).await.map_err(|e| format!("{nome}: {e}"))?;
        lidos.push(Lido { arquivo: format!("{nome}.csv"), colunas, linhas });
    }
    tx.rollback().await.map_err(|e| e.to_string())?;
    Ok(lidos)
}

/// CPU (montar o CSV) e disco (pasta do usuário, às vezes no OneDrive): só dentro da vaga.
fn gravar_tudo(pasta: &Path, lidos: Vec<Lido>) -> Result<Vec<String>, String> {
    use std::io::Write as _;
    std::fs::create_dir_all(pasta).map_err(|e| format!("não foi possível criar a pasta de exportação: {e}"))?;
    let mut arquivos = Vec::with_capacity(lidos.len());
    for Lido { arquivo, colunas, linhas } in lidos {
        let csv = montar_csv(&colunas, &linhas).map_err(|e| format!("{arquivo}: {e}"))?;
        let mut destino = std::fs::File::create(pasta.join(&arquivo)).map_err(|e| format!("{arquivo}: {e}"))?;
        destino
            .write_all("\u{FEFF}".as_bytes())
            .and_then(|()| destino.write_all(csv.as_bytes()))
            .map_err(|e| format!("{arquivo}: {e}"))?;
        arquivos.push(arquivo);
    }
    Ok(arquivos)
}

pub(crate) async fn exportar_logic(pool: &SqlitePool, pasta: &Path) -> Result<Vec<String>, String> {
    let lidos = ler_tudo(pool).await?;
    let pasta = pasta.to_path_buf();
    crate::concorrencia::bloqueante_com_vaga(move || gravar_tudo(&pasta, lidos)).await?
}

/// `planejador-dados-AAAA-MM-DD-HHMMSS`: resolução de segundo, para uma exportação nunca cair na pasta da anterior.
fn nome_pasta_exportacao(agora: chrono::DateTime<chrono::Local>) -> String {
    format!("planejador-dados-{}", agora.format("%Y-%m-%d-%H%M%S"))
}

/// Pede a pasta de destino e cria nela `planejador-dados-<data-hora>`, para
/// uma exportação nunca sobrescrever a anterior. Nunca grava em `raizDados`.
#[tauri::command]
pub async fn dados_exportar_csv(
    app: AppHandle,
    db: State<'_, Db>,
    pin: Option<crate::seguranca::Senha>,
) -> Result<ExportarDadosResultado, String> {
    crate::seguranca::exigir_para_exportar(&db.0, pin).await.map_err(|falha| falha.mensagem())?;
    let Some(destino) = escolher_pasta(&app, "Escolher pasta para exportar os dados", None).await? else {
        return Ok(ExportarDadosResultado { ok: false, cancelado: true, pasta: None, arquivos: 0 });
    };
    let pasta = destino.join(nome_pasta_exportacao(chrono::Local::now()));

    let arquivos = exportar_logic(&db.0, &pasta).await?;
    Ok(ExportarDadosResultado {
        ok: true,
        cancelado: false,
        pasta: Some(pasta.display().to_string()),
        arquivos: arquivos.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;
    use crate::portfolio::ativos::{criar_logic, NovoPortfolioAtivo};
    use crate::portfolio::teste::pool_migrado;

    #[tokio::test]
    async fn montar_csv_trava_o_formato_de_cada_tipo_de_celula() {
        let pool = pool_migrado().await;
        let linhas = sqlx::query("SELECT 1 AS a, NULL AS b, 'x;y' AS c, 2.5 AS d, 'l1' || char(10) || 'l2' AS e")
            .fetch_all(&pool)
            .await
            .unwrap();
        let colunas: Vec<String> = ["a", "b", "c", "d", "e"].map(String::from).to_vec();

        let csv = montar_csv(&colunas, &linhas).unwrap();

        let esperado = format!("a;b;c;d;e\n1;;{};2.5;{}\n", escapar_csv("x;y"), escapar_csv("l1\nl2"));
        assert_eq!(csv, esperado);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn exportar_grava_os_arquivos_passando_pela_vaga_e_cria_a_pasta() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("ainda").join("nao").join("existe");

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let arquivos = exportar_logic(&pool, &pasta).await.unwrap();
        assert!(std::time::Instant::now() >= presas.liberam_em, "o disco só podia ser gravado com uma vaga em mãos");
        presas.devolver().await;

        assert_eq!(arquivos.len(), EXPORTAVEIS.len());
        assert!(pasta.join("vw_gastos_mensais.csv").exists());
    }

    #[tokio::test]
    async fn exporta_toda_view_analitica_e_todo_log_do_banco() {
        let pool = pool_migrado().await;
        let esperados: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE (type = 'view' AND name LIKE 'vw\\_%' ESCAPE '\\') \
             OR (type = 'table' AND (name LIKE '%\\_log' ESCAPE '\\' AND name <> 'seguranca_log' \
             OR name IN ('portfolio_vendas', 'conversor_cotacoes', 'calculadora_simulacoes', 'taxas_referencia', \
             'caixa_regras', 'caixa_movimentos', 'focus_ipca_12m', 'proventos_historico', 'receitas_extras'))) \
             ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let mut declarados: Vec<String> = EXPORTAVEIS.iter().map(|n| n.to_string()).collect();
        declarados.sort();
        assert_eq!(declarados, esperados, "view ou log novo precisa entrar em EXPORTAVEIS");
    }

    #[tokio::test]
    async fn grava_um_csv_com_bom_e_cabecalho_por_objeto_mesmo_vazio() {
        let pool = pool_migrado().await;
        let pasta = tempfile::tempdir().unwrap();

        let arquivos = exportar_logic(&pool, pasta.path()).await.unwrap();

        assert_eq!(arquivos.len(), EXPORTAVEIS.len());
        let vendas = std::fs::read_to_string(pasta.path().join("vw_carteira_vendas.csv")).unwrap();
        assert!(vendas.starts_with("\u{FEFF}venda_id;competencia;ano;mes;"), "{vendas}");
        assert_eq!(vendas.lines().count(), 1, "view vazia sai só com o cabeçalho");
    }

    #[tokio::test]
    async fn valores_saem_crus_com_nulo_vazio_e_texto_escapado() {
        let pool = pool_migrado().await;
        let novo = NovoPortfolioAtivo {
            tipo: "tesouro_direto".into(),
            ticker: "Tesouro \"IPCA+\" 2035-05-15".into(),
            ticker_global: None,
            quantidade_micros: 1_500_000,
            preco_medio_centavos: 312_345,
            moeda: "BRL".into(),
        };
        criar_logic(&pool, novo).await.unwrap();
        let pasta = tempfile::tempdir().unwrap();

        exportar_logic(&pool, pasta.path()).await.unwrap();

        let posicoes = std::fs::read_to_string(pasta.path().join("vw_carteira_posicao_atual.csv")).unwrap();
        let mut linhas = posicoes.trim_start_matches('\u{FEFF}').lines();
        let cabecalho: Vec<&str> = linhas.next().unwrap().split(';').collect();
        let campos: Vec<&str> = linhas.next().unwrap().split(';').collect();
        let coluna = |nome: &str| campos[cabecalho.iter().position(|c| *c == nome).unwrap()];
        assert_eq!(coluna("ticker"), "\"Tesouro \"\"IPCA+\"\" 2035-05-15\"", "aspas duplicadas, campo entre aspas");
        assert_eq!(coluna("quantidade_micros"), "1500000");
        assert_eq!(coluna("custo_centavos"), "468517", "312345 × 1,5 truncado, em inteiro");
        assert_eq!(coluna("preco_atual_centavos"), "", "sem cotação: vazio, nunca 0");
    }

    #[test]
    fn contrato_json_do_resultado() {
        let resultado = ExportarDadosResultado { ok: true, cancelado: false, pasta: Some("C:/x".into()), arquivos: 32 };
        assert_contrato(&resultado, &["arquivos", "cancelado", "ok", "pasta"]);
    }

    #[tokio::test]
    async fn exportacao_csv_inclui_as_views_de_configuracoes_e_nao_inclui_seguranca() {
        let pool = pool_migrado().await;
        let pasta = tempfile::tempdir().unwrap();

        let arquivos = exportar_logic(&pool, pasta.path()).await.unwrap();

        assert!(arquivos.contains(&"vw_config_atual.csv".to_string()));
        assert!(arquivos.contains(&"vw_config_versoes.csv".to_string()));
        assert!(arquivos.contains(&"vw_config_alteracoes_mensal.csv".to_string()));
        assert!(arquivos.contains(&"vw_backups_mensal.csv".to_string()));
        assert!(arquivos.contains(&"vw_seguranca_versoes.csv".to_string()));
        assert!(arquivos.contains(&"vw_materializacoes.csv".to_string()));
        assert!(arquivos.contains(&"app_config_log.csv".to_string()));
        assert!(arquivos.contains(&"contas_historico_log.csv".to_string()));

        assert!(!arquivos.contains(&"seguranca.csv".to_string()));
        assert!(!arquivos.contains(&"seguranca_log.csv".to_string()));
    }

    #[tokio::test]
    async fn protecao_exportada_sem_caminho_nem_segredo() {
        let pool = pool_migrado().await;
        let pasta = tempfile::tempdir().unwrap();

        exportar_logic(&pool, pasta.path()).await.unwrap();

        let nomes = [
            "vw_dim_protecao_camada",
            "vw_protecao_atual",
            "vw_protecao_camadas_versoes",
            "vw_protecao_eventos_mensal",
            "protecao_log",
        ];
        for nome in nomes {
            let texto = std::fs::read_to_string(pasta.path().join(format!("{nome}.csv"))).unwrap();
            assert!(texto.starts_with('\u{FEFF}'), "{nome}: o CSV começa com BOM");
            let linhas = ler_csv(&texto);
            let cabecalho = &linhas[0];
            assert!(cabecalho.len() > 1, "{nome}: o cabeçalho usa `;`");
            for proibida in ["caminho", "pin", "frase", "senha", "hash"] {
                assert!(
                    !cabecalho.iter().any(|coluna| coluna.contains(proibida)),
                    "{nome}: coluna com `{proibida}` vazaria segredo ou caminho"
                );
            }
        }

        let log = ler_csv(&std::fs::read_to_string(pasta.path().join("protecao_log.csv")).unwrap());
        let coluna = |nome: &str| log[0].iter().position(|c| c == nome).unwrap();
        let (acao, detalhes) = (coluna("acao"), coluna("detalhes"));
        let dados = &log[1..];
        assert!(dados.iter().any(|l| l[acao] == "estado_inicial"), "o log sai com as linhas estado_inicial");
        for linha in dados {
            let d = &linha[detalhes];
            assert!(d.chars().all(|c| c.is_ascii_lowercase() || c == '_'), "detalhes só tem código: `{d}`");
        }
    }

    // P12 parte 2, item 8 — o CSV exportado lido de volta ─────────────────────

    /// Leitor de CSV só de teste: `;`, aspas duplas com `""`, quebra de linha dentro do campo e BOM.
    fn ler_csv(texto: &str) -> Vec<Vec<String>> {
        let mut linhas = Vec::new();
        let (mut linha, mut campo) = (Vec::new(), String::new());
        let (mut entre_aspas, mut chars) = (false, texto.trim_start_matches('\u{FEFF}').chars().peekable());
        while let Some(c) = chars.next() {
            match (entre_aspas, c) {
                (true, '"') if chars.peek() == Some(&'"') => {
                    chars.next();
                    campo.push('"');
                }
                (true, '"') => entre_aspas = false,
                (true, _) => campo.push(c),
                (false, '"') => entre_aspas = true,
                (false, ';') => linha.push(std::mem::take(&mut campo)),
                (false, '\n') => {
                    linha.push(std::mem::take(&mut campo));
                    linhas.push(std::mem::take(&mut linha));
                }
                (false, _) => campo.push(c),
            }
        }
        assert!(!entre_aspas && campo.is_empty() && linha.is_empty(), "CSV terminou no meio de uma linha");
        linhas
    }

    /// O que volta do CSV: o texto original, com `'` na frente quando ele começa por `=`, `+`, `-` ou `@`.
    fn esperado_de_volta(original: &str) -> String {
        if original.starts_with(['=', '+', '-', '@']) {
            format!("'{original}")
        } else {
            original.to_string()
        }
    }

    #[tokio::test]
    async fn csv_exportado_lido_de_volta_devolve_o_texto_original() {
        let pool = pool_migrado().await;
        let longa = "ç".repeat(200);
        let descricoes =
            ["a;b", "\"citado\"", "linha1\nlinha2", "😀", longa.as_str(), "- Aluguel", "=SOMA(A1)", "Mercado"];
        for (i, descricao) in descricoes.iter().enumerate() {
            sqlx::query(
                "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
                 VALUES (?, 'Outros', 1000, '2026', 'OUT', ?, '2026-10-09T10:00:00Z')",
            )
            .bind(format!("avulso:{i}"))
            .bind(descricao)
            .execute(&pool)
            .await
            .unwrap();
        }
        sqlx::query("INSERT INTO conta_overrides (id, valor_centavos) VALUES ('avulso:7', -2550)")
            .execute(&pool)
            .await
            .unwrap();
        let pasta = tempfile::tempdir().unwrap();

        exportar_logic(&pool, pasta.path()).await.unwrap();

        let bruto = std::fs::read_to_string(pasta.path().join("vw_avulsos_competencia.csv")).unwrap();
        let tabela = ler_csv(&bruto);
        let coluna = |nome: &str| tabela[0].iter().position(|c| c == nome).unwrap();
        let (id, descricao, ajustado) = (coluna("id"), coluna("descricao"), coluna("valor_ajustado_centavos"));
        assert_eq!(tabela.len(), 1 + descricoes.len());
        for linha in &tabela[1..] {
            let i: usize = linha[id].trim_start_matches("avulso:").parse().unwrap();
            assert_eq!(linha[descricao], esperado_de_volta(descricoes[i]), "avulso:{i}");
        }
        let estorno = tabela[1..].iter().find(|l| l[id] == "avulso:7").unwrap();
        assert_eq!(estorno[ajustado], "-2550");
        assert!(bruto.contains(";-2550;"), "número negativo sai cru, sem aspas e sem prefixo");
    }

    #[test]
    fn propriedade_escapar_csv_e_ler_de_volta_devolve_o_original() {
        let alfabeto = [";", "\"", "\n", "\r", "=", "+", "-", "@", "ç", "😀", "a", " "];
        let mut estado: u64 = 42;
        let mut proximo = move || {
            estado ^= estado << 13;
            estado ^= estado >> 7;
            estado ^= estado << 17;
            estado
        };
        for rodada in 0..300 {
            let tamanho = (proximo() % 81) as usize;
            let original: String =
                (0..tamanho).map(|_| alfabeto[(proximo() % alfabeto.len() as u64) as usize]).collect();
            let csv = format!("{};fim\n", escapar_csv(&original));

            let lido = ler_csv(&csv);

            assert_eq!(
                lido,
                vec![vec![esperado_de_volta(&original), "fim".to_string()]],
                "rodada {rodada}: {original:?}"
            );
        }
    }

    // P12 parte 2, item 9 — bordas da exportação ──────────────────────────────
    async fn inserir_avulso(pool: &SqlitePool, id: &str, descricao: &str) {
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, 'Outros', 1000, '2026', 'OUT', ?, '2026-10-09T10:00:00Z')",
        )
        .bind(id)
        .bind(descricao)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn exportar_de_novo_na_mesma_pasta_sobrescreve_sem_misturar_linhas() {
        let pool = pool_migrado().await;
        let pasta = tempfile::tempdir().unwrap();
        inserir_avulso(&pool, "avulso:velho", "Velho").await;
        exportar_logic(&pool, pasta.path()).await.unwrap();

        sqlx::query("DELETE FROM lancamentos_avulsos").execute(&pool).await.unwrap();
        inserir_avulso(&pool, "avulso:novo", "Novo").await;
        exportar_logic(&pool, pasta.path()).await.unwrap();

        let tabela = ler_csv(&std::fs::read_to_string(pasta.path().join("vw_avulsos_competencia.csv")).unwrap());
        assert_eq!(tabela.len(), 2, "cabeçalho + a linha de agora: {tabela:?}");
        assert_eq!(tabela[1][0], "avulso:novo");
    }

    #[tokio::test]
    async fn destino_que_e_um_arquivo_devolve_erro_em_portugues() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        let arquivo = tmp.path().join("dados.csv");
        std::fs::write(&arquivo, b"x").unwrap();

        let erro = exportar_logic(&pool, &arquivo).await.unwrap_err();

        assert!(erro.contains("não foi possível criar a pasta de exportação"), "{erro}");
    }

    #[tokio::test]
    async fn coluna_binaria_para_no_arquivo_dela_e_deixa_os_anteriores_gravados() {
        let pool = pool_migrado().await;
        let pasta = tempfile::tempdir().unwrap();
        let lido =
            |arquivo: &str, linhas: Vec<SqliteRow>| Lido { arquivo: arquivo.into(), colunas: vec!["c".into()], linhas };
        let lidos = vec![
            lido("a.csv", sqlx::query("SELECT 'ok' AS c").fetch_all(&pool).await.unwrap()),
            lido("b.csv", sqlx::query("SELECT X'00FF' AS c").fetch_all(&pool).await.unwrap()),
            lido("c.csv", sqlx::query("SELECT 'ok' AS c").fetch_all(&pool).await.unwrap()),
        ];

        let erro = gravar_tudo(pasta.path(), lidos).unwrap_err();

        assert!(erro.starts_with("b.csv:") && erro.contains("binária"), "{erro}");
        assert!(pasta.path().join("a.csv").exists(), "o anterior fica gravado (ver pendências)");
        assert!(!pasta.path().join("b.csv").exists());
        assert!(!pasta.path().join("c.csv").exists(), "o resto não é gravado");
    }

    #[test]
    fn nome_da_pasta_vira_o_dia_e_o_ano_pelo_relogio_local() {
        use chrono::TimeZone;
        let quando = |a, m, d, h, mi, s| chrono::Local.with_ymd_and_hms(a, m, d, h, mi, s).unwrap();
        assert_eq!(nome_pasta_exportacao(quando(2026, 10, 9, 23, 59, 59)), "planejador-dados-2026-10-09-235959");
        assert_eq!(nome_pasta_exportacao(quando(2026, 10, 10, 0, 0, 0)), "planejador-dados-2026-10-10-000000");
        assert_eq!(nome_pasta_exportacao(quando(2026, 12, 31, 23, 59, 59)), "planejador-dados-2026-12-31-235959");
        assert_eq!(nome_pasta_exportacao(quando(2027, 1, 1, 0, 0, 0)), "planejador-dados-2027-01-01-000000");
    }

    // Painel de Metas (0028) — P7 item 4: exportação CSV das views e logs ───────
    #[tokio::test]
    async fn csv_do_painel_de_metas_abre_certo_no_excel() {
        let pool = pool_migrado().await;
        let arquivos_metas = [
            "vw_painel_alvos_versoes.csv",
            "vw_painel_viagens.csv",
            "vw_painel_posicoes_versoes.csv",
            "vw_painel_saldo_por_destino.csv",
            "painel_alvos_log.csv",
            "painel_viagens_log.csv",
            "painel_posicoes_log.csv",
            "focus_ipca_12m.csv",
        ];

        // 1. Exportação com tabelas vazias/iniciais: todos os 8 arquivos são criados,
        // começam com BOM EF BB BF, usam ';' como separador e têm cabeçalho válido.
        let pasta_vazia = tempfile::tempdir().unwrap();
        let arquivos_gerados = exportar_logic(&pool, pasta_vazia.path()).await.unwrap();

        for nome in &arquivos_metas {
            assert!(arquivos_gerados.contains(&nome.to_string()), "{nome} deve estar na lista de arquivos exportados");
            let caminho = pasta_vazia.path().join(nome);
            assert!(caminho.exists(), "{nome} deve existir no disco");

            // BOM EF BB BF em bytes e \u{FEFF} em texto
            let bytes = std::fs::read(&caminho).unwrap();
            assert!(bytes.starts_with(&[0xEF, 0xBB, 0xBF]), "{nome} deve começar com os bytes do BOM EF BB BF");
            let texto = std::fs::read_to_string(&caminho).unwrap();
            assert!(texto.starts_with('\u{FEFF}'), "{nome} deve começar com BOM UTF-8");

            let primeira_linha = texto.trim_start_matches('\u{FEFF}').lines().next().unwrap();
            assert!(primeira_linha.contains(';'), "{nome} deve usar ';' como separador de colunas");
        }

        // Conferência dos cabeçalhos específicos quando a tabela está vazia
        // focus_ipca_12m (vazia no início)
        let focus_inicial = std::fs::read_to_string(pasta_vazia.path().join("focus_ipca_12m.csv")).unwrap();
        let linhas_focus_ini: Vec<&str> = focus_inicial.trim_start_matches('\u{FEFF}').lines().collect();
        assert_eq!(linhas_focus_ini.len(), 1, "focus_ipca_12m vazio deve conter apenas o cabeçalho");
        assert_eq!(
            linhas_focus_ini[0],
            "id;data_referencia;suavizada;base_calculo;mediana_micro_pct;media_micro_pct;respondentes;fonte_url;obtido_em"
        );

        // painel_posicoes_log (vazio no início)
        let posicoes_log_inicial = std::fs::read_to_string(pasta_vazia.path().join("painel_posicoes_log.csv")).unwrap();
        let linhas_pos_ini: Vec<&str> = posicoes_log_inicial.trim_start_matches('\u{FEFF}').lines().collect();
        assert_eq!(linhas_pos_ini.len(), 1, "painel_posicoes_log vazio deve conter apenas o cabeçalho");
        assert_eq!(linhas_pos_ini[0], "id;origem;chave;operacao;destino;percentual_cdi_bp;registrado_em");

        // 2. Preenchimento com dados anonimizados, chave adversarial e Focus
        // CDB anonimizado com valores redondos
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES ('2026-10-01', 'credito', 'compra', 'CDB BANCO TESTE', 'CDB:TESTE0001', 'renda_fixa', \
             1000000, 100000, 'manual', 'hash_cdb_teste0001')",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', 'CDB:TESTE0001', 'reserva', 10000)",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Chave adversarial com ';', aspas duplas, quebra de linha e mais texto
        let chave_adversarial = "CDB:A;\"B\nC";
        sqlx::query(
            "INSERT INTO portfolio_movimentacoes (data, sentido, evento, produto_b3, ativo_chave, classe_b3, \
             quantidade_micros, valor_centavos, origem, hash_linha) \
             VALUES ('2026-10-01', 'credito', 'compra', 'CDB ADVERSARIAL', ?, 'renda_fixa', \
             1000000, 100000, 'manual', 'hash_cdb_adversarial')",
        )
        .bind(chave_adversarial)
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO painel_posicoes (origem, chave, destino, percentual_cdi_bp) \
             VALUES ('livro', ?, 'reserva', 8500)",
        )
        .bind(chave_adversarial)
        .execute(&pool)
        .await
        .unwrap();

        // Linha em focus_ipca_12m com mediana_micro_pct = 4925500
        sqlx::query(
            "INSERT INTO focus_ipca_12m (data_referencia, suavizada, base_calculo, mediana_micro_pct, media_micro_pct, respondentes, fonte_url, obtido_em) \
             VALUES ('2026-10-02', 1, 0, 4925500, NULL, NULL, 'https://olinda.bcb.gov.br/olinda/servico/Expectativas', '2026-10-12T12:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        // 3. Exportação com os dados preenchidos
        let pasta_dados = tempfile::tempdir().unwrap();
        exportar_logic(&pool, pasta_dados.path()).await.unwrap();

        // 4. Conferência dos 8 arquivos gerados com dados:
        // Todo arquivo deve ter BOM e todas as linhas devem ter exatamente o número de colunas do cabeçalho
        for nome in &arquivos_metas {
            let bruto = std::fs::read_to_string(pasta_dados.path().join(nome)).unwrap();
            assert!(bruto.starts_with('\u{FEFF}'), "{nome} com dados deve ter BOM UTF-8");
            let tabela = ler_csv(&bruto);
            assert!(!tabela.is_empty(), "{nome} deve ter cabeçalho");
            let colunas_total = tabela[0].len();
            for (idx, linha) in tabela.iter().enumerate() {
                assert_eq!(
                    linha.len(),
                    colunas_total,
                    "{nome} linha {idx} deve ter {colunas_total} colunas, sem ';' ou quebra solta"
                );
            }
        }

        // Conferência da chave adversarial em painel_posicoes_log.csv
        let bruto_posicoes_log = std::fs::read_to_string(pasta_dados.path().join("painel_posicoes_log.csv")).unwrap();
        let tabela_pos_log = ler_csv(&bruto_posicoes_log);
        let col_chave_log = tabela_pos_log[0].iter().position(|c| c == "chave").expect("coluna chave");
        let col_dest_log = tabela_pos_log[0].iter().position(|c| c == "destino").expect("coluna destino");
        let col_cdi_log =
            tabela_pos_log[0].iter().position(|c| c == "percentual_cdi_bp").expect("coluna percentual_cdi_bp");

        let linha_adv_log = tabela_pos_log[1..]
            .iter()
            .find(|l| l[col_chave_log] == esperado_de_volta(chave_adversarial))
            .expect("chave adversarial em painel_posicoes_log");
        assert_eq!(linha_adv_log[col_chave_log], chave_adversarial);
        assert_eq!(linha_adv_log[col_dest_log], "reserva");
        assert_eq!(linha_adv_log[col_cdi_log], "8500");

        // CDB regular em painel_posicoes_log
        let linha_cdb_log = tabela_pos_log[1..]
            .iter()
            .find(|l| l[col_chave_log] == "CDB:TESTE0001")
            .expect("CDB:TESTE0001 em painel_posicoes_log");
        assert_eq!(linha_cdb_log[col_dest_log], "reserva");
        assert_eq!(linha_cdb_log[col_cdi_log], "10000");

        // Conferência da chave adversarial em vw_painel_posicoes_versoes.csv
        let bruto_versoes = std::fs::read_to_string(pasta_dados.path().join("vw_painel_posicoes_versoes.csv")).unwrap();
        let tabela_versoes = ler_csv(&bruto_versoes);
        let col_chave_ver = tabela_versoes[0].iter().position(|c| c == "chave").expect("coluna chave");
        let col_dest_ver = tabela_versoes[0].iter().position(|c| c == "destino").expect("coluna destino");
        let col_cdi_ver =
            tabela_versoes[0].iter().position(|c| c == "percentual_cdi_bp").expect("coluna percentual_cdi_bp");

        let linha_adv_ver = tabela_versoes[1..]
            .iter()
            .find(|l| l[col_chave_ver] == esperado_de_volta(chave_adversarial))
            .expect("chave adversarial em vw_painel_posicoes_versoes");
        assert_eq!(linha_adv_ver[col_chave_ver], chave_adversarial);
        assert_eq!(linha_adv_ver[col_dest_ver], "reserva");
        assert_eq!(linha_adv_ver[col_cdi_ver], "8500");

        // Conferência de focus_ipca_12m.csv: valor sai cru sem ponto nem vírgula decimal
        let bruto_focus = std::fs::read_to_string(pasta_dados.path().join("focus_ipca_12m.csv")).unwrap();
        let tabela_focus = ler_csv(&bruto_focus);
        assert_eq!(tabela_focus.len(), 2, "focus_ipca_12m deve ter cabeçalho e 1 linha");
        let col_data = tabela_focus[0].iter().position(|c| c == "data_referencia").expect("coluna data_referencia");
        let col_suav = tabela_focus[0].iter().position(|c| c == "suavizada").expect("coluna suavizada");
        let col_base = tabela_focus[0].iter().position(|c| c == "base_calculo").expect("coluna base_calculo");
        let col_mediana =
            tabela_focus[0].iter().position(|c| c == "mediana_micro_pct").expect("coluna mediana_micro_pct");
        let col_fonte = tabela_focus[0].iter().position(|c| c == "fonte_url").expect("coluna fonte_url");
        let col_obtido = tabela_focus[0].iter().position(|c| c == "obtido_em").expect("coluna obtido_em");

        let linha_focus = &tabela_focus[1];
        assert_eq!(linha_focus[col_data], "2026-10-02");
        assert_eq!(linha_focus[col_suav], "1");
        assert_eq!(linha_focus[col_base], "0");
        assert_eq!(linha_focus[col_mediana], "4925500", "valor sai cru, sem ponto nem vírgula decimal");
        assert!(linha_focus[col_fonte].starts_with("https://olinda.bcb.gov.br/"));
        assert_eq!(linha_focus[col_obtido], "2026-10-12T12:00:00.000Z");

        // Conferência textual do CSV bruto: valor cru sem formatação decimal
        assert!(
            bruto_focus.contains(";4925500;"),
            "CSV bruto deve conter ';4925500;' sem ponto nem vírgula decimal: {bruto_focus}"
        );
        assert!(
            !bruto_focus.contains("4.9255") && !bruto_focus.contains("4,9255"),
            "focus_ipca_12m não pode conter valor formatado com ponto ou vírgula decimal"
        );
    }

    // Renda (0034, 0036): o desfeito sai junto, com `desfeito_em` preenchido, como nos logs.
    #[tokio::test]
    async fn renda_sai_na_exportacao_com_as_linhas_desfeitas() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem, desfeito_em) \
             VALUES ('2026', '03', 123400, 'manual', '2026-04-01T10:00:00.000Z'), ('2026', '03', 123500, 'manual', NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO receitas_extras (data_recebimento, valor_centavos, descricao, tipo, desfeito_em) \
             VALUES ('2026-03-10', 5000, 'Venda; \"usada\"', 'venda', NULL), \
             ('2026-03-11', 7000, 'Freela', 'freelance', '2026-03-12T09:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let pasta = tempfile::tempdir().unwrap();

        exportar_logic(&pool, pasta.path()).await.unwrap();

        let proventos = ler_csv(&std::fs::read_to_string(pasta.path().join("proventos_historico.csv")).unwrap());
        let coluna = |nome: &str| proventos[0].iter().position(|c| c == nome).unwrap();
        let (valor, desfeito) = (coluna("valor_liquido_centavos"), coluna("desfeito_em"));
        assert_eq!(proventos.len(), 3, "cabeçalho + as duas linhas: {proventos:?}");
        assert_eq!(proventos[1][valor], "123400", "valor cru em centavos");
        assert_eq!(proventos[1][desfeito], "2026-04-01T10:00:00.000Z");
        assert_eq!(proventos[2][desfeito], "", "linha ativa: desfeito_em vazio");

        let bruto = std::fs::read_to_string(pasta.path().join("receitas_extras.csv")).unwrap();
        assert!(bruto.starts_with('\u{FEFF}'), "receitas_extras.csv começa com BOM");
        let extras = ler_csv(&bruto);
        let coluna = |nome: &str| extras[0].iter().position(|c| c == nome).unwrap();
        let (descricao, desfeito) = (coluna("descricao"), coluna("desfeito_em"));
        assert_eq!(extras.len(), 3, "cabeçalho + as duas linhas: {extras:?}");
        assert_eq!(extras[1][descricao], "Venda; \"usada\"");
        assert_eq!(extras[2][desfeito], "2026-03-12T09:00:00.000Z");
    }

    #[tokio::test]
    async fn venda_desfeita_some_da_exportacao() {
        let pool = pool_migrado().await;
        let id = criar_logic(
            &pool,
            NovoPortfolioAtivo {
                tipo: "acao".into(),
                ticker: "PETR4".into(),
                ticker_global: None,
                quantidade_micros: 10 * 1_000_000,
                preco_medio_centavos: 3000,
                moeda: "BRL".into(),
            },
        )
        .await
        .unwrap()
        .posicoes[0]
            .id
            .clone();

        let r = crate::portfolio::vendas::vender_logic(
            &pool,
            &id,
            crate::portfolio::vendas::VendaAtivo {
                quantidade_micros: 4 * 1_000_000,
                preco_venda_centavos: 3500,
                vendido_em: None,
            },
        )
        .await
        .unwrap();
        assert!(r.ok);

        let venda_id: i64 =
            sqlx::query_scalar("SELECT id FROM portfolio_vendas LIMIT 1").fetch_one(&pool).await.unwrap();

        sqlx::query("INSERT INTO portfolio_vendas_desfeitas (venda_id) VALUES (?)")
            .bind(venda_id)
            .execute(&pool)
            .await
            .unwrap();

        let pasta = tempfile::tempdir().unwrap();
        exportar_logic(&pool, pasta.path()).await.unwrap();

        let vendas_vw = std::fs::read_to_string(pasta.path().join("vw_carteira_vendas.csv")).unwrap();
        assert_eq!(vendas_vw.lines().count(), 1, "vw_carteira_vendas.csv deve conter apenas o cabeçalho");

        let vendas_tab = std::fs::read_to_string(pasta.path().join("portfolio_vendas.csv")).unwrap();
        assert_eq!(vendas_tab.lines().count(), 1, "portfolio_vendas.csv deve conter apenas o cabeçalho");
    }
}
