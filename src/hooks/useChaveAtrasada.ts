import { useEffect, useState } from "react";

/** Espera depois da última tecla antes de recalcular no Rust. Curta de propósito (L9, «sem delay»):
 * ainda junta rajadas de digitação numa chamada só, mas a resposta acompanha a mão. */
export const ATRASO_CALCULO_MS = 40;

/**
 * Serializa `entrada` e devolve `[chaveAtual, chaveAtrasada]`, segurando atualizações
 * durante rajadas de digitação (`ATRASO_CALCULO_MS`). Compartilhado por `useCalculadora` e `useRespostasCenarios`.
 */
export function useChaveAtrasada<E extends object>(entrada: E | null): [string | null, string | null] {
  const chave = entrada === null ? null : JSON.stringify(entrada);
  const [atrasada, setAtrasada] = useState(chave);
  useEffect(() => {
    const espera = setTimeout(() => setAtrasada(chave), ATRASO_CALCULO_MS);
    return () => clearTimeout(espera);
  }, [chave]);
  return [chave, atrasada];
}
