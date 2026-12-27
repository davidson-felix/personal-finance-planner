const MINUTO_MS = 60_000;
const HORA_MS = 60 * MINUTO_MS;
const DIA_MS = 24 * HORA_MS;

export interface TempoCotacoes {
  texto: string;
  /** A partir de 1 dia sem atualizar: o cabeçalho pinta de alerta. */
  desatualizada: boolean;
}

/**
 * "cotações há X" a partir do ISO da cotação mais antiga. `agora` é
 * injetável para o relógio da tela (e os testes) avançarem sem trocar o ISO.
 */
export function formatarTempoCotacoes(iso: string | null, agora: Date = new Date()): TempoCotacoes {
  if (!iso) return { texto: "sem cotações", desatualizada: false };
  const diffMs = agora.getTime() - Date.parse(iso);
  // Data inválida ou no futuro (relógio adiantado da fonte) conta como recém-obtida.
  if (Number.isNaN(diffMs) || diffMs < MINUTO_MS) return { texto: "cotações agora", desatualizada: false };

  if (diffMs < HORA_MS) {
    return { texto: `cotações há ${Math.floor(diffMs / MINUTO_MS)} min`, desatualizada: false };
  }
  if (diffMs < DIA_MS) {
    return { texto: `cotações há ${Math.floor(diffMs / HORA_MS)} h`, desatualizada: false };
  }
  const dias = Math.floor(diffMs / DIA_MS);
  return { texto: `cotações há ${dias} ${dias === 1 ? "dia" : "dias"}`, desatualizada: true };
}

/** Instante em que a cotação de `iso` passa a contar como desatualizada em `formatarTempoCotacoes`. */
export function instanteCotacaoDesatualiza(iso: string | null): number | null {
  if (!iso) return null;
  const obtidaMs = Date.parse(iso);
  return Number.isNaN(obtidaMs) ? null : obtidaMs + DIA_MS;
}

/** Resumo de uma atualização de cotações, igual na Carteira e na Visão Geral. */
export function mensagemAtualizacao(atualizados: number, falhas: readonly { ticker: string }[]): string {
  const ok = `${atualizados} ${atualizados === 1 ? "cotação atualizada" : "cotações atualizadas"}`;
  return falhas.length === 0 ? `${ok}.` : `${ok}; falharam: ${falhas.map((f) => f.ticker).join(", ")}`;
}
