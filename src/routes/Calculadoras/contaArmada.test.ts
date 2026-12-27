import { describe, expect, it } from "vitest";
import type {
  AmortizarOuInvestirEntrada,
  AmortizarOuInvestirResultado,
  FinanciamentoEntrada,
  FinanciamentoResultado,
  IdadeDoMilhaoEntrada,
  IdadeDoMilhaoResultado,
  IndependenciaEntrada,
  IndependenciaResultado,
  JurosCompostosResultado,
} from "@/types/calculadoras";
import {
  type ContaArmada,
  contaAmortizar,
  contaIndependencia,
  contaJuros,
  contaMilhao,
  contaSacPrice,
} from "./contaArmada";

/**
 * Lê a conta como quem a armou no papel: soma e subtrai na ordem e confere
 * cada «igual» contra o acumulado. Devolve o último total.
 */
function conferir(conta: ContaArmada): number {
  const [primeira, ...resto] = conta.linhas;
  expect(primeira?.operador).toBeUndefined();
  let acumulado = primeira?.centavos ?? 0;
  for (const linha of resto) {
    if (linha.operador === "mais") acumulado += linha.centavos;
    else if (linha.operador === "menos") acumulado -= linha.centavos;
    else {
      expect(linha.operador).toBe("igual");
      expect(linha.centavos, `«${linha.rotulo}» em «${conta.titulo}»`).toBe(acumulado);
    }
  }
  expect(conta.linhas[conta.linhas.length - 1]?.operador).toBe("igual");
  return acumulado;
}

const JUROS: JurosCompostosResultado = {
  saldoFinalCentavos: 35_912_961,
  totalAportadoCentavos: 12_000_000,
  totalJurosCentavos: 23_912_961,
  jurosSobreSaldoBp: 6_658,
  mesInflexao: 92,
  saldoRealCentavos: 14_870_000,
  perdaInflacaoCentavos: 21_042_961,
  saldoFinalCdiCentavos: null,
  saldoFinalPoupancaCentavos: null,
  serie: [],
};

describe("contaJuros", () => {
  it("você coloca + juros = saldo − inflação = dinheiro de hoje", () => {
    const [conta] = contaJuros(JUROS);
    expect(conta!.linhas.map((l) => [l.operador, l.rotulo])).toEqual([
      [undefined, "Você coloca"],
      ["mais", "Os juros fazem"],
      ["igual", "Saldo"],
      ["menos", "A inflação come"],
      ["igual", "Em dinheiro de hoje"],
    ]);
    expect(conferir(conta!)).toBe(JUROS.saldoRealCentavos);
  });
});

const SAC = { primeiraParcelaCentavos: 0, ultimaParcelaCentavos: 0, custoEfetivoBp: 0 };
const ENTRADA_SAC: FinanciamentoEntrada = { principalCentavos: 30_000_000, taxaAnualBp: 1_000, meses: 360 };
function financiamento(jurosSac: number, jurosPrice: number): FinanciamentoResultado {
  const maisVantajoso = jurosSac < jurosPrice ? "sac" : jurosPrice < jurosSac ? "price" : "empate";
  return {
    sac: { ...SAC, totalJurosCentavos: jurosSac, totalPagoCentavos: ENTRADA_SAC.principalCentavos + jurosSac },
    price: { ...SAC, totalJurosCentavos: jurosPrice, totalPagoCentavos: ENTRADA_SAC.principalCentavos + jurosPrice },
    maisVantajoso,
    economiaJurosCentavos: Math.abs(jurosPrice - jurosSac),
    diferencaPrimeiraParcelaCentavos: 0,
    serie: [],
  };
}

describe("contaSacPrice", () => {
  it.each([
    ["SAC vence", 40_000_000, 55_000_000, "Juros no Price", "Juros no SAC", 30_000_000 + 40_000_000],
    ["Price vence", 55_000_000, 40_000_000, "Juros no SAC", "Juros no Price", 30_000_000 + 40_000_000],
    ["empate", 0, 0, "Juros no Price", "Juros no SAC", 30_000_000],
  ])("%s: maior − menor = economia; financiado + juros = total pago", (_caso, sac, price, primeiro, segundo, total) => {
    const r = financiamento(sac, price);
    const [economia, pago] = contaSacPrice(r, ENTRADA_SAC);
    expect(economia!.linhas.slice(0, 2).map((l) => l.rotulo)).toEqual([primeiro, segundo]);
    expect(conferir(economia!)).toBe(r.economiaJurosCentavos);
    expect(conferir(pago!)).toBe(total);
  });
});

const ENTRADA_AMORTIZAR: AmortizarOuInvestirEntrada = {
  saldoDevedorCentavos: 10_000_000,
  taxaDividaAnualBp: 1_200,
  meses: 120,
  valorExtraCentavos: 1_000_000,
  rendimentoAnualBp: 1_000,
  aliquotaIrBp: 1_500,
  modo: "prazo",
};
function amortizar(economia: number, ganho: number, ir: number): AmortizarOuInvestirResultado {
  const extra = ENTRADA_AMORTIZAR.valorExtraCentavos;
  const bruto = extra + ganho + ir;
  return {
    economiaJurosCentavos: economia,
    ganhoInvestindoCentavos: ganho,
    diferencaCentavos: Math.abs(economia - ganho),
    vencedor: economia > ganho ? "amortizar" : economia < ganho ? "investir" : "empate",
    mesesEconomizados: 0,
    parcelaAtualCentavos: 0,
    novaParcelaCentavos: 0,
    investimento: { brutoCentavos: bruto, irCentavos: ir, liquidoCentavos: bruto - ir },
    serie: [],
  };
}

describe("contaAmortizar", () => {
  it.each([
    ["amortizar vence", 2_500_000, 1_400_000, "Juros que deixa de pagar"],
    ["investir vence", 900_000, 1_400_000, "Ganho investindo"],
    ["empate", 1_400_000, 1_400_000, "Juros que deixa de pagar"],
  ])("%s: o lado maior − o menor = a vantagem; rendimento − IR = ganho", (_caso, economia, ganho, primeiro) => {
    const r = amortizar(economia, ganho, 250_000);
    const [vantagem, investimento] = contaAmortizar(r, ENTRADA_AMORTIZAR);
    expect(vantagem!.linhas[0]!.rotulo).toBe(primeiro);
    expect(conferir(vantagem!)).toBe(r.diferencaCentavos);
    expect(conferir(investimento!)).toBe(r.ganhoInvestindoCentavos);
  });

  it("sem a entrada, a conta do investimento sai (o rendimento depende do valor investido)", () => {
    expect(contaAmortizar(amortizar(2_500_000, 1_400_000, 250_000), null)).toHaveLength(1);
  });
});

const ENTRADA_MILHAO: IdadeDoMilhaoEntrada = {
  idadeAtualAnos: 30,
  patrimonioAtualCentavos: 5_000_000,
  aporteMensalCentavos: 200_000,
  taxaAnualBp: 1_000,
  metaCentavos: 100_000_000,
  inflacaoAnualBp: 450,
};
function milhao(alcancou: boolean): IdadeDoMilhaoResultado {
  return {
    alcancou,
    meses: alcancou ? 277 : null,
    idadeFinalMeses: alcancou ? 637 : null,
    saldoFinalCentavos: alcancou ? 100_150_000 : 80_000_000,
    totalAportadoCentavos: 5_000_000 + 200_000 * 277,
    marcos: [],
    metaEmValorDeHojeCentavos: 0,
    metaCorrigidaCentavos: 0,
    serie: [],
  };
}

describe("contaMilhao", () => {
  it("patrimônio de hoje + aportes + rendimento = patrimônio ao chegar", () => {
    const r = milhao(true);
    const [conta] = contaMilhao(r, ENTRADA_MILHAO);
    expect(conta!.linhas.map((l) => l.rotulo)).toEqual([
      "Patrimônio de hoje",
      "Seus aportes",
      "Rendimento",
      "Patrimônio ao chegar",
    ]);
    expect(conferir(conta!)).toBe(r.saldoFinalCentavos);
  });

  it("sem alcançar, o total é o patrimônio no fim dos 80 anos", () => {
    const r = milhao(false);
    const [conta] = contaMilhao(r, ENTRADA_MILHAO);
    expect(conta!.linhas[conta!.linhas.length - 1]!.rotulo).toBe("Patrimônio em 80 anos");
    expect(conferir(conta!)).toBe(r.saldoFinalCentavos);
  });

  it("sem a entrada, você coloca + rendimento = patrimônio", () => {
    const r = milhao(true);
    const [conta] = contaMilhao(r, null);
    expect(conta!.linhas[0]!.rotulo).toBe("Você coloca");
    expect(conferir(conta!)).toBe(r.saldoFinalCentavos);
  });
});

const ENTRADA_INDEPENDENCIA: IndependenciaEntrada = {
  gastoMensalCentavos: 800_000,
  patrimonioAtualCentavos: 50_000_000,
  aporteMensalCentavos: 300_000,
  taxaAnualBp: 400,
  taxaRetiradaBp: 400,
};
function independencia(rendaHoje: number): IndependenciaResultado {
  return {
    numeroMagicoCentavos: 240_000_000,
    alcancou: true,
    meses: 200,
    percentualAtualBp: 2_083,
    rendaPassivaAtualCentavos: rendaHoje,
    coberturaHojeBp: 2_083,
    serie: [],
  };
}

describe("contaIndependencia", () => {
  it("número mágico − patrimônio de hoje = falta juntar; gasto − renda passiva = falta cobrir", () => {
    const r = independencia(166_666);
    const [juntar, cobrir] = contaIndependencia(r, ENTRADA_INDEPENDENCIA);
    expect(conferir(juntar!)).toBe(240_000_000 - 50_000_000);
    expect(conferir(cobrir!)).toBe(800_000 - 166_666);
  });

  it("quem já passou do número mágico não vê «falta»: a conta não mente com valor negativo", () => {
    const r = { ...independencia(1_000_000), numeroMagicoCentavos: 40_000_000, meses: 0 };
    expect(contaIndependencia(r, ENTRADA_INDEPENDENCIA)).toEqual([]);
  });

  it("sem a entrada, não há conta (os dois totais vêm dela)", () => {
    expect(contaIndependencia(independencia(166_666), null)).toEqual([]);
  });
});
