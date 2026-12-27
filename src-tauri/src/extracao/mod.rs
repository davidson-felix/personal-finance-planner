//! Extração de valores via o script Python externo
//! (`resources/python/extrator_valores.py`, copiado do app original e
//! nunca reescrito em Rust — decisão do plano), distribuído como **sidecar**
//! do Tauri (binário standalone compilado com PyInstaller, ver
//! `npm run sidecar:build`) — elimina a dependência de um interpretador
//! Python instalado na máquina do usuário. Porte de `extrairValores`/
//! `extrairValoresReal`/`statusExtracao` (`main.js:842-983`).
//!
//! Diferença deliberada do original: lá o resultado era mesclado em
//! memória com o `valores_extraidos.json` inteiro antes de regravar por
//! cima do arquivo — proteção contra um bug real (extração parcial
//! apagando outros 39 meses). Aqui cada entrada vira um `UPSERT` por
//! `chave_relativa` no SQLite: sobrescrever "os outros meses" nem é
//! possível, porque não existe "o arquivo inteiro" a regravar — a
//! proteção do original deixou de ser necessária por construção.

pub(crate) mod pool;
pub(crate) mod senhas;
pub(crate) mod worker;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db::Db;
use crate::scanner;
use crate::scanner::faixas::{self, FaixaPagamento, RegraEncargo, TipoFaixa};
use worker::{ComandoWorker, Pedido};

pub(crate) const TIMEOUT_EXTRACAO: Duration = Duration::from_secs(5 * 60);
const TIMEOUT_STATUS: Duration = Duration::from_secs(4);

/// Quantas extrações de arquivo único (lote/drag-and-drop) podem rodar ao
/// mesmo tempo — separado da `fila` abaixo porque protege um cenário
/// diferente: nunca dois scans completos ao mesmo tempo (fila) vs. no
/// máximo N extrações avulsas em paralelo (semáforo). Calibrado
/// manualmente contra o custo de RAM/CPU de N processos
/// PyInstaller+Tesseract simultâneos.
pub(crate) const CONCORRENCIA_LOTE: usize = crate::concorrencia::VAGAS_TRABALHO_PESADO;
const _: () = assert!(CONCORRENCIA_LOTE <= crate::concorrencia::VAGAS_TRABALHO_PESADO);

/// Estado compartilhado: fila que serializa uma varredura completa (nunca
/// duas ao mesmo tempo — a mesma razão de `filaExtracao` no original),
/// semáforo que limita a concorrência das extrações avulsas em lote e o pool
/// de workers `--daemon` que faz o trabalho de fato (ver `pool.rs`).
pub struct ExtracaoState {
    fila: tokio::sync::Mutex<()>,
    semaforo_lote: Arc<tokio::sync::Semaphore>,
    pub(crate) pool: pool::PoolWorkers,
    /// Onde moram as senhas de PDF por emissor (ver `senhas.rs`).
    pub(crate) cofre: Arc<dyn senhas::CofreSenhas>,
}

impl Default for ExtracaoState {
    fn default() -> Self {
        ExtracaoState {
            fila: tokio::sync::Mutex::new(()),
            semaforo_lote: Arc::new(tokio::sync::Semaphore::new(CONCORRENCIA_LOTE)),
            pool: pool::PoolWorkers::novo(ComandoWorker::do_sidecar()),
            cofre: Arc::new(senhas::CofreSistema),
        }
    }
}

impl ExtracaoState {
    /// Chamado no `RunEvent::Exit` do app — mata todo worker Python vivo em
    /// vez de deixá-lo órfão (Windows não mata filho quando o pai sai).
    pub fn matar_processo_pendente(&self) {
        self.pool.encerrar();
    }

    /// Empresta o mesmo semáforo de concorrência do lote para o módulo
    /// `miniaturas` — evita N processos de miniatura competindo com N
    /// processos de extração pelo mesmo recurso real (CPU/RAM).
    pub(crate) fn semaforo_lote(&self) -> Arc<tokio::sync::Semaphore> {
        self.semaforo_lote.clone()
    }
}

/// Espelha o dict por arquivo que `extrator_valores.py` devolve —
/// `{valor, confianca, vencimento, descontoValor, descontoAte, motivo,
/// tamanho, arquivo, schemaExtrator}`. `valor`/`descontoValor` chegam em
/// reais (float) porque são a fronteira com um script externo que não
/// conhece o modelo de centavos deste app; convertidos para centavos aqui
/// mesmo, no primeiro ponto onde o dado entra no Rust — nunca guardados
/// como float depois disso.
#[derive(Debug, Deserialize)]
struct EntradaExtrator {
    valor: Option<f64>,
    confianca: String,
    vencimento: Option<String>,
    #[serde(rename = "descontoValor")]
    desconto_valor: Option<f64>,
    #[serde(rename = "descontoAte")]
    desconto_ate: Option<String>,
    motivo: Option<String>,
    tamanho: i64,
    arquivo: String,
    #[serde(rename = "schemaExtrator")]
    schema_extrator: i64,
    /// Schema 5+. Ausente em cache/sidecar antigo — por isso `default`.
    #[serde(default)]
    faixas: Option<Vec<FaixaExtrator>>,
    #[serde(default, rename = "dataPagamento")]
    data_pagamento: Option<String>,
    /// Schema 9+: quem recebeu o pagamento (só comprovante). Ausente em
    /// cache/sidecar antigo — por isso `default`.
    #[serde(default)]
    destinatario: Option<String>,
    #[serde(default, rename = "liquidoCentavos")]
    liquido_centavos: Option<i64>,
    #[serde(default, rename = "mesReferencia")]
    mes_referencia: Option<String>,
    #[serde(default, rename = "anoReferencia")]
    ano_referencia: Option<String>,
    /// Schema 11+: meses lidos do informe anual de rendimentos (só a pasta do informe).
    #[serde(default, rename = "mesesDoInforme")]
    meses_do_informe: Option<Vec<MesDoInforme>>,
    /// Schema 12+: sentido do comprovante ("recebido" | "enviado" | None).
    #[serde(default)]
    sentido: Option<String>,
    /// Schema 15+: bruto, descontos e rubricas do contracheque de pagamento (campos soltos no dict do arquivo).
    #[serde(flatten)]
    decomposicao: DecomposicaoHolerite,
}

/// Um mês do informe anual como o extrator manda. Valor sensível: só vai ao banco e à tela, nunca ao log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct MesDoInforme {
    #[serde(rename = "mesReferencia")]
    pub(crate) mes_referencia: String,
    #[serde(rename = "anoReferencia")]
    pub(crate) ano_referencia: String,
    #[serde(rename = "liquidoCentavos")]
    pub(crate) liquido_centavos: i64,
}

/// JSON da coluna `meses_informe`; `None` (arquivo que não é informe) fica NULL.
fn meses_do_informe_para_json(meses: Option<&[MesDoInforme]>) -> Option<String> {
    meses.and_then(|m| serde_json::to_string(m).ok())
}

/// Lê a coluna `meses_informe`. Texto ilegível vale como não lido: o informe continua na Caixa para conferir.
pub(crate) fn meses_do_informe_de_json(json: Option<&str>) -> Option<Vec<MesDoInforme>> {
    serde_json::from_str(json?).ok()
}

/// Uma rubrica de desconto do contracheque (saúde, consignado, previdência ou imposto). Valor sensível: só banco e tela.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RubricaHolerite {
    pub nome: String,
    pub categoria: String,
    pub valor_centavos: i64,
}

/// Bruto, descontos e rubricas do contracheque de pagamento como o extrator manda (schema 15+), achatados no dict do
/// arquivo. Ausente em cache/sidecar antigo: `default`. Valor sensível: só vai ao banco e à tela, nunca ao log.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecomposicaoHolerite {
    #[serde(default)]
    pub bruto_centavos: Option<i64>,
    #[serde(default)]
    pub descontos_centavos: Option<i64>,
    #[serde(default)]
    pub saude_centavos: i64,
    #[serde(default)]
    pub emprestimo_centavos: i64,
    #[serde(default)]
    pub previdencia_centavos: i64,
    #[serde(default)]
    pub imposto_centavos: i64,
    #[serde(default)]
    pub rubricas: Vec<RubricaHolerite>,
}

impl DecomposicaoHolerite {
    fn vazia(&self) -> bool {
        *self == Self::default()
    }

    /// JSON da coluna `decomposicao_json`; arquivo sem nada lido (não é contracheque) fica NULL.
    fn para_json(&self) -> Option<String> {
        if self.vazia() {
            return None;
        }
        serde_json::to_string(self).ok()
    }

    /// Lê a coluna `decomposicao_json`. Texto ilegível vale como não lido: o cartão mostra só o líquido.
    pub(crate) fn de_json(json: Option<&str>) -> Option<Self> {
        serde_json::from_str(json?).ok()
    }
}

/// Faixa como o extrator manda: dinheiro em reais (float), igual a `valor`.
/// Vira [`FaixaPagamento`] (centavos) aqui, na fronteira.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct FaixaExtrator {
    ate: Option<String>,
    valor: f64,
    tipo: TipoFaixa,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    regra: Option<RegraExtrator>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegraExtrator {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    multa_bp: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    juros_mes_bp: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    juros_dia_ppm: Option<i64>,
    /// Reais por dia, impresso no documento.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    juros_dia: Option<f64>,
}

impl FaixaExtrator {
    fn para_faixa(&self) -> FaixaPagamento {
        FaixaPagamento {
            ate: self.ate.clone(),
            valor_centavos: centavos(Some(self.valor)).unwrap_or(0),
            tipo: self.tipo,
            regra: self.regra.as_ref().map(|r| RegraEncargo {
                multa_bp: r.multa_bp,
                juros_mes_bp: r.juros_mes_bp,
                juros_dia_ppm: r.juros_dia_ppm,
                juros_dia_centavos: centavos(r.juros_dia),
            }),
        }
    }

    /// Volta ao formato do extrator para o `--cache` (reaproveitamento por tamanho).
    fn de_faixa(f: &FaixaPagamento) -> Self {
        FaixaExtrator {
            ate: f.ate.clone(),
            valor: f.valor_centavos as f64 / 100.0,
            tipo: f.tipo,
            regra: f.regra.as_ref().map(|r| RegraExtrator {
                multa_bp: r.multa_bp,
                juros_mes_bp: r.juros_mes_bp,
                juros_dia_ppm: r.juros_dia_ppm,
                juros_dia: r.juros_dia_centavos.map(|c| c as f64 / 100.0),
            }),
        }
    }
}

fn faixas_em_centavos(faixas: Option<&[FaixaExtrator]>) -> Option<Vec<FaixaPagamento>> {
    faixas.map(|f| f.iter().map(FaixaExtrator::para_faixa).collect())
}

fn centavos(reais: Option<f64>) -> Option<i64> {
    reais.filter(|v| v.is_finite() && v.abs() < 1e11).map(|v| (v * 100.0).round() as i64)
}

/// Todas as chaves já extraídas (snapshot da poda). Compartilhada com o guardião
/// de `EXPLAIN` em `db::tests`: varre só o índice da PK, nunca a tabela.
pub(crate) const SQL_CHAVES_EXTRAIDAS: &str = "SELECT chave_relativa FROM valores_extraidos";

/// Remove uma chave órfã na poda (busca pela PK).
pub(crate) const SQL_REMOVER_EXTRAIDO: &str = "DELETE FROM valores_extraidos WHERE chave_relativa = ?";

/// Guarda que garante a remoção do arquivo temporário de cache em qualquer saída.
/// O caminho normal é [`CacheTmp::descartar`] (assíncrono, fora da worker do
/// tokio); o `Drop` só age se ele não rodou — erro `?`, pânico ou cancelamento.
pub(crate) struct CacheTmp {
    caminho: PathBuf,
    descartado: bool,
}

impl CacheTmp {
    fn novo(caminho: PathBuf) -> Self {
        Self { caminho, descartado: false }
    }

    #[cfg(test)]
    pub(crate) fn path(&self) -> &Path {
        &self.caminho
    }

    /// Remove o JSON de valores do `%TEMP%` sem bloquear a runtime.
    pub(crate) async fn descartar(mut self) {
        if let Err(e) = tokio::fs::remove_file(&self.caminho).await {
            if e.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!("cache temporário não removido: {e}");
            }
        }
        self.descartado = true;
    }
}

impl std::ops::Deref for CacheTmp {
    type Target = Path;
    fn deref(&self) -> &Self::Target {
        &self.caminho
    }
}

impl AsRef<Path> for CacheTmp {
    fn as_ref(&self) -> &Path {
        &self.caminho
    }
}

impl Drop for CacheTmp {
    fn drop(&mut self) {
        if self.descartado {
            return;
        }
        if let Err(e) = std::fs::remove_file(&self.caminho) {
            if e.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!("cache temporário não removido: {e}");
            }
        }
    }
}

/// Dump do `valores_extraidos` atual no mesmo formato que o script Python
/// espera em `--cache` — reaproveita a lógica de "pular arquivo que não
/// mudou de tamanho" já implementada lá (`schemaExtrator`/`tamanho`),
/// sem duplicá-la em Rust. Arquivo temporário, apagado depois do uso.
async fn escrever_cache_temporario(pool: &SqlitePool) -> Result<CacheTmp, String> {
    use sqlx::Row;

    let linhas = sqlx::query(
        "SELECT chave_relativa, valor_centavos, confianca, motivo, vencimento, \
                desconto_valor_centavos, desconto_ate, tamanho_bytes, schema_extrator, arquivo, \
                faixas_json, data_pagamento, destinatario, \
                liquido_centavos, mes_referencia, ano_referencia, \
                meses_informe, sentido, decomposicao_json \
         FROM valores_extraidos",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut mapa = serde_json::Map::new();
    for linha in linhas {
        let chave: String = linha.try_get("chave_relativa").map_err(|e| e.to_string())?;
        let valor_c: Option<i64> = linha.try_get("valor_centavos").map_err(|e| e.to_string())?;
        let confianca: String = linha.try_get("confianca").map_err(|e| e.to_string())?;
        let motivo: Option<String> = linha.try_get("motivo").map_err(|e| e.to_string())?;
        let vencimento: Option<String> = linha.try_get("vencimento").map_err(|e| e.to_string())?;
        let desconto_c: Option<i64> = linha.try_get("desconto_valor_centavos").map_err(|e| e.to_string())?;
        let desconto_ate: Option<String> = linha.try_get("desconto_ate").map_err(|e| e.to_string())?;
        let tamanho: i64 = linha.try_get("tamanho_bytes").map_err(|e| e.to_string())?;
        let schema: i64 = linha.try_get("schema_extrator").map_err(|e| e.to_string())?;
        let arquivo: String = linha.try_get("arquivo").map_err(|e| e.to_string())?;
        let faixas_json: Option<String> = linha.try_get("faixas_json").map_err(|e| e.to_string())?;
        let pago: Option<String> = linha.try_get("data_pagamento").map_err(|e| e.to_string())?;
        let dest: Option<String> = linha.try_get("destinatario").map_err(|e| e.to_string())?;
        let liquido_c: Option<i64> = linha.try_get("liquido_centavos").map_err(|e| e.to_string())?;
        let mes_ref: Option<String> = linha.try_get("mes_referencia").map_err(|e| e.to_string())?;
        let ano_ref: Option<String> = linha.try_get("ano_referencia").map_err(|e| e.to_string())?;
        let meses_informe: Option<String> = linha.try_get("meses_informe").map_err(|e| e.to_string())?;
        let sentido: Option<String> = linha.try_get("sentido").map_err(|e| e.to_string())?;
        let decomposicao_json: Option<String> = linha.try_get("decomposicao_json").map_err(|e| e.to_string())?;

        let faixas =
            faixas::de_json(faixas_json.as_deref()).map(|f| f.iter().map(FaixaExtrator::de_faixa).collect::<Vec<_>>());
        let mut entrada = serde_json::Map::new();
        entrada.insert("valor".into(), serde_json::json!(valor_c.map(|c| c as f64 / 100.0)));
        entrada.insert("confianca".into(), serde_json::json!(confianca));
        entrada.insert("motivo".into(), serde_json::json!(motivo));
        entrada.insert("vencimento".into(), serde_json::json!(vencimento));
        entrada.insert("descontoValor".into(), serde_json::json!(desconto_c.map(|c| c as f64 / 100.0)));
        entrada.insert("descontoAte".into(), serde_json::json!(desconto_ate));
        entrada.insert("tamanho".into(), serde_json::json!(tamanho));
        entrada.insert("schemaExtrator".into(), serde_json::json!(schema));
        entrada.insert("arquivo".into(), serde_json::json!(arquivo));
        entrada.insert("faixas".into(), serde_json::json!(faixas));
        entrada.insert("dataPagamento".into(), serde_json::json!(pago));
        entrada.insert("destinatario".into(), serde_json::json!(dest));
        entrada.insert("liquidoCentavos".into(), serde_json::json!(liquido_c));
        entrada.insert("mesReferencia".into(), serde_json::json!(mes_ref));
        entrada.insert("anoReferencia".into(), serde_json::json!(ano_ref));
        entrada.insert(
            "sentido".into(),
            match sentido {
                Some(s) => serde_json::json!(s),
                None => serde_json::Value::Null,
            },
        );
        if let Some(json) = meses_informe {
            entrada.insert("mesesDoInforme".into(), serde_json::json!(meses_do_informe_de_json(Some(&json))));
        }
        // Sem isto o extrator devolveria a linha em cache sem a decomposição e o upsert apagaria a coluna.
        if let Some(json) = decomposicao_json {
            let campos = serde_json::from_str::<serde_json::Value>(&json).ok().and_then(|v| match v {
                serde_json::Value::Object(o) => Some(o),
                _ => None,
            });
            if let Some(campos) = campos {
                entrada.extend(campos);
            }
        }
        mapa.insert(chave, serde_json::Value::Object(entrada));
    }

    let caminho = std::env::temp_dir().join(format!("planejador-cache-extracao-{}.json", uuid::Uuid::new_v4()));
    let json = serde_json::Value::Object(mapa).to_string();
    tokio::fs::write(&caminho, json.as_bytes()).await.map_err(|e| e.to_string())?;
    Ok(CacheTmp::novo(caminho))
}

/// Grava (ou atualiza) todos os valores retornados pelo extrator em uma
/// única transação. Antes do batch, cada UPSERT era um commit individual —
/// com N arquivos, isso significava N round-trips de WAL + fsync (mesmo com
/// `synchronous=NORMAL`). Com a transação, tudo vai em um único commit,
/// reduzindo o overhead de I/O de O(N) para O(1) para fins de durabilidade.
async fn gravar_valores(pool: &SqlitePool, dados: &HashMap<String, EntradaExtrator>) -> Result<usize, String> {
    gravar(pool, dados, None).await
}

/// Com `retrato` (varredura), pula a chave que existia no começo e sumiu
/// durante (recortada, mandada para a Lixeira, podada) e não atualiza linha
/// gravada depois do começo: a saída do Python é o cache daquele instante.
/// Devolve quantas linhas foram inseridas ou efetivamente alteradas (sem
/// regravar `atualizado_em` de entradas idênticas).
async fn gravar(
    pool: &SqlitePool,
    dados: &HashMap<String, EntradaExtrator>,
    retrato: Option<&Retrato>,
) -> Result<usize, String> {
    if dados.is_empty() {
        return Ok(0);
    }
    let mut tx = pool.begin().await.map_err(|e| format!("falha ao iniciar transação de gravação: {e}"))?;
    let atuais: HashSet<String> = match retrato {
        Some(_) => sqlx::query_scalar::<_, String>(SQL_CHAVES_EXTRAIDAS)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .collect(),
        None => HashSet::new(),
    };
    let inicio = retrato.map(|r| r.inicio.as_str());
    let mut alteradas = 0usize;
    for (chave, e) in dados {
        if retrato.is_some_and(|r| r.chaves.contains(chave) && !atuais.contains(chave)) {
            continue;
        }
        let res = sqlx::query(
            "INSERT INTO valores_extraidos \
             (chave_relativa, valor_centavos, confianca, motivo, vencimento, desconto_valor_centavos, desconto_ate, tamanho_bytes, schema_extrator, arquivo, faixas_json, data_pagamento, destinatario, liquido_centavos, mes_referencia, ano_referencia, meses_informe, sentido, decomposicao_json) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(chave_relativa) DO UPDATE SET \
               valor_centavos = excluded.valor_centavos, confianca = excluded.confianca, motivo = excluded.motivo, \
               vencimento = excluded.vencimento, desconto_valor_centavos = excluded.desconto_valor_centavos, \
               desconto_ate = excluded.desconto_ate, tamanho_bytes = excluded.tamanho_bytes, \
               schema_extrator = excluded.schema_extrator, arquivo = excluded.arquivo, \
               faixas_json = excluded.faixas_json, data_pagamento = excluded.data_pagamento, \
               destinatario = excluded.destinatario, \
               liquido_centavos = excluded.liquido_centavos, mes_referencia = excluded.mes_referencia, ano_referencia = excluded.ano_referencia, \
               meses_informe = excluded.meses_informe, \
               sentido = excluded.sentido, \
               decomposicao_json = excluded.decomposicao_json, \
               atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
             WHERE (? IS NULL OR valores_extraidos.atualizado_em < ?) \
               AND ( \
                 valores_extraidos.valor_centavos IS NOT excluded.valor_centavos \
                 OR valores_extraidos.confianca IS NOT excluded.confianca \
                 OR valores_extraidos.motivo IS NOT excluded.motivo \
                 OR valores_extraidos.vencimento IS NOT excluded.vencimento \
                 OR valores_extraidos.desconto_valor_centavos IS NOT excluded.desconto_valor_centavos \
                 OR valores_extraidos.desconto_ate IS NOT excluded.desconto_ate \
                 OR valores_extraidos.tamanho_bytes IS NOT excluded.tamanho_bytes \
                 OR valores_extraidos.schema_extrator IS NOT excluded.schema_extrator \
                 OR valores_extraidos.arquivo IS NOT excluded.arquivo \
                 OR valores_extraidos.faixas_json IS NOT excluded.faixas_json \
                 OR valores_extraidos.data_pagamento IS NOT excluded.data_pagamento \
                 OR valores_extraidos.destinatario IS NOT excluded.destinatario \
                 OR valores_extraidos.liquido_centavos IS NOT excluded.liquido_centavos \
                 OR valores_extraidos.mes_referencia IS NOT excluded.mes_referencia \
                 OR valores_extraidos.ano_referencia IS NOT excluded.ano_referencia \
                 OR valores_extraidos.meses_informe IS NOT excluded.meses_informe \
                 OR valores_extraidos.sentido IS NOT excluded.sentido \
                 OR valores_extraidos.decomposicao_json IS NOT excluded.decomposicao_json \
               )",
        )
        .bind(chave)
        .bind(centavos(e.valor))
        .bind(&e.confianca)
        .bind(&e.motivo)
        .bind(&e.vencimento)
        .bind(centavos(e.desconto_valor))
        .bind(&e.desconto_ate)
        .bind(e.tamanho)
        .bind(e.schema_extrator)
        .bind(&e.arquivo)
        .bind(faixas::para_json(faixas_em_centavos(e.faixas.as_deref()).as_deref()))
        .bind(&e.data_pagamento)
        .bind(&e.destinatario)
        .bind(e.liquido_centavos)
        .bind(&e.mes_referencia)
        .bind(&e.ano_referencia)
        .bind(meses_do_informe_para_json(e.meses_do_informe.as_deref()))
        .bind(&e.sentido)
        .bind(e.decomposicao.para_json())
        .bind(inicio)
        .bind(inicio)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        alteradas += res.rows_affected() as usize;
    }
    tx.commit().await.map_err(|e| format!("falha ao confirmar gravação em lote: {e}"))?;
    Ok(alteradas)
}

/// O banco no começo de uma varredura, antes do cache ir para o Python.
pub(crate) struct Retrato {
    /// `atualizado_em` do banco nesse instante (mesmo formato da coluna).
    inicio: String,
    chaves: HashSet<String>,
}

/// Tira o [`Retrato`]: primeiro a hora, depois as chaves.
async fn retratar(pool: &SqlitePool) -> Result<Retrato, String> {
    let inicio: String = sqlx::query_scalar("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    let chaves = sqlx::query_scalar::<_, String>(SQL_CHAVES_EXTRAIDAS)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .collect();
    Ok(Retrato { inicio, chaves })
}

/// Grava a saída de uma varredura sem passar por cima do que mudou enquanto
/// ela rodava (confirmação na tela, recorte da caixa, Lixeira).
async fn gravar_varredura(
    pool: &SqlitePool,
    dados: &HashMap<String, EntradaExtrator>,
    retrato: &Retrato,
) -> Result<usize, String> {
    gravar(pool, dados, Some(retrato)).await
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtracaoResultado {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
    pub total: i64,
    pub novos: usize,
}

async fn processar_resultado(
    pool: &SqlitePool,
    resultado: serde_json::Value,
    retrato: Option<&Retrato>,
) -> Result<ExtracaoResultado, String> {
    let dados: HashMap<String, EntradaExtrator> = serde_json::from_value(resultado)
        .map_err(|e| format!("resposta inesperada do extrator (formato diferente do esperado): {e}"))?;
    let novos = match retrato {
        Some(r) => gravar_varredura(pool, &dados, r).await?,
        None => gravar_valores(pool, &dados).await?,
    };

    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(ExtracaoResultado { ok: true, erro: None, total, novos })
}

/// Traduz o escopo pedido pela UI para o `varrer` do daemon com a MESMA
/// semântica da linha de comando de antes: sem `ano`, a varredura é completa
/// (`--tudo`) e um `mes` solto é ignorado.
fn escopo_varredura(ano: Option<String>, mes: Option<String>) -> (Option<String>, Option<String>) {
    match ano {
        Some(a) => (Some(a), mes),
        None => (None, None),
    }
}

fn eh_pasta_renda_ou_informe(nome: &str) -> bool {
    let norm = scanner::normalizacao::sem_acento(nome);
    let p = norm.trim();
    (p.starts_with("contracheque") && p.contains("pagamento")) || (p.starts_with("comprovante") && p.contains("rendimento"))
}

fn coletar_arquivos_diretos(pasta: &Path, vistos: &mut std::collections::BTreeMap<String, PathBuf>) {
    let Ok(entradas) = std::fs::read_dir(pasta) else { return };
    for e in entradas.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_file())) {
        let caminho = e.path();
        let chave = caminho.to_string_lossy().to_lowercase();
        vistos.entry(chave).or_insert(caminho);
    }
}

/// Todos os arquivos vivos da árvore de documentos (Contas, Renda Extra,
/// Receitas, Contracheques de Pagamento, Comprovantes de Rendimento Anual e Caixa
/// de entrada), deduplicados pelo caminho em minúsculas e em ordem estável.
pub(crate) fn listar_caminhos_vivos(raiz: &Path, dic: &scanner::dicionario::Dicionario) -> Vec<PathBuf> {
    let mut vistos = std::collections::BTreeMap::new();

    for ano in scanner::descoberta::listar_anos(raiz) {
        for mes in scanner::descoberta::listar_meses(raiz, &ano) {
            for c in scanner::descoberta::listar_arquivos(raiz, &ano, &mes, dic) {
                let chave = c.to_string_lossy().to_lowercase();
                vistos.entry(chave).or_insert(c);
            }
            let pasta_mes = raiz.join(&ano).join("Contas").join(&mes);
            if let Ok(subs) = std::fs::read_dir(&pasta_mes) {
                for sub in subs.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                    let nome = sub.file_name().to_string_lossy().into_owned();
                    if scanner::descoberta::pasta_de_renda_extra(&nome) {
                        coletar_arquivos_diretos(&sub.path(), &mut vistos);
                    }
                }
            }
        }
    }

    if let Ok(entradas_raiz) = std::fs::read_dir(raiz) {
        for entrada in entradas_raiz.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
            let nome = entrada.file_name().to_string_lossy().into_owned();
            let caminho = entrada.path();
            if scanner::normalizacao::sem_acento(&nome).trim() == "proventos" {
                if let Ok(subs) = std::fs::read_dir(&caminho) {
                    for sub in subs.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                        let sub_nome = sub.file_name().to_string_lossy().into_owned();
                        if eh_pasta_renda_ou_informe(&sub_nome) {
                            coletar_arquivos_diretos(&sub.path(), &mut vistos);
                        }
                    }
                }
            } else if scanner::descoberta::ano_valido(&nome) {
                if let Ok(subs) = std::fs::read_dir(&caminho) {
                    for sub in subs.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                        let sub_nome = sub.file_name().to_string_lossy().into_owned();
                        if eh_pasta_renda_ou_informe(&sub_nome) {
                            coletar_arquivos_diretos(&sub.path(), &mut vistos);
                        } else if scanner::descoberta::pasta_de_receitas(&sub_nome) {
                            if let Ok(meses) = std::fs::read_dir(sub.path()) {
                                for mes_dir in
                                    meses.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                                {
                                    let mes_nome = mes_dir.file_name().to_string_lossy().into_owned();
                                    if scanner::descoberta::mes_valido(&mes_nome) {
                                        coletar_arquivos_diretos(&mes_dir.path(), &mut vistos);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Arquivos esperando na caixa de entrada também são vivos: sem isso a
    // poda apagaria o cache deles e o OCR rodaria de novo a cada varredura.
    coletar_arquivos_diretos(&raiz.join(crate::caixa_entrada::PASTA_CAIXA), &mut vistos);

    vistos.into_values().collect()
}

/// Todas as chaves de cache de arquivos que existem de verdade na árvore
/// de documentos agora (Contas, Renda Extra, Receitas, Contracheques de Pagamento,
/// Comprovante Anual e Caixa de entrada) — usado só pela poda de fantasmas abaixo.
async fn calcular_vivos(pool: &SqlitePool, raiz: &Path) -> Result<HashSet<String>, String> {
    let dic = scanner::dicionario::carregar(pool).await?;
    let raiz = raiz.to_path_buf();
    crate::concorrencia::bloqueante_com_vaga(move || {
        listar_caminhos_vivos(&raiz, &dic).into_iter().map(|c| scanner::chave_cache(&raiz, &c)).collect()
    })
    .await
}

/// Remove de `valores_extraidos` as chaves de arquivo que não existem
/// mais no disco. Como `saida` no script Python herda o cache inteiro
/// (pra uma extração parcial não apagar os outros meses), um arquivo
/// apagado ou renomeado ficaria órfão ali pra sempre sem isso — inflando
/// o banco aos poucos. Porte da poda de `extrator_valores.py:558-569`,
/// só que soltando `DELETE` no SQLite dentro de uma única transação atômica.
///
/// Proteção A3: o `snapshot` das chaves existentes no banco deve ser tirado
/// ANTES da listagem de `vivos` no disco. Qualquer chave inserida durante
/// ou depois da listagem não estava no snapshot e portanto nunca será podada.
async fn podar_fantasmas(pool: &SqlitePool, snapshot: &[String], vivos: &HashSet<String>) -> Result<usize, String> {
    let para_remover: Vec<_> = snapshot.iter().filter(|c| !vivos.contains(c.as_str())).collect();
    if para_remover.is_empty() {
        return Ok(0);
    }

    let mut tx = pool.begin().await.map_err(|e| format!("falha ao iniciar transação de poda: {e}"))?;
    let mut removidas = 0usize;
    for chave in &para_remover {
        sqlx::query(SQL_REMOVER_EXTRAIDO).bind(chave).execute(&mut *tx).await.map_err(|e| e.to_string())?;
        removidas += 1;
    }
    tx.commit().await.map_err(|e| format!("falha ao confirmar poda de órfãos: {e}"))?;
    Ok(removidas)
}

/// Dispara a extração. `ano`/`mes` ausentes = varredura completa
/// (`--tudo`, mesma semântica do original: `year` ausente vira `--tudo`,
/// `year` presente sem `month` faz só aquele ano). Nunca lança — toda
/// falha (Python ausente, timeout, saída inválida) vira
/// `{ok:false, erro}`. Porte de `extrairValores`/`extrairValoresReal`.
///
/// `pub(crate)` e recebendo `&SqlitePool`/`&ExtracaoState` (não `State`) para
/// ser reaproveitada sem precisar montar um segundo comando Tauri — mesmo
/// padrão de `fn ..._logic(pool: &SqlitePool)` já usado em `contas`/`portfolio`.
pub(crate) async fn executar_logic(
    db: &SqlitePool,
    estado: &ExtracaoState,
    ano: Option<String>,
    mes: Option<String>,
) -> Result<ExtracaoResultado, String> {
    let _fila = estado.fila.lock().await;

    let Some(raiz) = crate::caminhos::ler_config(db, "raiz_documentos").await? else {
        return Ok(ExtracaoResultado {
            ok: false,
            erro: Some("pasta de documentos não encontrada".into()),
            ..Default::default()
        });
    };

    // A2: senhas calculadas antes do cache — se falhar, o temporário nem é criado
    let senhas = senhas::para_extrator(db, Arc::clone(&estado.cofre)).await?;
    // Antes do cache: o que mudar daqui em diante não é sobrescrito pela saída.
    let retrato = retratar(db).await?;
    let cache = escrever_cache_temporario(db).await?;

    let varredura_completa = ano.is_none() && mes.is_none();
    let (ano_pedido, mes_pedido) = escopo_varredura(ano, mes);
    let pedido = Pedido::Varrer {
        raiz: raiz.clone(),
        ano: ano_pedido,
        mes: mes_pedido,
        cache: Some(cache.to_string_lossy().into_owned()),
        senhas,
    };
    let saida = estado.pool.pedir(&pedido, TIMEOUT_EXTRACAO).await;
    cache.descartar().await;

    let resultado: Result<ExtracaoResultado, String> = match saida {
        Ok(dados) => processar_resultado(db, dados, Some(&retrato)).await,
        Err(e) => {
            tracing::warn!("falha no extrator (varredura): {e}");
            Ok(ExtracaoResultado { ok: false, erro: Some(e), ..Default::default() })
        }
    };

    // Poda fantasmas: só depois de uma varredura completa bem-sucedida
    // (sem ano/mes — mesma condição de `extrator_valores.py:566`, uma
    // extração de escopo parcial nunca visita os outros meses, então
    // "sumir" com eles seria o próprio bug que herdar o cache evita).
    // Falha aqui não derruba uma extração que já deu certo — pior caso é
    // uma chave órfã sobrar no banco, o mesmo estado de não podar.
    // A3: snapshot do banco primeiro, depois listagem de vivos no disco.
    if varredura_completa {
        if let Ok(r) = &resultado {
            if r.ok {
                let snapshot = sqlx::query_scalar::<_, String>(SQL_CHAVES_EXTRAIDAS)
                    .fetch_all(db)
                    .await
                    .map_err(|e| format!("leitura das chaves falhou: {e}"));
                let vivos = match snapshot {
                    Ok(s) => calcular_vivos(db, Path::new(&raiz)).await.map(|v| (s, v)),
                    Err(e) => Err(e),
                };
                // Mesmo comportamento de antes (sem poda), mas a causa fica no perf.log.
                match vivos {
                    Ok((snapshot, vivos)) => {
                        if let Err(e) = podar_fantasmas(db, &snapshot, &vivos).await {
                            tracing::warn!("poda de valores órfãos falhou: {e}");
                        }
                    }
                    Err(e) => tracing::warn!("poda de valores órfãos pulada: {e}"),
                }
            }
        }
    }

    resultado
}

/// Carrega a raiz de documentos e todas as senhas cadastradas uma única vez
/// para o lote inteiro, evitando N consultas ao SQLite e N leituras ao cofre.
pub(crate) async fn preparar_lote(
    db: &SqlitePool,
    cofre: Arc<dyn senhas::CofreSenhas>,
) -> Result<(String, Arc<Vec<senhas::SenhaPdf>>), String> {
    let raiz = crate::caminhos::ler_config(db, "raiz_documentos")
        .await?
        .ok_or_else(|| "pasta de documentos não encontrada".to_string())?;
    let senhas = senhas::para_extrator(db, cofre).await?;
    Ok((raiz, Arc::new(senhas)))
}

/// Roda a extração restrita a **um único arquivo** (`--arquivo`, ignora
/// `--ano`/`--mes`/`--tudo`/`--cache` no script Python) — usada pelo lote
/// concorrente abaixo, nunca pela varredura completa. Reaproveita
/// `PoolWorkers::pedir`/`processar_resultado()` como `executar_logic()` faz; o
/// UPSERT por `chave_relativa` em `processar_resultado` já é seguro para N chamadas
/// concorrentes gravando linhas diferentes.
pub(crate) async fn executar_arquivo_unico(
    _app: &AppHandle,
    db: &SqlitePool,
    estado: &ExtracaoState,
    raiz: &str,
    senhas: &[senhas::SenhaPdf],
    caminho_absoluto: &Path,
) -> Result<ExtracaoResultado, String> {
    let senhas_filtradas = senhas::filtrar_para_arquivo(senhas, caminho_absoluto);
    let pedido = Pedido::Extrair {
        raiz: raiz.to_string(),
        arquivo: caminho_absoluto.to_string_lossy().into_owned(),
        senhas: senhas_filtradas,
    };
    match estado.pool.pedir(&pedido, TIMEOUT_EXTRACAO).await {
        // Movido ou apagado durante o OCR: gravar a leitura deixaria cache de um caminho que não existe mais.
        Ok(_) if !tokio::fs::try_exists(caminho_absoluto).await.unwrap_or(false) => Ok(ExtracaoResultado {
            ok: false,
            erro: Some("o arquivo saiu da pasta durante a leitura".into()),
            ..Default::default()
        }),
        Ok(dados) => processar_resultado(db, dados, None).await,
        Err(e) => {
            tracing::warn!("falha no extrator (arquivo único): {e}");
            Ok(ExtracaoResultado { ok: false, erro: Some(e), ..Default::default() })
        }
    }
}

/// Payload de progresso emitido a cada arquivo concluído do lote — primeiro
/// evento do projeto com payload não-vazio (os precedentes, `dados:
/// atualizados`/`anotacoes:atualizadas`, emitem só sinal `()`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressoLote {
    pub atual: usize,
    pub total: usize,
    pub arquivo: String,
}

/// Despacha uma chamada de sidecar por arquivo, em paralelo, limitada por
/// `estado.semaforo_lote` (`CONCORRENCIA_LOTE`) — usada só por
/// `arquivos::docs_importar`, nunca pelo caminho de scan completo (que
/// continua 1 chamada de sidecar pro lote inteiro). Emite `lote:progresso`
/// a cada conclusão. `TIMEOUT_EXTRACAO` continua por chamada individual
/// (dentro de `rodar`), não dividido por N.
///
/// Cada tarefa deriva seu próprio `ExtracaoState`/`SqlitePool` a partir de um
/// `AppHandle` clonado (`app.state::<ExtracaoState>()`) em vez de carregar a
/// referência `estado: &ExtracaoState` recebida aqui — `tokio::spawn` exige
/// dados `'static`, e o `State<'_, _>` do Tauri é uma referência de tempo de
/// vida limitado à chamada atual.
pub(crate) async fn executar_lote_com_progresso(
    app: &AppHandle,
    db: &SqlitePool,
    estado: &ExtracaoState,
    arquivos: Vec<PathBuf>,
) -> Vec<Result<ExtracaoResultado, String>> {
    let total = arquivos.len();
    if total == 0 {
        return Vec::new();
    }

    let (raiz, senhas) = match preparar_lote(db, Arc::clone(&estado.cofre)).await {
        Ok((r, s)) => (Arc::new(r), s),
        Err(e) => return (0..total).map(|_| Err(e.clone())).collect(),
    };

    let contador = Arc::new(AtomicUsize::new(0));
    let semaforo = estado.semaforo_lote.clone();

    let mut tarefas = Vec::with_capacity(total);
    for caminho in arquivos {
        let app = app.clone();
        let db = db.clone();
        let semaforo = semaforo.clone();
        let contador = contador.clone();
        let raiz = Arc::clone(&raiz);
        let senhas = Arc::clone(&senhas);
        tarefas.push(tokio::spawn(async move {
            let Ok(_permissao) = semaforo.acquire().await else {
                return Err("semáforo de extração encerrado".into());
            };
            let estado = app.state::<ExtracaoState>();
            let resultado = executar_arquivo_unico(&app, &db, &estado, &raiz, &senhas, &caminho).await;

            let atual = contador.fetch_add(1, Ordering::SeqCst) + 1;
            let nome = caminho.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if let Err(e) = app.emit("lote:progresso", ProgressoLote { atual, total, arquivo: nome }) {
                tracing::warn!("falha ao emitir lote:progresso: {e}");
            }

            resultado
        }));
    }

    let mut resultados = Vec::with_capacity(total);
    for tarefa in tarefas {
        resultados.push(match tarefa.await {
            Ok(r) => r,
            Err(e) => Err(format!("tarefa de extração cancelada: {e}")),
        });
    }
    resultados
}

/// Fina camada de comando Tauri em cima de [`executar_logic`] — mesma convenção do
/// resto do app (`fn ..._logic` pura + wrapper `#[tauri::command]`).
#[tauri::command]
pub async fn pdf_extract_values(
    db: State<'_, Db>,
    estado: State<'_, ExtracaoState>,
    ano: Option<String>,
    mes: Option<String>,
) -> Result<ExtracaoResultado, String> {
    executar_logic(&db.0, &estado, ano, mes).await
}

#[derive(Debug, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatusExtracao {
    pub ok: bool,
    pub exe: Option<String>,
    pub versao: Option<String>,
    pub senha_pdf_falta: bool,
}

pub(crate) async fn tem_senha_pdf_pendente(pool: &SqlitePool) -> bool {
    sqlx::query_scalar::<_, i64>("SELECT 1 FROM valores_extraidos WHERE motivo IN (?, ?) LIMIT 1")
        .bind(senhas::MOTIVO_PROTEGIDO)
        .bind(senhas::MOTIVO_SENHA_INCORRETA)
        .fetch_optional(pool)
        .await
        .unwrap_or(None)
        .is_some()
}

/// Versão do extrator: a do último "pronto" (sem custo) ou, se nenhum worker
/// subiu ainda, um pedido `versao` — com teto de `TIMEOUT_STATUS` inclusive
/// para esperar vaga, já que o pool pode estar ocupado com uma varredura.
async fn versao_de(estado: &ExtracaoState) -> Option<String> {
    if let Some(versao) = estado.pool.versao_conhecida() {
        return Some(versao);
    }
    match tokio::time::timeout(TIMEOUT_STATUS, estado.pool.pedir(&Pedido::Versao, TIMEOUT_STATUS)).await {
        Ok(Ok(v)) => v.as_str().map(str::to_string),
        Ok(Err(e)) => {
            tracing::warn!("status sem versão: {e}");
            None
        }
        Err(_) => {
            tracing::warn!("status sem versão: extrator ocupado por mais de {}s", TIMEOUT_STATUS.as_secs());
            None
        }
    }
}

#[tauri::command]
pub async fn extracao_status(db: State<'_, Db>, estado: State<'_, ExtracaoState>) -> Result<StatusExtracao, String> {
    let senha_pdf_falta = tem_senha_pdf_pendente(&db.0).await;
    match versao_de(&estado).await {
        Some(versao) => Ok(StatusExtracao {
            ok: true,
            exe: Some("extrator_valores (embutido)".into()),
            versao: Some(versao),
            senha_pdf_falta,
        }),
        None => Ok(StatusExtracao { senha_pdf_falta, ..Default::default() }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool_migrado() -> SqlitePool {
        let pool =
            SqlitePoolOptions::new().connect("sqlite::memory:").await.expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    static TRAVA_TESTE_CACHE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test(flavor = "current_thread")]
    async fn b_cfg_4_tem_senha_pdf_pendente_detecta_motivos_de_senha() {
        let pool = pool_migrado().await;
        assert!(!tem_senha_pdf_pendente(&pool).await, "banco vazio nao tem senha pendente");

        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, arquivo, valor_centavos, confianca, motivo, tamanho_bytes, schema_extrator) \
             VALUES ('2025/contas/jan/fatura.pdf', 'fatura.pdf', 0, 'nenhuma', 'protegido por senha', 1000, 1)"
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(tem_senha_pdf_pendente(&pool).await, "fatura com 'protegido por senha' deve indicar pendencia");

        sqlx::query(
            "UPDATE valores_extraidos SET motivo = 'senha incorreta' WHERE chave_relativa = '2025/contas/jan/fatura.pdf'"
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(tem_senha_pdf_pendente(&pool).await, "fatura com 'senha incorreta' deve indicar pendencia");

        sqlx::query(
            "UPDATE valores_extraidos SET motivo = NULL, valor_centavos = 10000, confianca = 'alta' WHERE chave_relativa = '2025/contas/jan/fatura.pdf'"
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(!tem_senha_pdf_pendente(&pool).await, "fatura resolvida nao tem mais pendencia");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn descartar_remove_o_cache_temporario_sem_esperar_o_drop() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let cache = escrever_cache_temporario(&pool).await.expect("cache deve ser escrito");
        let caminho = cache.path().to_path_buf();
        assert!(caminho.exists());

        cache.descartar().await;

        assert!(!caminho.exists(), "descartar deve remover o JSON de valores do %TEMP%");
    }

    #[test]
    fn centavos_converte_reais_para_centavos_arredondando() {
        assert_eq!(centavos(Some(144.89)), Some(14489));
        assert_eq!(centavos(Some(0.1 + 0.2)), Some(30)); // ruído de float não sobrevive à conversão
        assert_eq!(centavos(Some(f64::NAN)), None);
        assert_eq!(centavos(Some(f64::INFINITY)), None);
        assert_eq!(centavos(Some(1e12)), None);
    }

    #[test]
    fn centavos_de_none_e_none() {
        assert_eq!(centavos(None), None);
    }

    #[test]
    fn propriedade_centavos_de_reais_fecha_exato() {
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
                let range = (max - min + 1) as u64;
                min + (self.next_u64() % range) as i64
            }
        }

        let bordas = [0, 1, 99, 100, 1_000_000_000, 100_000_000_000];
        for &b in &bordas {
            assert_eq!(centavos(Some(b as f64 / 100.0)), Some(b), "borda {b}");
        }

        let mut rng = Rng(42);
        for _ in 0..10_000 {
            let n = rng.gen_range(0, 100_000_000_000);
            assert_eq!(centavos(Some(n as f64 / 100.0)), Some(n));
        }
    }

    #[test]
    fn deserializa_entrada_do_extrator_com_campos_completos() {
        let json = r#"{"valor": 144.89, "confianca": "alta", "vencimento": "2025-08-10",
                        "descontoValor": null, "descontoAte": null, "motivo": "ok",
                        "tamanho": 12345, "arquivo": "fatura.pdf", "schemaExtrator": 3}"#;
        let e: EntradaExtrator = serde_json::from_str(json).unwrap();
        assert_eq!(e.valor, Some(144.89));
        assert_eq!(e.confianca, "alta");
        assert_eq!(e.schema_extrator, 3);
    }

    #[test]
    fn deserializa_entrada_do_extrator_com_campos_de_holerite() {
        let json = r#"{"valor": null, "confianca": "alta", "vencimento": null,
                        "descontoValor": null, "descontoAte": null, "motivo": "ok",
                        "tamanho": 12345, "arquivo": "holerite.pdf", "schemaExtrator": 10,
                        "liquidoCentavos": 700000, "mesReferencia": "05", "anoReferencia": "2026"}"#;
        let e: EntradaExtrator = serde_json::from_str(json).unwrap();
        assert_eq!(e.liquido_centavos, Some(700000));
        assert_eq!(e.mes_referencia.as_deref(), Some("05"));
        assert_eq!(e.ano_referencia.as_deref(), Some("2026"));
    }

    #[tokio::test]
    async fn gravar_valores_insere_e_depois_atualiza_sem_apagar_outras_chaves() {
        let pool = pool_migrado().await;

        let mut lote1 = HashMap::new();
        lote1.insert(
            "2025/contas/jan/fatura-agua.pdf".to_string(),
            EntradaExtrator {
                valor: Some(50.0),
                confianca: "alta".into(),
                vencimento: None,
                desconto_valor: None,
                desconto_ate: None,
                motivo: None,
                tamanho: 100,
                arquivo: "fatura-agua.pdf".into(),
                schema_extrator: 3,
                faixas: None,
                data_pagamento: None,
                destinatario: None,
                liquido_centavos: None,
                mes_referencia: None,
                ano_referencia: None,
                meses_do_informe: None,
                decomposicao: Default::default(),
                sentido: None,
            },
        );
        gravar_valores(&pool, &lote1).await.unwrap();

        let mut lote2 = HashMap::new();
        lote2.insert(
            "2025/contas/fev/fatura-luz.pdf".to_string(),
            EntradaExtrator {
                valor: Some(80.0),
                confianca: "alta".into(),
                vencimento: None,
                desconto_valor: None,
                desconto_ate: None,
                motivo: None,
                tamanho: 200,
                arquivo: "fatura-luz.pdf".into(),
                schema_extrator: 3,
                faixas: None,
                data_pagamento: None,
                destinatario: None,
                liquido_centavos: None,
                mes_referencia: None,
                ano_referencia: None,
                meses_do_informe: None,
                decomposicao: Default::default(),
                sentido: None,
            },
        );
        gravar_valores(&pool, &lote2).await.unwrap();

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 2, "gravar um segundo mês não deve apagar o primeiro");

        let agua: Option<i64> =
            sqlx::query_scalar("SELECT valor_centavos FROM valores_extraidos WHERE chave_relativa = ?")
                .bind("2025/contas/jan/fatura-agua.pdf")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(agua, Some(5000));
    }

    #[tokio::test]
    async fn gravar_valores_upsert_atualiza_a_mesma_chave_sem_duplicar() {
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert(
            "2025/contas/jan/fatura-agua.pdf".to_string(),
            EntradaExtrator {
                valor: Some(50.0),
                confianca: "baixa".into(),
                vencimento: None,
                desconto_valor: None,
                desconto_ate: None,
                motivo: None,
                tamanho: 100,
                arquivo: "fatura-agua.pdf".into(),
                schema_extrator: 3,
                faixas: None,
                data_pagamento: None,
                destinatario: None,
                liquido_centavos: None,
                mes_referencia: None,
                ano_referencia: None,
                meses_do_informe: None,
                decomposicao: Default::default(),
                sentido: None,
            },
        );
        gravar_valores(&pool, &lote).await.unwrap();

        lote.get_mut("2025/contas/jan/fatura-agua.pdf").unwrap().valor = Some(55.0);
        lote.get_mut("2025/contas/jan/fatura-agua.pdf").unwrap().confianca = "alta".to_string();
        gravar_valores(&pool, &lote).await.unwrap();

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&pool).await.unwrap();
        assert_eq!(total, 1);

        let (valor, confianca): (Option<i64>, String) =
            sqlx::query_as("SELECT valor_centavos, confianca FROM valores_extraidos WHERE chave_relativa = ?")
                .bind("2025/contas/jan/fatura-agua.pdf")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(valor, Some(5500));
        assert_eq!(confianca, "alta");
    }

    const ENTRADA_COM_FAIXAS: &str = r#"{"valor": 1554.59, "confianca": "alta", "vencimento": "2025-08-15",
        "descontoValor": null, "descontoAte": null, "motivo": "ok", "tamanho": 10, "arquivo": "aluguel.pdf",
        "schemaExtrator": 5, "dataPagamento": null,
        "faixas": [{"ate": "2025-08-15", "valor": 1554.59, "tipo": "normal"},
                   {"ate": "2025-10-13", "valor": 1710.04, "tipo": "encargo",
                    "regra": {"multaBp": 1000, "jurosMesBp": 100, "jurosDia": 0.51}}]}"#;

    #[test]
    fn faixas_do_extrator_viram_centavos_e_entrada_antiga_fica_sem_faixas() {
        let e: EntradaExtrator = serde_json::from_str(ENTRADA_COM_FAIXAS).unwrap();
        let faixas = faixas_em_centavos(e.faixas.as_deref()).unwrap();
        assert_eq!(faixas[1].valor_centavos, 171004);
        assert_eq!(faixas[1].tipo, TipoFaixa::Encargo);
        let regra = faixas[1].regra.as_ref().unwrap();
        assert_eq!((regra.multa_bp, regra.juros_mes_bp, regra.juros_dia_centavos), (Some(1000), Some(100), Some(51)));

        let antiga: EntradaExtrator = serde_json::from_str(
            r#"{"valor": 1.0, "confianca": "alta", "tamanho": 1, "arquivo": "a.pdf", "schemaExtrator": 4}"#,
        )
        .unwrap();
        assert!(antiga.faixas.is_none() && antiga.data_pagamento.is_none());
    }

    #[tokio::test]
    async fn gravar_valores_guarda_faixas_em_centavos_e_data_de_pagamento() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut comprovante = entrada_minima(5);
        comprovante.data_pagamento = Some("2025-10-14".into());
        let mut lote = HashMap::new();
        lote.insert(
            "2025/contas/ago/boleto aluguel ago25.pdf".to_string(),
            serde_json::from_str(ENTRADA_COM_FAIXAS).unwrap(),
        );
        lote.insert("2025/contas/out/aluguel pago.pdf".to_string(), comprovante);
        gravar_valores(&pool, &lote).await.unwrap();

        let (json, pago): (Option<String>, Option<String>) = sqlx::query_as(
            "SELECT faixas_json, data_pagamento FROM valores_extraidos WHERE chave_relativa = '2025/contas/ago/boleto aluguel ago25.pdf'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(pago.is_none());
        let faixas = faixas::de_json(json.as_deref()).unwrap();
        assert_eq!(faixas[0].valor_centavos, 155459);
        assert_eq!(faixas[1].ate.as_deref(), Some("2025-10-13"));

        let pago: Option<String> = sqlx::query_scalar(
            "SELECT data_pagamento FROM valores_extraidos WHERE chave_relativa = '2025/contas/out/aluguel pago.pdf'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(pago.as_deref(), Some("2025-10-14"));

        // O --cache devolve as faixas no formato do extrator (reais), senão
        // um arquivo reaproveitado por tamanho voltaria sem faixas.
        let caminho = escrever_cache_temporario(&pool).await.unwrap();
        let de_volta: HashMap<String, EntradaExtrator> =
            serde_json::from_str(&std::fs::read_to_string(&caminho).unwrap()).unwrap();
        std::fs::remove_file(&caminho).unwrap();
        let original: EntradaExtrator = serde_json::from_str(ENTRADA_COM_FAIXAS).unwrap();
        assert_eq!(de_volta["2025/contas/ago/boleto aluguel ago25.pdf"].faixas, original.faixas);
        assert_eq!(de_volta["2025/contas/out/aluguel pago.pdf"].data_pagamento.as_deref(), Some("2025-10-14"));
    }

    #[tokio::test]
    async fn escrever_cache_temporario_gera_json_valido_e_roundtrip_do_schema() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert(
            "2025/contas/jan/fatura-agua.pdf".to_string(),
            EntradaExtrator {
                valor: Some(50.0),
                confianca: "alta".into(),
                vencimento: Some("2025-01-10".into()),
                desconto_valor: None,
                desconto_ate: None,
                motivo: Some("ok".into()),
                tamanho: 100,
                arquivo: "fatura-agua.pdf".into(),
                schema_extrator: 3,
                faixas: None,
                data_pagamento: None,
                destinatario: None,
                liquido_centavos: None,
                mes_referencia: None,
                ano_referencia: None,
                meses_do_informe: None,
                decomposicao: Default::default(),
                sentido: None,
            },
        );
        gravar_valores(&pool, &lote).await.unwrap();

        let caminho = escrever_cache_temporario(&pool).await.unwrap();
        let texto = std::fs::read_to_string(&caminho).unwrap();
        let de_volta: HashMap<String, EntradaExtrator> = serde_json::from_str(&texto).unwrap();

        assert_eq!(de_volta["2025/contas/jan/fatura-agua.pdf"].valor, Some(50.0));
        assert_eq!(de_volta["2025/contas/jan/fatura-agua.pdf"].schema_extrator, 3);

        std::fs::remove_file(&caminho).unwrap();
    }

    fn entrada_minima(tamanho: i64) -> EntradaExtrator {
        EntradaExtrator {
            valor: Some(10.0),
            confianca: "alta".into(),
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            motivo: None,
            tamanho,
            arquivo: "x.pdf".into(),
            liquido_centavos: None,
            mes_referencia: None,
            ano_referencia: None,
            meses_do_informe: None,
            decomposicao: Default::default(),
            sentido: None,
            schema_extrator: 3,
            faixas: None,
            data_pagamento: None,
            destinatario: None,
        }
    }

    async fn linha(pool: &SqlitePool, chave: &str) -> Option<(Option<i64>, String)> {
        sqlx::query_as("SELECT valor_centavos, confianca FROM valores_extraidos WHERE chave_relativa = ?")
            .bind(chave)
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn varredura_nao_passa_por_cima_do_que_mudou_enquanto_rodava() {
        let pool = pool_migrado().await;
        let (caixa, confirmado) = ("caixa de entrada/img-2.jpg", "2026/contas/out/alimentação/pão pago.jpg");
        let (conta, nova) = ("2026/contas/out/luz.pdf", "2026/contas/out/agua.pdf");
        let antes = HashMap::from([(caixa.to_string(), entrada_minima(1)), (conta.to_string(), entrada_minima(5))]);
        gravar_valores(&pool, &antes).await.unwrap();
        // O retrato só considera "antes" o que tem `atualizado_em` estritamente menor: sem a pausa,
        // gravar e retratar caem no mesmo milissegundo e o teste vira sorteio.
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let retrato = retratar(&pool).await.unwrap();

        // Enquanto o Python lê: o usuário confirma IMG-2 (chave nova, valor dele).
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        sqlx::query(
            "UPDATE valores_extraidos SET chave_relativa = ?, valor_centavos = 1990, confianca = 'alta', \
             atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE chave_relativa = ?",
        )
        .bind(confirmado)
        .bind(caixa)
        .execute(&pool)
        .await
        .unwrap();

        // O Python devolve o cache herdado (a chave velha da caixa) e relê o arquivo confirmado.
        let saida = HashMap::from([
            (caixa.to_string(), entrada_minima(1)),
            (confirmado.to_string(), entrada_minima(1)),
            (conta.to_string(), EntradaExtrator { valor: Some(20.0), ..entrada_minima(5) }),
            (nova.to_string(), entrada_minima(7)),
        ]);
        gravar_varredura(&pool, &saida, &retrato).await.unwrap();

        assert_eq!(linha(&pool, confirmado).await, Some((Some(1990), "alta".into())), "o valor do usuário fica");
        assert_eq!(linha(&pool, caixa).await, None, "a chave que saiu durante a varredura não volta");
        assert_eq!(linha(&pool, conta).await, Some((Some(2000), "alta".into())), "o resto atualiza");
        assert_eq!(linha(&pool, nova).await, Some((Some(1000), "alta".into())), "arquivo novo entra");
    }

    #[tokio::test]
    async fn gravar_valores_guarda_destinatario() {
        let pool = pool_migrado().await;
        let mut e = entrada_minima(10);
        e.destinatario = Some("IFOOD.COM".into());
        gravar_valores(&pool, &HashMap::from([("caixa de entrada/a.jpg".to_string(), e)])).await.unwrap();
        let d: Option<String> = sqlx::query_scalar(
            "SELECT destinatario FROM valores_extraidos WHERE chave_relativa = 'caixa de entrada/a.jpg'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(d.as_deref(), Some("IFOOD.COM"));
    }

    #[tokio::test]
    async fn escrever_cache_temporario_leva_destinatario() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut e = entrada_minima(10);
        e.destinatario = Some("Padaria".into());
        gravar_valores(&pool, &HashMap::from([("k.jpg".to_string(), e)])).await.unwrap();
        let tmp = escrever_cache_temporario(&pool).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&std::fs::read(tmp.path()).unwrap()).unwrap();
        assert_eq!(json["k.jpg"]["destinatario"], "Padaria");
        tmp.descartar().await;
    }

    #[tokio::test]
    async fn calcular_vivos_lista_so_arquivos_que_existem_de_verdade() {
        let raiz = tempfile::tempdir().unwrap();
        let dir = raiz.path().join("2025").join("Contas").join("JAN");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fatura-agua.pdf"), b"conteudo").unwrap();

        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let vivos = calcular_vivos(&pool, raiz.path()).await.unwrap();

        assert_eq!(vivos, HashSet::from(["2025/contas/jan/fatura-agua.pdf".to_string()]));
    }

    #[tokio::test]
    async fn calcular_vivos_inclui_a_caixa_e_subpastas() {
        let raiz = tempfile::tempdir().unwrap();
        let mes = raiz.path().join("2026").join("Contas").join("OUT");
        std::fs::create_dir_all(mes.join("Alimentação")).unwrap();
        std::fs::write(mes.join("Alimentação").join("iFood pago.jpg"), b"x").unwrap();
        let caixa = raiz.path().join(crate::caixa_entrada::PASTA_CAIXA);
        std::fs::create_dir_all(caixa.join("pasta")).unwrap();
        std::fs::write(caixa.join("IMG-1.jpg"), b"x").unwrap();

        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let vivos = calcular_vivos(&pool, raiz.path()).await.unwrap();

        assert_eq!(
            vivos,
            HashSet::from([
                "2026/contas/out/alimentação/ifood pago.jpg".to_string(),
                "caixa de entrada/img-1.jpg".to_string(),
            ])
        );
    }

    #[tokio::test]
    async fn podar_fantasmas_remove_so_chave_ausente_da_lista_de_vivos() {
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("2025/contas/jan/existe.pdf".to_string(), entrada_minima(1));
        lote.insert("2025/contas/jan/apagado.pdf".to_string(), entrada_minima(2));
        gravar_valores(&pool, &lote).await.unwrap();

        let snapshot: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&pool).await.unwrap();
        let vivos = HashSet::from(["2025/contas/jan/existe.pdf".to_string()]);
        let removidas = podar_fantasmas(&pool, &snapshot, &vivos).await.unwrap();

        assert_eq!(removidas, 1);
        let restantes: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&pool).await.unwrap();
        assert_eq!(restantes, vec!["2025/contas/jan/existe.pdf".to_string()]);
    }

    #[tokio::test]
    async fn podar_fantasmas_sem_nada_pra_remover_e_no_op() {
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("2025/contas/jan/existe.pdf".to_string(), entrada_minima(1));
        gravar_valores(&pool, &lote).await.unwrap();

        let snapshot: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&pool).await.unwrap();
        let vivos = HashSet::from(["2025/contas/jan/existe.pdf".to_string()]);
        let removidas = podar_fantasmas(&pool, &snapshot, &vivos).await.unwrap();

        assert_eq!(removidas, 0);
    }

    #[test]
    fn progresso_lote_serializa_em_camel_case() {
        let payload = ProgressoLote { atual: 2, total: 5, arquivo: "fatura.pdf".into() };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json, serde_json::json!({"atual": 2, "total": 5, "arquivo": "fatura.pdf"}));
    }

    /// Fecha o risco #1 do plano da Fase B ("3 processos simultâneos pode
    /// estourar RAM") na parte que dá pra testar sem o sidecar real: o
    /// semáforo de fato nunca deixa mais de `CONCORRENCIA_LOTE` tarefas
    /// dentro da seção crítica ao mesmo tempo, mesmo disparando mais tarefas
    /// do que isso de uma vez.
    #[tokio::test]
    async fn semaforo_lote_nunca_deixa_mais_de_n_tarefas_concorrentes() {
        let semaforo = Arc::new(tokio::sync::Semaphore::new(CONCORRENCIA_LOTE));
        let em_andamento = Arc::new(AtomicUsize::new(0));
        let pico = Arc::new(AtomicUsize::new(0));

        let mut tarefas = Vec::new();
        for _ in 0..(CONCORRENCIA_LOTE * 2 - 1) {
            let semaforo = semaforo.clone();
            let em_andamento = em_andamento.clone();
            let pico = pico.clone();
            tarefas.push(tokio::spawn(async move {
                let _permissao = semaforo.acquire().await.unwrap();
                let atual = em_andamento.fetch_add(1, Ordering::SeqCst) + 1;
                pico.fetch_max(atual, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(20)).await;
                em_andamento.fetch_sub(1, Ordering::SeqCst);
            }));
        }
        for t in tarefas {
            t.await.unwrap();
        }

        assert_eq!(pico.load(Ordering::SeqCst), CONCORRENCIA_LOTE);
    }

    // 4.1 ────────────────────────────────────────────────────────────────────
    /// Confirma que `gravar_valores` persiste N entradas num único commit
    /// transacional: todas devem estar visíveis após a chamada, mesmo que
    /// sejam chaves diferentes (não um único UPSERT).
    #[tokio::test]
    async fn gravar_valores_em_batch_persiste_todas_as_entradas() {
        let pool = pool_migrado().await;
        let n = 5usize;
        let mut lote = HashMap::new();
        for i in 0..n {
            lote.insert(format!("2025/contas/jan/arquivo{i}.pdf"), entrada_minima(i as i64 + 1));
        }

        gravar_valores(&pool, &lote).await.expect("gravar_valores deve persistir sem erro");

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&pool).await.unwrap();
        assert_eq!(count, n as i64, "todas as {n} entradas devem estar no banco após o batch");
    }

    // 4.2 ────────────────────────────────────────────────────────────────────
    /// Confirma que `gravar_valores` é idempotente (UPSERT): chamar duas
    /// vezes com o mesmo lote não duplica as linhas.
    #[tokio::test]
    async fn gravar_valores_em_batch_e_idempotente() {
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("2025/contas/jan/fatura.pdf".to_string(), entrada_minima(42));

        gravar_valores(&pool, &lote).await.unwrap();
        gravar_valores(&pool, &lote).await.unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 1, "UPSERT deve resultar em exatamente 1 linha, mesmo após 2 chamadas");
    }

    // 4.1 (atomicidade) ──────────────────────────────────────────────────────
    /// Confirma que `gravar_valores` é tudo-ou-nada: se uma chave falhar,
    /// o rollback da transação não deixa lixo das outras no banco.
    #[tokio::test]
    async fn gravar_valores_e_tudo_ou_nada() {
        let pool = pool_migrado().await;
        sqlx::query(
            "CREATE TRIGGER falha_teste BEFORE INSERT ON valores_extraidos \
             WHEN NEW.chave_relativa = 'quebra.pdf' BEGIN SELECT RAISE(ABORT, 'teste'); END;",
        )
        .execute(&pool)
        .await
        .unwrap();

        let mut lote = HashMap::new();
        lote.insert("valido1.pdf".to_string(), entrada_minima(10));
        lote.insert("valido2.pdf".to_string(), entrada_minima(20));
        lote.insert("quebra.pdf".to_string(), entrada_minima(30));

        let res = gravar_valores(&pool, &lote).await;
        assert!(res.is_err(), "deve falhar por causa do trigger");

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 0, "nenhuma linha deve ter sido gravada se o lote falhou");
    }

    // 4.3 ────────────────────────────────────────────────────────────────────
    /// Confirma que `podar_fantasmas` remove órfãos em transação atômica.
    #[tokio::test]
    async fn podar_fantasmas_em_transacao_remove_orfaos() {
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("vivo.pdf".to_string(), entrada_minima(100));
        lote.insert("morto.pdf".to_string(), entrada_minima(200));
        gravar_valores(&pool, &lote).await.unwrap();

        let snapshot: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&pool).await.unwrap();
        let mut vivos = HashSet::new();
        vivos.insert("vivo.pdf".to_string());

        let removidas = podar_fantasmas(&pool, &snapshot, &vivos).await.unwrap();
        assert_eq!(removidas, 1);

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM valores_extraidos").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn escopo_sem_ano_vira_varredura_completa_mesmo_com_mes() {
        assert_eq!(escopo_varredura(None, Some("DEZ".into())), (None, None));
        assert_eq!(escopo_varredura(Some("2025".into()), None), (Some("2025".into()), None));
        assert_eq!(
            escopo_varredura(Some("2025".into()), Some("DEZ".into())),
            (Some("2025".into()), Some("DEZ".into()))
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn calcular_vivos_roda_com_runtime_livre() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let raiz = tempfile::tempdir().unwrap();
        let sub = raiz.path().join("2026").join("Contas").join("JAN");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("fatura-agua.pdf"), b"fake").unwrap();

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;

        let (res, batidas) =
            crate::concorrencia::batidas_durante(async { calcular_vivos(&pool, raiz.path()).await }).await;
        let terminou = std::time::Instant::now();

        let vivos = res.expect("calcular_vivos deve funcionar");
        assert_eq!(vivos.len(), 1);

        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");

        presas.devolver().await;
        assert!(batidas >= 5, "runtime livre durante calcular_vivos (teve {batidas} batidas)");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn calcular_vivos_com_seis_chamadas_simultaneas() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let raiz = tempfile::tempdir().unwrap();
        let sub = raiz.path().join("2026").join("Contas").join("JAN");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("fatura-agua.pdf"), b"fake").unwrap();

        let mut tarefas = Vec::new();
        for _ in 0..6 {
            let p = pool.clone();
            let r = raiz.path().to_path_buf();
            tarefas.push(tokio::spawn(async move { calcular_vivos(&p, &r).await }));
        }

        for t in tarefas {
            let res = t.await.unwrap();
            let vivos = res.expect("calcular_vivos deve funcionar");
            assert_eq!(vivos.len(), 1);
        }
    }

    #[tokio::test]
    async fn lote_le_senhas_uma_vez() {
        use crate::extracao::senhas::tests::CofreMemoria;

        let pool = pool_migrado().await;
        let cofre = Arc::new(CofreMemoria::default());
        // Cadastra M = 2 emissores com senhas
        let _ =
            senhas::salvar(&pool, cofre.clone(), None, "Claro", "claro", senhas::SegredoPdf::de("s1")).await.unwrap();
        let _ =
            senhas::salvar(&pool, cofre.clone(), None, "Light", "light", senhas::SegredoPdf::de("s2")).await.unwrap();

        crate::caminhos::gravar_config(&pool, "raiz_documentos", "C:/docs").await.unwrap();

        let arquivos = vec![
            PathBuf::from("C:/docs/2026/Contas/JAN/Fatura Claro JAN26.pdf"),
            PathBuf::from("C:/docs/2026/Contas/JAN/Fatura Light JAN26.pdf"),
            PathBuf::from("C:/docs/2026/Contas/JAN/Fatura Água JAN26.pdf"),
            PathBuf::from("C:/docs/2026/Contas/JAN/Fatura Claro 2 JAN26.pdf"),
            PathBuf::from("C:/docs/2026/Contas/JAN/Fatura Light 2 JAN26.pdf"),
        ];
        assert_eq!(arquivos.len(), 5);

        // Prepara lote 1 vez
        let (raiz, senhas) = preparar_lote(&pool, Arc::clone(&cofre) as Arc<dyn senhas::CofreSenhas>).await.unwrap();
        assert_eq!(raiz, "C:/docs");
        assert_eq!(senhas.len(), 2);

        // 5 arquivos processados individualmente usando as senhas e raiz preparadas
        let mut filtrados = Vec::new();
        for arq in &arquivos {
            let s = senhas::filtrar_para_arquivo(&senhas, arq);
            filtrados.push(s);
        }

        // Cofre lido M vezes (2 vezes), NÃO 5xM (10 vezes)
        assert_eq!(cofre.leituras.load(std::sync::atomic::Ordering::SeqCst), 2);

        // Verifica que o filtro por arquivo funcionou corretamente
        assert_eq!(filtrados[0].len(), 1);
        assert_eq!(filtrados[0][0].padrao, "claro");
        assert_eq!(filtrados[1].len(), 1);
        assert_eq!(filtrados[1][0].padrao, "light");
        assert_eq!(filtrados[2].len(), 0);
    }

    #[tokio::test]
    async fn poda_nao_apaga_chave_inserida_depois_do_snapshot() {
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("2025/contas/jan/antigo_vivo.pdf".to_string(), entrada_minima(1));
        lote.insert("2025/contas/jan/antigo_morto.pdf".to_string(), entrada_minima(2));
        gravar_valores(&pool, &lote).await.unwrap();

        // Snapshot inicial contém antigo_vivo e antigo_morto
        let snapshot: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&pool).await.unwrap();
        assert_eq!(snapshot.len(), 2);

        // Chave nova é inserida DEPOIS do snapshot
        let mut novo_lote = HashMap::new();
        novo_lote.insert("2025/contas/jan/inserido_depois.pdf".to_string(), entrada_minima(3));
        gravar_valores(&pool, &novo_lote).await.unwrap();

        // O disco só tem antigo_vivo (inserido_depois não está em vivos!)
        let vivos = HashSet::from(["2025/contas/jan/antigo_vivo.pdf".to_string()]);

        // Executa a poda com o snapshot
        let removidas = podar_fantasmas(&pool, &snapshot, &vivos).await.unwrap();
        assert_eq!(removidas, 1);

        // antigo_morto foi removido; antigo_vivo sobreviveu;
        // e inserido_depois DEVE sobreviver porque não estava no snapshot!
        let restantes: HashSet<String> = sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .collect();

        assert!(restantes.contains("2025/contas/jan/antigo_vivo.pdf"));
        assert!(
            restantes.contains("2025/contas/jan/inserido_depois.pdf"),
            "chave inserida depois do snapshot sobreviveu"
        );
        assert!(!restantes.contains("2025/contas/jan/antigo_morto.pdf"), "chave morta foi podada");
    }

    #[tokio::test]
    async fn executar_nao_deixa_cache_temporario_em_erro_de_senha() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        use crate::extracao::senhas::CofreSenhas;

        struct CofreQueFalha;
        impl CofreSenhas for CofreQueFalha {
            fn gravar(&self, _id: &str, _senha: &senhas::SegredoPdf) -> Result<(), String> {
                Ok(())
            }
            fn ler(&self, _id: &str) -> Result<Option<senhas::SegredoPdf>, String> {
                Err("chave de cofre inacessível proposital".into())
            }
            fn apagar(&self, _id: &str) -> Result<(), String> {
                Ok(())
            }
        }

        let pool = pool_migrado().await;
        // Cadastra um emissor para exigir leitura do cofre
        senhas::salvar(
            &pool,
            Arc::new(senhas::tests::CofreMemoria::default()),
            None,
            "Claro",
            "claro",
            senhas::SegredoPdf::de("x"),
        )
        .await
        .unwrap();

        crate::caminhos::gravar_config(&pool, "raiz_documentos", "C:/docs").await.unwrap();

        let estado = ExtracaoState { cofre: Arc::new(CofreQueFalha), ..Default::default() };

        let contagem_arquivos_cache = || {
            let temp_dir = std::env::temp_dir();
            std::fs::read_dir(&temp_dir)
                .unwrap()
                .filter_map(|e| e.ok())
                .filter(|e| {
                    e.file_name().to_str().map(|n| n.starts_with("planejador-cache-extracao-")).unwrap_or(false)
                })
                .count()
        };

        let antes = contagem_arquivos_cache();

        let res = executar_logic(&pool, &estado, None, None).await;
        assert!(res.is_err());

        let depois = contagem_arquivos_cache();
        assert_eq!(antes, depois, "nenhum arquivo de cache deve sobrar no temp em erro de senha");

        // Valida também que o Drop de CacheTmp remove o arquivo mesmo em saída precoce
        let cache_tmp = escrever_cache_temporario(&pool).await.unwrap();
        let path = cache_tmp.path().to_path_buf();
        assert!(path.exists());
        drop(cache_tmp);
        assert!(!path.exists(), "CacheTmp drop deve remover o arquivo do disco");
    }

    #[tokio::test]
    async fn escrever_cache_temporario_inclui_liquido_mes_e_ano_referencia() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, vencimento, \
             desconto_valor_centavos, desconto_ate, tamanho_bytes, schema_extrator, arquivo, faixas_json, \
             data_pagamento, destinatario, liquido_centavos, mes_referencia, ano_referencia) \
             VALUES ('subs/holerite.pdf', NULL, 'alta', 'ok', NULL, NULL, NULL, 100, 10, 'holerite.pdf', NULL, \
             NULL, NULL, 700000, '05', '2026')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let cache_tmp = escrever_cache_temporario(&pool).await.unwrap();
        let conteudo = std::fs::read_to_string(cache_tmp.path()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&conteudo).unwrap();
        let entrada = &json["subs/holerite.pdf"];

        assert_eq!(entrada["liquidoCentavos"], 700000);
        assert_eq!(entrada["mesReferencia"], "05");
        assert_eq!(entrada["anoReferencia"], "2026");
    }

    #[tokio::test]
    async fn gravar_guarda_e_atualiza_campos_de_holerite() {
        let pool = pool_migrado().await;
        let chave = "subs/holerite.pdf".to_string();
        let mut lote1 = HashMap::new();
        lote1.insert(
            chave.clone(),
            EntradaExtrator {
                valor: None,
                confianca: "alta".into(),
                vencimento: None,
                desconto_valor: None,
                desconto_ate: None,
                motivo: None,
                tamanho: 100,
                arquivo: "holerite.pdf".into(),
                liquido_centavos: Some(700000),
                mes_referencia: Some("05".into()),
                ano_referencia: Some("2026".into()),
                meses_do_informe: None,
                decomposicao: Default::default(),
                sentido: None,
                schema_extrator: 10,
                faixas: None,
                data_pagamento: None,
                destinatario: None,
            },
        );

        gravar(&pool, &lote1, None).await.unwrap();

        type Linha = (Option<i64>, Option<String>, Option<String>);
        let (liq, mes, ano): Linha = sqlx::query_as(
            "SELECT liquido_centavos, mes_referencia, ano_referencia FROM valores_extraidos WHERE chave_relativa = ?",
        )
        .bind(&chave)
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(liq, Some(700000));
        assert_eq!(mes.as_deref(), Some("05"));
        assert_eq!(ano.as_deref(), Some("2026"));

        let mut lote2 = HashMap::new();
        lote2.insert(
            chave.clone(),
            EntradaExtrator {
                valor: None,
                confianca: "alta".into(),
                vencimento: None,
                desconto_valor: None,
                desconto_ate: None,
                motivo: None,
                tamanho: 100,
                arquivo: "holerite.pdf".into(),
                liquido_centavos: Some(710000),
                mes_referencia: Some("06".into()),
                ano_referencia: Some("2026".into()),
                meses_do_informe: None,
                decomposicao: Default::default(),
                sentido: None,
                schema_extrator: 10,
                faixas: None,
                data_pagamento: None,
                destinatario: None,
            },
        );

        gravar(&pool, &lote2, None).await.unwrap();

        let (liq2, mes2, ano2): Linha = sqlx::query_as(
            "SELECT liquido_centavos, mes_referencia, ano_referencia FROM valores_extraidos WHERE chave_relativa = ?",
        )
        .bind(&chave)
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(liq2, Some(710000));
        assert_eq!(mes2.as_deref(), Some("06"));
        assert_eq!(ano2.as_deref(), Some("2026"));
    }

    const JSON_INFORME: &str = r#"{"valor": null, "confianca": "alta", "vencimento": null,
        "descontoValor": null, "descontoAte": null, "motivo": "ok", "tamanho": 100, "arquivo": "informe.pdf",
        "schemaExtrator": 11, "mesesDoInforme": [
            {"mesReferencia": "01", "anoReferencia": "2026", "liquidoCentavos": 610000},
            {"mesReferencia": "02", "anoReferencia": "2026", "liquidoCentavos": 620000}]}"#;

    #[test]
    fn deserializa_entrada_com_meses_do_informe_e_antiga_fica_sem_eles() {
        let e: EntradaExtrator = serde_json::from_str(JSON_INFORME).unwrap();
        let meses = e.meses_do_informe.unwrap();
        assert_eq!(meses.len(), 2);
        assert_eq!((meses[1].mes_referencia.as_str(), meses[1].liquido_centavos), ("02", 620000));

        let antiga: EntradaExtrator = serde_json::from_str(
            r#"{"valor": 1.0, "confianca": "alta", "tamanho": 1, "arquivo": "a.pdf", "schemaExtrator": 10}"#,
        )
        .unwrap();
        assert!(antiga.meses_do_informe.is_none());
    }

    async fn meses_gravados(pool: &SqlitePool, chave: &str) -> Option<String> {
        sqlx::query_scalar("SELECT meses_informe FROM valores_extraidos WHERE chave_relativa = ?")
            .bind(chave)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn gravar_guarda_os_meses_do_informe_e_a_leitura_nova_substitui_a_velha() {
        let pool = pool_migrado().await;
        let chave = "subs/informe.pdf".to_string();
        let mut lote = HashMap::new();
        lote.insert(chave.clone(), serde_json::from_str::<EntradaExtrator>(JSON_INFORME).unwrap());
        gravar(&pool, &lote, None).await.unwrap();

        let lidos: Vec<MesDoInforme> =
            serde_json::from_str(&meses_gravados(&pool, &chave).await.expect("meses gravados")).unwrap();
        assert_eq!(lidos.len(), 2);
        assert_eq!(lidos[0].liquido_centavos, 610000);

        lote.get_mut(&chave).unwrap().meses_do_informe = Some(Vec::new());
        gravar(&pool, &lote, None).await.unwrap();
        assert_eq!(
            meses_gravados(&pool, &chave).await.as_deref(),
            Some("[]"),
            "releitura sem mês legível troca a lista, não mantém a velha"
        );

        lote.get_mut(&chave).unwrap().meses_do_informe = None;
        gravar(&pool, &lote, None).await.unwrap();
        assert_eq!(meses_gravados(&pool, &chave).await, None);
    }

    #[tokio::test]
    async fn escrever_cache_temporario_leva_os_meses_do_informe_de_volta_ao_python() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("subs/informe.pdf".to_string(), serde_json::from_str::<EntradaExtrator>(JSON_INFORME).unwrap());
        gravar(&pool, &lote, None).await.unwrap();

        let cache_tmp = escrever_cache_temporario(&pool).await.unwrap();
        let conteudo = std::fs::read_to_string(cache_tmp.path()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&conteudo).unwrap();
        let meses = &json["subs/informe.pdf"]["mesesDoInforme"];

        assert_eq!(meses.as_array().map(Vec::len), Some(2));
        assert_eq!(meses[0]["liquidoCentavos"], 610000);
        assert_eq!(meses[1]["mesReferencia"], "02");
    }

    const JSON_COMPROVANTE_RECEBIDO: &str = r#"{"valor": 123.45, "confianca": "alta", "tamanho": 100,
        "arquivo": "pix.jpg", "schemaExtrator": 12, "sentido": "recebido", "destinatario": "Fulano de Tal"}"#;

    #[test]
    fn deserializa_entrada_com_sentido_e_antiga_fica_none() {
        let e: EntradaExtrator = serde_json::from_str(JSON_COMPROVANTE_RECEBIDO).unwrap();
        assert_eq!(e.sentido.as_deref(), Some("recebido"));

        let antiga: EntradaExtrator = serde_json::from_str(
            r#"{"valor": 1.0, "confianca": "alta", "tamanho": 1, "arquivo": "a.pdf", "schemaExtrator": 11}"#,
        )
        .unwrap();
        assert!(antiga.sentido.is_none());
    }

    async fn sentido_gravado(pool: &SqlitePool, chave: &str) -> Option<String> {
        sqlx::query_scalar("SELECT sentido FROM valores_extraidos WHERE chave_relativa = ?")
            .bind(chave)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn gravar_guarda_o_sentido_e_a_leitura_nova_substitui_a_velha() {
        let pool = pool_migrado().await;
        let chave = "caixa/pix.jpg".to_string();
        let mut lote = HashMap::new();
        lote.insert(chave.clone(), serde_json::from_str::<EntradaExtrator>(JSON_COMPROVANTE_RECEBIDO).unwrap());
        gravar(&pool, &lote, None).await.unwrap();

        assert_eq!(sentido_gravado(&pool, &chave).await.as_deref(), Some("recebido"));

        lote.get_mut(&chave).unwrap().sentido = Some("enviado".to_string());
        gravar(&pool, &lote, None).await.unwrap();
        assert_eq!(
            sentido_gravado(&pool, &chave).await.as_deref(),
            Some("enviado"),
            "releitura substitui o sentido antigo"
        );

        lote.get_mut(&chave).unwrap().sentido = None;
        gravar(&pool, &lote, None).await.unwrap();
        assert_eq!(sentido_gravado(&pool, &chave).await, None);
    }

    #[tokio::test]
    async fn escrever_cache_temporario_leva_o_sentido_de_volta_ao_python() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert(
            "caixa/pix.jpg".to_string(),
            serde_json::from_str::<EntradaExtrator>(JSON_COMPROVANTE_RECEBIDO).unwrap(),
        );
        gravar(&pool, &lote, None).await.unwrap();

        let cache_tmp = escrever_cache_temporario(&pool).await.unwrap();
        let conteudo = std::fs::read_to_string(cache_tmp.path()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&conteudo).unwrap();
        let sentido = &json["caixa/pix.jpg"]["sentido"];

        assert_eq!(sentido.as_str(), Some("recebido"));
    }

    const JSON_CONTRACHEQUE_DECOMPOSTO: &str = r#"{"valor": null, "confianca": "alta", "tamanho": 100,
        "arquivo": "cc1-012026.pdf", "schemaExtrator": 15, "liquidoCentavos": 700000,
        "mesReferencia": "01", "anoReferencia": "2026",
        "brutoCentavos": 1000000, "descontosCentavos": 300000,
        "saudeCentavos": 30000, "emprestimoCentavos": 70000, "previdenciaCentavos": 100000, "impostoCentavos": 100000,
        "rubricas": [{"nome": "PLANO DE SAUDE", "categoria": "saude", "valorCentavos": 30000}]}"#;

    #[test]
    fn deserializa_entrada_com_decomposicao_e_antiga_fica_vazia() {
        let e: EntradaExtrator = serde_json::from_str(JSON_CONTRACHEQUE_DECOMPOSTO).unwrap();
        assert_eq!(e.decomposicao.bruto_centavos, Some(1_000_000));
        assert_eq!(e.decomposicao.descontos_centavos, Some(300_000));
        assert_eq!(e.decomposicao.imposto_centavos, 100_000);
        assert_eq!(e.decomposicao.rubricas.len(), 1);
        assert_eq!(e.decomposicao.rubricas[0].categoria, "saude");
        assert_eq!(e.liquido_centavos, Some(700_000), "campos soltos de antes continuam lidos com o flatten");

        let antiga: EntradaExtrator = serde_json::from_str(
            r#"{"valor": 1.0, "confianca": "alta", "tamanho": 1, "arquivo": "a.pdf", "schemaExtrator": 14}"#,
        )
        .unwrap();
        assert!(antiga.decomposicao.vazia());
    }

    async fn decomposicao_gravada(pool: &SqlitePool, chave: &str) -> Option<String> {
        sqlx::query_scalar("SELECT decomposicao_json FROM valores_extraidos WHERE chave_relativa = ?")
            .bind(chave)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn gravar_guarda_a_decomposicao_e_a_leitura_sem_nada_a_apaga() {
        let pool = pool_migrado().await;
        let chave = "contracheques/cc1-012026.pdf".to_string();
        let mut lote = HashMap::new();
        lote.insert(chave.clone(), serde_json::from_str::<EntradaExtrator>(JSON_CONTRACHEQUE_DECOMPOSTO).unwrap());
        gravar(&pool, &lote, None).await.unwrap();

        let gravada = decomposicao_gravada(&pool, &chave).await.expect("decomposição gravada");
        let lida = DecomposicaoHolerite::de_json(Some(&gravada)).unwrap();
        assert_eq!(lida, lote[&chave].decomposicao);

        lote.get_mut(&chave).unwrap().decomposicao = DecomposicaoHolerite::default();
        gravar(&pool, &lote, None).await.unwrap();
        assert_eq!(decomposicao_gravada(&pool, &chave).await, None, "releitura sem decomposição limpa a coluna");
    }

    #[tokio::test]
    async fn arquivo_que_nao_e_contracheque_nao_grava_decomposicao() {
        let pool = pool_migrado().await;
        let chave = "contas/fatura.pdf".to_string();
        let mut lote = HashMap::new();
        lote.insert(
            chave.clone(),
            serde_json::from_str::<EntradaExtrator>(
                r#"{"valor": 50.0, "confianca": "alta", "tamanho": 1, "arquivo": "fatura.pdf", "schemaExtrator": 15,
                    "brutoCentavos": null, "descontosCentavos": null, "saudeCentavos": 0, "emprestimoCentavos": 0,
                    "previdenciaCentavos": 0, "impostoCentavos": 0, "rubricas": []}"#,
            )
            .unwrap(),
        );
        gravar(&pool, &lote, None).await.unwrap();

        assert_eq!(decomposicao_gravada(&pool, &chave).await, None);
    }

    #[tokio::test]
    async fn escrever_cache_temporario_leva_a_decomposicao_de_volta_ao_python() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert(
            "contracheques/cc1-012026.pdf".to_string(),
            serde_json::from_str::<EntradaExtrator>(JSON_CONTRACHEQUE_DECOMPOSTO).unwrap(),
        );
        gravar(&pool, &lote, None).await.unwrap();

        let cache_tmp = escrever_cache_temporario(&pool).await.unwrap();
        let conteudo = std::fs::read_to_string(cache_tmp.path()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&conteudo).unwrap();
        let entrada = &json["contracheques/cc1-012026.pdf"];

        assert_eq!(entrada["brutoCentavos"], 1_000_000);
        assert_eq!(entrada["descontosCentavos"], 300_000);
        assert_eq!(entrada["rubricas"][0]["nome"], "PLANO DE SAUDE");
        assert_eq!(entrada["liquidoCentavos"], 700_000, "os campos de antes seguem no mesmo objeto");
    }

    #[tokio::test]
    async fn escrever_cache_temporario_consulta_unica_preserva_nulos_e_campos_extras() {
        let _trava = TRAVA_TESTE_CACHE.lock().await;
        let pool = pool_migrado().await;
        let mut lote = HashMap::new();
        lote.insert("simples.pdf".to_string(), entrada_minima(42));
        lote.insert(
            "caixa/pix.jpg".to_string(),
            serde_json::from_str::<EntradaExtrator>(JSON_COMPROVANTE_RECEBIDO).unwrap(),
        );
        lote.insert("subs/informe.pdf".to_string(), serde_json::from_str::<EntradaExtrator>(JSON_INFORME).unwrap());
        lote.insert(
            "contracheques/cc1-012026.pdf".to_string(),
            serde_json::from_str::<EntradaExtrator>(JSON_CONTRACHEQUE_DECOMPOSTO).unwrap(),
        );
        gravar(&pool, &lote, None).await.unwrap();

        let cache_tmp = escrever_cache_temporario(&pool).await.unwrap();
        let conteudo = std::fs::read_to_string(cache_tmp.path()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&conteudo).unwrap();

        let simples = json["simples.pdf"].as_object().unwrap();
        assert_eq!(simples["tamanho"], 42);
        assert!(simples["sentido"].is_null());
        assert!(!simples.contains_key("mesesDoInforme"), "sem meses_informe a chave não deve existir");

        assert_eq!(json["caixa/pix.jpg"]["sentido"], "recebido");
        assert_eq!(json["subs/informe.pdf"]["mesesDoInforme"].as_array().map(Vec::len), Some(2));
        assert_eq!(json["contracheques/cc1-012026.pdf"]["brutoCentavos"], 1_000_000);
        assert_eq!(json["contracheques/cc1-012026.pdf"]["rubricas"][0]["nome"], "PLANO DE SAUDE");
    }

    #[tokio::test]
    async fn processar_resultado_conta_zero_novos_quando_cache_nao_mudou() {
        let pool = pool_migrado().await;
        let mut iniciais = HashMap::new();
        iniciais.insert("2025/contas/jan/agua.pdf".to_string(), entrada_minima(100));
        iniciais.insert("2025/contas/jan/luz.pdf".to_string(), entrada_minima(200));
        gravar_valores(&pool, &iniciais).await.unwrap();

        let timestamps_antes: Vec<(String, String)> =
            sqlx::query_as("SELECT chave_relativa, atualizado_em FROM valores_extraidos ORDER BY chave_relativa")
                .fetch_all(&pool)
                .await
                .unwrap();

        tokio::time::sleep(std::time::Duration::from_millis(10)).await;

        let payload = serde_json::json!({
            "2025/contas/jan/agua.pdf": {
                "valor": 10.0, "confianca": "alta", "vencimento": null, "descontoValor": null,
                "descontoAte": null, "motivo": null, "tamanho": 100, "arquivo": "x.pdf", "schemaExtrator": 3
            },
            "2025/contas/jan/luz.pdf": {
                "valor": 10.0, "confianca": "alta", "vencimento": null, "descontoValor": null,
                "descontoAte": null, "motivo": null, "tamanho": 200, "arquivo": "x.pdf", "schemaExtrator": 3
            }
        });

        let res = processar_resultado(&pool, payload, None).await.unwrap();
        assert_eq!(res.novos, 0, "nenhuma entrada mudou");
        assert_eq!(res.total, 2);

        let timestamps_depois: Vec<(String, String)> =
            sqlx::query_as("SELECT chave_relativa, atualizado_em FROM valores_extraidos ORDER BY chave_relativa")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(timestamps_antes, timestamps_depois, "atualizado_em não deve mudar quando nada mudou");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn calcular_vivos_e_podar_fantasmas_preservam_as_quatro_familias_de_pastas() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let raiz = tempfile::tempdir().unwrap();

        let arquivos_vivos = [
            raiz.path().join("2026").join("Contas").join("JAN").join("fatura.pdf"),
            raiz.path().join("2026").join("Contas").join("JAN").join("Renda Extra").join("freela.pdf"),
            raiz.path().join("2026").join("Receitas").join("FEV").join("aluguel.pdf"),
            raiz.path()
                .join("2026")
                .join("Contracheques de Pagamento e Comprovante de Rendimento Anual")
                .join("cc123-012026.pdf"),
            raiz.path().join("2023").join("Comprovante de Rendimento Anual").join("cr123-2023.pdf"),
            raiz.path().join("Proventos").join("Contracheques de Pagamento").join("holerite.pdf"),
            raiz.path().join("Proventos").join("Comprovantes de Rendimento Anual").join("informe.pdf"),
            raiz.path().join("Caixa de entrada").join("pix.jpg"),
        ];

        let mut lote = HashMap::new();
        for arq in &arquivos_vivos {
            std::fs::create_dir_all(arq.parent().unwrap()).unwrap();
            std::fs::write(arq, b"fake").unwrap();
            lote.insert(scanner::chave_cache(raiz.path(), arq), entrada_minima(10));
        }
        lote.insert("2026/contas/jan/fantasma.pdf".to_string(), entrada_minima(10));
        gravar_valores(&pool, &lote).await.unwrap();

        let snapshot: Vec<String> =
            sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos").fetch_all(&pool).await.unwrap();
        let vivos = calcular_vivos(&pool, raiz.path()).await.unwrap();

        for arq in &arquivos_vivos {
            let chave = scanner::chave_cache(raiz.path(), arq);
            assert!(vivos.contains(&chave), "vivos deve conter {chave}");
        }

        let removidas = podar_fantasmas(&pool, &snapshot, &vivos).await.unwrap();
        assert_eq!(removidas, 1, "só o arquivo inexistente deve ser podado");

        let restantes: HashSet<String> = sqlx::query_scalar("SELECT chave_relativa FROM valores_extraidos")
            .fetch_all(&pool)
            .await
            .unwrap()
            .into_iter()
            .collect();
        for arq in &arquivos_vivos {
            let chave = scanner::chave_cache(raiz.path(), arq);
            assert!(restantes.contains(&chave), "chave viva foi podada: {chave}");
        }
        assert!(!restantes.contains("2026/contas/jan/fantasma.pdf"));
    }
}
