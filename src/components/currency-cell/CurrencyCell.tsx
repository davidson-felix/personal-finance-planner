import { formatCentavos } from "@/lib/format";
import { cn } from "@/lib/utils";
import { usePrivacidade } from "@/hooks/usePrivacidade";

/**
 * Regra de ouro do domínio: valor ausente é `null`, nunca "R$ 0,00" —
 * `0` só aparece de verdade quando a conta foi anulada. Este componente é o
 * único lugar que decide como `null` vira texto, pra nunca reimplementar a
 * regra espalhado pelas tabelas.
 */
export function CurrencyCell({ centavos, className, id }: { centavos: number | null; className?: string; id?: string }) {
  usePrivacidade();
  if (centavos === null) {
    return <span id={id} className={cn("text-fg-subtle whitespace-nowrap", className)}>—</span>;
  }
  return <span id={id} className={cn("font-mono tabular-nums whitespace-nowrap", className)}>{formatCentavos(centavos)}</span>;
}
