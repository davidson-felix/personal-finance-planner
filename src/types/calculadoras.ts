/**
 * Espelho dos DTOs de `src-tauri/src/calculadoras/` — chaves travadas por
 * teste de contrato no Rust (`contrato_*_so_inteiros`). Todo número é
 * inteiro: centavos, pontos-base (10000 = 100%) ou meses.
 */

export interface JurosCompostosEntrada {
  inicialCentavos: number;
  aporteCentavos: number;
  taxaAnualBp: number;
  meses: number;
  inflacaoAnualBp: number;
  /** CDI ao ano (SGS 4389) em milionésimos de ponto percentual (13,65% = 13_650_000). Ausente = sem série. */
  cdiAnualMicroPct?: number;
  /** Poupança do mês (SGS 195) em milionésimos de ponto percentual (0,6654% = 665_400). */
  poupancaMensalMicroPct?: number;
}

interface PontoJuros {
  mes: number;
  aportadoCentavos: number;
  saldoCentavos: number;
  saldoRealCentavos: number;
  /** Mesmo fluxo no CDI bruto; `null` sem a taxa (nunca zero). */
  cdiCentavos: number | null;
  poupancaCentavos: number | null;
}

export interface JurosCompostosResultado {
  saldoFinalCentavos: number;
  totalAportadoCentavos: number;
  totalJurosCentavos: number;
  jurosSobreSaldoBp: number;
  mesInflexao: number | null;
  saldoRealCentavos: number;
  perdaInflacaoCentavos: number;
  saldoFinalCdiCentavos: number | null;
  saldoFinalPoupancaCentavos: number | null;
  serie: PontoJuros[];
}

export interface FinanciamentoEntrada {
  principalCentavos: number;
  taxaAnualBp: number;
  meses: number;
}

interface ResumoFinanciamento {
  primeiraParcelaCentavos: number;
  ultimaParcelaCentavos: number;
  totalJurosCentavos: number;
  totalPagoCentavos: number;
  custoEfetivoBp: number;
}

interface PontoFinanciamento {
  mes: number;
  parcelaSacCentavos: number;
  parcelaPriceCentavos: number;
  saldoSacCentavos: number;
  saldoPriceCentavos: number;
  jurosAcumuladosSacCentavos: number;
  jurosAcumuladosPriceCentavos: number;
}

export interface FinanciamentoResultado {
  sac: ResumoFinanciamento;
  price: ResumoFinanciamento;
  maisVantajoso: "sac" | "price" | "empate";
  economiaJurosCentavos: number;
  diferencaPrimeiraParcelaCentavos: number;
  serie: PontoFinanciamento[];
}

export type ModoAmortizacao = "prazo" | "parcela";

export interface AmortizarOuInvestirEntrada {
  saldoDevedorCentavos: number;
  taxaDividaAnualBp: number;
  meses: number;
  valorExtraCentavos: number;
  rendimentoAnualBp: number;
  aliquotaIrBp: number;
  modo: ModoAmortizacao;
}

export interface PontoAmortizarOuInvestir {
  mes: number;
  economiaAcumuladaCentavos: number;
  ganhoLiquidoCentavos: number;
}

export interface AmortizarOuInvestirResultado {
  economiaJurosCentavos: number;
  ganhoInvestindoCentavos: number;
  diferencaCentavos: number;
  vencedor: "amortizar" | "investir" | "empate";
  mesesEconomizados: number;
  parcelaAtualCentavos: number;
  novaParcelaCentavos: number;
  investimento: { brutoCentavos: number; irCentavos: number; liquidoCentavos: number };
  serie: PontoAmortizarOuInvestir[];
}

export interface IdadeDoMilhaoEntrada {
  idadeAtualAnos: number;
  patrimonioAtualCentavos: number;
  aporteMensalCentavos: number;
  taxaAnualBp: number;
  metaCentavos: number;
  inflacaoAnualBp: number;
}

interface Marco {
  valorCentavos: number;
  meses: number;
  idadeMeses: number;
}

interface PontoIdade {
  mes: number;
  idadeMeses: number;
  saldoCentavos: number;
  aportadoCentavos: number;
}

export interface IdadeDoMilhaoResultado {
  alcancou: boolean;
  meses: number | null;
  idadeFinalMeses: number | null;
  saldoFinalCentavos: number;
  totalAportadoCentavos: number;
  marcos: Marco[];
  metaEmValorDeHojeCentavos: number;
  metaCorrigidaCentavos: number;
  serie: PontoIdade[];
}

export interface IndependenciaEntrada {
  gastoMensalCentavos: number;
  patrimonioAtualCentavos: number;
  aporteMensalCentavos: number;
  taxaAnualBp: number;
  taxaRetiradaBp: number;
}

interface PontoIndependencia {
  mes: number;
  saldoCentavos: number;
  rendaPassivaCentavos: number;
}

export interface IndependenciaResultado {
  numeroMagicoCentavos: number;
  alcancou: boolean;
  meses: number | null;
  percentualAtualBp: number;
  rendaPassivaAtualCentavos: number;
  coberturaHojeBp: number;
  serie: PontoIndependencia[];
}

/** Espelho de `calculadoras::respostas` (`calculadora_respostas`): só o número de cada variação. */
export type CalculadoraResposta =
  | "juros_compostos"
  | "financiamento"
  | "amortizar_ou_investir"
  | "idade_do_milhao"
  | "independencia";

export interface Resposta {
  estado: "ok" | "nao_alcanca" | "invalida";
  /**
   * Juros: saldo final · SAC × Price: economia de juros · Amortizar: amortizar − investir
   * (positivo = amortizar vence) · Milhão e Independência: meses. `null` fora de `ok`.
   */
  valor: number | null;
}

/** Teto de entradas por chamada; acima disso o Rust recusa o lote inteiro. */
export const MAXIMO_ENTRADAS_RESPOSTAS = 32;

/** Espelho de `src-tauri/src/taxas_referencia/` (`taxas_referencia`). */
export interface TaxaReferencia {
  codigoSgs: number;
  /** `AAAA-MM-DD` do valor publicado. */
  dataReferencia: string;
  /** Milionésimos de ponto percentual: CDI ao ano, poupança ao mês. */
  valorMicroPct: number;
  fonteNome: string;
  /** URL exata consultada no SGS. */
  fonteUrl: string;
  /** Mais de 5 dias úteis desde `dataReferencia`. */
  desatualizada: boolean;
}

export interface TaxasReferencia {
  /** `null` = sem taxa hoje (sem rede e sem cache) — a série fica indisponível. */
  cdi: TaxaReferencia | null;
  poupanca: TaxaReferencia | null;
  obtidoEm: string;
}
