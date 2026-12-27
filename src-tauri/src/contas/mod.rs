use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::State;

use crate::avulsos::{self, Avulso};
use crate::db::Db;
use crate::scanner::faixas::FaixaPagamento;
use crate::scanner::{self, Arquivo, Confianca, Conta, Origem, Tipo, ValorExtraido, MESES};

/// Uma edição manual sobre uma conta (`conta_overrides`). Campos ausentes
/// (nunca editados) somem do JSON em vez de aparecer como `null` — mesmo
/// contrato esparso do `data:read` original.
#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OverrideLeitura {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub valor_centavos: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previsto_centavos: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observacao: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vencimento: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub faixas: Option<Vec<FaixaPagamento>>,
}

type LinhaOverride = (String, Option<i64>, Option<i64>, Option<String>, Option<String>, Option<String>, Option<String>);

async fn ler_overrides(pool: &SqlitePool) -> Result<HashMap<String, OverrideLeitura>, String> {
    let linhas: Vec<LinhaOverride> = sqlx::query_as(
        "SELECT id, valor_centavos, previsto_centavos, status, observacao, vencimento, faixas_json \
         FROM conta_overrides",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(linhas
        .into_iter()
        .map(|(id, valor_centavos, previsto_centavos, status, observacao, vencimento, faixas_json)| {
            let faixas = crate::scanner::faixas::de_json(faixas_json.as_deref());
            (id, OverrideLeitura { valor_centavos, previsto_centavos, status, observacao, vencimento, faixas })
        })
        .collect())
}

/// Edição manual sobre uma conta. Todo campo é "definir para este valor";
/// não há como o merge distinguir "não mexer" de "apagar de propósito" —
/// simplificação deliberada de `data:save` (que apagava a chave do JSON
/// quando o patch mandava `null`) enquanto não existe formulário de edição
/// consumindo isso (chega no Passo 10). Se a UI precisar de "limpar só este
/// campo", o contrato aqui pode crescer para `Option<Option<T>>` então.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverridePatch {
    pub valor_centavos: Option<i64>,
    pub previsto_centavos: Option<i64>,
    pub status: Option<String>,
    pub observacao: Option<String>,
    pub vencimento: Option<String>,
    pub faixas: Option<Vec<FaixaPagamento>>,
}

pub const VALOR_MAX_CENTAVOS: i64 = 10_000_000_000_000;

async fn salvar_override(pool: &SqlitePool, id: &str, mut patch: OverridePatch) -> Result<(), String> {
    let id_limpo = id.trim();
    if id_limpo.is_empty() || id_limpo.len() > 256 {
        return Err("id de override inválido ou excede 256 caracteres".to_string());
    }
    if let Some(faixas) = &mut patch.faixas {
        if faixas.len() > 8 {
            return Err("número de faixas excede o limite máximo de 8".to_string());
        }
        for f in faixas.iter() {
            if f.valor_centavos < 0 || f.valor_centavos > VALOR_MAX_CENTAVOS {
                return Err("valor de faixa fora dos limites permitidos".to_string());
            }
            if let Some(ate) = f.ate.as_deref() {
                if ate.len() != 10 || chrono::NaiveDate::parse_from_str(ate, "%Y-%m-%d").is_err() {
                    return Err("data de faixa inválida: use uma data que exista, no formato AAAA-MM-DD".to_string());
                }
            }
        }
        faixas.sort_by(|a, b| match (&a.ate, &b.ate) {
            (None, None) => std::cmp::Ordering::Equal,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (Some(_), None) => std::cmp::Ordering::Less,
            (Some(da), Some(db)) => da.cmp(db),
        });
    }
    if let Some(obs) = &patch.observacao {
        if obs.chars().count() > 2000 {
            return Err("observação excede 2000 caracteres".to_string());
        }
    }
    if let Some(v) = patch.valor_centavos {
        if !(0..=VALOR_MAX_CENTAVOS).contains(&v) {
            return Err("valor_centavos fora dos limites permitidos".to_string());
        }
    }
    if let Some(v) = patch.previsto_centavos {
        if !(0..=VALOR_MAX_CENTAVOS).contains(&v) {
            return Err("previsto_centavos fora dos limites permitidos".to_string());
        }
    }
    // Vazio limpa o vencimento; o resto precisa existir no calendário (29/02 só
    // em ano bissexto). Data inválida no banco viraria "a vencer" na tela e
    // esconderia uma conta vencida da Próxima Ação.
    if let Some(venc) = patch.vencimento.as_deref().filter(|v| !v.is_empty()) {
        if venc.len() != 10 || chrono::NaiveDate::parse_from_str(venc, "%Y-%m-%d").is_err() {
            return Err("vencimento inválido: use uma data que exista, no formato AAAA-MM-DD".to_string());
        }
    }

    let faixas_json =
        patch.faixas.as_ref().map(serde_json::to_string).transpose().map_err(|e| format!("faixas inválidas: {e}"))?;
    sqlx::query(
        "INSERT INTO conta_overrides (id, valor_centavos, previsto_centavos, status, observacao, vencimento, faixas_json) \
         VALUES (?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(id) DO UPDATE SET \
           valor_centavos = COALESCE(excluded.valor_centavos, conta_overrides.valor_centavos), \
           previsto_centavos = COALESCE(excluded.previsto_centavos, conta_overrides.previsto_centavos), \
           status = COALESCE(excluded.status, conta_overrides.status), \
           observacao = COALESCE(excluded.observacao, conta_overrides.observacao), \
           vencimento = COALESCE(excluded.vencimento, conta_overrides.vencimento), \
           faixas_json = COALESCE(excluded.faixas_json, conta_overrides.faixas_json), \
           atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    )
    .bind(id)
    .bind(patch.valor_centavos)
    .bind(patch.previsto_centavos)
    .bind(patch.status)
    .bind(patch.observacao)
    .bind(patch.vencimento)
    .bind(faixas_json)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn data_save(db: State<'_, Db>, id: String, patch: OverridePatch) -> Result<(), String> {
    salvar_override(&db.0, &id, patch).await
}

pub async fn conta_override_limpar_core(pool: &SqlitePool, id: &str, campos: &[String]) -> Result<(), String> {
    for c in campos {
        match c.as_str() {
            "valor" | "previsto" | "observacao" | "vencimento" | "faixas" => {}
            _ => return Err("campo desconhecido".to_string()),
        }
    }

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    for c in campos {
        match c.as_str() {
            "valor" => {
                sqlx::query(
                    "UPDATE conta_overrides SET valor_centavos = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                )
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
            "previsto" => {
                sqlx::query(
                    "UPDATE conta_overrides SET previsto_centavos = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                )
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
            "observacao" => {
                sqlx::query(
                    "UPDATE conta_overrides SET observacao = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                )
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
            "vencimento" => {
                sqlx::query(
                    "UPDATE conta_overrides SET vencimento = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                )
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
            "faixas" => {
                sqlx::query(
                    "UPDATE conta_overrides SET faixas_json = NULL, atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                )
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
            _ => unreachable!(),
        }
    }

    sqlx::query(
        "DELETE FROM conta_overrides WHERE id = ? \
         AND valor_centavos IS NULL \
         AND previsto_centavos IS NULL \
         AND status IS NULL \
         AND observacao IS NULL \
         AND vencimento IS NULL \
         AND faixas_json IS NULL",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn conta_override_limpar(db: State<'_, Db>, id: String, campos: Vec<String>) -> Result<(), String> {
    conta_override_limpar_core(&db.0, &id, &campos).await
}

// ------------------------------------------------------------- scan:* -----

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ArquivoSaida {
    pub caminho: String,
    pub nome_arquivo: String,
    pub nome_exibicao: String,
    pub tipo: String,
    pub tamanho: u64,
    pub valor_extraido_centavos: Option<i64>,
    pub confianca: String,
    pub vencimento: Option<String>,
    /// Extrator não abriu por senha de abertura — a tela manda configurar.
    pub pdf_com_senha: bool,
}

impl From<Arquivo> for ArquivoSaida {
    fn from(a: Arquivo) -> Self {
        ArquivoSaida {
            caminho: a.caminho.display().to_string(),
            nome_arquivo: a.nome_arquivo,
            nome_exibicao: a.nome_exibicao,
            tipo: match a.tipo {
                Tipo::Documento => "documento",
                Tipo::Comprovante => "comprovante",
            }
            .to_string(),
            tamanho: a.tamanho,
            valor_extraido_centavos: a.valor_extraido,
            confianca: match a.confianca {
                Confianca::Alta => "alta",
                Confianca::Baixa => "baixa",
                Confianca::Nenhuma => "nenhuma",
                Confianca::Pendente => "pendente",
            }
            .to_string(),
            vencimento: a.vencimento,
            pdf_com_senha: a.pdf_com_senha,
        }
    }
}

/// Conta pronta para a UI: resultado do scanner (ou de um lançamento
/// avulso) já com a edição manual (`conta_overrides`) aplicada por cima.
/// Porte do shape combinado de `scanner.js` + `contaDeAvulso`/`aplicarManuais`
/// (`main.js:220-287`).
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContaSaida {
    pub id: String,
    pub entidade_chave: Option<String>,
    pub entidade_nome: String,
    pub categoria: String,
    pub competencia_ano: String,
    pub competencia_mes: String,
    pub competencia_origem: String,
    pub parcela: Option<u32>,
    pub arquivos: Vec<ArquivoSaida>,
    pub valor_final: Option<i64>,
    pub previsto_centavos: Option<i64>,
    pub vencimento: Option<String>,
    pub desconto_valor: Option<i64>,
    pub desconto_ate: Option<String>,
    /// Faixas de pagamento (desconto/normal/encargo) — ver `scanner::faixas`.
    #[serde(default)]
    pub faixas: Option<Vec<FaixaPagamento>>,
    /// Data em que foi paga, lida do comprovante (`aaaa-mm-dd`).
    #[serde(default)]
    pub data_pagamento: Option<String>,
    pub origem: Option<String>,
    pub consolidado: bool,
    pub valores_divergentes: bool,
    pub confianca_baixa: bool,
    /// Fatura e comprovante (ou comprovante e faixa da fatura) leram o mesmo
    /// valor — ver `scanner::consolidacao::valor_confirmado_por_duas_fontes`.
    #[serde(default)]
    pub valor_confirmado: bool,
    /// O valor foi digitado à mão (override de `valor_centavos`): vence as faixas.
    #[serde(default)]
    pub valor_manual: bool,
    pub observacao: Option<String>,
    pub observacao_manual: Option<String>,
    pub status_manual: Option<String>,
    pub nao_classificado: bool,
    pub avulso: bool,
}

/// Considera "paga" qualquer conta cujo status manual seja igual a "pago"
/// (case-insensitive, com trim) — o único valor que a UI grava hoje em
/// `conta_overrides.status` (ver `OverridePatch`, `useContas.ts`) — ou que
/// tenha comprovante com `data_pagamento` preenchida. Usado por
/// `relatorio` (resumo do mês) e `notificacoes` (aviso de vencimento só
/// para o que ainda está pendente) — um lugar só decidindo o que "pago"
/// significa, sem uma tela dedicada de status ainda.
pub fn esta_paga(conta: &ContaSaida) -> bool {
    conta.status_manual.as_deref().is_some_and(|s| s.trim().eq_ignore_ascii_case("pago"))
        || conta.data_pagamento.as_deref().is_some_and(|s| !s.trim().is_empty())
}

/// Quanto a conta vale na tela, nos totais e no relatório (decisão de produto,
/// 09/10/2026): valor digitado à mão vence; conta paga fica com o valor
/// consolidado (o do comprovante, quando houver); pendente vale a faixa
/// vigente em `hoje` (`aaaa-mm-dd`). Espelho de `valorExibido` (`src/lib/contas.ts`).
pub fn valor_exibido(conta: &ContaSaida, hoje: &str) -> Option<i64> {
    if conta.valor_manual || esta_paga(conta) {
        return conta.valor_final;
    }
    crate::scanner::faixas::valor_devido(conta.faixas.as_deref(), hoje).or(conta.valor_final)
}

impl From<Conta> for ContaSaida {
    fn from(c: Conta) -> Self {
        ContaSaida {
            id: c.id,
            entidade_chave: c.entidade_chave,
            entidade_nome: c.entidade_nome,
            categoria: c.categoria,
            competencia_ano: c.competencia_ano,
            competencia_mes: c.competencia_mes,
            competencia_origem: c.competencia_origem.to_string(),
            parcela: c.parcela,
            arquivos: c.arquivos.into_iter().map(ArquivoSaida::from).collect(),
            valor_final: c.valor_final,
            previsto_centavos: None,
            vencimento: c.vencimento,
            desconto_valor: c.desconto_valor,
            desconto_ate: c.desconto_ate,
            faixas: c.faixas,
            data_pagamento: c.data_pagamento,
            origem: c.origem.map(|o| {
                match o {
                    Origem::Documento => "documento",
                    Origem::Comprovante => "comprovante",
                    Origem::Anulada => "anulada",
                }
                .to_string()
            }),
            consolidado: c.consolidado,
            valores_divergentes: c.valores_divergentes,
            confianca_baixa: c.confianca_baixa,
            valor_confirmado: c.valor_confirmado,
            valor_manual: false,
            observacao: c.observacao,
            observacao_manual: None,
            status_manual: None,
            nao_classificado: c.nao_classificado,
            avulso: false,
        }
    }
}

/// Formato de lançamento avulso -> mesmo formato de "conta" que o scanner
/// produz, pra entrar na MESMA tabela sem a tela precisar saber a diferença.
/// Porte de `contaDeAvulso` (`main.js:263-287`).
impl From<Avulso> for ContaSaida {
    fn from(a: Avulso) -> Self {
        let entidade_nome = a.descricao.filter(|d| !d.is_empty()).unwrap_or_else(|| {
            if a.categoria.is_empty() {
                "Lançamento manual".to_string()
            } else {
                a.categoria.clone()
            }
        });

        ContaSaida {
            id: a.id,
            entidade_chave: None,
            entidade_nome,
            categoria: a.categoria,
            competencia_ano: a.ano,
            competencia_mes: a.mes,
            competencia_origem: "avulso".to_string(),
            parcela: None,
            arquivos: Vec::new(),
            valor_final: Some(a.valor_centavos),
            previsto_centavos: None,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: Some("avulso".to_string()),
            consolidado: false,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            valor_manual: false,
            observacao: None,
            observacao_manual: None,
            status_manual: None,
            nao_classificado: false,
            avulso: true,
        }
    }
}

/// Mescla a edição manual por cima do que o scanner (ou o avulso) produziu
/// — escolha manual sempre prevalece e nunca é sobrescrita pela extração
/// automática. Porte de `aplicarManuais` (`main.js:220-239`), com a mesma
/// checagem de "campo vazio conta como ausente" para `status`/`observacao`/
/// `vencimento` (só `valor`/`previsto` usam presença, não truthiness, porque
/// já chegam tipados como `Option<i64>`).
fn aplicar_override(mut c: ContaSaida, over: Option<&OverrideLeitura>) -> ContaSaida {
    let Some(over) = over else { return c };

    let mut manual = false;

    if let Some(valor) = over.valor_centavos {
        c.valor_final = Some(valor);
        c.valores_divergentes = false;
        c.valor_manual = true;
        manual = true;
    }
    if let Some(previsto) = over.previsto_centavos {
        c.previsto_centavos = Some(previsto);
    }
    if let Some(status) = over.status.as_ref().filter(|s| !s.is_empty()) {
        c.status_manual = Some(status.clone());
    }
    if let Some(obs) = over.observacao.as_ref().filter(|s| !s.is_empty()) {
        c.observacao_manual = Some(obs.clone());
    }
    if let Some(venc) = over.vencimento.as_ref().filter(|s| !s.is_empty()) {
        c.vencimento = Some(venc.clone());
        manual = true;
    }
    if let Some(faixas) = over.faixas.as_ref() {
        c.faixas = Some(faixas.clone());
        manual = true;
        if let Some(normal) = faixas.iter().find(|f| f.tipo == crate::scanner::faixas::TipoFaixa::Normal) {
            if let Some(venc) = &normal.ate {
                if over.vencimento.as_ref().is_none_or(|v| v.is_empty()) {
                    c.vencimento = Some(venc.clone());
                }
            }
        }
        if let Some(desc) = faixas.iter().find(|f| f.tipo == crate::scanner::faixas::TipoFaixa::Desconto) {
            c.desconto_valor = Some(desc.valor_centavos);
            c.desconto_ate = desc.ate.clone();
        }
    }

    if manual {
        c.origem = Some("manual".to_string());
    }

    c
}

/// Tudo que uma varredura precisa e que **não muda de um mês para o outro**:
/// raiz configurada, dicionário e `conta_overrides` lida inteira. Carregado
/// UMA vez por varredura, não uma vez por mês.
///
/// Não é cache: é um snapshot com tempo de vida de uma chamada. A fonte única
/// continua existindo — `escanear_mes_completo` vira "monte um contexto e
/// escaneie um mês só", então scan_month, scan_year_total e docs_importar
/// percorrem o MESMO código de fusão por construção, não por disciplina.
pub(crate) struct ContextoScan {
    /// `None` = nenhuma pasta configurada; o scanner de arquivos é pulado
    /// inteiro (early-return `None => Vec::new()` em `escanear_mes_com_contexto`).
    pub raiz: Option<Arc<PathBuf>>,
    pub dicionario: Arc<scanner::Dicionario>,
    pub overrides: HashMap<String, OverrideLeitura>,
}

impl ContextoScan {
    pub(crate) async fn carregar(pool: &SqlitePool) -> Result<Self, String> {
        crate::apm::fase("sqlite", async {
            Ok(ContextoScan {
                raiz: crate::caminhos::ler_config(pool, "raiz_documentos").await?.map(|r| Arc::new(PathBuf::from(r))),
                dicionario: Arc::new(scanner::dicionario::carregar(pool).await?),
                overrides: ler_overrides(pool).await?,
            })
        })
        .await
    }
}

/// `pub(crate)`: reaproveitada por `arquivos::docs_importar` para achar a
/// conta recém-criada por um arquivo largado via drag-and-drop, sem duplicar
/// a query.
pub(crate) type LinhaValorExtraido = (
    String,
    Option<i64>,
    String,
    Option<String>,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

pub(crate) fn linha_para_valor(linha: LinhaValorExtraido) -> (String, ValorExtraido) {
    let (chave, valor, confianca, vencimento, desconto_valor, desconto_ate, motivo, faixas_json, data_pagamento) =
        linha;
    let confianca = match confianca.as_str() {
        "alta" => Confianca::Alta,
        "baixa" => Confianca::Baixa,
        _ => Confianca::Nenhuma,
    };
    let pdf_com_senha = motivo.as_deref().is_some_and(crate::extracao::senhas::motivo_de_senha);
    let faixas = scanner::faixas::de_json(faixas_json.as_deref());
    (
        chave,
        ValorExtraido {
            valor,
            confianca,
            vencimento,
            desconto_valor,
            desconto_ate,
            faixas,
            data_pagamento,
            pdf_com_senha,
        },
    )
}

pub(crate) const SQL_VALORES_MES: &str = "SELECT chave_relativa, valor_centavos, confianca, vencimento, \
     desconto_valor_centavos, desconto_ate, motivo, faixas_json, data_pagamento \
     FROM valores_extraidos WHERE chave_relativa >= ? AND chave_relativa < ?";

/// `pub(crate)`: reaproveitada por `arquivos::docs_importar` para achar a
/// conta recém-criada por um arquivo largado via drag-and-drop, sem duplicar
/// a query.
pub(crate) async fn valores_extraidos_do_mes(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
) -> Result<HashMap<String, ValorExtraido>, String> {
    // Range em vez de LIKE. `chave_relativa` é PRIMARY KEY (índice implícito,
    // colação BINARY) e é SEMPRE minúscula. Com LIKE case-insensitive o SQLite
    // não usa o índice (EXPLAIN: "SCAN ... USING COVERING INDEX" = varredura
    // completa). O limite superior troca o '/' final (0x2F) pelo sucessor
    // imediato em ASCII, '0' (0x30) — cobre exatamente as chaves do mês.
    let base = format!("{}/contas/{}", ano.to_lowercase(), mes.to_lowercase());
    let linhas: Vec<LinhaValorExtraido> = sqlx::query_as(SQL_VALORES_MES)
        .bind(format!("{base}/"))
        .bind(format!("{base}0"))
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(linhas.into_iter().map(linha_para_valor).collect())
}

/// `valores_extraidos` do ano inteiro numa consulta só (mesmo índice da chave
/// primária), já repartidos por mês em maiúsculas. Chave: `aaaa/contas/mmm/…`.
pub(crate) async fn valores_extraidos_do_ano(
    pool: &SqlitePool,
    ano: &str,
) -> Result<HashMap<String, HashMap<String, ValorExtraido>>, String> {
    let base = format!("{}/contas", ano.to_lowercase());
    // Mesmo SQL do mês: só a faixa de chave é mais larga (`aaaa/contas/…`).
    let linhas: Vec<LinhaValorExtraido> = sqlx::query_as(SQL_VALORES_MES)
        .bind(format!("{base}/"))
        .bind(format!("{base}0"))
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    // O mês da chave (`jan`) vira a entrada estática de `MESES` (`JAN`): a
    // `String` da chave do mapa nasce uma vez por mês, não uma vez por linha.
    // Pasta fora de `JAN..DEZ` nunca é varrida, então nem entra no mapa.
    let mut por_mes: HashMap<String, HashMap<String, ValorExtraido>> = HashMap::new();
    for linha in linhas {
        let (chave, valor) = linha_para_valor(linha);
        let Some(mes) = chave.split('/').nth(2).and_then(|m| MESES.iter().find(|x| x.eq_ignore_ascii_case(m))) else {
            continue;
        };
        match por_mes.get_mut(*mes) {
            Some(do_mes) => {
                do_mes.insert(chave, valor);
            }
            None => {
                por_mes.insert((*mes).to_string(), HashMap::from([(chave, valor)]));
            }
        }
    }
    Ok(por_mes)
}

/// `scanner::escanear_mes` é síncrono e faz I/O de verdade (`read_dir` + um
/// `metadata` por arquivo, sobre OneDrive). Chamado direto num `async fn`, ele
/// trava uma worker thread do tokio pela varredura inteira — e as outras
/// chamadas IPC da tela enfileiram atrás. Aqui vai pro pool de blocking.
///
/// Tudo entra por valor porque `spawn_blocking` exige `'static`.
async fn varrer_pastas(
    raiz: Arc<PathBuf>,
    dicionario: Arc<scanner::Dicionario>,
    ano: &str,
    mes: &str,
    valores: HashMap<String, ValorExtraido>,
) -> Result<Vec<Conta>, String> {
    let (ano_owned, mes_owned) = (ano.to_string(), mes.to_string());
    crate::concorrencia::bloqueante_com_vaga(move || {
        scanner::escanear_mes(raiz.as_path(), &ano_owned, &mes_owned, &valores, &dicionario)
    })
    .await
    .map_err(|e| format!("varredura de {ano}/{mes} falhou: {e}"))
}

pub(crate) async fn escanear_mes_com_contexto(
    pool: &SqlitePool,
    ctx: &ContextoScan,
    ano: &str,
    mes: &str,
) -> Result<Vec<ContaSaida>, String> {
    use crate::apm::fase;
    let contas_scanner = match ctx.raiz.as_ref() {
        None => Vec::new(),
        Some(raiz) => {
            let valores = fase("sqlite", valores_extraidos_do_mes(pool, ano, mes)).await?;
            fase("disco", varrer_pastas(raiz.clone(), ctx.dicionario.clone(), ano, mes, valores)).await?
        }
    };
    let avulsos = fase("sqlite", avulsos::avulsos_do_mes(pool, ano, mes)).await?;
    Ok(montar(contas_scanner, avulsos, &ctx.overrides))
}

/// Contrato preservado para os chamadores de mês único.
pub(crate) async fn escanear_mes_completo(pool: &SqlitePool, ano: &str, mes: &str) -> Result<Vec<ContaSaida>, String> {
    if !scanner::ano_valido(ano) || !scanner::mes_valido(mes) {
        return Ok(Vec::new());
    }
    let ctx = ContextoScan::carregar(pool).await?;
    escanear_mes_com_contexto(pool, &ctx, ano, mes).await
}

fn montar(
    contas_scanner: Vec<Conta>,
    avulsos: Vec<Avulso>,
    overrides: &HashMap<String, OverrideLeitura>,
) -> Vec<ContaSaida> {
    let combinadas = contas_scanner.into_iter().map(ContaSaida::from).chain(avulsos.into_iter().map(ContaSaida::from));
    combinadas
        .map(|c| {
            let over = overrides.get(&c.id);
            aplicar_override(c, over)
        })
        .collect()
}

#[tauri::command]
pub async fn scan_month(db: State<'_, Db>, ano: String, mes: String) -> Result<Vec<ContaSaida>, String> {
    crate::apm::detalhar("scan_month", escanear_mes_completo(&db.0, &ano, &mes)).await
}

/// `listar_anos`/`listar_meses` fazem `read_dir` síncrono sobre OneDrive —
/// mesmo motivo de `varrer_pastas` para sair da worker do tokio.
async fn descobrir_no_disco<F>(raiz: PathBuf, descobrir: F) -> Result<Vec<String>, String>
where
    F: FnOnce(&Path) -> Vec<String> + Send + 'static,
{
    crate::concorrencia::bloqueante_com_vaga(move || descobrir(&raiz))
        .await
        .map_err(|e| format!("descoberta de pastas falhou na thread de I/O: {e}"))
}

async fn listar_anos_com_avulsos(pool: &SqlitePool) -> Result<Vec<String>, String> {
    let raiz = crate::caminhos::ler_config(pool, "raiz_documentos").await?.map(PathBuf::from);
    listar_anos(pool, raiz).await
}

/// Anos com pasta no disco **ou** com lançamento avulso, em ordem crescente.
/// `pub(crate)`: a materialização do histórico usa a mesma união da tela.
pub(crate) async fn listar_anos(pool: &SqlitePool, raiz: Option<PathBuf>) -> Result<Vec<String>, String> {
    let mut anos: BTreeSet<String> = BTreeSet::new();
    if let Some(raiz) = raiz {
        anos.extend(descobrir_no_disco(raiz, scanner::descoberta::listar_anos).await?);
    }
    anos.extend(avulsos::anos_distintos(pool).await?);
    Ok(anos.into_iter().collect())
}

#[tauri::command]
pub async fn scan_list_years(db: State<'_, Db>) -> Result<Vec<String>, String> {
    listar_anos_com_avulsos(&db.0).await
}

pub(crate) async fn listar_meses_do_ano(
    pool: &SqlitePool,
    raiz: Option<&Path>,
    ano: &str,
) -> Result<Vec<String>, String> {
    use crate::apm::fase;
    let mut meses: HashSet<String> = HashSet::new();
    if let Some(raiz) = raiz {
        let ano_owned = ano.to_string();
        let descobrir = move |r: &Path| scanner::descoberta::listar_meses(r, &ano_owned);
        meses.extend(fase("disco", descobrir_no_disco(raiz.to_path_buf(), descobrir)).await?);
    }
    meses.extend(fase("sqlite", avulsos::meses_distintos(pool, ano)).await?);
    Ok(MESES.iter().filter(|m| meses.contains(**m)).map(|m| m.to_string()).collect())
}

async fn listar_meses_com_avulsos(pool: &SqlitePool, ano: &str) -> Result<Vec<String>, String> {
    let raiz = crate::apm::fase("sqlite", crate::caminhos::ler_config(pool, "raiz_documentos")).await?;
    listar_meses_do_ano(pool, raiz.as_deref().map(Path::new), ano).await
}

#[tauri::command]
pub async fn scan_list_months(db: State<'_, Db>, ano: String) -> Result<Vec<String>, String> {
    listar_meses_com_avulsos(&db.0, &ano).await
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TotalMes {
    pub total: i64,
    pub contas: usize,
    pub pendentes: usize,
    pub por_categoria: HashMap<String, i64>,
}

/// Soma o `valor_exibido` em `hoje` (`aaaa-mm-dd`): a Visão do Ano bate com
/// as linhas do Extrato do mesmo mês.
fn totalizar(contas: &[ContaSaida], hoje: &str) -> TotalMes {
    let mut por_categoria: HashMap<String, i64> = HashMap::new();
    let (mut total, mut pendentes) = (0i64, 0usize);
    for c in contas {
        let Some(v) = valor_exibido(c, hoje) else {
            pendentes += 1;
            continue;
        };
        total = total.saturating_add(v);
        match por_categoria.get_mut(c.categoria.as_str()) {
            Some(soma) => *soma = soma.saturating_add(v),
            None => {
                por_categoria.insert(c.categoria.clone(), v); // só 1× por categoria distinta
            }
        }
    }
    TotalMes { total, contas: contas.len(), pendentes, por_categoria }
}

/// Porte de `scan:year-total` (`ipc-scan.js:37-73`) — reescaneia mês a mês
/// (mesma fonte de `scan_month`, nunca uma segunda lógica de agregação) e
/// soma por categoria no mesmo laço, pra não escanear tudo duas vezes.
///
/// Semântica de snapshot: o ano inteiro é lido sob o mesmo `ContextoScan`
/// carregado no início da varredura, garantindo consistência interna entre os
/// meses mesmo se houver escrita concorrente durante o laço.
async fn totais_do_ano(pool: &SqlitePool, ano: &str) -> Result<HashMap<String, TotalMes>, String> {
    // Mesmo guarda de `escanear_mes_completo`: entrada inválida não pega vaga.
    if !scanner::ano_valido(ano) {
        return Ok(HashMap::new());
    }
    let ctx = ContextoScan::carregar(pool).await?;
    let meses = listar_meses_do_ano(pool, ctx.raiz.as_deref().map(|p| p.as_path()), ano).await?;
    let hoje = chrono::Local::now().date_naive().to_string();
    Ok(escanear_meses(pool, &ctx, ano, meses)
        .await?
        .into_iter()
        .map(|(mes, contas)| (mes, totalizar(&contas, &hoje)))
        .collect())
}

/// Quantos meses varrem o disco ao mesmo tempo. Limitado a 2 vagas pelo
/// semáforo global para não disputar I/O e CPU com outras operações.
const CONCORRENCIA_VARREDURA_MESES: usize = crate::concorrencia::VAGAS_TRABALHO_PESADO;

/// Escaneia vários meses sob o MESMO `ContextoScan` (snapshot único), com até
/// `CONCORRENCIA_VARREDURA_MESES` em voo. `buffered` devolve na ordem de
/// entrada e o `try_collect` para no primeiro erro dessa ordem — mesmo
/// contrato do laço em série que substitui.
///
/// Roda dentro da tarefa do chamador (sem `spawn`), então as `fase`s de cada
/// mês continuam somando no `detalhar` em volta. Com meses sobrepostos, a
/// soma de `disco` passa a ser trabalho, não tempo de parede: o ganho aparece
/// no `total_ms`.
pub(crate) async fn escanear_meses(
    pool: &SqlitePool,
    ctx: &ContextoScan,
    ano: &str,
    meses: Vec<String>,
) -> Result<Vec<(String, Vec<ContaSaida>)>, String> {
    use futures_util::{StreamExt, TryStreamExt};
    let mut valores = crate::apm::fase("sqlite", valores_extraidos_do_ano(pool, ano)).await?;
    let mut avulsos = crate::apm::fase("sqlite", avulsos::avulsos_do_ano(pool, ano)).await?;
    let entradas: Vec<_> = meses
        .into_iter()
        .map(|mes| {
            let v = valores.remove(&mes).unwrap_or_default();
            let a = avulsos.remove(&mes).unwrap_or_default();
            (mes, v, a)
        })
        .collect();

    futures_util::stream::iter(entradas)
        .map(|(mes, v, a)| async move {
            let contas_scanner = match ctx.raiz.as_ref() {
                None => Vec::new(),
                Some(raiz) => {
                    crate::apm::fase("disco", varrer_pastas(raiz.clone(), ctx.dicionario.clone(), ano, &mes, v)).await?
                }
            };
            Ok::<_, String>((mes, montar(contas_scanner, a, &ctx.overrides)))
        })
        .buffered(CONCORRENCIA_VARREDURA_MESES)
        .try_collect()
        .await
}

#[tauri::command]
pub async fn scan_year_total(db: State<'_, Db>, ano: String) -> Result<HashMap<String, TotalMes>, String> {
    crate::apm::detalhar("scan_year_total", totais_do_ano(&db.0, &ano)).await
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VisaoGeralScan {
    pub totais: HashMap<String, TotalMes>,
    pub contas_do_mes: Vec<ContaSaida>,
}

/// Visão Geral precisa da tabela do mês corrente E dos totais do ano, e hoje
/// pede os dois por comandos separados — o que reescaneia o mês corrente duas
/// vezes e permite que as duas metades da tela venham de dois instantes
/// diferentes do disco. Aqui as duas saem do MESMO laço, sobre o MESMO
/// ContextoScan: um snapshot só, sem cache e sem invalidação.
pub(crate) async fn visao_geral_scan_logic(pool: &SqlitePool, ano: &str, mes: &str) -> Result<VisaoGeralScan, String> {
    let mes_alvo = mes.to_uppercase();
    if !scanner::ano_valido(ano) || !MESES.contains(&mes_alvo.as_str()) {
        return Ok(VisaoGeralScan::default());
    }
    let ctx = ContextoScan::carregar(pool).await?;
    let mut totais = HashMap::new();
    let mut contas_do_mes: Option<Vec<ContaSaida>> = None;

    let meses = listar_meses_do_ano(pool, ctx.raiz.as_deref().map(|p| p.as_path()), ano).await?;
    let hoje = chrono::Local::now().date_naive().to_string();
    for (m, contas) in escanear_meses(pool, &ctx, ano, meses).await? {
        let eh_alvo = m == mes_alvo;
        totais.insert(m, totalizar(&contas, &hoje));
        if eh_alvo {
            contas_do_mes = Some(contas);
        }
    }

    // O mês pedido pode não estar na lista (dia 1º: pasta ainda não existe e
    // não há avulso). A tela continua precisando da lista vazia, com o mesmo
    // contrato de `scan_month`.
    let contas_do_mes = match contas_do_mes {
        Some(c) => c,
        None => escanear_mes_com_contexto(pool, &ctx, ano, &mes_alvo).await?,
    };
    Ok(VisaoGeralScan { totais, contas_do_mes })
}

#[tauri::command]
pub async fn scan_visao_geral(db: State<'_, Db>, ano: String, mes: String) -> Result<VisaoGeralScan, String> {
    crate::apm::detalhar("scan_visao_geral", visao_geral_scan_logic(&db.0, &ano, &mes)).await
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

    #[tokio::test]
    async fn sem_overrides_devolve_mapa_vazio() {
        let pool = pool_migrado().await;

        let resultado = ler_overrides(&pool).await.expect("comando não deve falhar");

        assert!(resultado.is_empty());
    }

    #[tokio::test]
    async fn devolve_override_por_id_com_campos_parciais() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO conta_overrides (id, valor_centavos, observacao) \
             VALUES ('agua|2026-01', 12345, 'pago no boleto')",
        )
        .execute(&pool)
        .await
        .expect("insert de fixture não deve falhar");

        let resultado = ler_overrides(&pool).await.expect("comando não deve falhar");
        let item = resultado.get("agua|2026-01").expect("id deve estar no mapa");

        assert_eq!(item.valor_centavos, Some(12_345));
        assert_eq!(item.observacao.as_deref(), Some("pago no boleto"));
        assert_eq!(item.previsto_centavos, None);
        assert_eq!(item.status, None);
        assert_eq!(item.vencimento, None);
    }

    #[tokio::test]
    async fn salvar_override_cria_e_depois_so_atualiza_os_campos_enviados() {
        let pool = pool_migrado().await;

        salvar_override(
            &pool,
            "agua|2026-01",
            OverridePatch {
                valor_centavos: Some(1000),
                observacao: Some("primeira".to_string()),
                ..Default::default()
            },
        )
        .await
        .expect("criar não deve falhar");

        salvar_override(
            &pool,
            "agua|2026-01",
            OverridePatch { status: Some("pago".to_string()), ..Default::default() },
        )
        .await
        .expect("atualizar não deve falhar");

        let overrides = ler_overrides(&pool).await.unwrap();
        let item = overrides.get("agua|2026-01").unwrap();
        assert_eq!(
            item.valor_centavos,
            Some(1000),
            "valor da primeira gravação deve sobreviver ao segundo patch parcial"
        );
        assert_eq!(item.observacao.as_deref(), Some("primeira"));
        assert_eq!(item.status.as_deref(), Some("pago"));
    }

    async fn configurar_raiz(pool: &SqlitePool, raiz: &Path) {
        sqlx::query("INSERT INTO app_config (chave, valor) VALUES ('raiz_documentos', ?)")
            .bind(raiz.display().to_string())
            .execute(pool)
            .await
            .expect("configurar raiz não deve falhar");
    }

    #[tokio::test]
    async fn scan_month_sem_raiz_configurada_ainda_mostra_avulsos_do_mes() {
        let pool = pool_migrado().await;
        // `avulso_criar` exige `State<Db>` de um app Tauri real; aqui
        // exercitamos direto a mesma tabela que ele grava, testando o lado
        // consumidor (`escanear_mes_completo`) — o lado produtor está
        // coberto pelos testes de `avulsos::montar_registro`.
        let a = crate::avulsos::Avulso {
            id: "avulso:1".to_string(),
            categoria: "Mercado".to_string(),
            valor_centavos: 12000,
            ano: "2025".to_string(),
            mes: "JAN".to_string(),
            descricao: None,
            criado_em: "2025-01-01T00:00:00Z".to_string(),
        };
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(&a.categoria)
        .bind(a.valor_centavos)
        .bind(&a.ano)
        .bind(&a.mes)
        .bind(&a.descricao)
        .bind(&a.criado_em)
        .execute(&pool)
        .await
        .unwrap();

        let contas = escanear_mes_completo(&pool, "2025", "JAN").await.expect("não deve falhar sem raiz");
        assert_eq!(contas.len(), 1);
        assert!(contas[0].avulso);
        assert_eq!(contas[0].valor_final, Some(12000));
    }

    fn criar_ano_com_contas(base: &Path, ano: &str, meses: &[&str]) {
        for mes in meses {
            std::fs::create_dir_all(base.join(ano).join("Contas").join(mes)).unwrap();
        }
    }

    #[tokio::test]
    async fn scan_month_combina_scanner_avulso_e_override() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");
        std::fs::write(dir.join("Fatura Light DEZ25.pdf"), b"a").unwrap();
        configurar_raiz(&pool, tmp.path()).await;

        let a = crate::avulsos::Avulso {
            id: "avulso:1".to_string(),
            categoria: "Mercado".to_string(),
            valor_centavos: 5000,
            ano: "2025".to_string(),
            mes: "DEZ".to_string(),
            descricao: None,
            criado_em: "2025-12-01T00:00:00Z".to_string(),
        };
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(&a.categoria)
        .bind(a.valor_centavos)
        .bind(&a.ano)
        .bind(&a.mes)
        .bind(&a.descricao)
        .bind(&a.criado_em)
        .execute(&pool)
        .await
        .unwrap();

        // override manual sobre a conta de energia descoberta pelo scanner
        salvar_override(&pool, "energia|2025-12", OverridePatch { valor_centavos: Some(45000), ..Default::default() })
            .await
            .unwrap();

        let contas = escanear_mes_completo(&pool, "2025", "DEZ").await.expect("não deve falhar");
        assert_eq!(contas.len(), 2, "1 conta do scanner + 1 avulso");

        let energia = contas
            .iter()
            .find(|c| c.entidade_chave.as_deref() == Some("energia"))
            .expect("deve achar a conta de energia");
        assert_eq!(energia.valor_final, Some(45000));
        assert_eq!(energia.origem.as_deref(), Some("manual"));

        let avulso = contas.iter().find(|c| c.avulso).expect("deve achar o avulso");
        assert_eq!(avulso.valor_final, Some(5000));
    }

    #[tokio::test]
    async fn reprocesso_nunca_sobrescreve_override_manual_de_vencimento_e_faixas() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN"]);
        let dir = tmp.path().join("2026").join("Contas").join("JAN");
        let pdf = dir.join("Fatura Light JAN26.pdf");
        std::fs::write(&pdf, b"fake pdf").unwrap();
        configurar_raiz(&pool, tmp.path()).await;

        let chave = crate::scanner::chave_cache(tmp.path(), &pdf);

        // Simula uma primeira extração automática no banco
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, vencimento, faixas_json, tamanho_bytes, schema_extrator, arquivo) \
             VALUES (?, ?, ?, ?, ?, 100, 5, 'Fatura Light JAN26.pdf')",
        )
        .bind(&chave)
        .bind(10000i64)
        .bind("alta")
        .bind("2026-01-10")
        .bind(r#"[{"ate":"2026-01-10","valorCentavos":10000,"tipo":"normal"}]"#)
        .execute(&pool)
        .await
        .unwrap();

        // Usuário faz um override manual do vencimento e das faixas
        let faixas_manuais = vec![
            FaixaPagamento {
                ate: Some("2026-01-05".into()),
                valor_centavos: 9000,
                tipo: crate::scanner::faixas::TipoFaixa::Desconto,
                regra: None,
            },
            FaixaPagamento {
                ate: Some("2026-01-15".into()),
                valor_centavos: 10000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            },
        ];

        salvar_override(
            &pool,
            "energia|2026-01",
            OverridePatch {
                vencimento: Some("2026-01-15".into()),
                faixas: Some(faixas_manuais.clone()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // 1ª leitura: override aplicado
        let contas = escanear_mes_completo(&pool, "2026", "JAN").await.unwrap();
        let energia = contas.iter().find(|c| c.entidade_chave.as_deref() == Some("energia")).unwrap();
        assert_eq!(energia.vencimento.as_deref(), Some("2026-01-15"));
        assert_eq!(energia.faixas.as_ref(), Some(&faixas_manuais));
        assert_eq!(energia.desconto_valor, Some(9000));
        assert_eq!(energia.desconto_ate.as_deref(), Some("2026-01-05"));
        assert_eq!(energia.origem.as_deref(), Some("manual"));

        // Agora simula um reprocesso do extrator alterando os valores_extraidos no cache
        sqlx::query(
            "UPDATE valores_extraidos SET vencimento = '2026-01-20', valor_centavos = 12000, \
             faixas_json = '[{\"ate\":\"2026-01-20\",\"valorCentavos\":12000,\"tipo\":\"normal\"}]' \
             WHERE chave_relativa = ?",
        )
        .bind(&chave)
        .execute(&pool)
        .await
        .unwrap();

        // Nova varredura / reprocesso: os valores manuais permanecem intocados!
        let contas_reprocesso = escanear_mes_completo(&pool, "2026", "JAN").await.unwrap();
        let energia_reprocesso =
            contas_reprocesso.iter().find(|c| c.entidade_chave.as_deref() == Some("energia")).unwrap();

        assert_eq!(
            energia_reprocesso.vencimento.as_deref(),
            Some("2026-01-15"),
            "vencimento manual não pode ser sobrescrito pelo reprocesso"
        );
        assert_eq!(
            energia_reprocesso.faixas.as_ref(),
            Some(&faixas_manuais),
            "faixas manuais não podem ser sobrescritas pelo reprocesso"
        );
        assert_eq!(energia_reprocesso.origem.as_deref(), Some("manual"));

        // E verifica se a trilha de auditoria (conta_overrides_log) registrou o faixas_json
        let log_faixas: Option<String> = sqlx::query_scalar(
            "SELECT faixas_json FROM conta_overrides_log WHERE conta_id = 'energia|2026-01' ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(log_faixas.is_some());
        assert!(log_faixas.unwrap().contains("2026-01-05"));
    }

    #[tokio::test]
    async fn listar_anos_e_meses_incluem_avulso_sem_pasta_fisica() {
        let pool = pool_migrado().await;
        let a = crate::avulsos::Avulso {
            id: "avulso:1".to_string(),
            categoria: "Outros".to_string(),
            valor_centavos: 1000,
            ano: "2030".to_string(),
            mes: "MAR".to_string(),
            descricao: None,
            criado_em: "2030-03-01T00:00:00Z".to_string(),
        };
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(&a.categoria)
        .bind(a.valor_centavos)
        .bind(&a.ano)
        .bind(&a.mes)
        .bind(&a.descricao)
        .bind(&a.criado_em)
        .execute(&pool)
        .await
        .unwrap();

        let anos = listar_anos_com_avulsos(&pool).await.unwrap();
        assert!(anos.contains(&"2030".to_string()), "ano só-avulso precisa aparecer no seletor de período");

        let meses = listar_meses_com_avulsos(&pool, "2030").await.unwrap();
        assert_eq!(meses, vec!["MAR".to_string()]);
    }

    #[tokio::test]
    async fn totais_do_ano_soma_por_categoria_e_conta_pendentes() {
        let pool = pool_migrado().await;
        for (id, valor, categoria, mes) in
            [("avulso:1", Some(10000_i64), "Mercado", "JAN"), ("avulso:2", None, "Lazer", "JAN")]
        {
            if let Some(valor) = valor {
                sqlx::query(
                    "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, criado_em) \
                     VALUES (?, ?, ?, '2025', ?, '2025-01-01T00:00:00Z')",
                )
                .bind(id)
                .bind(categoria)
                .bind(valor)
                .bind(mes)
                .execute(&pool)
                .await
                .unwrap();
            }
        }

        let totais = totais_do_ano(&pool, "2025").await.unwrap();
        let jan = totais.get("JAN").expect("janeiro deve ter avulso");
        assert_eq!(jan.total, 10000);
        assert_eq!(jan.contas, 1);
        assert_eq!(jan.por_categoria.get("Mercado"), Some(&10000));
    }

    #[tokio::test]
    async fn escanear_mes_completo_e_com_contexto_produzem_o_mesmo_json() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN"]);
        let dir = tmp.path().join("2026").join("Contas").join("JAN");
        std::fs::write(dir.join("Fatura Light JAN26.pdf"), b"teste").unwrap();
        configurar_raiz(&pool, tmp.path()).await;

        let a = crate::avulsos::Avulso {
            id: "avulso:1".to_string(),
            categoria: "Mercado".to_string(),
            valor_centavos: 3500,
            ano: "2026".to_string(),
            mes: "JAN".to_string(),
            descricao: None,
            criado_em: "2026-01-01T00:00:00Z".to_string(),
        };
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(&a.categoria)
        .bind(a.valor_centavos)
        .bind(&a.ano)
        .bind(&a.mes)
        .bind(&a.descricao)
        .bind(&a.criado_em)
        .execute(&pool)
        .await
        .unwrap();

        salvar_override(&pool, "energia|2026-01", OverridePatch { valor_centavos: Some(15000), ..Default::default() })
            .await
            .unwrap();

        let ctx = ContextoScan::carregar(&pool).await.unwrap();
        let contas_ctx = escanear_mes_com_contexto(&pool, &ctx, "2026", "JAN").await.unwrap();
        let contas_comp = escanear_mes_completo(&pool, "2026", "JAN").await.unwrap();

        assert_eq!(
            serde_json::to_value(&contas_ctx).unwrap(),
            serde_json::to_value(&contas_comp).unwrap(),
            "escanear_mes_com_contexto e escanear_mes_completo devem produzir exatamente o mesmo JSON"
        );
    }

    #[tokio::test]
    async fn scan_visao_geral_bate_exatamente_com_scan_month_e_scan_year_total() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN", "FEV"]);
        let dir_jan = tmp.path().join("2026").join("Contas").join("JAN");
        std::fs::write(dir_jan.join("Fatura Light JAN26.pdf"), b"teste").unwrap();
        configurar_raiz(&pool, tmp.path()).await;

        let res_visao_geral = visao_geral_scan_logic(&pool, "2026", "JAN").await.unwrap();
        let res_month = escanear_mes_completo(&pool, "2026", "JAN").await.unwrap();
        let res_year_total = totais_do_ano(&pool, "2026").await.unwrap();

        assert_eq!(
            serde_json::to_value(&res_visao_geral.contas_do_mes).unwrap(),
            serde_json::to_value(&res_month).unwrap(),
            "scan_visao_geral contas_do_mes divergiu de scan_month"
        );
        assert_eq!(
            serde_json::to_value(&res_visao_geral.totais).unwrap(),
            serde_json::to_value(&res_year_total).unwrap(),
            "scan_visao_geral totais divergiu de scan_year_total"
        );
    }

    #[tokio::test]
    async fn periodo_invalido_volta_vazio_sem_esperar_vaga() {
        let pool = pool_migrado().await;
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN"]);
        configurar_raiz(&pool, tmp.path()).await;
        let presas = crate::concorrencia::ocupar_as_vagas(400).await;

        let limite = std::time::Duration::from_millis(200);
        for (ano, mes) in [("../x", "JAN"), ("2026", "XYZ")] {
            let r = tokio::time::timeout(limite, visao_geral_scan_logic(&pool, ano, mes))
                .await
                .unwrap_or_else(|_| panic!("{ano}/{mes} esperou vaga"))
                .expect("período inválido não é erro");
            assert!(r.totais.is_empty() && r.contas_do_mes.is_empty(), "{ano}/{mes} deveria vir vazio");
        }
        let totais = tokio::time::timeout(limite, totais_do_ano(&pool, "abc"))
            .await
            .expect("ano inválido esperou vaga")
            .expect("ano inválido não é erro");
        assert!(totais.is_empty());

        presas.devolver().await;
    }

    #[tokio::test(flavor = "current_thread")]
    async fn scan_visao_geral_varre_o_disco_na_vaga_sem_prender_a_runtime() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN", "FEV", "MAR"]);
        for mes in ["JAN", "FEV", "MAR"] {
            let dir = tmp.path().join("2026").join("Contas").join(mes);
            std::fs::write(dir.join(format!("Fatura Light {mes}26.pdf")), b"teste").unwrap();
        }
        configurar_raiz(&pool, tmp.path()).await;

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res, batidas) = crate::concorrencia::batidas_durante(visao_geral_scan_logic(&pool, "2026", "FEV")).await;
        let terminou = std::time::Instant::now();

        let res = res.expect("varredura não deve falhar");
        assert_eq!(res.totais.len(), 3);
        assert!(terminou >= presas.liberam_em, "terminou antes de alguma vaga voltar: não passou pelo semáforo");
        assert!(batidas >= 5, "runtime presa durante a varredura: {batidas} batidas");
        presas.devolver().await;
    }

    #[tokio::test]
    async fn scan_visao_geral_com_10_meses_bate_com_meses_individuais() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let dez_meses = &MESES[..10];
        criar_ano_com_contas(tmp.path(), "2026", dez_meses);
        for mes in dez_meses {
            let dir = tmp.path().join("2026").join("Contas").join(mes);
            std::fs::write(dir.join(format!("Fatura {mes}.pdf")), b"conteudo").unwrap();
        }
        configurar_raiz(&pool, tmp.path()).await;

        let res_visao_geral = visao_geral_scan_logic(&pool, "2026", "JAN").await.unwrap();
        let res_month = escanear_mes_completo(&pool, "2026", "JAN").await.unwrap();
        let res_year_total = totais_do_ano(&pool, "2026").await.unwrap();

        assert_eq!(
            serde_json::to_value(&res_visao_geral.contas_do_mes).unwrap(),
            serde_json::to_value(&res_month).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&res_visao_geral.totais).unwrap(),
            serde_json::to_value(&res_year_total).unwrap()
        );
    }

    #[tokio::test]
    async fn escanear_meses_em_paralelo_preserva_a_ordem_e_bate_com_o_scan_de_cada_mes() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        // Mais meses que o limite de concorrência, cada um com um arquivo
        // diferente, pra que troca de ordem ou de mês apareça no resultado.
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &MESES);
        for (i, mes) in MESES.iter().enumerate().filter(|(i, _)| i % 2 == 0) {
            let dir = tmp.path().join("2026").join("Contas").join(mes);
            std::fs::write(dir.join(format!("Fatura Light {mes}26.pdf")), vec![b'x'; i + 1]).unwrap();
        }
        configurar_raiz(&pool, tmp.path()).await;

        let ctx = ContextoScan::carregar(&pool).await.unwrap();
        let meses: Vec<String> = MESES.iter().map(|m| m.to_string()).collect();
        let resultado = escanear_meses(&pool, &ctx, "2026", meses.clone()).await.unwrap();

        assert_eq!(resultado.iter().map(|(m, _)| m.clone()).collect::<Vec<_>>(), meses);
        for (mes, contas) in &resultado {
            let isolado = escanear_mes_completo(&pool, "2026", mes).await.unwrap();
            assert_eq!(
                serde_json::to_value(contas).unwrap(),
                serde_json::to_value(&isolado).unwrap(),
                "{mes} divergiu do scan isolado"
            );
        }
    }

    #[tokio::test]
    async fn scan_visao_geral_devolve_lista_vazia_para_mes_sem_pasta_nem_avulso() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN", "FEV"]);
        configurar_raiz(&pool, tmp.path()).await;

        let res = visao_geral_scan_logic(&pool, "2026", "MAR").await.unwrap();
        assert!(res.contas_do_mes.is_empty(), "mês sem pasta nem avulso deve devolver lista vazia");
    }

    /// Contrato IPC com `VisaoGeralScan`/`TotalMes` (`src/hooks/useScan.ts`) e
    /// `ContaSaida` (`src/types/domain.ts`): renomear um campo no Rust quebra
    /// a Visão Geral em silêncio (vira `undefined` no TS), então as chaves
    /// ficam presas aqui. Dinheiro sai sempre como inteiro de centavos.
    #[tokio::test]
    async fn scan_visao_geral_serializa_o_contrato_que_o_frontend_le() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2026", &["JAN"]);
        configurar_raiz(&pool, tmp.path()).await;
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES ('avulso-contrato', 'Casa', 12345, '2026', 'JAN', 'Gás', '2026-01-10T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let json = serde_json::to_value(visao_geral_scan_logic(&pool, "2026", "JAN").await.unwrap()).unwrap();

        let chaves = |v: &serde_json::Value| v.as_object().unwrap().keys().cloned().collect::<BTreeSet<_>>();
        assert_eq!(chaves(&json), BTreeSet::from(["totais".into(), "contasDoMes".into()]));
        let jan = &json["totais"]["JAN"];
        assert_eq!(
            chaves(jan),
            BTreeSet::from(["total".into(), "contas".into(), "pendentes".into(), "porCategoria".into()])
        );
        assert!(jan["total"].is_i64(), "total do mês é inteiro de centavos, nunca float");
        let avulso = json["contasDoMes"].as_array().unwrap().iter().find(|c| c["avulso"] == true).unwrap();
        assert_eq!(avulso["valorFinal"], serde_json::json!(12_345));
        for campo in ["id", "entidadeNome", "categoria", "vencimento", "statusManual", "valorFinal"] {
            assert!(avulso.get(campo).is_some(), "ContaSaida sem `{campo}` quebra ContasDoMes/ProximaAcao");
        }
    }

    /// Espelho exato de `ContaSaida` em `src/types/domain.ts`. Campo a mais
    /// aqui vira payload morto na webview; campo renomeado vira `undefined` na
    /// tabela do Extrato sem erro nenhum.
    const CAMPOS_CONTA_SAIDA: [&str; 27] = [
        "id",
        "entidadeChave",
        "entidadeNome",
        "categoria",
        "competenciaAno",
        "competenciaMes",
        "competenciaOrigem",
        "parcela",
        "arquivos",
        "valorFinal",
        "previstoCentavos",
        "vencimento",
        "descontoValor",
        "descontoAte",
        "faixas",
        "dataPagamento",
        "origem",
        "consolidado",
        "valoresDivergentes",
        "confiancaBaixa",
        "valorConfirmado",
        "valorManual",
        "observacao",
        "observacaoManual",
        "statusManual",
        "naoClassificado",
        "avulso",
    ];

    #[tokio::test]
    async fn scan_month_serializa_exatamente_os_campos_que_o_extrato_le() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em)              VALUES ('avulso-contrato', 'Casa', 12345, '2026', 'JAN', 'Gás', '2026-01-10T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let json = serde_json::to_value(escanear_mes_completo(&pool, "2026", "JAN").await.unwrap()).unwrap();

        let conta = json[0].as_object().unwrap();
        assert_eq!(conta.keys().cloned().collect::<BTreeSet<_>>(), CAMPOS_CONTA_SAIDA.map(String::from).into());
        assert!(conta["valorFinal"].is_i64(), "valor da conta é inteiro de centavos, nunca float");
    }

    #[tokio::test]
    async fn status_vazio_desmarca_conta_paga() {
        let pool = pool_migrado().await;
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em)              VALUES ('avulso-pago', 'Casa', 5000, '2026', 'JAN', 'Gás', '2026-01-10T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let status_do_avulso = |contas: Vec<ContaSaida>| contas[0].status_manual.clone();

        salvar_override(&pool, "avulso-pago", OverridePatch { status: Some("pago".into()), ..Default::default() })
            .await
            .unwrap();
        let pago = status_do_avulso(escanear_mes_completo(&pool, "2026", "JAN").await.unwrap());
        salvar_override(&pool, "avulso-pago", OverridePatch { status: Some(String::new()), ..Default::default() })
            .await
            .unwrap();
        let desmarcado = status_do_avulso(escanear_mes_completo(&pool, "2026", "JAN").await.unwrap());

        assert_eq!(pago.as_deref(), Some("pago"));
        assert_eq!(desmarcado, None, "status \"\" é o \"voltar a pendente\" da tabela do Extrato");
    }

    #[tokio::test]
    async fn valores_extraidos_do_mes_pega_exatamente_as_chaves_do_mes() {
        let pool = pool_migrado().await;
        for chave in [
            "2026/contas/jan/a.pdf",
            "2026/contas/jan/sub/b.pdf",
            "2026/contas/jan0.pdf",
            "2026/contas/janeiro/c.pdf",
            "2026/contas/fev/d.pdf",
        ] {
            sqlx::query(
                "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo) VALUES (?, 1000, 'alta', 100, 1, 'arquivo.pdf')"
            )
            .bind(chave)
            .execute(&pool)
            .await
            .unwrap();
        }

        let extraidos = valores_extraidos_do_mes(&pool, "2026", "JAN").await.unwrap();
        assert_eq!(
            extraidos.len(),
            2,
            "deve casar exatamente a.pdf e sub/b.pdf, excluindo jan0.pdf, janeiro/c.pdf e fev/d.pdf"
        );
        assert!(extraidos.contains_key("2026/contas/jan/a.pdf"));
        assert!(extraidos.contains_key("2026/contas/jan/sub/b.pdf"));
    }

    #[tokio::test]
    async fn valores_extraidos_do_mes_marca_pdf_com_senha_pelo_motivo() {
        let pool = pool_migrado().await;
        for (chave, motivo) in [
            ("2025/contas/ago/claro.pdf", "protegido por senha"),
            ("2025/contas/ago/light.pdf", "senha incorreta"),
            ("2025/contas/ago/agua.pdf", "total a pagar [plumber]"),
        ] {
            sqlx::query(
                "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, motivo, tamanho_bytes, schema_extrator, arquivo) VALUES (?, NULL, 'nenhuma', ?, 100, 4, 'arquivo.pdf')"
            )
            .bind(chave)
            .bind(motivo)
            .execute(&pool)
            .await
            .unwrap();
        }

        let extraidos = valores_extraidos_do_mes(&pool, "2025", "AGO").await.unwrap();
        assert!(extraidos["2025/contas/ago/claro.pdf"].pdf_com_senha);
        assert!(extraidos["2025/contas/ago/light.pdf"].pdf_com_senha);
        assert!(!extraidos["2025/contas/ago/agua.pdf"].pdf_com_senha);
    }

    #[tokio::test]
    async fn valores_extraidos_do_mes_usa_indice_e_nao_varredura() {
        let pool = pool_migrado().await;
        let base = format!("{}/contas/{}", "2026".to_lowercase(), "jan".to_lowercase());
        let explain_sql = format!("EXPLAIN QUERY PLAN {SQL_VALORES_MES}");
        let rows: Vec<(i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(explain_sql))
            .bind(format!("{base}/"))
            .bind(format!("{base}0"))
            .fetch_all(&pool)
            .await
            .unwrap();

        let detail = rows.into_iter().map(|r| r.3).collect::<Vec<_>>().join(" ");
        assert!(detail.contains("SEARCH"), "deve conter SEARCH usando índice: {detail}");
        assert!(!detail.contains("SCAN"), "NÃO deve conter SCAN de varredura completa: {detail}");
    }

    #[tokio::test]
    async fn contexto_scan_e_um_snapshot_overrides_gravados_depois_nao_aparecem() {
        let pool = pool_migrado().await;

        // Precisa existir uma conta de verdade com esse id, senão o teste
        // passaria mesmo se ContextoScan reconsultasse overrides ao vivo —
        // não haveria nenhum ContaSaida pra aplicar o override em cima.
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES ('luz|2026-01', 'Casa', 5000, '2026', 'JAN', NULL, '2026-01-01T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let ctx = ContextoScan::carregar(&pool).await.unwrap();

        // Grava override depois do ContextoScan ter sido carregado
        salvar_override(&pool, "luz|2026-01", OverridePatch { valor_centavos: Some(9999), ..Default::default() })
            .await
            .unwrap();

        let contas = escanear_mes_com_contexto(&pool, &ctx, "2026", "JAN").await.unwrap();
        let conta = contas
            .iter()
            .find(|c| c.id == "luz|2026-01")
            .expect("a conta avulsa deve aparecer no scan, com ou sem override");
        assert_eq!(
            conta.valor_final,
            Some(5000),
            "override gravado após carregar ContextoScan não deve alterar o valor lido com o contexto anterior (ficaria 9999 se ContextoScan reconsultasse overrides ao vivo)"
        );
    }

    #[tokio::test]
    async fn escanear_mes_completo_com_raiz_inexistente_devolve_avulsos_sem_erro() {
        let pool = pool_migrado().await;
        configurar_raiz(&pool, Path::new("Z:/nao/existe")).await;

        let a = crate::avulsos::Avulso {
            id: "avulso:1".to_string(),
            categoria: "Outros".to_string(),
            valor_centavos: 2000,
            ano: "2026".to_string(),
            mes: "JAN".to_string(),
            descricao: None,
            criado_em: "2026-01-01T00:00:00Z".to_string(),
        };
        sqlx::query(
            "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(&a.categoria)
        .bind(a.valor_centavos)
        .bind(&a.ano)
        .bind(&a.mes)
        .bind(&a.descricao)
        .bind(&a.criado_em)
        .execute(&pool)
        .await
        .unwrap();

        let contas = escanear_mes_completo(&pool, "2026", "JAN").await.expect("não deve falhar com raiz inexistente");
        assert_eq!(contas.len(), 1);
        assert_eq!(contas[0].valor_final, Some(2000));
    }

    #[tokio::test]
    async fn valores_extraidos_do_ano_reparte_por_mes_sem_misturar_anos() {
        let pool = pool_migrado().await;
        for chave in ["2026/contas/jan/a.pdf", "2026/contas/fev/b.pdf", "2025/contas/jan/c.pdf"] {
            sqlx::query(
                "INSERT INTO valores_extraidos (chave_relativa, valor_centavos, confianca, tamanho_bytes, schema_extrator, arquivo) \
                 VALUES (?, 100, 'alta', 1, 1, 'x')",
            )
            .bind(chave)
            .execute(&pool)
            .await
            .expect("fixture deve gravar");
        }

        let por_mes = valores_extraidos_do_ano(&pool, "2026").await.expect("consulta não deve falhar");

        assert_eq!(por_mes.len(), 2);
        assert!(por_mes["JAN"].contains_key("2026/contas/jan/a.pdf"));
        assert!(por_mes["FEV"].contains_key("2026/contas/fev/b.pdf"));
        assert!(!por_mes.values().any(|m| m.contains_key("2025/contas/jan/c.pdf")));
    }

    #[tokio::test]
    async fn avulsos_do_ano_reparte_por_mes() {
        let pool = pool_migrado().await;
        for (id, ano, mes) in
            [("a1", "2026", "JAN"), ("a2", "2026", "JAN"), ("a3", "2026", "MAR"), ("a4", "2025", "JAN")]
        {
            sqlx::query(
                "INSERT INTO lancamentos_avulsos (id, categoria, valor_centavos, ano, mes, descricao, criado_em) \
                 VALUES (?, 'Mercado', 1000, ?, ?, 'x', '2026-01-01T00:00:00.000Z')",
            )
            .bind(id)
            .bind(ano)
            .bind(mes)
            .execute(&pool)
            .await
            .expect("fixture deve gravar");
        }

        let por_mes = avulsos::avulsos_do_ano(&pool, "2026").await.expect("consulta não deve falhar");

        assert_eq!(por_mes["JAN"].len(), 2);
        assert_eq!(por_mes["MAR"].len(), 1);
        assert!(!por_mes.contains_key("FEV"));
    }

    /// Data fixa dos testes de `totalizar` sem faixas: o dia não muda a soma.
    const HOJE_TESTE: &str = "2026-10-09";

    fn conta_de_teste(categoria: &str, valor: Option<i64>) -> ContaSaida {
        ContaSaida {
            id: format!("teste-{}", uuid::Uuid::new_v4()),
            entidade_chave: None,
            entidade_nome: "Teste".to_string(),
            categoria: categoria.to_string(),
            competencia_ano: "2026".to_string(),
            competencia_mes: "JAN".to_string(),
            competencia_origem: "manual".to_string(),
            parcela: None,
            arquivos: Vec::new(),
            valor_final: valor,
            previsto_centavos: None,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: None,
            consolidado: false,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            valor_manual: false,
            observacao: None,
            observacao_manual: None,
            status_manual: None,
            nao_classificado: false,
            avulso: false,
        }
    }

    #[test]
    fn totalizar_soma_por_categoria_conta_pendentes_e_satura() {
        let mut c1 = conta_de_teste("Casa", Some(100));
        let c2 = conta_de_teste("Casa", Some(50));
        let c3 = conta_de_teste("Lazer", None);
        let t = totalizar(&[c1.clone(), c2, c3], HOJE_TESTE);
        assert_eq!((t.total, t.contas, t.pendentes), (150, 3, 1));
        assert_eq!(t.por_categoria["Casa"], 150);
        assert!(!t.por_categoria.contains_key("Lazer"));

        c1.valor_final = Some(i64::MAX);
        let estourou = totalizar(&[c1, conta_de_teste("Casa", Some(10))], HOJE_TESTE);
        assert_eq!(estourou.total, i64::MAX, "satura em vez de entrar em pânico ou dar a volta");
    }

    /// Multa de trânsito: 80,00 até 20/05, 100,00 depois.
    fn conta_multa() -> ContaSaida {
        use crate::scanner::faixas::TipoFaixa;
        let mut c = conta_de_teste("Carro", Some(8000));
        c.faixas = Some(vec![
            FaixaPagamento {
                ate: Some("2026-05-20".into()),
                valor_centavos: 8000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento { ate: None, valor_centavos: 10000, tipo: TipoFaixa::Encargo, regra: None },
        ]);
        c
    }

    #[test]
    fn valor_exibido_de_conta_pendente_segue_a_faixa_de_hoje() {
        let c = conta_multa();
        assert_eq!(valor_exibido(&c, "2026-05-20"), Some(8000));
        assert_eq!(valor_exibido(&c, "2026-05-21"), Some(10000));
    }

    #[test]
    fn valor_exibido_de_conta_paga_fica_com_o_valor_consolidado() {
        let mut por_comprovante = conta_multa();
        por_comprovante.data_pagamento = Some("2026-05-15".into());
        let mut por_status = conta_multa();
        por_status.status_manual = Some("pago".into());

        assert_eq!(valor_exibido(&por_comprovante, "2026-10-09"), Some(8000));
        assert_eq!(valor_exibido(&por_status, "2026-10-09"), Some(8000));
    }

    #[test]
    fn valor_exibido_digitado_a_mao_vence_as_faixas() {
        let mut c = conta_multa();
        c.valor_final = Some(9000);
        c.valor_manual = true;
        assert_eq!(valor_exibido(&c, "2026-10-09"), Some(9000));
    }

    #[test]
    fn totalizar_soma_a_faixa_de_hoje_como_o_extrato() {
        let t = totalizar(&[conta_multa()], "2026-05-21");
        assert_eq!(t.total, 10000);
        assert_eq!(t.por_categoria["Carro"], 10000);
    }

    #[test]
    fn valor_exibido_sem_faixas_e_o_valor_final() {
        assert_eq!(valor_exibido(&conta_de_teste("Casa", Some(500)), "2026-10-09"), Some(500));
        assert_eq!(valor_exibido(&conta_de_teste("Casa", None), "2026-10-09"), None);
    }

    #[test]
    fn override_de_valor_marca_valor_manual_e_de_vencimento_nao() {
        let so_vencimento = OverrideLeitura { vencimento: Some("2026-07-01".into()), ..Default::default() };
        let com_valor = OverrideLeitura { valor_centavos: Some(9000), ..Default::default() };

        assert!(!aplicar_override(conta_multa(), Some(&so_vencimento)).valor_manual);
        assert!(aplicar_override(conta_multa(), Some(&com_valor)).valor_manual);
    }

    #[test]
    fn esta_paga_com_data_de_pagamento_e_pago() {
        let mut c = conta_de_teste("Casa", Some(100));
        assert!(!esta_paga(&c));

        c.data_pagamento = Some("2026-04-01".to_string());
        assert!(esta_paga(&c));

        c.data_pagamento = Some("   ".to_string());
        assert!(!esta_paga(&c));

        c.data_pagamento = None;
        c.status_manual = Some("pago".to_string());
        assert!(esta_paga(&c));

        c.status_manual = Some("PAGO".to_string());
        assert!(esta_paga(&c));

        c.status_manual = Some("pendente".to_string());
        assert!(!esta_paga(&c));

        c.status_manual = Some("pago parcial".to_string());
        assert!(!esta_paga(&c));

        c.data_pagamento = Some("2026-04-01".to_string());
        assert!(esta_paga(&c));
    }

    #[tokio::test]
    async fn salvar_override_com_faixas_validas_grava_json() {
        let pool = pool_migrado().await;
        let faixas = vec![crate::scanner::faixas::FaixaPagamento {
            tipo: crate::scanner::faixas::TipoFaixa::Desconto,
            valor_centavos: 9000,
            ate: Some("2026-01-10".to_string()),
            regra: None,
        }];
        salvar_override(&pool, "conta-faixa-1", OverridePatch { faixas: Some(faixas), ..Default::default() })
            .await
            .expect("salvar com faixas válidas deve passar");

        let faixas_salvas: Option<String> = sqlx::query_scalar("SELECT faixas_json FROM conta_overrides WHERE id = ?")
            .bind("conta-faixa-1")
            .fetch_one(&pool)
            .await
            .expect("deve encontrar override");
        assert!(faixas_salvas.is_some());
        let json = faixas_salvas.unwrap();
        assert!(!json.is_empty(), "não deve gravar string vazia");
        assert!(json.contains("9000"));
    }

    #[tokio::test]
    async fn salvar_override_com_id_vazio_ou_gigante_devolve_erro_e_nao_grava() {
        let pool = pool_migrado().await;
        assert!(salvar_override(&pool, "", OverridePatch::default()).await.is_err());
        assert!(salvar_override(&pool, "   ", OverridePatch::default()).await.is_err());
        assert!(salvar_override(&pool, &"x".repeat(300), OverridePatch::default()).await.is_err());

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn escanear_mes_completo_com_ano_ou_mes_invalido_devolve_vazio_sem_erro() {
        let pool = pool_migrado().await;
        let r1 = escanear_mes_completo(&pool, "../..", "JAN").await.unwrap();
        assert!(r1.is_empty());
        let r2 = escanear_mes_completo(&pool, "2026", "XXX").await.unwrap();
        assert!(r2.is_empty());
    }

    async fn vencimento_gravado(pool: &SqlitePool, id: &str) -> Option<String> {
        sqlx::query_scalar("SELECT vencimento FROM conta_overrides WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await
            .unwrap()
            .flatten()
    }

    fn patch_de_vencimento(vencimento: &str) -> OverridePatch {
        OverridePatch { vencimento: Some(vencimento.to_string()), ..Default::default() }
    }

    #[tokio::test]
    async fn salvar_override_aceita_29_de_fevereiro_so_em_ano_bissexto() {
        // Arrange
        let pool = pool_migrado().await;

        // Act
        let bissexto = salvar_override(&pool, "luz|2028|FEV", patch_de_vencimento("2028-02-29")).await;
        let comum = salvar_override(&pool, "luz|2027|FEV", patch_de_vencimento("2027-02-29")).await;

        // Assert
        assert!(bissexto.is_ok());
        assert_eq!(vencimento_gravado(&pool, "luz|2028|FEV").await.as_deref(), Some("2028-02-29"));
        assert!(comum.is_err(), "29/02/2027 não existe no calendário");
        assert_eq!(vencimento_gravado(&pool, "luz|2027|FEV").await, None, "nada é gravado");
    }

    #[tokio::test]
    async fn salvar_override_recusa_vencimento_fora_do_calendario_e_aceita_vazio_para_limpar() {
        // Arrange
        let pool = pool_migrado().await;
        let invalidos = ["2026-13-01", "2026-04-31", "lixo", "15/01/2026", "2026-1-5", " 2026-01-05"];

        // Act & Assert
        for v in invalidos {
            assert!(
                salvar_override(&pool, "agua|2026|JAN", patch_de_vencimento(v)).await.is_err(),
                "{v} deveria ser recusado"
            );
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 0);
        assert!(
            salvar_override(&pool, "agua|2026|JAN", patch_de_vencimento("")).await.is_ok(),
            "vazio limpa o vencimento"
        );
    }

    #[test]
    fn totalizar_satura_no_negativo_e_por_categoria_e_zero_confirmado_nao_e_pendente() {
        // Arrange
        let negativos = [conta_de_teste("Estorno", Some(i64::MIN)), conta_de_teste("Estorno", Some(-10))];
        let por_categoria = [conta_de_teste("Casa", Some(i64::MAX)), conta_de_teste("Casa", Some(10))];
        let anulada = [conta_de_teste("Lazer", Some(0))];

        // Act
        let t_negativo = totalizar(&negativos, HOJE_TESTE);
        let t_categoria = totalizar(&por_categoria, HOJE_TESTE);
        let t_anulada = totalizar(&anulada, HOJE_TESTE);

        // Assert
        assert_eq!(t_negativo.total, i64::MIN, "satura no piso em vez de dar a volta");
        assert_eq!(t_negativo.por_categoria["Estorno"], i64::MIN);
        assert_eq!(t_categoria.por_categoria["Casa"], i64::MAX);
        assert_eq!(
            (t_anulada.total, t_anulada.contas, t_anulada.pendentes),
            (0, 1, 0),
            "R$ 0,00 confirmado é valor, não pendência"
        );
        assert_eq!(t_anulada.por_categoria["Lazer"], 0);
    }

    #[tokio::test]
    async fn pdf_corrompido_na_pasta_do_mes_aparece_sem_valor_e_o_scan_nao_falha() {
        // Arrange: bytes que não são PDF, com extensão .pdf, na pasta do mês
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();
        let raiz = tempfile::tempdir().unwrap();
        criar_ano_com_contas(raiz.path(), "2026", &["SET"]);
        let pasta = raiz.path().join("2026").join("Contas").join("SET");
        std::fs::write(pasta.join("Fatura Light SET26.pdf"), b"%PDF-1.7 truncado sem xref nem trailer").unwrap();
        configurar_raiz(&pool, raiz.path()).await;

        // Act
        let contas = escanear_mes_completo(&pool, "2026", "SET").await;
        let visao = visao_geral_scan_logic(&pool, "2026", "set").await;

        // Assert
        let contas = contas.expect("PDF corrompido não pode derrubar o scan");
        let conta = contas
            .iter()
            .find(|c| c.arquivos.iter().any(|a| a.nome_arquivo == "Fatura Light SET26.pdf"))
            .expect("o arquivo continua listado para o usuário agir");
        assert_eq!(conta.valor_final, None, "sem valor lido, nunca um valor inventado");
        let visao = visao.expect("Visão Geral também não falha");
        assert_eq!(visao.contas_do_mes.len(), contas.len(), "mês em minúsculo é o mesmo mês");
        assert_eq!(visao.totais["SET"].pendentes, contas.len());
        assert_eq!(visao.totais["SET"].total, 0);
    }

    #[tokio::test]
    async fn salvar_override_recusa_faixa_com_data_inexistente_fevereiro_30() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![crate::scanner::faixas::FaixaPagamento {
                ate: Some("2026-02-30".to_string()),
                valor_centavos: 1000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            }]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2026|JAN", patch).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert!(res.is_err(), "faixa com 2026-02-30 deveria retornar Err");
        assert_eq!(count, 0, "nada deveria ser gravado para 2026-02-30");
    }

    #[tokio::test]
    async fn salvar_override_recusa_faixa_com_mes_invalido_13() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![crate::scanner::faixas::FaixaPagamento {
                ate: Some("2026-13-01".to_string()),
                valor_centavos: 1000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            }]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2026|JAN", patch).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert!(res.is_err(), "faixa com 2026-13-01 deveria retornar Err");
        assert_eq!(count, 0, "nada deveria ser gravado para 2026-13-01");
    }

    #[tokio::test]
    async fn salvar_override_recusa_faixa_com_ano_de_dois_digitos() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![crate::scanner::faixas::FaixaPagamento {
                ate: Some("26-02-01".to_string()),
                valor_centavos: 1000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            }]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2026|JAN", patch).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert!(res.is_err(), "faixa com 26-02-01 deveria retornar Err");
        assert_eq!(count, 0, "nada deveria ser gravado para 26-02-01");
    }

    #[tokio::test]
    async fn salvar_override_recusa_faixa_com_data_vazia() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![crate::scanner::faixas::FaixaPagamento {
                ate: Some("".to_string()),
                valor_centavos: 1000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            }]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2026|JAN", patch).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert!(res.is_err(), "faixa com string vazia deveria retornar Err");
        assert_eq!(count, 0, "nada deveria ser gravado para string vazia");
    }

    #[tokio::test]
    async fn salvar_override_aceita_faixa_com_29_de_fevereiro_em_ano_bissexto() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![crate::scanner::faixas::FaixaPagamento {
                ate: Some("2028-02-29".to_string()),
                valor_centavos: 1000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            }]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2028|FEV", patch).await;
        assert!(res.is_ok());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn salvar_override_aceita_faixa_sem_data_limite() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![crate::scanner::faixas::FaixaPagamento {
                ate: None,
                valor_centavos: 1000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            }]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2026|JAN", patch).await;
        assert!(res.is_ok());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn salvar_override_com_uma_faixa_boa_e_uma_ruim_nao_grava_nenhuma() {
        let pool = pool_migrado().await;
        let patch = OverridePatch {
            faixas: Some(vec![
                crate::scanner::faixas::FaixaPagamento {
                    ate: Some("2026-05-10".to_string()),
                    valor_centavos: 1000,
                    tipo: crate::scanner::faixas::TipoFaixa::Normal,
                    regra: None,
                },
                crate::scanner::faixas::FaixaPagamento {
                    ate: Some("2026-02-30".to_string()),
                    valor_centavos: 1200,
                    tipo: crate::scanner::faixas::TipoFaixa::Encargo,
                    regra: None,
                },
            ]),
            ..Default::default()
        };
        let res = salvar_override(&pool, "conta|2026|MAI", patch).await;
        assert!(res.is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn limpar_so_os_campos_pedidos() {
        let pool = pool_migrado().await;
        salvar_override(
            &pool,
            "agua|2026-01",
            OverridePatch {
                valor_centavos: Some(1000),
                observacao: Some("obs original".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        conta_override_limpar_core(&pool, "agua|2026-01", &["valor".to_string()]).await.unwrap();

        let overrides = ler_overrides(&pool).await.unwrap();
        let item = overrides.get("agua|2026-01").expect("linha ainda deve existir");
        assert_eq!(item.valor_centavos, None, "valor deve ter sido limpo");
        assert_eq!(item.observacao.as_deref(), Some("obs original"), "observacao deve ser mantida");
    }

    #[tokio::test]
    async fn limpar_tudo_apaga_a_linha() {
        let pool = pool_migrado().await;
        salvar_override(&pool, "agua|2026-01", OverridePatch { valor_centavos: Some(1000), ..Default::default() })
            .await
            .unwrap();

        conta_override_limpar_core(&pool, "agua|2026-01", &["valor".to_string()]).await.unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM conta_overrides WHERE id = 'agua|2026-01'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "linha deve ser removida quando todos os campos forem nulos");
    }

    #[tokio::test]
    async fn campo_desconhecido_nao_toca_no_banco() {
        let pool = pool_migrado().await;
        salvar_override(
            &pool,
            "agua|2026-01",
            OverridePatch { valor_centavos: Some(1000), status: Some("pago".to_string()), ..Default::default() },
        )
        .await
        .unwrap();

        let res_desconhecido = conta_override_limpar_core(&pool, "agua|2026-01", &["invalido".to_string()]).await;
        assert_eq!(res_desconhecido.unwrap_err(), "campo desconhecido");

        let res_status = conta_override_limpar_core(&pool, "agua|2026-01", &["status".to_string()]).await;
        assert_eq!(res_status.unwrap_err(), "campo desconhecido", "status deve ser recusado");

        let overrides = ler_overrides(&pool).await.unwrap();
        let item = overrides.get("agua|2026-01").unwrap();
        assert_eq!(item.valor_centavos, Some(1000), "banco não pode ser alterado");
        assert_eq!(item.status.as_deref(), Some("pago"), "status não pode ser alterado");
    }

    #[tokio::test]
    async fn id_sem_override_nao_falha() {
        let pool = pool_migrado().await;
        let res = conta_override_limpar_core(&pool, "nao_existe|2026-01", &["valor".to_string()]).await;
        assert!(res.is_ok(), "id sem override deve retornar Ok(())");
    }

    #[tokio::test]
    async fn limpar_valor_tira_a_marca_de_manual() {
        let pool = pool_migrado().await;
        scanner::dicionario::semear_se_vazio(&pool).await.unwrap();

        let tmp = tempfile::tempdir().unwrap();
        criar_ano_com_contas(tmp.path(), "2025", &["DEZ"]);
        let dir = tmp.path().join("2025").join("Contas").join("DEZ");
        std::fs::write(dir.join("Fatura Light DEZ25.pdf"), b"a").unwrap();
        configurar_raiz(&pool, tmp.path()).await;

        salvar_override(&pool, "energia|2025-12", OverridePatch { valor_centavos: Some(45000), ..Default::default() })
            .await
            .unwrap();

        let contas_com_override = escanear_mes_completo(&pool, "2025", "DEZ").await.unwrap();
        let energia_manual =
            contas_com_override.iter().find(|c| c.entidade_chave.as_deref() == Some("energia")).unwrap();
        assert!(energia_manual.valor_manual);
        assert_eq!(energia_manual.origem.as_deref(), Some("manual"));

        conta_override_limpar_core(&pool, "energia|2025-12", &["valor".to_string()]).await.unwrap();

        let contas_limpas = escanear_mes_completo(&pool, "2025", "DEZ").await.unwrap();
        let energia_limpa = contas_limpas.iter().find(|c| c.entidade_chave.as_deref() == Some("energia")).unwrap();
        assert!(!energia_limpa.valor_manual, "valor_manual deve ser falso após limpar override de valor");
        assert_ne!(energia_limpa.origem.as_deref(), Some("manual"), "origem não deve mais ser manual");
    }

    #[tokio::test]
    async fn salvar_override_ordena_faixas_por_ate_antes_de_gravar() {
        use crate::scanner::faixas::{FaixaPagamento, TipoFaixa};
        let pool = pool_migrado().await;
        let faixas = vec![
            FaixaPagamento { ate: None, valor_centavos: 13_000, tipo: TipoFaixa::Encargo, regra: None },
            FaixaPagamento {
                ate: Some("2026-05-20".into()),
                valor_centavos: 10_000,
                tipo: TipoFaixa::Normal,
                regra: None,
            },
            FaixaPagamento {
                ate: Some("2026-05-10".into()),
                valor_centavos: 9_000,
                tipo: TipoFaixa::Desconto,
                regra: None,
            },
        ];

        salvar_override(&pool, "luz|2026-05", OverridePatch { faixas: Some(faixas), ..Default::default() })
            .await
            .unwrap();

        let json: String = sqlx::query_scalar("SELECT faixas_json FROM conta_overrides WHERE id = 'luz|2026-05'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let salvas = crate::scanner::faixas::de_json(Some(&json)).unwrap();
        let datas: Vec<Option<&str>> = salvas.iter().map(|f| f.ate.as_deref()).collect();
        assert_eq!(datas, vec![Some("2026-05-10"), Some("2026-05-20"), None]);
    }
}
