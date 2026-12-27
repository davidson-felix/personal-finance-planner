/**
 * Como cada calculadora guarda e mostra uma simulação no histórico
 * ("Recentes"): as chaves da entrada ligadas aos campos da tela (para
 * restaurar) e a linha curta da lista — resultado + entradas principais.
 */
import { formatCentavos, formatCentavosCompacto, formatDuracao, formatPercentualInput } from "@/lib/format";
import { inteiroDa, type DescricaoSimulacao, type SimulacaoSalva } from "./historicoSimulacoes";

export const CHAVES_JUROS = {
  inicial: "inicialCentavos",
  aporte: "aporteCentavos",
  taxa: "taxaAnualBp",
  prazo: "meses",
  inflacao: "inflacaoAnualBp",
} as const;

export const CHAVES_SAC_PRICE = { principal: "principalCentavos", taxa: "taxaAnualBp", prazo: "meses" } as const;

export const CHAVES_AMORTIZAR = {
  saldo: "saldoDevedorCentavos",
  taxaDivida: "taxaDividaAnualBp",
  prazo: "meses",
  extra: "valorExtraCentavos",
  rendimento: "rendimentoAnualBp",
  ir: "aliquotaIrBp",
} as const;

export const CHAVES_MILHAO = {
  idade: "idadeAtualAnos",
  patrimonio: "patrimonioAtualCentavos",
  aporte: "aporteMensalCentavos",
  taxa: "taxaAnualBp",
  meta: "metaCentavos",
  inflacao: "inflacaoAnualBp",
} as const;

export const CHAVES_INDEPENDENCIA = {
  gasto: "gastoMensalCentavos",
  patrimonio: "patrimonioAtualCentavos",
  aporte: "aporteMensalCentavos",
  taxa: "taxaAnualBp",
  retirada: "taxaRetiradaBp",
} as const;

/** Todos os inteiros da entrada salva, ou `null` se faltar algum (entrada estranha não aparece). */
function lerEntrada<K extends string>(entrada: Record<string, unknown>, chaves: Record<K, string>): Record<K, number> | null {
  const valores = {} as Record<K, number>;
  for (const campo of Object.keys(chaves) as K[]) {
    const valor = inteiroDa(entrada, chaves[campo]);
    if (valor === null) return null;
    valores[campo] = valor;
  }
  return valores;
}

const pct = (bp: number) => `${formatPercentualInput(bp)}%`;

export function descreverJuros(s: SimulacaoSalva): DescricaoSimulacao | null {
  const e = lerEntrada(s.entrada, CHAVES_JUROS);
  if (!e) return null;
  const inicio = e.inicial > 0 ? `${formatCentavos(e.inicial)} + ` : "";
  return {
    resultado: formatCentavos(s.resultadoCentavos),
    resumo: `${inicio}${formatCentavos(e.aporte)}/mês · ${pct(e.taxa)} a.a. · ${formatDuracao(e.prazo)}`,
  };
}

export function descreverSacPrice(s: SimulacaoSalva): DescricaoSimulacao | null {
  const e = lerEntrada(s.entrada, CHAVES_SAC_PRICE);
  if (!e) return null;
  return {
    resultado: `economia de ${formatCentavos(s.resultadoCentavos)}`,
    resumo: `${formatCentavos(e.principal)} · ${pct(e.taxa)} a.a. · ${formatDuracao(e.prazo)}`,
  };
}

/** Amortizar guarda a vantagem COM sinal: positiva = amortizar vence; negativa = investir. */
export function descreverAmortizar(s: SimulacaoSalva): DescricaoSimulacao | null {
  const e = lerEntrada(s.entrada, CHAVES_AMORTIZAR);
  if (!e) return null;
  const v = s.resultadoCentavos;
  const resultado =
    v === 0 ? "empate" : `${v > 0 ? "amortizar" : "investir"} vale ${formatCentavos(Math.abs(v))} a mais`;
  const modo = s.entrada.modo === "parcela" ? "reduz parcela" : "reduz prazo";
  return {
    resultado,
    resumo: `${formatCentavos(e.extra)} de ${formatCentavos(e.saldo)} a ${pct(e.taxaDivida)} · ${modo}`,
  };
}

export function descreverMilhao(s: SimulacaoSalva): DescricaoSimulacao | null {
  const e = lerEntrada(s.entrada, CHAVES_MILHAO);
  if (!e) return null;
  return {
    resultado:
      s.resultadoMeses === 0
        ? "meta já alcançada"
        : s.resultadoMeses != null
          ? `aos ${formatDuracao(s.resultadoMeses)}`
          : "meta não alcançada",
    resumo: `${e.idade} anos · ${formatCentavos(e.aporte)}/mês · meta ${formatCentavosCompacto(e.meta)}`,
  };
}

export function descreverIndependencia(s: SimulacaoSalva): DescricaoSimulacao | null {
  const e = lerEntrada(s.entrada, CHAVES_INDEPENDENCIA);
  if (!e) return null;
  return {
    resultado: formatCentavos(s.resultadoCentavos),
    resumo: `gasto ${formatCentavos(e.gasto)}/mês · aporte ${formatCentavos(e.aporte)} · retirada ${pct(e.retirada)}`,
  };
}
