import { useEffect, useRef, type RefObject } from "react";

/**
 * Para diálogos que o pai monta só enquanto abertos (`{aberto && <Dialogo open />}`):
 * o base-ui não consegue devolver o foco quando o pai os desmonta, e ele cairia
 * no `body`. Guarda quem tinha o foco ao abrir e o devolve ao fechar, só se o
 * foco ainda estiver órfão (nunca rouba de quem já foi para outro lugar).
 * `alternativa` serve quando a origem sumiu (ex.: item de menu que fechou).
 */
export function useDevolverFoco(alternativa?: RefObject<HTMLElement | null>) {
  const origem = useRef<Element | null>(document.activeElement);

  useEffect(
    () => () => {
      const alvo = origem.current;
      setTimeout(() => {
        const ativo = document.activeElement;
        if (ativo && ativo !== document.body) return;
        const destino = alvo instanceof HTMLElement && alvo.isConnected ? alvo : alternativa?.current;
        destino?.focus();
      }, 0);
    },
    // A origem é fixada na abertura; `alternativa` é um ref estável.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
}
