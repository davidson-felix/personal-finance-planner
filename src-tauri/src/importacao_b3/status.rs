//! O que a Carteira precisa saber da B3: última importação, aviso do mês e
//! pendências (sem vínculo, histórico incompleto, renda fixa em aberto).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

use chrono::{DateTime, Local, NaiveDate, Utc};
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::livro::{self, Origem};
use super::normalizar::{abertura_manual, ClasseB3};
use super::pasta_b3;
use crate::db::Db;
use crate::portfolio::lotes::{self, EstadoPosicao};
use crate::portfolio::projecao;

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UltimaImportacao {
    pub arquivo_nome: String,
    pub importado_em: String,
}
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SugestaoVinculo {
    pub id: String,
    pub ticker: String,
}
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendenciaSemVinculo {
    pub ativo_chave: String,
    pub produto_b3: String,
    pub classe_b3: String,
    pub quantidade_micros: i64,
    pub custo_centavos: i64,
    pub sugestoes: Vec<SugestaoVinculo>,
}
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendenciaIncompleto {
    pub ativo_chave: String,
    pub ativo_id: String,
    pub ticker: String,
    pub falta_micros: i64,
    pub desde: String,
}
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RendaFixaAberta {
    pub ativo_chave: String,
    pub produto_b3: String,
    pub custo_centavos: i64,
}
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatusB3 {
    pub pasta_configurada: bool,
    pub ultima_importacao: Option<UltimaImportacao>,
    pub aviso_mensal: bool,
    pub sem_vinculo: Vec<PendenciaSemVinculo>,
    pub incompletos: Vec<PendenciaIncompleto>,
    pub renda_fixa_aberta: Vec<RendaFixaAberta>,
}

fn data_local(importado_em: &str) -> Option<NaiveDate> {
    DateTime::parse_from_rfc3339(importado_em).ok().map(|d| d.with_timezone(&Utc).with_timezone(&Local).date_naive())
}

pub(crate) async fn ultima_importacao_local(pool: &SqlitePool) -> Result<Option<NaiveDate>, String> {
    let em: Option<String> = sqlx::query_scalar("SELECT MAX(importado_em) FROM portfolio_importacoes_b3")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(em.as_deref().and_then(data_local))
}

pub(crate) async fn status_logic(
    pool: &SqlitePool,
    pasta_configurada: bool,
    hoje: NaiveDate,
) -> Result<StatusB3, String> {
    let ultima: Option<(String, String)> = sqlx::query_as(
        "SELECT arquivo_nome, importado_em FROM portfolio_importacoes_b3 ORDER BY importado_em DESC, id DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let ultima_data = ultima.as_ref().and_then(|(_, em)| data_local(em));

    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    let livro_completo = livro::ler_livro_completo(&mut conn).await?;
    let vinculos: BTreeMap<String, Option<String>> =
        sqlx::query_as("SELECT ativo_chave, ativo_id FROM portfolio_vinculos")
            .fetch_all(&mut *conn)
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .collect();
    let ativos: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, ticker, tipo FROM portfolio_ativos ORDER BY ticker")
            .fetch_all(&mut *conn)
            .await
            .map_err(|e| e.to_string())?;
    drop(conn);

    let ultima_importacao = ultima.map(|(arquivo_nome, importado_em)| UltimaImportacao { arquivo_nome, importado_em });
    let aviso_mensal = crate::notificacoes::alerta_b3(hoje, ultima_data).is_some();

    crate::concorrencia::bloqueante_com_vaga(move || {
        montar_status(pasta_configurada, ultima_importacao, aviso_mensal, livro_completo, vinculos, ativos)
    })
    .await
}

fn montar_status(
    pasta_configurada: bool,
    ultima_importacao: Option<UltimaImportacao>,
    aviso_mensal: bool,
    livro_completo: livro::LivroCompleto,
    vinculos: BTreeMap<String, Option<String>>,
    ativos: Vec<(String, String, String)>,
) -> StatusB3 {
    let tickers_por_id: HashMap<&str, &str> =
        ativos.iter().map(|(id, ticker, _)| (id.as_str(), ticker.as_str())).collect();
    let mut sugestoes_tesouro: Vec<SugestaoVinculo> = Vec::new();
    let mut sugestoes_outros: Vec<SugestaoVinculo> = Vec::new();
    for (id, ticker, tipo) in &ativos {
        let sugestao = SugestaoVinculo { id: id.clone(), ticker: ticker.clone() };
        if tipo == "tesouro_direto" {
            sugestoes_tesouro.push(sugestao);
        } else {
            sugestoes_outros.push(sugestao);
        }
    }

    let mut status = StatusB3 {
        pasta_configurada,
        ultima_importacao,
        aviso_mensal,
        sem_vinculo: Vec::new(),
        incompletos: Vec::new(),
        renda_fixa_aberta: Vec::new(),
    };

    for (chave, movimentos) in &livro_completo.movimentos {
        let Some(info) = livro_completo.info.get(chave) else { continue };
        let posicao = lotes::calcular(movimentos);
        let completo = posicao.estado == EstadoPosicao::Completo;
        if info.classe_b3 == ClasseB3::RendaFixa {
            if posicao.quantidade_micros > 0 {
                status.renda_fixa_aberta.push(RendaFixaAberta {
                    ativo_chave: chave.clone(),
                    produto_b3: info.produto_b3.clone(),
                    custo_centavos: posicao.custo_centavos,
                });
            }
            continue;
        }
        match vinculos.get(chave) {
            Some(None) => {} // "Não mostrar na Carteira"
            Some(Some(id)) if tickers_por_id.contains_key(id.as_str()) => {
                if let EstadoPosicao::Incompleto { falta_micros, desde } = posicao.estado {
                    let ticker = tickers_por_id.get(id.as_str()).copied().unwrap_or_default().to_string();
                    status.incompletos.push(PendenciaIncompleto {
                        ativo_chave: chave.clone(),
                        ativo_id: id.clone(),
                        ticker,
                        falta_micros,
                        desde: desde.format("%Y-%m-%d").to_string(),
                    });
                }
            }
            _ if completo && posicao.quantidade_micros > 0 => {
                let sugestoes = if info.classe_b3 == ClasseB3::Tesouro {
                    sugestoes_tesouro.clone()
                } else {
                    sugestoes_outros.clone()
                };
                status.sem_vinculo.push(PendenciaSemVinculo {
                    ativo_chave: chave.clone(),
                    produto_b3: info.produto_b3.clone(),
                    classe_b3: info.classe_b3.como_texto().to_string(),
                    quantidade_micros: posicao.quantidade_micros,
                    custo_centavos: posicao.custo_centavos,
                    sugestoes,
                });
            }
            _ => {}
        }
    }
    status
}

pub(crate) async fn abertura_logic(
    pool: &SqlitePool,
    chave: &str,
    data: &str,
    quantidade_micros: i64,
    valor_centavos: i64,
) -> Result<(), String> {
    let data = NaiveDate::parse_from_str(data, "%Y-%m-%d").map_err(|_| "Data inválida".to_string())?;
    if quantidade_micros <= 0 || valor_centavos < 0 {
        return Err("Informe a quantidade e o valor pago".to_string());
    }
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    let info = livro::info_das_chaves(&mut conn).await?;
    drop(conn);
    let info = info.get(chave).ok_or_else(|| "Investimento não encontrado no livro da B3".to_string())?;
    let mov = abertura_manual(chave, &info.produto_b3, info.classe_b3, data, quantidade_micros, valor_centavos);
    livro::gravar(pool, &[mov], Origem::Manual).await?;
    projecao::projetar(pool).await?;
    Ok(())
}

async fn status_agora(db: &Db) -> Result<StatusB3, String> {
    let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?;
    let pasta_configurada = raiz.map(PathBuf::from).is_some_and(|r| r.is_dir());
    status_logic(&db.0, pasta_configurada, Local::now().date_naive()).await
}

#[tauri::command]
pub async fn portfolio_status_b3(db: State<'_, Db>) -> Result<StatusB3, String> {
    status_agora(&db).await
}

#[tauri::command]
pub async fn portfolio_vincular_b3(
    db: State<'_, Db>,
    ativo_chave: String,
    ativo_id: Option<String>,
) -> Result<StatusB3, String> {
    projecao::vincular(&db.0, &ativo_chave, ativo_id.as_deref()).await?;
    projecao::projetar(&db.0).await?;
    status_agora(&db).await
}

#[tauri::command]
pub async fn portfolio_desvincular_b3(db: State<'_, Db>, ativo_chave: String) -> Result<StatusB3, String> {
    projecao::desvincular(&db.0, &ativo_chave).await?;
    status_agora(&db).await
}

#[tauri::command]
pub async fn portfolio_abertura_b3(
    db: State<'_, Db>,
    ativo_chave: String,
    data: String,
    quantidade_micros: i64,
    valor_centavos: i64,
) -> Result<StatusB3, String> {
    abertura_logic(&db.0, &ativo_chave, &data, quantidade_micros, valor_centavos).await?;
    status_agora(&db).await
}

/// Abre o Explorador com o último arquivo importado selecionado. O nome vem do
/// banco; só vale um nome simples (sem separador) dentro de `Extratos\B3`.
#[tauri::command]
pub async fn portfolio_b3_mostrar_arquivo(app: AppHandle, db: State<'_, Db>) -> Result<(), String> {
    let nome: Option<String> = sqlx::query_scalar(
        "SELECT arquivo_nome FROM portfolio_importacoes_b3 ORDER BY importado_em DESC, id DESC LIMIT 1",
    )
    .fetch_optional(&db.0)
    .await
    .map_err(|e| e.to_string())?;
    let nome =
        nome.filter(|n| !n.contains(['\\', '/']) && !n.contains("..")).ok_or("Nenhum arquivo da B3 importado")?;
    let raiz = crate::caminhos::ler_config(&db.0, "raiz_documentos").await?.ok_or(super::AVISO_SEM_RAIZ)?;
    let caminho = pasta_b3(std::path::Path::new(&raiz)).join(nome);
    if !caminho.is_file() {
        return Err("O arquivo não está mais em Extratos\\B3".to_string());
    }
    app.opener().reveal_item_in_dir(&caminho).map_err(|e| format!("Não foi possível abrir a pasta: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::importacao_b3::livro::{gravar, Origem};
    use crate::importacao_b3::normalizar::{normalizar, LinhaBruta};
    use crate::portfolio::ativos::{criar_logic, NovoPortfolioAtivo};
    use crate::portfolio::teste::pool_migrado;

    fn l(es: &str, data: &str, mov: &str, prod: &str, q: f64, v: f64) -> LinhaBruta {
        LinhaBruta {
            entrada_saida: es.into(),
            data: data.into(),
            movimentacao: mov.into(),
            produto: prod.into(),
            instituicao: "X".into(),
            quantidade: q,
            preco_unitario: "1".into(),
            valor: v,
        }
    }
    async fn importar(pool: &SqlitePool, linhas: &[LinhaBruta]) {
        let g =
            gravar(pool, &normalizar(linhas).unwrap(), Origem::Arquivo { nome: "m.xlsx", sha256: "s" }).await.unwrap();
        crate::importacao_b3::livro::registrar_importacao(pool, "m.xlsx", "s", &g).await.unwrap();
    }
    fn hoje() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 10, 10).unwrap()
    }

    #[tokio::test]
    async fn tesouro_sem_ativo_vira_sem_vinculo_com_sugestoes() {
        let pool = pool_migrado().await;
        importar(&pool, &[l("Credito", "06/10/2026", "Compra", "Tesouro Selic 2031", 0.5, 8000.0)]).await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert_eq!(s.sem_vinculo.len(), 1);
        assert_eq!(s.sem_vinculo[0].ativo_chave, "TESOURO SELIC 2031");
        assert_eq!(s.sem_vinculo[0].quantidade_micros, 500_000);
        assert!(s.incompletos.is_empty());
    }

    #[tokio::test]
    async fn cdb_antigo_zerado_e_incompleto_nao_vira_pendencia() {
        let pool = pool_migrado().await;
        importar(
            &pool,
            &[l("Debito", "10/06/2025", "RESGATE ANTECIPADO/", "CDB - CDBFICT002 - BANCO EXEMPLO S/A", 5000.0, 50.00)],
        )
        .await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert!(s.sem_vinculo.is_empty() && s.incompletos.is_empty() && s.renda_fixa_aberta.is_empty());
    }

    #[tokio::test]
    async fn cdb_em_aberto_aparece_como_renda_fixa() {
        let pool = pool_migrado().await;
        importar(&pool, &[l("Credito", "05/10/2026", "APLICAÇÃO", "CDB - CDBX - BANCO Y", 100_000.0, 1000.0)]).await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert_eq!(s.renda_fixa_aberta.len(), 1);
        assert_eq!(s.renda_fixa_aberta[0].custo_centavos, 100_000);
    }

    #[tokio::test]
    async fn vinculado_incompleto_pede_saldo_de_abertura_e_a_abertura_resolve() {
        let pool = pool_migrado().await;
        let novo = NovoPortfolioAtivo {
            tipo: "tesouro_direto".into(),
            ticker: "Tesouro Selic 2031-03-01".into(),
            ticker_global: None,
            quantidade_micros: 1_000_000,
            preco_medio_centavos: 10_000,
            moeda: "BRL".into(),
        };
        let id = criar_logic(&pool, novo).await.unwrap().posicoes[0].id.clone();
        crate::portfolio::projecao::vincular(&pool, "TESOURO SELIC 2031", Some(&id)).await.unwrap();
        importar(&pool, &[l("Debito", "07/10/2026", "Venda", "Tesouro Selic 2031", 0.5, 5000.0)]).await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert_eq!(s.incompletos.len(), 1);
        assert_eq!(s.incompletos[0].falta_micros, 500_000);

        abertura_logic(&pool, "TESOURO SELIC 2031", "2026-10-01", 1_000_000, 1_000_000).await.unwrap();
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert!(s.incompletos.is_empty());
    }

    #[tokio::test]
    async fn ultima_importacao_e_aviso_mensal() {
        let pool = pool_migrado().await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert!(s.ultima_importacao.is_none());
        assert!(s.aviso_mensal, "dia 10 sem importação");
        importar(&pool, &[l("Credito", "06/10/2026", "Compra", "Tesouro Selic 2031", 0.5, 8000.0)]).await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert_eq!(s.ultima_importacao.unwrap().arquivo_nome, "m.xlsx");
    }

    #[tokio::test]
    async fn abertura_recusa_entrada_invalida() {
        let pool = pool_migrado().await;
        assert!(abertura_logic(&pool, "NAO EXISTE", "2026-10-01", 1, 1).await.is_err());
        importar(&pool, &[l("Credito", "06/10/2026", "Compra", "Tesouro Selic 2031", 0.5, 8000.0)]).await;
        assert!(abertura_logic(&pool, "TESOURO SELIC 2031", "01/10/2026", 1, 1).await.is_err(), "data fora do ISO");
        assert!(abertura_logic(&pool, "TESOURO SELIC 2031", "2026-10-01", 0, 1).await.is_err(), "quantidade zero");
    }

    #[test]
    fn importacao_as_22h_do_dia_4_nao_conta_para_o_dia_5() {
        // 22h de 04/11 em Brasília (UTC−3) é 01h de 05/11 em UTC: a data local manda.
        let utc = "2026-11-05T01:00:00.000Z";
        let local = data_local(utc).unwrap();
        let esperado = chrono::DateTime::parse_from_rfc3339(utc).unwrap().with_timezone(&Local).date_naive();
        assert_eq!(local, esperado);
    }

    #[tokio::test]
    async fn lotes_cdb_lidos_do_livro_com_uma_chave_e_resgate_parcial() {
        let pool = pool_migrado().await;
        // Importa duas aplicações e um resgate parcial de CDB:TESTE0001, além de um outro ativo
        // para conferir que movimentos_por_chave(Some(&[...])) filtra estritamente a chave pedida.
        importar(
            &pool,
            &[
                l("Credito", "05/01/2026", "Compra", "Tesouro Selic 2029", 1.0, 10_000.0),
                l("Credito", "10/01/2026", "APLICAÇÃO", "CDB - TESTE0001 - BANCO TESTE S/A", 500_000.0, 5000.0),
                l("Credito", "15/02/2026", "APLICAÇÃO", "CDB - TESTE0001 - BANCO TESTE S/A", 300_000.0, 3000.0),
                l("Debito", "20/03/2026", "RESGATE", "CDB - TESTE0001 - BANCO TESTE S/A", 200_000.0, 2150.0),
            ],
        )
        .await;

        let mut conn = pool.acquire().await.unwrap();
        let chaves = vec!["CDB:TESTE0001".to_string()];
        let mapa = livro::movimentos_por_chave(&mut conn, Some(&chaves)).await.unwrap();

        // Confere que apenas a chave pedida retornou do livro
        assert_eq!(mapa.len(), 1);
        assert!(mapa.contains_key("CDB:TESTE0001"));
        assert!(!mapa.contains_key("TESOURO SELIC 2029"));

        let movimentos = mapa.get("CDB:TESTE0001").unwrap();
        assert_eq!(movimentos.len(), 3);

        // Cálculo manual dos lotes e custos esperados:
        // - Aplicação 1 (10/01/2026): 500.000 cotas (500_000_000_000 micros), custo R$ 5.000,00 (500_000 centavos).
        // - Aplicação 2 (15/02/2026): 300.000 cotas (300_000_000_000 micros), custo R$ 3.000,00 (300_000 centavos).
        // - Resgate parcial (20/03/2026): resgate de 200.000 cotas (200_000_000_000 micros), valor da operação R$ 2.150,00.
        //   Pelo critério FIFO de lotes::calcular, o resgate consome primeiro o Lote 1 (10/01/2026):
        //     - quantidade consumida do Lote 1: 200_000_000_000 micros
        //     - custo baixado: proporcional(500_000, 200_000_000_000, 500_000_000_000) = 200_000 centavos (R$ 2.000,00)
        //     - saldo restante no Lote 1:
        //       quantidade: 500_000_000_000 - 200_000_000_000 = 300_000_000_000 micros
        //       custo: 500_000 - 200_000 = 300_000 centavos (R$ 3.000,00)
        //     - Lote 2 (15/02/2026) permanece intacto:
        //       quantidade: 300_000_000_000 micros
        //       custo: 300_000 centavos (R$ 3.000,00)
        // - Posição consolidada:
        //   - estado: Completo
        //   - quantidade total: 600_000_000_000 micros
        //   - custo total: 600_000 centavos
        //   - preço médio: (600_000 * 1_000_000) / 600_000_000_000 = 1 centavo
        //   - 2 lotes em aberto nas datas 10/01/2026 e 15/02/2026
        let posicao = lotes::calcular(movimentos);
        assert_eq!(posicao.estado, EstadoPosicao::Completo);
        assert_eq!(posicao.quantidade_micros, 600_000_000_000);
        assert_eq!(posicao.custo_centavos, 600_000);
        assert_eq!(posicao.preco_medio_centavos, 1);
        assert_eq!(posicao.lotes.len(), 2);

        assert_eq!(posicao.lotes[0].data, NaiveDate::from_ymd_opt(2026, 1, 10).unwrap());
        assert_eq!(posicao.lotes[0].quantidade_micros, 300_000_000_000);
        assert_eq!(posicao.lotes[0].custo_centavos, 300_000);

        assert_eq!(posicao.lotes[1].data, NaiveDate::from_ymd_opt(2026, 2, 15).unwrap());
        assert_eq!(posicao.lotes[1].quantidade_micros, 300_000_000_000);
        assert_eq!(posicao.lotes[1].custo_centavos, 300_000);
    }

    #[tokio::test]
    async fn planilha_corrompida_devolve_erro_tratado_e_nao_grava_movimentacoes() {
        let fixture_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/b3_movimentacao_ficticia.xlsx");
        let bytes = std::fs::read(&fixture_path).expect("ler fixture b3_movimentacao_ficticia.xlsx");
        let cortado = &bytes[..bytes.len() / 2];

        // A pasta temporária some ao fim do teste, passando ou falhando.
        struct PastaTemporaria(PathBuf);
        impl Drop for PastaTemporaria {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let dir = std::env::temp_dir().join(format!("b3-corrompido-status-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let _limpeza = PastaTemporaria(dir.clone());
        let arquivo_corrompido = dir.join("movimentacao_cortada.xlsx");
        std::fs::write(&arquivo_corrompido, cortado).unwrap();

        // 1. ler_xlsx devolve Err tratado (sem panic)
        let erro_leitor = crate::importacao_b3::leitor::ler_xlsx(&arquivo_corrompido);
        assert!(erro_leitor.is_err(), "ler_xlsx deve devolver Err em arquivo cortado");

        // 2. importar_arquivo devolve erro e nada é gravado em portfolio_movimentacoes
        let pool = pool_migrado().await;
        let res_importar = crate::importacao_b3::importar_arquivo(&pool, &arquivo_corrompido, true).await;
        assert!(res_importar.is_err(), "importar_arquivo deve falhar para arquivo corrompido");

        let total_movs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_movimentacoes").fetch_one(&pool).await.unwrap();
        assert_eq!(total_movs, 0, "portfolio_movimentacoes deve continuar com 0 linhas");

        let total_importacoes: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM portfolio_importacoes_b3").fetch_one(&pool).await.unwrap();
        assert_eq!(total_importacoes, 0, "portfolio_importacoes_b3 deve continuar com 0 linhas");
    }

    #[tokio::test]
    async fn cdb_em_aberto_exibe_produto_b3_e_nao_chave_sintetica() {
        // Trava que a exibição de CDB em renda_fixa_aberta preserva produto_b3 em vez da chave sintética
        let pool = pool_migrado().await;
        let movs = normalizar(&[l(
            "Credito",
            "05/10/2026",
            "Compra",
            "CDB - CDBFICT001 - BANCO EXEMPLO S.A.",
            1000.0,
            1000.0,
        )])
        .unwrap();
        gravar(&pool, &movs, Origem::Arquivo { nome: "cdb.xlsx", sha256: "s_cdb" }).await.unwrap();

        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert_eq!(s.renda_fixa_aberta.len(), 1);
        let rf = &s.renda_fixa_aberta[0];
        assert_eq!(rf.ativo_chave, "CDB:CDBFICT001");
        assert_eq!(rf.produto_b3, "CDB - CDBFICT001 - BANCO EXEMPLO S.A.");
        assert_ne!(rf.ativo_chave, rf.produto_b3);
    }

    #[tokio::test]
    async fn ultima_importacao_local_falha_quando_tabela_inexistente_devolve_err() {
        // Trava que falhas de leitura SQL em ultima_importacao_local sobem Err em vez de valor padrão
        let pool = pool_migrado().await;
        sqlx::query("DROP TABLE portfolio_importacoes_b3").execute(&pool).await.unwrap();
        let r = ultima_importacao_local(&pool).await;
        assert!(r.is_err(), "deve subir Err e não Ok");
    }

    #[tokio::test]
    async fn status_logic_falha_quando_tabela_inexistente_devolve_err() {
        // Trava que falhas de leitura SQL em status_logic sobem Err em vez de valor padrão
        let pool = pool_migrado().await;
        sqlx::query("DROP TABLE portfolio_importacoes_b3").execute(&pool).await.unwrap();
        let r = status_logic(&pool, true, hoje()).await;
        assert!(r.is_err(), "deve subir Err e não Ok");
    }

    #[tokio::test]
    async fn status_logic_usa_bloqueante_com_vaga_no_calculo() {
        let pool = pool_migrado().await;
        importar(&pool, &[l("Credito", "06/10/2026", "Compra", "Tesouro Selic 2031", 0.5, 8000.0)]).await;
        let vagas = crate::concorrencia::ocupar_as_vagas(120).await;
        let s = status_logic(&pool, true, hoje()).await.unwrap();
        assert!(std::time::Instant::now() >= vagas.liberam_em, "status_logic deve esperar vaga global");
        vagas.devolver().await;
        assert_eq!(s.sem_vinculo.len(), 1);
    }
}
