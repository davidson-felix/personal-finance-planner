//! Aritmética de taxa em ponto fixo inteiro — nenhum `f64` no caminho do
//! dinheiro. Uma taxa é guardada como fator `(1 + i) × ESCALA`; centavos
//! andam em `i128` durante a simulação e só viram `i64` na saída, depois de
//! passar pelo teto `LIMITE_CENTAVOS`.
//!
//! Por que ponto fixo e não pontos-base na conta: 12% ao ano são 0,948879…%
//! ao mês. Em pontos-base (94 ou 95) o erro composto em 30 anos passa de 1%
//! do saldo; com `ESCALA = 10¹²` o erro fica abaixo de um centavo por mês
//! mesmo num saldo de milhões.

/// 1,0 em ponto fixo. `ESCALA²` (10²⁴) ainda cabe folgado em `i128`.
pub(super) const ESCALA: i128 = 1_000_000_000_000;

/// 100% em pontos-base — a escala das taxas que chegam da tela.
pub(super) const BP_TOTAL: i64 = 10_000;

/// 100% em milionésimos de ponto percentual (1e-6 %) — a escala das taxas
/// de referência do Banco Central (`taxas_referencia`). Pontos-base não
/// bastam: a poupança do mês sai com 4 casas de % (0,6654% = 665_400).
pub(super) const MICRO_PCT_TOTAL: i64 = 100_000_000;

/// Teto de qualquer valor simulado: R$ 90 trilhões. Abaixo de 2^53 (≈ 9,007·10¹⁵),
/// o maior inteiro que o número do JS guarda exato — o IPC serializa `i64`
/// como número JSON — e longe do limite do `i128` em `saldo × taxa`.
pub(super) const LIMITE_CENTAVOS: i128 = 9_000_000_000_000_000;
const _: () = assert!(LIMITE_CENTAVOS <= 9_007_199_254_740_991, "o IPC serializa i64 como número JS: máximo 2^53 - 1");

pub(super) const ESTOURO: &str = "O resultado passa de R$ 90 trilhões — reduza a taxa, o prazo ou os valores.";

/// Maior fator mensal procurado: dobrar ao mês já é 4096× ao ano, muito
/// acima de qualquer taxa aceita na entrada.
const FATOR_MENSAL_MAXIMO: i128 = 2 * ESCALA;

/// `numerador / divisor` com meio-para-cima (em módulo; o sinal vem depois).
/// `divisor` é sempre positivo nos chamadores.
pub(crate) fn dividir(numerador: i128, divisor: i128) -> i128 {
    let absoluto = numerador.abs();
    let mut quociente = absoluto / divisor;
    if (absoluto % divisor) * 2 >= divisor {
        quociente += 1;
    }
    if numerador < 0 {
        -quociente
    } else {
        quociente
    }
}

/// Produto de dois valores em ponto fixo, arredondado.
pub(super) fn multiplicar(a: i128, b: i128) -> i128 {
    dividir(a * b, ESCALA)
}

/// `valor × bp / 10000`, arredondado — IR, taxa de retirada, percentuais.
pub(super) fn aplicar_bp(valor: i128, bp: i64) -> i128 {
    dividir(valor * i128::from(bp), i128::from(BP_TOTAL))
}

/// `parte / todo` em pontos-base, truncado (nunca arredonda para 100%
/// quem ainda não chegou lá). Todo chamador garante `todo > 0` (validação
/// de entrada); `todo ≤ 0` devolve 0 em vez de entrar em pânico.
pub(super) fn razao_bp(parte: i128, todo: i128) -> i64 {
    debug_assert!(todo > 0, "razao_bp com todo {todo}");
    if todo <= 0 {
        return 0;
    }
    para_i64(parte * i128::from(BP_TOTAL) / todo)
}

/// Recusa o valor que passou do teto — a simulação para com uma mensagem
/// em vez de estourar o `i128` ou devolver um número sem sentido.
pub(super) fn limitar(valor: i128) -> Result<i128, String> {
    if valor.abs() > LIMITE_CENTAVOS {
        Err(ESTOURO.to_string())
    } else {
        Ok(valor)
    }
}

/// `i128` já limitado → `i64` do contrato. Satura em vez de entrar em
/// pânico: todo chamador passou por `limitar` ou é uma razão pequena.
pub(super) fn para_i64(valor: i128) -> i64 {
    i64::try_from(valor).unwrap_or(if valor < 0 { i64::MIN } else { i64::MAX })
}

/// `v^n` para `0 ≤ v ≤ ESCALA` (fator de desconto): nunca cresce, então
/// nunca estoura, por maior que seja `n`.
pub(super) fn potencia_desconto(v: i128, n: i64) -> i128 {
    let mut resultado = ESCALA;
    let mut base = v;
    let mut expoente = n;
    while expoente > 0 {
        if expoente & 1 == 1 {
            resultado = multiplicar(resultado, base);
        }
        base = multiplicar(base, base);
        expoente >>= 1;
    }
    resultado
}

/// Taxa mensal efetiva, como fator `(1 + i) × ESCALA`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TaxaMensal {
    fator: i128,
}

impl TaxaMensal {
    /// Taxa ao ano em pontos-base → mensal equivalente com juro composto
    /// (`(1 + a)^(1/12) − 1`, não `a / 12`). Espera `bp ≥ 0`, validado na
    /// entrada de cada calculadora.
    pub(super) fn de_anual_bp(bp: i64) -> Self {
        Self::de_anual(i128::from(bp), i128::from(BP_TOTAL))
    }

    /// Mesma conversão para a taxa ao ano em milionésimos de ponto
    /// percentual (CDI do Banco Central: 13,65% = 13_650_000).
    pub(crate) fn de_anual_micro_pct(micro_pct: i64) -> Self {
        Self::de_anual(i128::from(micro_pct), i128::from(MICRO_PCT_TOTAL))
    }

    /// Taxa que já é mensal (poupança do Banco Central), sem conversão:
    /// 0,6654% ao mês = 665_400 → fator exato, porque `ESCALA` é múltiplo de
    /// `MICRO_PCT_TOTAL`.
    pub(super) fn de_mensal_micro_pct(micro_pct: i64) -> Self {
        Self { fator: ESCALA + dividir(i128::from(micro_pct) * ESCALA, i128::from(MICRO_PCT_TOTAL)) }
    }

    /// `parte / todo` ao ano → mensal. A raiz 12ª sai por busca binária no
    /// inteiro: o maior fator `f` com `f¹² ≤ 1 + a`.
    fn de_anual(parte: i128, todo: i128) -> Self {
        let alvo = ESCALA + dividir(parte * ESCALA, todo);
        let (mut baixo, mut alto) = (ESCALA, FATOR_MENSAL_MAXIMO);
        while baixo < alto {
            let meio = (baixo + alto + 1) / 2;
            if potencia_12_truncada(meio) <= alvo {
                baixo = meio;
            } else {
                alto = meio - 1;
            }
        }
        Self { fator: baixo }
    }

    /// A taxa do mês em milionésimos de ponto percentual, arredondada.
    pub(crate) fn em_micro_pct(self) -> i64 {
        para_i64(dividir(self.taxa() * i128::from(MICRO_PCT_TOTAL), ESCALA))
    }

    /// `i` em ponto fixo (0,01 × ESCALA = 1% ao mês).
    pub(super) fn taxa(self) -> i128 {
        self.fator - ESCALA
    }

    pub(super) fn eh_zero(self) -> bool {
        self.fator == ESCALA
    }

    /// Juros de um mês sobre `saldo` centavos, arredondados ao centavo.
    pub(super) fn juros(self, saldo: i128) -> i128 {
        multiplicar(saldo, self.taxa())
    }

    /// `1 / (1 + i)` em ponto fixo — o fator que traz um valor um mês para trás.
    pub(super) fn desconto(self) -> i128 {
        dividir(ESCALA * ESCALA, self.fator)
    }
}

/// `f¹²` truncando a cada passo: monótona em `f`, que é o que a busca
/// binária precisa. `f ≤ 2 × ESCALA` mantém cada produto abaixo de 10²⁸.
fn potencia_12_truncada(fator: i128) -> i128 {
    (0..12).fold(ESCALA, |acumulado, _| acumulado * fator / ESCALA)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doze_por_cento_ao_ano_viram_0_9489_ao_mes_e_nao_1_por_cento() {
        let mensal = TaxaMensal::de_anual_bp(1_200);
        // (1,12)^(1/12) − 1 = 0,00948879293…
        assert_eq!(mensal.taxa() / 1_000, 9_488_792, "{}", mensal.taxa());
    }

    #[test]
    fn taxa_mensal_composta_doze_vezes_volta_a_anual() {
        for bp in [0, 450, 1_000, 1_375, 10_000] {
            let mensal = TaxaMensal::de_anual_bp(bp);
            let anual = (0..12).fold(ESCALA, |acc, _| multiplicar(acc, mensal.fator));
            let esperado = ESCALA + i128::from(bp) * ESCALA / 10_000;
            assert!((anual - esperado).abs() < 100, "{bp} bp: {anual} vs {esperado}");
        }
    }

    #[test]
    fn anual_em_micro_pct_e_a_mesma_taxa_que_em_pontos_base() {
        assert_eq!(TaxaMensal::de_anual_micro_pct(13_650_000), TaxaMensal::de_anual_bp(1_365));
    }

    #[test]
    fn mensal_em_micro_pct_entra_sem_conversao_e_volta_igual() {
        let poupanca = TaxaMensal::de_mensal_micro_pct(665_400);
        assert_eq!(poupanca.taxa(), 6_654_000_000, "0,6654% ao mês × 10¹²");
        assert_eq!(poupanca.em_micro_pct(), 665_400);
        assert_eq!(poupanca.juros(1_000_000), 6_654, "R$ 10.000 rendem R$ 66,54 no mês");
    }

    #[test]
    fn taxa_zero_nao_rende_nada() {
        let zero = TaxaMensal::de_anual_bp(0);
        assert!(zero.eh_zero());
        assert_eq!(zero.juros(100_000_000), 0);
        assert_eq!(zero.desconto(), ESCALA);
    }

    #[test]
    fn dividir_arredonda_meio_para_cima_nos_dois_sinais() {
        assert_eq!(dividir(5, 10), 1);
        assert_eq!(dividir(4, 10), 0);
        assert_eq!(dividir(-5, 10), -1);
        assert_eq!(dividir(-4, 10), 0);
    }

    #[test]
    fn potencia_de_desconto_nao_estoura_com_prazo_enorme() {
        let v = TaxaMensal::de_anual_bp(10_000).desconto();
        assert_eq!(potencia_desconto(v, 0), ESCALA);
        assert_eq!(potencia_desconto(v, 1), v);
        // 100 anos a 100% ao ano: 2^-100, abaixo da resolução — vira zero sem pânico.
        assert_eq!(potencia_desconto(v, 1_200), 0);
    }

    #[test]
    fn limitar_recusa_acima_do_teto() {
        assert!(limitar(LIMITE_CENTAVOS).is_ok());
        assert_eq!(limitar(LIMITE_CENTAVOS + 1).unwrap_err(), ESTOURO);
    }

    // ------------------------------------------------ propriedades (semente 42)

    use crate::calculadoras::sorteio::Sorteio;

    /// Inteiro em `±limite` com sinal sorteado.
    fn i128_ate(s: &mut Sorteio, limite: i128) -> i128 {
        let bruto = (i128::from(s.proximo()) << 64 | i128::from(s.proximo())) % (limite + 1);
        if s.proximo().is_multiple_of(2) {
            bruto
        } else {
            -bruto
        }
    }

    #[test]
    fn dividir_e_sempre_o_meio_para_longe_do_zero_exato() {
        let mut s = Sorteio::novo(42);
        for i in 0..2_000 {
            // Arrange: metade dos casos cai no meio exato (resto = d/2), onde o arredondamento decide.
            let mut n = i128_ate(&mut s, 1_000_000_000_000_000_000_000_000);
            let mut d = i128::from(s.entre(1, 1_000_000_000_000));
            if i % 2 == 0 {
                d = 2 * (d / 2 + 1);
                n = (n / d) * d + n.signum() * (d / 2);
            }
            // Act
            let q = dividir(n, d);
            // Assert: referência em aritmética exata, (2|n| + d) / 2d com o sinal de n.
            let esperado = (2 * n.abs() + d) / (2 * d) * n.signum();
            assert_eq!(q, esperado, "dividir({n}, {d})");
        }
    }

    #[test]
    fn toda_taxa_anual_aceita_volta_a_anual_e_cresce_com_o_bp() {
        let mut anterior = TaxaMensal::de_anual_bp(0).fator;
        for bp in 0..=super::super::TAXA_MAXIMA_BP {
            // Arrange + Act
            let mensal = TaxaMensal::de_anual_bp(bp);
            let anual = (0..12).fold(ESCALA, |acc, _| multiplicar(acc, mensal.fator));
            // Assert
            let esperado = ESCALA + i128::from(bp) * ESCALA / 10_000;
            assert!((anual - esperado).abs() < 100, "{bp} bp: {anual} vs {esperado}");
            assert!(mensal.fator >= anterior, "{bp} bp: fator caiu");
            anterior = mensal.fator;
        }
    }

    #[test]
    fn desconto_vezes_fator_e_um_dentro_do_arredondamento() {
        let mut s = Sorteio::novo(42);
        for _ in 0..500 {
            // Arrange
            let fator = ESCALA + i128::from(s.entre(0, 1_000_000_000_000));
            let taxa = TaxaMensal { fator };
            // Act
            let produto = taxa.desconto() * fator;
            // Assert: desconto = ESCALA² / fator arredondado, erro ≤ meio fator.
            assert!((produto - ESCALA * ESCALA).abs() <= fator, "fator {fator}");
        }
    }

    #[test]
    fn potencia_de_desconto_soma_os_expoentes() {
        let mut s = Sorteio::novo(42);
        for _ in 0..300 {
            // Arrange
            let v = TaxaMensal::de_anual_bp(s.entre(1, 10_000)).desconto();
            let (a, b) = (s.entre(1, 600), s.entre(1, 600));
            // Act
            let junto = potencia_desconto(v, a + b);
            let separado = multiplicar(potencia_desconto(v, a), potencia_desconto(v, b));
            // Assert
            assert!((junto - separado).abs() <= i128::from(a + b), "v {v}, a {a}, b {b}: {junto} vs {separado}");
        }
    }

    #[test]
    fn aplicar_bp_em_valor_negativo_arredonda_para_longe_do_zero() {
        assert_eq!(aplicar_bp(-15, 5_000), -8, "−7,5 vira −8");
        assert_eq!(aplicar_bp(-14, 5_000), -7);
        assert_eq!(aplicar_bp(15, 5_000), 8);
    }

    #[test]
    fn razao_bp_nunca_arredonda_para_100_por_cento_quem_nao_chegou() {
        let mut s = Sorteio::novo(42);
        for _ in 0..1_000 {
            let todo = i128::from(s.entre(1, 9_000_000_000_000_000));
            assert!(razao_bp(todo - 1, todo) < BP_TOTAL, "todo {todo}");
        }
        assert_eq!(razao_bp(5, 5), BP_TOTAL);
    }

    #[test]
    fn para_i64_satura_nos_dois_sinais() {
        assert_eq!(para_i64(i128::MAX), i64::MAX);
        assert_eq!(para_i64(i128::MIN), i64::MIN);
        assert_eq!(para_i64(-42), -42);
    }
}
