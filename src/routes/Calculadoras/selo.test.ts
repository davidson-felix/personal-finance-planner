import { describe, expect, it } from "vitest";
import type {
  AmortizarOuInvestirEntrada,
  AmortizarOuInvestirResultado,
  FinanciamentoResultado,
  IdadeDoMilhaoResultado,
  IndependenciaResultado,
  JurosCompostosEntrada,
  JurosCompostosResultado,
} from "@/types/calculadoras";
import type { ConversorTaxas } from "@/hooks/useConversor";
import { LIMITE_PRAZO_VERDE_MESES, selo } from "./selo";

function juros(entrada: Partial<JurosCompostosEntrada>, resultado: Partial<JurosCompostosResultado> = {}) {
  const e: JurosCompostosEntrada = {
    inicialCentavos: 100_000,
    aporteCentavos: 10_000,
    taxaAnualBp: 1000,
    meses: 120,
    inflacaoAnualBp: 450,
    ...entrada,
  };
  const r: JurosCompostosResultado = {
    saldoFinalCentavos: 0,
    totalAportadoCentavos: 1_000_000,
    totalJurosCentavos: 500_000,
    jurosSobreSaldoBp: 0,
    mesInflexao: null,
    saldoRealCentavos: 0,
    perdaInflacaoCentavos: 0,
    saldoFinalCdiCentavos: null,
    saldoFinalPoupancaCentavos: null,
    serie: [],
    ...resultado,
  };
  return selo("juros-compostos", e, r);
}

function financiamento(maisVantajoso: FinanciamentoResultado["maisVantajoso"], economia: number) {
  const resumo = {
    primeiraParcelaCentavos: 0,
    ultimaParcelaCentavos: 0,
    totalJurosCentavos: 0,
    totalPagoCentavos: 0,
    custoEfetivoBp: 0,
  };
  const r: FinanciamentoResultado = {
    sac: resumo,
    price: resumo,
    maisVantajoso,
    economiaJurosCentavos: economia,
    diferencaPrimeiraParcelaCentavos: 0,
    serie: [],
  };
  return selo("sac-price", { principalCentavos: 1, taxaAnualBp: 0, meses: 1 }, r);
}

function amortizar(valorExtraCentavos: number, vencedor: AmortizarOuInvestirResultado["vencedor"]) {
  const e: AmortizarOuInvestirEntrada = {
    saldoDevedorCentavos: 1_000_000,
    taxaDividaAnualBp: 1200,
    meses: 120,
    valorExtraCentavos,
    rendimentoAnualBp: 1000,
    aliquotaIrBp: 1500,
    modo: "prazo",
  };
  const r: AmortizarOuInvestirResultado = {
    economiaJurosCentavos: 0,
    ganhoInvestindoCentavos: 0,
    diferencaCentavos: 0,
    vencedor,
    mesesEconomizados: 0,
    parcelaAtualCentavos: 0,
    novaParcelaCentavos: 0,
    investimento: { brutoCentavos: 0, irCentavos: 0, liquidoCentavos: 0 },
    serie: [],
  };
  return selo("amortizar-investir", e, r);
}

function milhao(alcancou: boolean, meses: number | null) {
  const r: IdadeDoMilhaoResultado = {
    alcancou,
    meses,
    idadeFinalMeses: null,
    saldoFinalCentavos: 0,
    totalAportadoCentavos: 0,
    marcos: [],
    metaEmValorDeHojeCentavos: 0,
    metaCorrigidaCentavos: 0,
    serie: [],
  };
  return selo(
    "idade-do-milhao",
    {
      idadeAtualAnos: 30,
      patrimonioAtualCentavos: 0,
      aporteMensalCentavos: 0,
      taxaAnualBp: 0,
      metaCentavos: 0,
      inflacaoAnualBp: 0,
    },
    r,
  );
}

function independencia(alcancou: boolean, meses: number | null) {
  const r: IndependenciaResultado = {
    numeroMagicoCentavos: 0,
    alcancou,
    meses,
    percentualAtualBp: 0,
    rendaPassivaAtualCentavos: 0,
    coberturaHojeBp: 0,
    serie: [],
  };
  return selo(
    "independencia-financeira",
    {
      gastoMensalCentavos: 0,
      patrimonioAtualCentavos: 0,
      aporteMensalCentavos: 0,
      taxaAnualBp: 0,
      taxaRetiradaBp: 0,
    },
    r,
  );
}

describe("selo · Juros Compostos", () => {
  it("sem aporte inicial nem mensal fica neutro", () => {
    expect(juros({ inicialCentavos: 0, aporteCentavos: 0, taxaAnualBp: 100 })).toEqual({
      tom: "neutro",
      texto: "Sem aporte para render",
    });
  });

  it("taxa abaixo da inflação fica vermelho, antes de olhar os juros", () => {
    expect(juros({ taxaAnualBp: 449, inflacaoAnualBp: 450 }, { totalJurosCentavos: 9_999_999 })).toEqual({
      tom: "ruim",
      texto: "Rende menos que a inflação",
    });
  });

  it("taxa igual à inflação não é vermelho", () => {
    expect(juros({ taxaAnualBp: 450, inflacaoAnualBp: 450 }).tom).not.toBe("ruim");
  });

  it("juros iguais ao aportado já é verde", () => {
    expect(juros({}, { totalJurosCentavos: 1_000_000, totalAportadoCentavos: 1_000_000 })).toEqual({
      tom: "bom",
      texto: "Os juros já fazem mais que você",
    });
  });

  it("juros abaixo do aportado fica amarelo", () => {
    expect(juros({}, { totalJurosCentavos: 999_999, totalAportadoCentavos: 1_000_000 })).toEqual({
      tom: "atencao",
      texto: "Seu esforço ainda é a maior parte",
    });
  });
});

describe("selo · SAC × Price", () => {
  it("empate (economia zero) fica neutro", () => {
    expect(financiamento("empate", 0)).toEqual({ tom: "neutro", texto: "Empate: custam o mesmo" });
  });

  it("economia zero é empate mesmo que o vencedor venha marcado", () => {
    expect(financiamento("sac", 0).tom).toBe("neutro");
  });

  it("SAC vence", () => {
    expect(financiamento("sac", 5000)).toEqual({ tom: "bom", texto: "SAC sai mais barato" });
  });

  it("Price vence", () => {
    expect(financiamento("price", 5000)).toEqual({ tom: "bom", texto: "Price sai mais barato" });
  });
});

describe("selo · Amortizar ou Investir", () => {
  it("sem dinheiro disponível fica neutro, antes do vencedor", () => {
    expect(amortizar(0, "amortizar")).toEqual({ tom: "neutro", texto: "Sem dinheiro disponível" });
  });

  it("empate fica neutro", () => {
    expect(amortizar(100_000, "empate")).toEqual({ tom: "neutro", texto: "Empate" });
  });

  it("amortizar vence", () => {
    expect(amortizar(100_000, "amortizar")).toEqual({ tom: "bom", texto: "Amortizar vence" });
  });

  it("investir vence", () => {
    expect(amortizar(100_000, "investir")).toEqual({ tom: "bom", texto: "Investir vence" });
  });
});

describe("selo · Idade do Milhão", () => {
  it("o limite do verde é 25 anos", () => {
    expect(LIMITE_PRAZO_VERDE_MESES).toBe(300);
  });

  it("não alcança fica vermelho", () => {
    expect(milhao(false, null)).toEqual({ tom: "ruim", texto: "Não chega em 80 anos" });
  });

  it("meta já alcançada", () => {
    expect(milhao(true, 0)).toEqual({ tom: "bom", texto: "Meta já alcançada" });
  });

  it.each([
    [299, "bom", "Faltam 24 anos e 11 meses"],
    [300, "bom", "Faltam 25 anos"],
    [301, "atencao", "Faltam 25 anos e 1 mês"],
  ])("%i meses → %s", (meses, tom, texto) => {
    expect(milhao(true, meses)).toEqual({ tom, texto });
  });
});

describe("selo · Independência", () => {
  it("não alcança fica vermelho", () => {
    expect(independencia(false, null)).toEqual({ tom: "ruim", texto: "Não chega em 70 anos" });
  });

  it("já independente", () => {
    expect(independencia(true, 0)).toEqual({ tom: "bom", texto: "Você já é independente" });
  });

  it.each([
    [299, "bom", "Chega em 24 anos e 11 meses"],
    [300, "bom", "Chega em 25 anos"],
    [301, "atencao", "Chega em 25 anos e 1 mês"],
  ])("%i meses → %s", (meses, tom, texto) => {
    expect(independencia(true, meses)).toEqual({ tom, texto });
  });
});

describe("selo · Conversor", () => {
  it("com cotação mostra a data da consulta", () => {
    const taxas: ConversorTaxas = {
      taxas: { USD: { taxaBrlNanos: 5_400_000_000, fonteNome: "BCB", fonteUrl: "https://bcb" } },
      obtidoEm: new Date(2026, 9, 9, 12, 0).toISOString(),
    };
    expect(selo("conversor", undefined, taxas)).toEqual({ tom: "neutro", texto: "Cotação de 09/10" });
  });

  it("sem cotação fica neutro", () => {
    expect(selo("conversor", undefined, null)).toEqual({ tom: "neutro", texto: "Sem cotação agora" });
  });

  it("lista de taxas vazia conta como sem cotação", () => {
    expect(selo("conversor", undefined, { taxas: {}, obtidoEm: new Date().toISOString() })).toEqual({
      tom: "neutro",
      texto: "Sem cotação agora",
    });
  });

  it("B-CALC-14: se falta taxa de alguma moeda do par (exceto BRL), diz sem cotação", () => {
    const taxas: ConversorTaxas = {
      taxas: { USD: { taxaBrlNanos: 5_400_000_000, fonteNome: "BCB", fonteUrl: "https://bcb" } },
      obtidoEm: new Date(2026, 9, 9, 12, 0).toISOString(),
    };
    expect(selo("conversor", ["USD", "BRL"], taxas)).toEqual({ tom: "neutro", texto: "Cotação de 09/10" });
    expect(selo("conversor", ["EUR", "BRL"], taxas)).toEqual({ tom: "neutro", texto: "Sem cotação agora" });
  });
});
