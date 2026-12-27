import { useEffect, useState } from "react";

/** Folga depois da meia-noite, para o timer nunca disparar um instante antes da virada. */
const FOLGA_VIRADA_MS = 1000;

function msAteProximaMeiaNoite(agora: Date): number {
  const amanha = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1);
  return amanha.getTime() - agora.getTime() + FOLGA_VIRADA_MS;
}

/**
 * "Hoje" que acompanha o relógio: o app fica aberto por dias, e um
 * `useMemo(() => new Date(), [])` congelaria "Vence em 2 dias" até recarregar.
 * Re-renderiza uma vez por dia, na meia-noite local.
 */
export function useHoje(): Date {
  const [hoje, setHoje] = useState(() => new Date());

  useEffect(() => {
    const timer = setTimeout(() => setHoje(new Date()), msAteProximaMeiaNoite(hoje));
    return () => clearTimeout(timer);
  }, [hoje]);

  return hoje;
}
