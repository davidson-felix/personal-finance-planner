//! Parsing dos 3 arquivos JSON legados do app v1 (Electron) — v1 nunca teve
//! banco de dados, só JSON solto + varredura de pastas ao vivo (mesmo
//! padrão que este app usa hoje). Formas confirmadas por
//! leitura direta dos arquivos reais do usuário durante a exploração que
//! precedeu este módulo.

use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::HashMap;

/// `dados_financeiros.json` — chave = `"<chaveGrupo>|<AAAA-MM>"`, valores em
/// reais (não centavos), como no resto do v1.
#[derive(Debug, Deserialize)]
pub struct DadosFinanceirosLegado(pub HashMap<String, OverrideLegado>);

#[derive(Debug, Deserialize, Default)]
pub struct OverrideLegado {
    pub valor: Option<NumeroJson>,
    pub previsto: Option<NumeroJson>,
    pub status: Option<String>,
    pub observacao: Option<String>,
    pub vencimento: Option<String>,
}

/// `lancamentos-avulsos.json`.
#[derive(Debug, Deserialize)]
pub struct AvulsosLegado {
    pub lancamentos: Vec<AvulsoLegado>,
}

#[derive(Debug, Deserialize)]
pub struct AvulsoLegado {
    pub id: String,
    pub categoria: String,
    pub valor: NumeroJson,
    pub ano: String,
    pub mes: String,
    pub descricao: Option<String>,
    #[serde(rename = "criadoEm")]
    pub criado_em: String,
}

/// `orcamento.json` — mapa categoria -> meta em reais. `alocacao.json` (o
/// outro arquivo de metas do v1) guarda percentual de alocação, sem coluna
/// equivalente em `orcamento_metas`, e fica fora desta migração.
#[derive(Debug, Deserialize)]
pub struct OrcamentoLegado(pub HashMap<String, NumeroJson>);

/// Número do JSON do v1 guardado como texto cru: os reais nunca passam por
/// `f64`, a conversão para centavos é feita dígito a dígito.
pub type NumeroJson = Box<RawValue>;

/// Maior expoente aceito em notação científica (`1e21`, `5e-7`): além disso
/// o valor não é dinheiro de conta de casa, é lixo no arquivo.
const EXPOENTE_MAXIMO: i32 = 30;

/// Número do JSON legado -> centavos inteiros.
pub fn centavos_do_json(numero: &RawValue) -> Result<i64, String> {
    centavos_de_texto_decimal(numero.get())
}

/// Texto decimal em reais (como o JS do v1 grava: "89.99", "-15.5",
/// "89.99999999999999", "1e-7") -> centavos, só com aritmética inteira.
/// Arredonda o ruído de ponto flutuante do v1 para o centavo mais próximo
/// (meio para longe do zero) e preserva o sinal. Texto que não é número ou
/// valor que não cabe em `i64` volta `Err` — nunca satura em silêncio.
pub fn centavos_de_texto_decimal(texto: &str) -> Result<i64, String> {
    let invalido = || format!("valor {texto} não é um número");
    let fora_da_faixa = || format!("valor {texto} fora da faixa aceita");

    let (negativo, sem_sinal) = match texto.strip_prefix('-') {
        Some(resto) => (true, resto),
        None => (false, texto),
    };
    let (mantissa, expoente) = match sem_sinal.split_once(['e', 'E']) {
        Some((m, e)) => (m, e.strip_prefix('+').unwrap_or(e).parse::<i32>().map_err(|_| invalido())?),
        None => (sem_sinal, 0),
    };
    if expoente.abs() > EXPOENTE_MAXIMO {
        return Err(fora_da_faixa());
    }
    let (inteira, fracao) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let so_digitos = |parte: &str| parte.bytes().all(|b| b.is_ascii_digit());
    if inteira.is_empty() || !so_digitos(inteira) || !so_digitos(fracao) {
        return Err(invalido());
    }

    // valor = dígitos × 10^(expoente − casas); centavos = valor × 100.
    let digitos = format!("{inteira}{fracao}");
    let casas = i64::try_from(fracao.len()).map_err(|_| fora_da_faixa())?;
    let deslocamento = i64::from(expoente) + 2 - casas;
    let para_i64 = |d: &str| -> Result<i64, String> {
        let d = d.trim_start_matches('0');
        if d.is_empty() {
            Ok(0)
        } else {
            d.parse::<i64>().map_err(|_| fora_da_faixa())
        }
    };

    let magnitude = if deslocamento >= 0 {
        let potencia =
            u32::try_from(deslocamento).ok().and_then(|d| 10_i64.checked_pow(d)).ok_or_else(fora_da_faixa)?;
        para_i64(&digitos)?.checked_mul(potencia).ok_or_else(fora_da_faixa)?
    } else {
        let cortar = usize::try_from(-deslocamento).map_err(|_| fora_da_faixa())?;
        let digitos = format!("{}{digitos}", "0".repeat((cortar + 1).saturating_sub(digitos.len())));
        let (mantidos, descartados) = digitos.split_at(digitos.len() - cortar);
        let arredonda_para_cima = descartados.as_bytes()[0] >= b'5';
        para_i64(mantidos)?.checked_add(i64::from(arredonda_para_cima)).ok_or_else(fora_da_faixa)?
    };
    Ok(if negativo { -magnitude } else { magnitude })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn centavos(texto: &str) -> Result<i64, String> {
        centavos_de_texto_decimal(texto)
    }

    #[test]
    fn arredonda_ruido_de_ponto_flutuante_do_v1_para_o_centavo() {
        assert_eq!(centavos("89.99999"), Ok(9000));
        assert_eq!(centavos("89.99999999999999"), Ok(9000));
        assert_eq!(centavos("0.30000000000000004"), Ok(30));
        assert_eq!(centavos("1.005"), Ok(101));
        assert_eq!(centavos("1.004"), Ok(100));
    }

    #[test]
    fn preserva_sinal_de_estorno_negativo() {
        assert_eq!(centavos("-15.5"), Ok(-1550));
        assert_eq!(centavos("-0.005"), Ok(-1));
    }

    #[test]
    fn inteiro_sem_ponto_e_valor_exato() {
        assert_eq!(centavos("100"), Ok(10_000));
        assert_eq!(centavos("100.0"), Ok(10_000));
        assert_eq!(centavos("0"), Ok(0));
        assert_eq!(centavos("1500.25"), Ok(150_025));
    }

    #[test]
    fn aceita_notacao_cientifica_que_o_js_grava() {
        assert_eq!(centavos("1e3"), Ok(100_000));
        assert_eq!(centavos("1.5E+2"), Ok(15_000));
        assert_eq!(centavos("5e-7"), Ok(0));
        assert_eq!(centavos("5e-3"), Ok(1));
    }

    #[test]
    fn valor_gigante_ou_texto_invalido_vira_erro_em_vez_de_saturar() {
        assert!(centavos("99999999999999999999").is_err());
        assert!(centavos("1e21").is_err());
        assert!(centavos("1e999999").is_err());
        assert!(centavos("\"12,50\"").is_err());
        assert!(centavos("").is_err());
        assert!(centavos(".5").is_err());
    }

    #[test]
    fn le_numero_cru_do_json_sem_passar_por_float() {
        let orcamento: OrcamentoLegado = serde_json::from_str(r#"{"Mercado": 1234.56, "Lazer": 0.1}"#).unwrap();
        assert_eq!(centavos_do_json(&orcamento.0["Mercado"]), Ok(123_456));
        assert_eq!(centavos_do_json(&orcamento.0["Lazer"]), Ok(10));
    }
}
