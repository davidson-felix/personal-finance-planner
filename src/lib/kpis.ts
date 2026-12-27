import type { TotalMes } from "@/hooks/useScan";

/**
 * Média do total gasto (`TotalMes.total`, centavos, soma de `valor_exibido` de
 * `totais_do_ano`) nos outros meses do ano corrente, excluindo `mesAtual` —
 * comparar o mês contra si mesmo não diz nada. Mês sem nenhuma conta com
 * valor (só "falta lançar", ou pasta vazia) é dado ausente, não R$ 0 — mesma
 * regra de `mediaMensalCentavos` (`lib/contas.ts`). `null` sem nenhum outro
 * mês pra comparar (ainda é janeiro, ou só há dados do mês corrente).
 */
export function mediaGastoMensal(totais: Record<string, TotalMes>, mesAtual: string): number | null {
  const outros = Object.entries(totais).filter(([mes, t]) => mes !== mesAtual && t.contas - t.pendentes > 0);
  if (outros.length === 0) return null;
  const soma = outros.reduce((acc, [, t]) => acc + t.total, 0);
  // `+ 0` desfaz o -0 de `Math.round(-0,4)`: média zero não carrega sinal.
  return Math.round(soma / outros.length) + 0;
}
