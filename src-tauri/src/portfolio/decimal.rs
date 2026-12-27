//! Número decimal em texto → inteiro escalado (centavos, micros), sem
//! passar por `f64`. As fontes de cotação mandam preço como texto ("19791,80"
//! no CSV do Tesouro, "5.4321" na PTAX) ou como número JSON lido cru
//! ("32.470001525878906" no Yahoo); converter por float arredondaria duas
//! vezes e poderia errar o último centavo.

/// Maior expoente aceito em notação científica. Preço real nunca chega
/// perto; o limite só impede que "1e999" vire um laço de zeros.
const EXPOENTE_MAXIMO: i32 = 30;

/// `texto × 10^casas`, arredondado meio-para-cima pelo primeiro dígito
/// descartado (em módulo; o sinal é aplicado depois). Aceita sinal, um
/// separador decimal (`separador`) e expoente `e`/`E`. Sem separador de
/// milhar. `None` para texto vazio, malformado ou que estoure `i64`.
pub(crate) fn decimal_para_inteiro(texto: &str, casas: u32, separador: char) -> Option<i64> {
    let texto = texto.trim();
    let (negativo, sem_sinal) = match texto.strip_prefix('-') {
        Some(resto) => (true, resto),
        None => (false, texto.strip_prefix('+').unwrap_or(texto)),
    };

    let (mantissa, expoente) = match sem_sinal.split_once(['e', 'E']) {
        Some((m, e)) => (m, e.parse::<i32>().ok().filter(|e| e.abs() <= EXPOENTE_MAXIMO)?),
        None => (sem_sinal, 0),
    };
    let (inteira, fracao) = mantissa.split_once(separador).unwrap_or((mantissa, ""));
    let so_digitos = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if (inteira.is_empty() && fracao.is_empty()) || !so_digitos(inteira) || !so_digitos(fracao) {
        return None;
    }

    // Todos os dígitos em sequência; `corte` é quantos deles ficam à
    // esquerda da vírgula depois de multiplicar por 10^casas.
    let digitos: Vec<u8> = inteira.bytes().chain(fracao.bytes()).map(|b| b - b'0').collect();
    let corte = inteira.len() as i64 + i64::from(expoente) + i64::from(casas);

    let mut valor: i64 = 0;
    for posicao in 0..corte.max(0) {
        let digito = digitos.get(posicao as usize).copied().unwrap_or(0);
        valor = valor.checked_mul(10)?.checked_add(i64::from(digito))?;
    }
    let primeiro_descartado = if corte >= 0 { digitos.get(corte as usize).copied().unwrap_or(0) } else { 0 };
    if primeiro_descartado >= 5 {
        valor = valor.checked_add(1)?;
    }

    Some(if negativo { -valor } else { valor })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preco_do_yahoo_com_ruido_de_float_vira_o_centavo_certo() {
        assert_eq!(decimal_para_inteiro("32.470001525878906", 2, '.'), Some(3247));
        assert_eq!(decimal_para_inteiro("32.475", 2, '.'), Some(3248), "meio arredonda para cima");
        assert_eq!(decimal_para_inteiro("130000", 2, '.'), Some(13_000_000));
    }

    #[test]
    fn ptax_com_seis_casas() {
        assert_eq!(decimal_para_inteiro("5.4321", 6, '.'), Some(5_432_100));
        assert_eq!(decimal_para_inteiro("5.43215675", 6, '.'), Some(5_432_157));
    }

    #[test]
    fn csv_do_tesouro_com_virgula() {
        assert_eq!(decimal_para_inteiro("19791,80", 2, ','), Some(1_979_180));
        assert_eq!(decimal_para_inteiro("0,07", 2, ','), Some(7));
    }

    #[test]
    fn notacao_cientifica_desloca_a_virgula() {
        assert_eq!(decimal_para_inteiro("1.23e-5", 8, '.'), Some(1230));
        assert_eq!(decimal_para_inteiro("1.5E2", 2, '.'), Some(15_000));
        assert_eq!(decimal_para_inteiro("4.9e-3", 2, '.'), Some(0), "abaixo de meio centavo vira zero");
        assert_eq!(decimal_para_inteiro("5e-3", 2, '.'), Some(1), "meio centavo arredonda para um");
    }

    #[test]
    fn sinal_e_formas_curtas() {
        assert_eq!(decimal_para_inteiro("-1.50", 2, '.'), Some(-150));
        assert_eq!(decimal_para_inteiro("+2", 2, '.'), Some(200));
        assert_eq!(decimal_para_inteiro(".5", 2, '.'), Some(50));
        assert_eq!(decimal_para_inteiro("7.", 2, '.'), Some(700));
        assert_eq!(decimal_para_inteiro("  3.10  ", 2, '.'), Some(310));
    }

    #[test]
    fn texto_invalido_devolve_none() {
        for lixo in ["", "-", ".", "abc", "1.2.3", "1,5", "1 000", "1e", "1e999", "NaN", "1.0e1.5"] {
            assert_eq!(decimal_para_inteiro(lixo, 2, '.'), None, "{lixo:?} deveria ser recusado");
        }
    }

    #[test]
    fn estouro_de_i64_devolve_none() {
        assert_eq!(decimal_para_inteiro("99999999999999999999", 2, '.'), None);
    }

    struct Lcg(u64);
    impl Lcg {
        fn new(seed: u64) -> Self {
            Self(seed)
        }
        fn next_u64(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            self.0
        }
        fn next_range(&mut self, min: i64, max: i64) -> i64 {
            let diff = (max - min + 1) as u64;
            min + (self.next_u64() % diff) as i64
        }
    }

    #[test]
    fn propriedade_ida_e_volta_centavos_e_micros_semente_20261013() {
        let mut lcg = Lcg::new(20261013);
        for _ in 0..500 {
            let n = lcg.next_range(0, 10_000_000_000);
            let s_ponto = format!("{}.{:02}", n / 100, n % 100);
            assert_eq!(decimal_para_inteiro(&s_ponto, 2, '.'), Some(n));

            let s_virgula = format!("{},{:02}", n / 100, n % 100);
            assert_eq!(decimal_para_inteiro(&s_virgula, 2, ','), Some(n));

            let n_micros = lcg.next_range(0, 10_000_000_000);
            let s_micros = format!("{}.{:06}", n_micros / 1_000_000, n_micros % 1_000_000);
            assert_eq!(decimal_para_inteiro(&s_micros, 6, '.'), Some(n_micros));
        }
    }

    #[test]
    fn propriedade_simetria_sinal_semente_20261014() {
        let mut lcg = Lcg::new(20261014);
        for _ in 0..500 {
            let n = lcg.next_range(0, 10_000_000_000);
            let s = format!("{}.{:02}", n / 100, n % 100);
            let com_menos = format!("-{s}");
            let pos = decimal_para_inteiro(&s, 2, '.');
            let neg = decimal_para_inteiro(&com_menos, 2, '.');
            assert_eq!(neg, pos.map(|v| -v), "simetria falhou para {s}");
        }
    }

    #[test]
    fn propriedade_zeros_a_esquerda_e_a_direita_semente_20261015() {
        let mut lcg = Lcg::new(20261015);
        for _ in 0..500 {
            let n = lcg.next_range(0, 10_000_000_000);
            let s = format!("{}.{:02}", n / 100, n % 100);
            let esperado = decimal_para_inteiro(&s, 2, '.');

            let com_zeros_esquerda = format!("000{s}");
            assert_eq!(decimal_para_inteiro(&com_zeros_esquerda, 2, '.'), esperado);

            let com_zeros_direita = format!("{s}000");
            assert_eq!(decimal_para_inteiro(&com_zeros_direita, 2, '.'), esperado);
        }
    }

    #[test]
    fn equivalencia_com_expoente() {
        assert_eq!(decimal_para_inteiro("12.5e1", 0, '.'), Some(125));
        assert_eq!(decimal_para_inteiro("1250e-1", 0, '.'), Some(125));
        assert_eq!(decimal_para_inteiro("12.5e1", 2, '.'), decimal_para_inteiro("125", 2, '.'));
        assert_eq!(decimal_para_inteiro("1250e-1", 2, '.'), decimal_para_inteiro("125", 2, '.'));
    }

    #[test]
    fn meio_arredonda_para_longe_do_zero() {
        assert_eq!(decimal_para_inteiro("1.005", 2, '.'), Some(101));
        assert_eq!(decimal_para_inteiro("-1.005", 2, '.'), Some(-101));
        assert_eq!(decimal_para_inteiro("1.004", 2, '.'), Some(100));
    }

    #[test]
    fn bordas_de_i64() {
        assert_eq!(decimal_para_inteiro("92233720368547758.07", 2, '.'), Some(i64::MAX));
        assert_eq!(decimal_para_inteiro("92233720368547758.08", 2, '.'), None);
        assert_eq!(decimal_para_inteiro("92233720368547758.075", 2, '.'), None);
        assert_eq!(decimal_para_inteiro("-92233720368547758.07", 2, '.'), Some(-i64::MAX));
    }

    #[test]
    fn casas_zero() {
        assert_eq!(decimal_para_inteiro("42", 0, '.'), Some(42));
        assert_eq!(decimal_para_inteiro("42.4", 0, '.'), Some(42));
        assert_eq!(decimal_para_inteiro("42.5", 0, '.'), Some(43));
        assert_eq!(decimal_para_inteiro("-42.5", 0, '.'), Some(-43));
    }

    #[test]
    fn digitos_unicode_e_separador_diferente_recusados() {
        assert_eq!(decimal_para_inteiro("１２", 2, '.'), None);
        assert_eq!(decimal_para_inteiro("١٢", 2, '.'), None);
        assert_eq!(decimal_para_inteiro("12.34", 2, ','), None);
        assert_eq!(decimal_para_inteiro("12,34", 2, '.'), None);
    }
}
