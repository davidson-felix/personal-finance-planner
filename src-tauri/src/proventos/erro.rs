//! Erro tipado do histórico de proventos (P7 §3): código fixo (para o front
//! decidir o que fazer) e mensagem fixa em português (para mostrar direto na tela).

use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CodigoErroProventos {
    ForaDoEscopoPermitido,
    MesJaConfirmado,
    Banco,
    ReceitaExtraInvalida,
    Interno,
}

impl CodigoErroProventos {
    pub fn mensagem(self) -> &'static str {
        match self {
            CodigoErroProventos::ForaDoEscopoPermitido => "Este arquivo está fora da pasta de documentos permitida.",
            CodigoErroProventos::MesJaConfirmado => {
                "Este mês já tem um valor confirmado. Desfaça antes de confirmar outro."
            }
            CodigoErroProventos::Banco => {
                "Não foi possível salvar. Tente de novo; se repetir, restaure o último backup em Configurações."
            }
            CodigoErroProventos::ReceitaExtraInvalida => "Confira a data, o valor e a descrição da receita extra.",
            CodigoErroProventos::Interno => "Algo deu errado aqui. Feche e abra o módulo.",
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErroProventos {
    pub codigo: CodigoErroProventos,
    pub mensagem: String,
}

impl ErroProventos {
    pub fn novo(codigo: CodigoErroProventos) -> Self {
        Self { codigo, mensagem: codigo.mensagem().to_string() }
    }
}

impl std::fmt::Display for ErroProventos {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.mensagem)
    }
}

impl std::error::Error for ErroProventos {}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
mod tests {
    use super::*;

    const TODOS: [CodigoErroProventos; 5] = [
        CodigoErroProventos::ForaDoEscopoPermitido,
        CodigoErroProventos::MesJaConfirmado,
        CodigoErroProventos::Banco,
        CodigoErroProventos::ReceitaExtraInvalida,
        CodigoErroProventos::Interno,
    ];

    #[test]
    fn todo_codigo_tem_mensagem_valida() {
        for codigo in TODOS {
            let msg = codigo.mensagem();
            assert!(!msg.is_empty(), "mensagem vazia para {codigo:?}");
            assert!(msg.ends_with('.'), "mensagem deve terminar em ponto final: {msg:?}");
            assert!(!msg.contains('{') && !msg.contains('}'), "mensagem não deve conter chaves: {msg:?}");
        }
    }

    #[test]
    fn serializacao_erro_proventos() {
        let erro = ErroProventos::novo(CodigoErroProventos::MesJaConfirmado);
        let json = serde_json::to_value(&erro).expect("serialização de ErroProventos");
        assert_eq!(json["codigo"], "mes_ja_confirmado");
        assert_eq!(json["mensagem"], "Este mês já tem um valor confirmado. Desfaça antes de confirmar outro.");
    }
}
