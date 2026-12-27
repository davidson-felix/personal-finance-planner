import { useEffect, useState } from "react";

/**
 * "Agora" que avança a cada `intervaloMs` enquanto o componente está montado.
 * Para textos relativos ("há 5 min") que congelariam num `useMemo` do ISO.
 * Para virada de dia use `useHoje`, que acorda só na meia-noite.
 */
export function useAgora(intervaloMs: number, ativo = true): Date {
  const [agora, setAgora] = useState(() => new Date());

  useEffect(() => {
    if (!ativo) return;
    const timer = setInterval(() => setAgora(new Date()), intervaloMs);
    return () => clearInterval(timer);
  }, [intervaloMs, ativo]);

  return agora;
}

/**
 * "Agora" que só avança no `instanteMs` (ex.: quando uma cotação passa de 24 h), sem tick periódico:
 * re-renderiza uma vez, no momento em que a regra muda, em vez de a cada minuto.
 */
export function useAgoraNoInstante(instanteMs: number | null): Date {
  const [agora, setAgora] = useState(() => new Date());

  useEffect(() => {
    if (instanteMs === null) return;
    const faltaMs = instanteMs - Date.now();
    if (faltaMs <= 0) {
      // O instante já passou (dado novo mais antigo): atualiza já, se o "agora" guardado ficou para trás.
      setAgora((anterior) => (anterior.getTime() < instanteMs ? new Date() : anterior));
      return;
    }
    const timer = setTimeout(() => setAgora(new Date()), faltaMs);
    return () => clearTimeout(timer);
  }, [instanteMs]);

  return agora;
}
