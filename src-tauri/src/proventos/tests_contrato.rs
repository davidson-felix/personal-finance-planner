//! Contrato IPC do histórico de proventos: chaves em camelCase e o espelho
//! em `src/types/proventos.ts` (P7 §1). Dados fictícios, nenhum valor real.

use super::erro::CodigoErroProventos;
use super::tipos::{LinhaProventosHistoricoDto, OrigemProvento, RecusaLote, ResultadoLoteHolerite, TipoPendente};
use crate::contrato_teste::assert_contrato;

fn exemplo() -> LinhaProventosHistoricoDto {
    LinhaProventosHistoricoDto {
        id: 1,
        ano: "2026".into(),
        mes: "01".into(),
        valor_liquido_centavos: 500_000,
        origem: OrigemProvento::Holerite,
        caminho_documento: Some("Proventos/Contracheques de Pagamento/exemplo.pdf".into()),
        hash_sha256: Some("a".repeat(64)),
        confirmado_em: "2026-01-10T09:00:00.000Z".into(),
        desfeito_em: None,
    }
}

#[test]
fn linha_tem_exatamente_as_chaves_do_contrato() {
    assert_contrato(
        &exemplo(),
        &[
            "id",
            "ano",
            "mes",
            "valorLiquidoCentavos",
            "origem",
            "caminhoDocumento",
            "hashSha256",
            "confirmadoEm",
            "desfeitoEm",
        ],
    );
}

#[test]
fn tipo_pendente_serializa_em_camel_case() {
    for (tipo, esperado) in [
        (TipoPendente::Comprovante, "comprovante"),
        (TipoPendente::HoleriteMensal, "holeriteMensal"),
        (TipoPendente::ReceitaRecebida, "receitaRecebida"),
        (TipoPendente::ReceitaAConfirmar, "receitaAConfirmar"),
    ] {
        let json = serde_json::to_value(tipo).expect("serialização de TipoPendente");
        assert_eq!(json, esperado);
    }
}

#[test]
fn origem_serializa_em_snake_case() {
    let json = serde_json::to_value(OrigemProvento::Holerite).expect("serialização de OrigemProvento");
    assert_eq!(json, "holerite");
}

#[test]
fn resultado_lote_holerite_e_recusa_lote_tem_chaves_do_contrato() {
    let dto = ResultadoLoteHolerite {
        guardados: vec![exemplo()],
        recusados: vec![RecusaLote {
            caminho: Some("Proventos/Contracheques de Pagamento/recusado.pdf".into()),
            codigo: CodigoErroProventos::MesJaConfirmado,
        }],
    };
    assert_contrato(&dto, &["guardados", "recusados"]);
    assert_contrato(&dto.recusados[0], &["caminho", "codigo"]);
}
