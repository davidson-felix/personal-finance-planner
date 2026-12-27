/** Slot da paleta de séries (`--color-serie-N` em `theme.css`, bloco `@theme static`). */
export type CorSerie = 1 | 2 | 3 | 4 | 5;

export const corDaSerie = (slot: CorSerie) => `var(--color-serie-${slot})`;

/**
 * Codificação secundária do traço (dataviz: acima de 3 séries a cor sozinha
 * não separa todos os pares para daltonismo). Tracejada = referência
 * (total aportado); pontilhada = derivada (saldo em dinheiro de hoje).
 */
export function tracoDaSerie(s: { tracejada?: boolean; pontilhada?: boolean }): string | undefined {
  if (s.tracejada) return "4 3";
  if (s.pontilhada) return "0.5 4";
  return undefined;
}
