import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Função de identidade fixa que sempre chama a versão do último render — para handler passado a
 * filho `memo` (ex.: `aoRestaurar` do `Recentes`) que precisa ler estado atual sem virar uma
 * função nova a cada tecla. Não chame durante o render: só em eventos.
 */
export function useEstavel<A extends unknown[], R>(funcao: (...args: A) => R): (...args: A) => R {
  const atual = useRef(funcao);
  useLayoutEffect(() => {
    atual.current = funcao;
  });
  return useCallback((...args: A) => atual.current(...args), []);
}
