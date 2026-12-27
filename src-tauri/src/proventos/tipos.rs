//! Contrato IPC do histórico de proventos (P7 §1). Espelho em TypeScript:
//! `src/types/proventos.ts`; `tests_contrato.rs` trava as chaves.

use serde::{Deserialize, Serialize};

use crate::proventos::erro::CodigoErroProventos;

/// Distingue o cartão de pendência da Caixa de entrada (P7 §1.3): o holerite
/// mensal entra na mesma lista de `Pendente` que o comprovante de sempre,
/// só com rótulo e campos usados diferentes — nunca um tipo-irmão.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TipoPendente {
    Comprovante,
    HoleriteMensal,
    ReceitaRecebida,
    ReceitaAConfirmar,
}

/// Por quê o holerite/comprovante entrou no histórico (P7 §1.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrigemProvento {
    Holerite,
}

/// Uma linha ativa ou desfeita de `proventos_historico`. A leitura do banco
/// monta este DTO campo a campo — `origem` é `TEXT` no SQLite, sem
/// `derive(sqlx::FromRow)` automático para o enum.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LinhaProventosHistoricoDto {
    pub id: i64,
    pub ano: String,
    pub mes: String,
    pub valor_liquido_centavos: i64,
    pub origem: OrigemProvento,
    pub caminho_documento: Option<String>,
    pub hash_sha256: Option<String>,
    pub confirmado_em: String,
    pub desfeito_em: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ItemLoteHolerite {
    pub ano: String,
    pub mes: String,
    pub valor_centavos: i64,
    #[serde(default)]
    pub caminho: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecusaLote {
    pub caminho: Option<String>,
    pub codigo: CodigoErroProventos,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResultadoLoteHolerite {
    pub guardados: Vec<LinhaProventosHistoricoDto>,
    pub recusados: Vec<RecusaLote>,
}
