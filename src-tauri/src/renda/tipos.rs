use serde::{Deserialize, Serialize};

use crate::proventos::erro::{CodigoErroProventos, ErroProventos};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TipoReceitaExtra {
    Freelance,
    Venda,
    Outro,
}

impl TipoReceitaExtra {
    pub fn como_str(&self) -> &'static str {
        match self {
            TipoReceitaExtra::Freelance => "freelance",
            TipoReceitaExtra::Venda => "venda",
            TipoReceitaExtra::Outro => "outro",
        }
    }
}

impl std::str::FromStr for TipoReceitaExtra {
    type Err = ErroProventos;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "freelance" => Ok(TipoReceitaExtra::Freelance),
            "venda" => Ok(TipoReceitaExtra::Venda),
            "outro" => Ok(TipoReceitaExtra::Outro),
            _ => Err(ErroProventos::novo(CodigoErroProventos::Banco)),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinhaReceitaExtraDto {
    pub id: i64,
    pub data_recebimento: String,
    pub valor_centavos: i64,
    pub descricao: String,
    pub tipo: TipoReceitaExtra,
    pub criado_em: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BaseRenda {
    Contracheque,
    /// Mês sem contracheque, estimado pelo líquido do último contracheque guardado.
    UltimoContracheque,
    Prevista,
    Nenhuma,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RendaDoMesDto {
    pub ano: String,
    pub mes: String,
    pub contracheque_centavos: Option<i64>,
    pub extras_centavos: i64,
    pub prevista_centavos: Option<i64>,
    pub base: BaseRenda,
    pub total_centavos: Option<i64>,
    /// Renda extra ativa do mês (tabela `renda_extra`), fora de `total_centavos`: a tela soma os dois.
    pub renda_extra_centavos: i64,
}

/// Uma rubrica de desconto de um mês do contracheque de pagamento. Valor sensível: só banco e tela.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RubricaDoContrachequeDto {
    pub nome: String,
    pub categoria: String,
    pub valor_centavos: i64,
}

/// Bruto, descontos e líquido de um mês com decomposição lida e conferida (bruto − descontos = líquido).
/// `outros_centavos` é o que sobra dos descontos depois das quatro categorias que o extrator reconhece.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MesDoContrachequeDto {
    pub mes: String,
    pub bruto_centavos: i64,
    pub descontos_centavos: i64,
    pub liquido_centavos: i64,
    pub saude_centavos: i64,
    pub emprestimo_centavos: i64,
    pub previdencia_centavos: i64,
    pub imposto_centavos: i64,
    pub outros_centavos: i64,
    pub rubricas: Vec<RubricaDoContrachequeDto>,
}

/// Por que um mês com contracheque guardado ficou fora da soma.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MotivoMesFora {
    /// Sem decomposição lida: contracheque anterior ao schema 15, valor digitado à mão ou informe anual.
    SemLeitura,
    /// Lida, mas as contas não fecham (bruto − descontos ≠ líquido, ou categorias maiores que os descontos).
    NaoConfere,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MesForaDoContrachequeDto {
    pub mes: String,
    pub motivo: MotivoMesFora,
}

/// Meses do ano com decomposição conferida, em ordem, e os meses com contracheque guardado que ficaram de fora.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContrachequeDoAnoDto {
    pub meses: Vec<MesDoContrachequeDto>,
    pub meses_fora: Vec<MesForaDoContrachequeDto>,
}
