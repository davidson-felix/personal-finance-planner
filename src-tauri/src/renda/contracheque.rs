//! Contracheque de pagamento do ano: soma por mês da decomposição lida pelo extrator (bruto, descontos, rubricas).
//! O valor é sensível: só vai ao banco e à tela, nunca a log nem a mensagem de erro.
//!
//! O contracheque guardado (`proventos_historico`) só tem o líquido e um caminho absoluto; a leitura do extrator
//! (`valores_extraidos`) tem caminho relativo. Por isso a junção é por ano, mês e líquido igual: mês que não
//! junta vai para «sem leitura» e nunca entra na soma.

use std::collections::HashMap;

use sqlx::{Row, SqlitePool};

use crate::extracao::DecomposicaoHolerite;
use crate::proventos::erro::{CodigoErroProventos, ErroProventos};
use crate::renda::tipos::{ContrachequeDoAnoDto, MesDoContrachequeDto, MesForaDoContrachequeDto, MotivoMesFora, RubricaDoContrachequeDto};

fn erro_banco() -> ErroProventos {
    ErroProventos::novo(CodigoErroProventos::Banco)
}

/// Fecha as contas do mês: bruto − descontos = líquido e as quatro categorias cabem nos descontos.
/// Aritmética conferida: valor absurdo no JSON do cache vale como «não confere», nunca como estouro.
fn fechar_mes(
    mes: &str,
    liquido: i64,
    bruto: i64,
    descontos: i64,
    d: &DecomposicaoHolerite,
) -> Option<MesDoContrachequeDto> {
    let valores =
        [bruto, descontos, d.saude_centavos, d.emprestimo_centavos, d.previdencia_centavos, d.imposto_centavos];
    if valores.iter().any(|v| *v < 0) || bruto.checked_sub(descontos)? != liquido {
        return None;
    }
    let categorias = d
        .saude_centavos
        .checked_add(d.emprestimo_centavos)?
        .checked_add(d.previdencia_centavos)?
        .checked_add(d.imposto_centavos)?;
    let outros = descontos.checked_sub(categorias).filter(|o| *o >= 0)?;
    Some(MesDoContrachequeDto {
        mes: mes.to_string(),
        bruto_centavos: bruto,
        descontos_centavos: descontos,
        liquido_centavos: liquido,
        saude_centavos: d.saude_centavos,
        emprestimo_centavos: d.emprestimo_centavos,
        previdencia_centavos: d.previdencia_centavos,
        imposto_centavos: d.imposto_centavos,
        outros_centavos: outros,
        rubricas: d
            .rubricas
            .iter()
            .map(|r| RubricaDoContrachequeDto {
                nome: r.nome.clone(),
                categoria: r.categoria.clone(),
                valor_centavos: r.valor_centavos,
            })
            .collect(),
    })
}

pub async fn contracheque_do_ano_no_banco(pool: &SqlitePool, ano: &str) -> Result<ContrachequeDoAnoDto, ErroProventos> {
    if !crate::scanner::ano_valido(ano) {
        return Err(ErroProventos::novo(CodigoErroProventos::Interno));
    }

    let guardados = sqlx::query(
        "SELECT mes, valor_liquido_centavos FROM proventos_historico \
         WHERE ano = ? AND desfeito_em IS NULL ORDER BY mes",
    )
    .bind(ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;

    // Cópias do mesmo contracheque (Syncthing, "(1)") têm a mesma decomposição: a ordem por nome só fixa qual vale.
    let leituras = sqlx::query(
        "SELECT mes_referencia, liquido_centavos, decomposicao_json FROM valores_extraidos \
         WHERE ano_referencia = ? AND mes_referencia IS NOT NULL AND liquido_centavos IS NOT NULL \
         AND decomposicao_json IS NOT NULL ORDER BY chave_relativa",
    )
    .bind(ano)
    .fetch_all(pool)
    .await
    .map_err(|_| erro_banco())?;

    let mut por_mes: HashMap<String, Vec<(i64, DecomposicaoHolerite)>> = HashMap::new();
    for linha in leituras {
        let mes: String = linha.try_get("mes_referencia").map_err(|_| erro_banco())?;
        let liquido: i64 = linha.try_get("liquido_centavos").map_err(|_| erro_banco())?;
        let json: String = linha.try_get("decomposicao_json").map_err(|_| erro_banco())?;
        if let Some(decomposicao) = DecomposicaoHolerite::de_json(Some(&json)) {
            por_mes.entry(mes).or_default().push((liquido, decomposicao));
        }
    }

    let mut meses = Vec::new();
    let mut meses_fora = Vec::new();
    for linha in guardados {
        let mes: String = linha.try_get("mes").map_err(|_| erro_banco())?;
        let liquido: i64 = linha.try_get("valor_liquido_centavos").map_err(|_| erro_banco())?;

        let mut leu_bruto_e_descontos = false;
        let mut fechado = None;
        for (_, d) in por_mes.get(&mes).into_iter().flatten().filter(|(l, _)| *l == liquido) {
            let (Some(bruto), Some(descontos)) = (d.bruto_centavos, d.descontos_centavos) else {
                continue;
            };
            leu_bruto_e_descontos = true;
            if let Some(m) = fechar_mes(&mes, liquido, bruto, descontos, d) {
                fechado = Some(m);
                break;
            }
        }

        match fechado {
            Some(m) => meses.push(m),
            None => meses_fora.push(MesForaDoContrachequeDto {
                mes,
                motivo: if leu_bruto_e_descontos { MotivoMesFora::NaoConfere } else { MotivoMesFora::SemLeitura },
            }),
        }
    }
    Ok(ContrachequeDoAnoDto { meses, meses_fora })
}
