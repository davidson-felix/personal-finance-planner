/**
 * Respostas no formato do contrato Rust para os testes de tela das
 * calculadoras — o `invokeCommand` é trocado por `responderComando`.
 */
import type {
  AmortizarOuInvestirResultado,
  FinanciamentoResultado,
  IdadeDoMilhaoResultado,
  IndependenciaResultado,
  JurosCompostosResultado,
  TaxasReferencia,
} from "@/types/calculadoras";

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
  serie: [
    { mes: 0, aportadoCentavos: 0, saldoCentavos: 0, saldoRealCentavos: 0, cdiCentavos: null, poupancaCentavos: null },
    {
      mes: 240,
      aportadoCentavos: 12_000_000,
      saldoCentavos: 35_912_961,
      saldoRealCentavos: 14_870_000,
      cdiCentavos: null,
      poupancaCentavos: null,
    },
  ],
};

/** SGS em 27/09/2026 (conferido ao vivo): CDI 13,65% a.a. e poupança 0,6654% a.m., ambos de 24/09. */
export const TAXAS: TaxasReferencia = {
  cdi: {
    codigoSgs: 4389,
    dataReferencia: "2026-09-24",
    valorMicroPct: 13_650_000,
    fonteNome: "Banco Central do Brasil — SGS nº 4389",
    fonteUrl:
      "https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados?formato=json&dataInicial=12/09/2026&dataFinal=27/09/2026",
    desatualizada: false,
  },
  poupanca: {
    codigoSgs: 195,
    dataReferencia: "2026-09-24",
    valorMicroPct: 665_400,
    fonteNome: "Banco Central do Brasil — SGS nº 195",
    fonteUrl:
      "https://api.bcb.gov.br/dados/serie/bcdata.sgs.195/dados?formato=json&dataInicial=12/09/2026&dataFinal=27/09/2026",
    desatualizada: false,
  },
  obtidoEm: "2026-09-27T11:21:57-03:00",
};

const RESUMO = {
  primeiraParcelaCentavos: 345_372,
  ultimaParcelaCentavos: 84_061,
  totalJurosCentavos: 47_318_000,
  totalPagoCentavos: 77_318_000,
  custoEfetivoBp: 15_772,
};

const FINANCIAMENTO: FinanciamentoResultado = {
  sac: RESUMO,
  price: {
    ...RESUMO,
    primeiraParcelaCentavos: 276_000,
    ultimaParcelaCentavos: 276_000,
    totalJurosCentavos: 69_360_000,
    totalPagoCentavos: 99_360_000,
    custoEfetivoBp: 23_120,
  },
  maisVantajoso: "sac",
  economiaJurosCentavos: 22_042_000,
  diferencaPrimeiraParcelaCentavos: 69_372,
  serie: [
    {
      mes: 1,
      parcelaSacCentavos: 345_372,
      parcelaPriceCentavos: 276_000,
      saldoSacCentavos: 29_916_666,
      saldoPriceCentavos: 29_986_000,
      jurosAcumuladosSacCentavos: 262_038,
      jurosAcumuladosPriceCentavos: 262_038,
    },
    {
      mes: 360,
      parcelaSacCentavos: 84_061,
      parcelaPriceCentavos: 276_000,
      saldoSacCentavos: 0,
      saldoPriceCentavos: 0,
      jurosAcumuladosSacCentavos: 47_318_000,
      jurosAcumuladosPriceCentavos: 69_360_000,
    },
  ],
};

const AMORTIZAR: AmortizarOuInvestirResultado = {
  economiaJurosCentavos: 2_500_000,
  ganhoInvestindoCentavos: 2_300_000,
  diferencaCentavos: 200_000,
  vencedor: "amortizar",
  mesesEconomizados: 30,
  parcelaAtualCentavos: 140_000,
  novaParcelaCentavos: 140_000,
  investimento: { brutoCentavos: 5_190_000, irCentavos: 478_000, liquidoCentavos: 4_712_000 },
  serie: [
    { mes: 0, economiaAcumuladaCentavos: 0, ganhoLiquidoCentavos: 0 },
    { mes: 60, economiaAcumuladaCentavos: 800_000, ganhoLiquidoCentavos: 900_000 },
    { mes: 120, economiaAcumuladaCentavos: 2_500_000, ganhoLiquidoCentavos: 2_300_000 },
  ],
};

const MILHAO: IdadeDoMilhaoResultado = {
  alcancou: true,
  meses: 277,
  idadeFinalMeses: 637,
  saldoFinalCentavos: 100_300_000,
  totalAportadoCentavos: 27_700_000,
  marcos: [{ valorCentavos: 100_000_000, meses: 277, idadeMeses: 637 }],
  metaEmValorDeHojeCentavos: 36_000_000,
  metaCorrigidaCentavos: 276_000_000,
  serie: [
    { mes: 0, idadeMeses: 360, saldoCentavos: 0, aportadoCentavos: 0 },
    { mes: 277, idadeMeses: 637, saldoCentavos: 100_300_000, aportadoCentavos: 27_700_000 },
  ],
};

const INDEPENDENCIA: IndependenciaResultado = {
  numeroMagicoCentavos: 150_000_000,
  alcancou: true,
  meses: 400,
  percentualAtualBp: 0,
  rendaPassivaAtualCentavos: 0,
  coberturaHojeBp: 0,
  serie: [
    { mes: 0, saldoCentavos: 0, rendaPassivaCentavos: 0 },
    { mes: 400, saldoCentavos: 150_100_000, rendaPassivaCentavos: 500_333 },
  ],
};

const PTAX = { fonteNome: "Banco Central do Brasil (PTAX)", fonteUrl: "https://www.bcb.gov.br" };

const RESPOSTAS: Record<string, unknown> = {
  calculadora_juros_compostos: JUROS,
  calculadora_financiamento: FINANCIAMENTO,
  calculadora_amortizar_ou_investir: AMORTIZAR,
  calculadora_idade_do_milhao: MILHAO,
  calculadora_independencia: INDEPENDENCIA,
  taxas_referencia: TAXAS,
  conversor_taxas: {
    obtidoEm: "2026-09-27T11:21:57-03:00",
    taxas: {
      USD: { taxaBrlNanos: 5_200_000_000, ...PTAX },
      EUR: { taxaBrlNanos: 5_800_000_000, ...PTAX },
    },
  },
  conversor_historico: {
    moeda: "USD",
    pontos: [
      { data: "2026-08-28", taxaBrlNanos: 5_350_000_000 },
      { data: "2026-09-12", taxaBrlNanos: 5_280_000_000 },
      { data: "2026-09-27", taxaBrlNanos: 5_200_000_000 },
    ],
    historicoDesde: null,
    ...PTAX,
  },
  // Histórico de simulações ("Recentes"): vazio e sempre aceitando gravar.
  calculadora_historico_listar: [],
  calculadora_historico_salvar: null,
  calculadora_historico_apagar: true,
  calculadora_historico_limpar: 0,
};

export function responderComando(comando: string, args?: { calculadora?: string; entradas?: unknown[] }): Promise<unknown> {
  if (comando === "calculadora_respostas") {
    const entradas = Array.isArray(args?.entradas) ? args.entradas : [];
    const emMeses = args?.calculadora === "idade_do_milhao" || args?.calculadora === "independencia";
    return Promise.resolve(
      entradas.map((_, i) => ({
        estado: "ok",
        valor: emMeses ? Math.max(12, 300 - i * 2) : 35_000_000 + i * 500_000,
      })),
    );
  }
  return comando in RESPOSTAS
    ? Promise.resolve(RESPOSTAS[comando])
    : Promise.reject(new Error(`comando sem resposta de teste: ${comando}`));
}
