import { useCallback, useEffect, useRef } from "react";
import { avisarErro } from "@/lib/feedback";
import { useImportarB3 } from "@/hooks/usePortfolioB3";

export function useImportarB3ComAtalho() {
  const importar = useImportarB3();
  const ocupado = importar.isPending;
  // Guarda síncrona contra clique/Ctrl+I duplo: `isPending` só muda no render seguinte (evita reenvio duplo).
  const emVoo = useRef(false);

  const disparar = useCallback(() => {
    if (emVoo.current || ocupado) return;
    emVoo.current = true;
    importar.mutate(undefined, {
      onError: () => {
        avisarErro("Não foi possível importar o arquivo. Confira se é a Movimentação da B3 e tente de novo.");
      },
      onSettled: () => {
        emVoo.current = false;
      },
    });
  }, [importar, ocupado]);

  useEffect(() => {
    function aoTeclar(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !e.repeat &&
        !e.defaultPrevented &&
        e.key.toLowerCase() === "i"
      ) {
        if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
        e.preventDefault();
        disparar();
      }
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [disparar]);

  return { disparar, ocupado };
}
