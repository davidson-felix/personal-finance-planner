import type { TotalMes } from "@/hooks/useScan";
import type { GastoMensal } from "@/types/domain";
import { ORDEM_MESES } from "@/lib/format";

export interface PontoGastoMensal {
  /** "AAAA-MM" numérico — mesmo padrão de eixo temporal de `PontoEvolucao`,
   * mas mensal em vez de diário. */
  periodo: string;
  totalCentavos: number;
}

/**
 * `contas_historico` é um snapshot materializado sob demanda (Configurações),
 * não o estado operacional: o mês corrente fica congelado no valor do dia da
 * materialização. O ano vivo (`scan_visao_geral`, mesma varredura dos cards)
 * substitui o snapshot inteiro desse ano — o gráfico nunca diverge do card
 * "Gasto do Mês" e mostra o ano corrente mesmo sem materialização.
 *
 * Mês vivo só com contas sem valor fica de fora, como o `WHERE valor_centavos
 * IS NOT NULL` do SQL do histórico; mês anulado (0 confirmado) entra.
 */
export function mesclarGastoMensal(
  historico: GastoMensal[],
  totaisAnoVivo: Record<string, TotalMes> | undefined,
  anoVivo: string | undefined,
): GastoMensal[] {
  if (totaisAnoVivo == null || anoVivo == null) return historico;
  const vivos = Object.entries(totaisAnoVivo)
    .filter(([, t]) => t.contas > t.pendentes)
    .map(([mes, t]) => ({ ano: anoVivo, mes, totalCentavos: t.total }));
  return [...historico.filter((g) => g.ano !== anoVivo), ...vivos];
}

/**
 * O backend agrupa por `competencia_ano, competencia_mes` (SQL) e devolve o
 * mês em ordem alfabética ("ABR" antes de "JAN"), não cronológica. Esta
 * função reordena pro eixo do gráfico e formata o período com zero à
 * esquerda.
 */
export function pontosDeGastoMensal(bruto: GastoMensal[]): PontoGastoMensal[] {
  return [...bruto]
    .sort((a, b) => {
      if (a.ano !== b.ano) return a.ano.localeCompare(b.ano);
      return ORDEM_MESES.indexOf(a.mes as (typeof ORDEM_MESES)[number]) - ORDEM_MESES.indexOf(b.mes as (typeof ORDEM_MESES)[number]);
    })
    .map((g) => ({
      periodo: `${g.ano}-${String(ORDEM_MESES.indexOf(g.mes as (typeof ORDEM_MESES)[number]) + 1).padStart(2, "0")}`,
      totalCentavos: g.totalCentavos,
    }));
}
