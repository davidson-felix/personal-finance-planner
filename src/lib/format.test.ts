import { describe, expect, it } from "vitest";
import {
  mesPorExtenso,
  calcularRetornoBp,
  formatCentavos,
  formatCentavosComSinal,
  formatCentavosInput,
  formatCentavosInputMilhar,
  formatMoedaCentavos,
  formatPercentualBp,
  formatPercentualInput,
  formatQuantidadeMicros,
  formatVencimento,
  parseCentavosInput,
  parseLancamentoRapido,
  parseMicrosInput,
  parsePercentualInput,
  parseMesesDeAnosInput,
  parseInteiroInput,
  formatDuracao,
  formatCentavosCompacto,
  formatarEixoMeses,
} from "./format";

describe("parseCentavosInput", () => {
  it("campo vazio devolve null (remover meta), nunca NaN nem zero", () => {
    expect(parseCentavosInput("")).toBeNull();
    expect(parseCentavosInput("   ")).toBeNull();
  });

  it("converte valor simples pt-BR em centavos", () => {
    expect(parseCentavosInput("30,00")).toBe(3000);
    expect(parseCentavosInput("30")).toBe(3000);
  });

  it("separador de milhar não trunca o valor", () => {
    expect(parseCentavosInput("1.500,00")).toBe(150_000);
    expect(parseCentavosInput("12.345,67")).toBe(1_234_567);
  });

  it("texto inválido devolve NaN, nunca lança exceção", () => {
    expect(parseCentavosInput("abc")).toBeNaN();
  });

  it("valor negativo devolve NaN", () => {
    expect(parseCentavosInput("-10,00")).toBeNaN();
  });

  it("B1: ponto com 1 ou 2 dígitos e sem vírgula deve ser decimal (49.90 -> 4990)", () => {
    // Arrange
    const entrada = "49.90";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBe(4990);
  });

  it("B1: ponto com 1 dígito decimal (1.5 -> 150)", () => {
    // Arrange
    const entrada = "1.5";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBe(150);
  });

  it("B1: ponto com 1 dígito decimal começando em zero (0.5 -> 50)", () => {
    // Arrange
    const entrada = "0.5";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBe(50);
  });

  it("B1: múltiplos pontos sem vírgula nem formato de milhar devolve NaN (1.2.3 -> NaN)", () => {
    // Arrange
    const entrada = "1.2.3";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBeNaN();
  });

  it("ponto com 3 dígitos sem vírgula continua sendo lido como milhar (1.234 -> 123400)", () => {
    // Arrange
    const entrada = "1.234";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBe(123_400);
  });

  it("milhar com vírgula decimal continua válido (1.000,5 -> 100050)", () => {
    // Arrange
    const entrada = "1.000,5";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBe(100_050);
  });

  it("vírgula decimal padrão pt-BR continua funcionando (49,90 -> 4990)", () => {
    // Arrange
    const entrada = "49,90";
    // Act
    const resultado = parseCentavosInput(entrada);
    // Assert
    expect(resultado).toBe(4990);
  });

  it("ponto no fim é só um inteiro (1. -> 100, 1.500. -> 150000)", () => {
    expect(parseCentavosInput("1.")).toBe(100);
    expect(parseCentavosInput("1.500.")).toBe(150_000);
    expect(parseCentavosInput(".")).toBeNaN();
  });
});

describe("parseLancamentoRapido", () => {
  it("separa valor e categoria", () => {
    expect(parseLancamentoRapido("120 mercado")).toEqual({ valorCentavos: 12000, categoria: "mercado" });
  });

  it("aceita vírgula decimal e categoria com espaços", () => {
    expect(parseLancamentoRapido("45,90 conta de luz")).toEqual({
      valorCentavos: 4590,
      categoria: "conta de luz",
    });
  });

  it("aceita ponto decimal com 1 ou 2 dígitos (B2)", () => {
    expect(parseLancamentoRapido("12.50 almoco")).toEqual({
      valorCentavos: 1250,
      categoria: "almoco",
    });
    expect(parseLancamentoRapido("1.5 mercado")).toEqual({
      valorCentavos: 150,
      categoria: "mercado",
    });
  });

  it("sem categoria devolve valor sem a chave categoria", () => {
    expect(parseLancamentoRapido("120")).toEqual({ valorCentavos: 12000, categoria: undefined });
  });

  it("texto que não começa com número devolve null", () => {
    expect(parseLancamentoRapido("mercado 120")).toBeNull();
    expect(parseLancamentoRapido("orçamentos")).toBeNull();
    expect(parseLancamentoRapido("")).toBeNull();
  });

  it("valor zero ou negativo devolve null", () => {
    expect(parseLancamentoRapido("0 mercado")).toBeNull();
    expect(parseLancamentoRapido("-10 mercado")).toBeNull();
  });
});

describe("calcularRetornoBp", () => {
  it("devolve pontos-base inteiros, truncados", () => {
    expect(calcularRetornoBp(50_000, 300_000)).toBe(1666);
    expect(calcularRetornoBp(-30_000, 300_000)).toBe(-1000);
  });

  it("custo zero ou negativo devolve null, nunca divide por zero", () => {
    expect(calcularRetornoBp(1000, 0)).toBeNull();
    expect(calcularRetornoBp(1000, -500)).toBeNull();
  });
});

describe("formatPercentualBp", () => {
  it("usa vírgula pt-BR e trunca nas casas pedidas", () => {
    expect(formatPercentualBp(1666)).toBe("16,6%");
    expect(formatPercentualBp(4000, 0)).toBe("40%");
    expect(formatPercentualBp(3333, 2)).toBe("33,33%");
    expect(formatPercentualBp(5)).toBe("0,0%");
  });

  it("sinal só quando há valor a mostrar", () => {
    expect(formatPercentualBp(-1000)).toBe("-10,0%");
    expect(formatPercentualBp(750, 1, { comSinal: true })).toBe("+7,5%");
    expect(formatPercentualBp(-4, 1, { comSinal: true })).toBe("0,0%");
    expect(formatPercentualBp(0, 1, { comSinal: true })).toBe("0,0%");
  });
});

describe("percentual editável", () => {
  it("texto em % vira pontos-base e volta sem zeros à direita", () => {
    expect(parsePercentualInput("37,5")).toBe(3750);
    expect(parsePercentualInput("40")).toBe(4000);
    expect(parsePercentualInput("")).toBeNull();
    expect(parsePercentualInput("-1")).toBeNaN();
    expect(formatPercentualInput(3750)).toBe("37,5");
    expect(formatPercentualInput(4000)).toBe("40");
    expect(formatPercentualInput(0)).toBe("0");
    expect(formatPercentualInput(1005)).toBe("10,05");
  });
});

describe("formatCentavosInput", () => {
  it("null vira campo vazio", () => {
    expect(formatCentavosInput(null)).toBe("");
  });

  it("usa vírgula decimal pt-BR, nunca ponto", () => {
    expect(formatCentavosInput(150_000)).toBe("1500,00");
    expect(formatCentavosInput(3_550)).toBe("35,50");
    expect(formatCentavosInput(7)).toBe("0,07");
    expect(formatCentavosInput(-150)).toBe("-1,50");
  });

  it("ida e volta com parseCentavosInput preserva o valor (salvar sem editar não altera nada)", () => {
    for (const centavos of [0, 1, 99, 3_550, 150_000, 1_234_567]) {
      expect(parseCentavosInput(formatCentavosInput(centavos))).toBe(centavos);
    }
  });
});

function mulberry32(a: number) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("propriedade: ida e volta de valor em reais", () => {
  const SEMENTE = 0x12345678;
  const bordas = [0, 1, 99, 100, 99_999, Number.MAX_SAFE_INTEGER];

  it(`parseCentavosInput(formatCentavosInput(n)) === n e com milhar (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    const casos = [...bordas];
    for (let i = 0; i < 1000; i++) {
      casos.push(Math.floor(rng() * Number.MAX_SAFE_INTEGER));
    }

    for (const n of casos) {
      expect(parseCentavosInput(formatCentavosInput(n))).toBe(n);
      expect(parseCentavosInput(formatCentavosInputMilhar(n))).toBe(n);
    }
  });

  it(`parseCentavosInput(reais.toFixed(2)) com ponto recupera os centavos (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    const casos = [0, 1, 99, 100, 99_999, 150_000, 1_234_567, Number.MAX_SAFE_INTEGER];
    // Para toFixed(2) direto em reais (n / 100), inteiros seguros em reais vão até ~10^13 centavos
    for (let i = 0; i < 1000; i++) {
      casos.push(Math.floor(rng() * 100_000_000_00)); // até 1 bilhão de reais
    }

    for (const n of casos) {
      const reais = n / 100;
      expect(parseCentavosInput(reais.toFixed(2))).toBe(n);
    }
  });
});

describe("formatCentavosInputMilhar", () => {
  it("põe ponto de milhar e sempre 2 casas", () => {
    expect(formatCentavosInputMilhar(null)).toBe("");
    expect(formatCentavosInputMilhar(0)).toBe("0,00");
    expect(formatCentavosInputMilhar(99_999)).toBe("999,99");
    expect(formatCentavosInputMilhar(150_000)).toBe("1.500,00");
    expect(formatCentavosInputMilhar(100_000_000)).toBe("1.000.000,00");
    expect(formatCentavosInputMilhar(123_456_789_012)).toBe("1.234.567.890,12");
    expect(formatCentavosInputMilhar(-150_000)).toBe("-1.500,00");
  });

  it("ida e volta com parseCentavosInput preserva o valor", () => {
    for (const centavos of [0, 1, 99, 3_550, 150_000, 1_234_567, 100_000_000_00]) {
      expect(parseCentavosInput(formatCentavosInputMilhar(centavos))).toBe(centavos);
    }
  });
});

describe("parseCentavosInput sem float", () => {
  it("arredonda pelo dígito descartado, não pelo float", () => {
    // Number("1.005") * 100 = 100.49999…; o texto diz 1,005.
    expect(parseCentavosInput("1,005")).toBe(101);
    expect(parseCentavosInput("0,29")).toBe(29);
    expect(parseCentavosInput(",5")).toBe(50);
  });

  it("número grande demais para inteiro seguro é inválido", () => {
    expect(parseCentavosInput("99999999999999999")).toBeNaN();
  });
});

describe("parseMicrosInput", () => {
  it("campo vazio devolve null", () => {
    expect(parseMicrosInput("   ")).toBeNull();
  });

  it("aceita separador de milhar e vírgula decimal pt-BR", () => {
    expect(parseMicrosInput("1.500,25")).toBe(1_500_250_000);
    expect(parseMicrosInput("10")).toBe(10_000_000);
  });

  it("texto inválido ou negativo devolve NaN", () => {
    expect(parseMicrosInput("abc")).toBeNaN();
    expect(parseMicrosInput("-1")).toBeNaN();
    expect(parseMicrosInput("1,2,3")).toBeNaN();
  });

  it("ponto segue a mesma regra do valor: 1–2 dígitos é decimal, 3 é milhar, no fim é inteiro", () => {
    expect(parseMicrosInput("0.5")).toBe(500_000);
    expect(parseMicrosInput("1.25")).toBe(1_250_000);
    expect(parseMicrosInput("1.234")).toBe(1_234_000_000);
    expect(parseMicrosInput("2.")).toBe(2_000_000);
  });

  it("mais de 6 casas arredonda meio-para-cima pelo texto", () => {
    expect(parseMicrosInput("0,0000015")).toBe(2);
    expect(parseMicrosInput("0,0000014")).toBe(1);
  });

  it("ida e volta com formatQuantidadeMicros preserva o valor", () => {
    for (const micros of [1, 500_000, 10_000_000, 1_500_250_000, 123_456_789]) {
      expect(parseMicrosInput(formatQuantidadeMicros(micros))).toBe(micros);
    }
  });
});

describe("formatadores cacheados", () => {
  it("formatMoedaCentavos é idêntico ao toLocaleString para BRL e USD", () => {
    for (const moeda of ["BRL", "USD"]) {
      for (const centavos of [0, 3_550, -1_200, 1_234_567]) {
        expect(formatMoedaCentavos(centavos, moeda)).toBe(
          (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: moeda }),
        );
      }
    }
  });

  it("formatCentavosComSinal é idêntico ao toLocaleString com signDisplay exceptZero", () => {
    for (const centavos of [0, 35_000, -1_200]) {
      expect(formatCentavosComSinal(centavos)).toBe(
        (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL", signDisplay: "exceptZero" }),
      );
    }
    expect(formatCentavosComSinal(35_000).startsWith("+")).toBe(true);
  });

  it("formatQuantidadeMicros é idêntico ao toLocaleString com até 6 casas", () => {
    for (const micros of [1, 1_500_250_000, 100_000_000]) {
      expect(formatQuantidadeMicros(micros)).toBe(
        (micros / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 6 }),
      );
    }
  });
});

describe("B5: formatCentavosComSinal em zero e valores com sinal", () => {
  it("formatCentavosComSinal(0) é 'R$ 0,00' sem sinal positivo", () => {
    expect(formatCentavosComSinal(0).replace(/\s/g, " ")).toBe("R$ 0,00");
  });

  it("5000 vira '+R$ 50,00' e -1 vira '-R$ 0,01'", () => {
    expect(formatCentavosComSinal(5000).replace(/\s/g, " ")).toBe("+R$ 50,00");
    expect(formatCentavosComSinal(-1).replace(/\s/g, " ")).toBe("-R$ 0,01");
  });
});


describe("formatVencimento", () => {
  it("mostra dia/mês do ISO gravado pelo backend", () => {
    expect(formatVencimento("2026-09-05")).toBe("05/09");
  });

  it("com ano, mostra a data completa pt-BR", () => {
    expect(formatVencimento("2026-09-05", { comAno: true })).toBe("05/09/2026");
  });

  it("sem vencimento devolve null para a tela escolher o próprio texto", () => {
    expect(formatVencimento(null)).toBeNull();
  });

  it("texto fora do formato ISO passa intacto em vez de virar data errada", () => {
    expect(formatVencimento("dia 10")).toBe("dia 10");
  });
});

describe("entradas das calculadoras", () => {
  it("percentual aceita ponto como decimal quando não há vírgula", () => {
    expect(parsePercentualInput("10.5")).toBe(1_050);
    expect(parsePercentualInput("10,5")).toBe(1_050);
    expect(parsePercentualInput("4.25")).toBe(425);
  });

  it("prazo em anos vira meses inteiros, meio-para-cima", () => {
    expect(parseMesesDeAnosInput("30")).toBe(360);
    expect(parseMesesDeAnosInput("2,5")).toBe(30);
    expect(parseMesesDeAnosInput("0,1")).toBe(1);
    expect(parseMesesDeAnosInput("")).toBeNull();
    expect(parseMesesDeAnosInput("x")).toBeNaN();
  });

  it("inteiro só aceita dígitos", () => {
    expect(parseInteiroInput(" 30 ")).toBe(30);
    expect(parseInteiroInput("")).toBeNull();
    expect(parseInteiroInput("30,5")).toBeNaN();
    expect(parseInteiroInput("-1")).toBeNaN();
  });

  it("duração por extenso, no singular e no plural", () => {
    expect(formatDuracao(0)).toBe("0 meses");
    expect(formatDuracao(1)).toBe("1 mês");
    expect(formatDuracao(12)).toBe("1 ano");
    expect(formatDuracao(277)).toBe("23 anos e 1 mês");
  });

  it("valor compacto para eixo de gráfico", () => {
    expect(formatCentavosCompacto(120_000_000).replace(/\s/g, " ")).toBe("R$ 1,2 mi");
  });

  it("eixo de meses: mensal em prazos curtos, anual nos longos", () => {
    expect(formatarEixoMeses(24)(8)).toBe("8m");
    expect(formatarEixoMeses(360)(120)).toBe("10a");
  });
});

describe("mesPorExtenso", () => {
  it("usa as mesmas chaves do backend para nomear o mês pelo número", () => {
    expect(mesPorExtenso(3)).toBe("março");
  });

  it("devolve o próprio número quando o mês está fora de 1 a 12", () => {
    expect(mesPorExtenso(0)).toBe("0");
  });
});

describe("formatCentavos — invariantes de dinheiro", () => {
  it("nunca mostra sinal em zero, nem em -0", () => {
    // Arrange
    const zeroNegativo = Math.round(-0.4); // -0: média de meses com estorno

    // Act
    const textos = [formatCentavos(0), formatCentavos(-0), formatCentavos(zeroNegativo)];

    // Assert
    expect(textos).toEqual(["R$ 0,00", "R$ 0,00", "R$ 0,00"]);
  });

  it("preserva centavo único, negativo e o maior inteiro seguro sem notação científica", () => {
    expect(formatCentavos(1)).toBe("R$ 0,01");
    expect(formatCentavos(-1)).toBe("-R$ 0,01");
    expect(formatCentavos(-150)).toBe("-R$ 1,50");
    expect(formatCentavos(Number.MAX_SAFE_INTEGER)).toBe("R$ 90.071.992.547.409,91");
  });

  it("formatCentavosCompacto não mostra sinal em -0", () => {
    expect(formatCentavosCompacto(-0)).toBe(formatCentavosCompacto(0));
  });

  it("zero_negativo_sai_igual_ao_zero_nos_formatadores_com_sinal_e_de_moeda", () => {
    expect(formatCentavosComSinal(-0)).toBe(formatCentavosComSinal(0));
    expect(formatMoedaCentavos(-0, "BRL")).toBe(formatMoedaCentavos(0, "BRL"));
    expect(formatMoedaCentavos(-0, "USD")).toBe(formatMoedaCentavos(0, "USD"));
  });
});

describe("B17: valor colado com R$", () => {
  it.each([
    ["R$ 1.234,50", 123_450],
    ["R$1.234,50", 123_450],
    ["r$ 1.234,50", 123_450],
    ["  R$   49,90 ", 4_990],
  ])("'%s' vira %i centavos", (colado, centavos) => {
    expect(parseCentavosInput(colado)).toBe(centavos);
  });

  it("o que a tela mostra (formatCentavos, com espaço não separável) volta com os mesmos centavos", () => {
    for (const centavos of [0, 1, 99, 123_450, 1_234_567_89, 10_000_000_000_000]) {
      expect(parseCentavosInput(formatCentavos(centavos)), formatCentavos(centavos)).toBe(centavos);
    }
  });

  it("'R$' sozinho é inválido, nunca campo vazio (vazio remove a meta)", () => {
    expect(parseCentavosInput("R$")).toBeNaN();
    expect(parseCentavosInput("R$ ")).toBeNaN();
  });

  it("valor negativo copiado da tela continua recusado", () => {
    expect(parseCentavosInput(formatCentavos(-1_000))).toBeNaN();
    expect(parseCentavosInput("R$ -10,00")).toBeNaN();
  });

  it("percentual e quantidade não aceitam R$", () => {
    expect(parsePercentualInput("R$ 10")).toBeNaN();
    expect(parseMicrosInput("R$ 10")).toBeNaN();
  });
});

describe("propriedade: ida e volta de quantidade, preço e meta", () => {
  const SEMENTE = 0x43617274;
  const QUANTIDADE_MAX_MICROS = 1_000_000_000_000_000; // 10^15
  const MAX_CENTAVOS = 1_000_000_000_000; // 10^12

  it(`parseMicrosInput(formatQuantidadeMicros(n)) === n (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    const bordas = [0, 1, 99, 100, 1_000_000, QUANTIDADE_MAX_MICROS];
    const casos = [...bordas];
    for (let i = 0; i < 1000; i++) {
      casos.push(Math.floor(rng() * QUANTIDADE_MAX_MICROS));
    }
    for (const n of casos) {
      expect(parseMicrosInput(formatQuantidadeMicros(n))).toBe(n);
    }
  });

  it(`parseCentavosInput(formatCentavosInput(n)) === n até 10^12 (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    const bordas = [0, 1, 99, 100, MAX_CENTAVOS];
    const casos = [...bordas];
    for (let i = 0; i < 1000; i++) {
      casos.push(Math.floor(rng() * MAX_CENTAVOS));
    }
    for (const n of casos) {
      expect(parseCentavosInput(formatCentavosInput(n))).toBe(n);
    }
  });

  it("parsePercentualInput(formatPercentualInput(bp)) === bp para 0..10000", () => {
    const rng = mulberry32(SEMENTE);
    const bordas = [0, 1, 99, 100, 9999, 10000];
    const casos = [...bordas];
    for (let i = 0; i < 1000; i++) {
      casos.push(Math.floor(rng() * 10001));
    }
    for (const bp of casos) {
      expect(parsePercentualInput(formatPercentualInput(bp))).toBe(bp);
    }
  });

  it("arredondamento de meta com 3 casas ou ponto decimal", () => {
    expect(parsePercentualInput("33,333")).toBe(3333);
    expect(parsePercentualInput("100,004")).toBe(10000);
    expect(parsePercentualInput("33.333")).toBe(3333);
  });
});
