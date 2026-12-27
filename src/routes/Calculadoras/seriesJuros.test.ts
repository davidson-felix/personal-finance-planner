import { describe, expect, it } from "vitest";
import { formatCentavos } from "@/lib/format";
import type { JurosCompostosResultado, TaxaReferencia, TaxasReferencia } from "@/types/calculadoras";
import { ID_SERIE, formatMicroPct, frasesComparacao, montarSeriesJuros } from "./seriesJuros";

function taxa(valorMicroPct: number): TaxaReferencia {
  return {
    codigoSgs: 4389,
    dataReferencia: "2026-10-09",
    valorMicroPct,
    fonteNome: "Banco Central",
    fonteUrl: "https://api.bcb.gov.br",
    desatualizada: false,
  };
}

function resultado(saldo: number, poupanca: number | null, cdi: number | null): JurosCompostosResultado {
  return {
    saldoFinalCentavos: saldo,
    totalAportadoCentavos: 0,
    totalJurosCentavos: 0,
    jurosSobreSaldoBp: 0,
    mesInflexao: null,
    saldoRealCentavos: saldo,
    perdaInflacaoCentavos: 0,
    saldoFinalCdiCentavos: cdi,
    saldoFinalPoupancaCentavos: poupanca,
    serie: [],
  };
}

const TODAS = new Set<string>([ID_SERIE.poupanca, ID_SERIE.cdi]);

describe("formatMicroPct", () => {
  it.each([
    [13_650_000, "13,65%"],
    [665_400, "0,6654%"],
    [0, "0,00%"],
    [100_000_000, "100,00%"],
    [1, "0,000001%"],
  ])("%i milionésimos de ponto viram %s", (micro, texto) => {
    expect(formatMicroPct(micro)).toBe(texto);
  });
});

describe("frasesComparacao", () => {
  it("diferença zero diz que é o mesmo", () => {
    expect(frasesComparacao(resultado(100_000, 100_000, null), TODAS)).toEqual(["O mesmo que a poupança"]);
  });

  it("saldo acima diz a mais e saldo abaixo diz a menos, sempre com o valor positivo", () => {
    const frases = frasesComparacao(resultado(100_000, 90_000, 130_000), TODAS);
    expect(frases).toEqual([
      `${formatCentavos(10_000)} a mais que a poupança`,
      `${formatCentavos(30_000)} a menos que o CDI bruto`,
    ]);
  });

  it("série oculta ou sem taxa não gera frase", () => {
    expect(frasesComparacao(resultado(100_000, 90_000, 130_000), new Set([ID_SERIE.cdi]))).toHaveLength(1);
    expect(frasesComparacao(resultado(100_000, null, null), TODAS)).toEqual([]);
  });
});

describe("montarSeriesJuros", () => {
  const motivo = (series: ReturnType<typeof montarSeriesJuros>, id: string) => series.find((s) => s.id === id)?.indisponivel;
  const comTaxas = (cdi: TaxaReferencia | null): TaxasReferencia => ({ cdi, poupanca: null, obtidoEm: "2026-10-10T10:00:00Z" });

  it("buscando a taxa, sem taxa hoje e calculando têm cada um o seu motivo", () => {
    expect(motivo(montarSeriesJuros({ carregando: true, taxas: undefined }, undefined), ID_SERIE.cdi)).toBe("buscando taxa");
    expect(motivo(montarSeriesJuros({ carregando: false, taxas: comTaxas(null) }, undefined), ID_SERIE.cdi)).toBe("sem taxa hoje");
    expect(motivo(montarSeriesJuros({ carregando: false, taxas: comTaxas(taxa(13_650_000)) }, undefined), ID_SERIE.cdi)).toBe("calculando");
  });

  it("com a taxa e o resultado a série fica disponível; sem taxa nunca aparece como zero", () => {
    const r = resultado(100_000, null, 120_000);
    const series = montarSeriesJuros({ carregando: false, taxas: comTaxas(taxa(13_650_000)) }, r);
    expect(motivo(series, ID_SERIE.cdi)).toBeUndefined();
    expect(motivo(series, ID_SERIE.poupanca)).toBe("sem taxa hoje");
  });
});
