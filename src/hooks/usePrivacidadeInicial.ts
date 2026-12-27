import { useEffect, useRef } from "react";
import { useProtecaoStatus } from "@/hooks/useProtecao";
import { definirOculto } from "@/lib/privacidade";

/** Montado uma vez no AppShell: se a opção «abrir sempre escondido» está ligada, a sessão já nasce oculta. */
export function useAplicarPrivacidadeInicial(): void {
  const { data, isPending, isError } = useProtecaoStatus();
  const jaDecidiu = useRef(false);

  useEffect(() => {
    if (jaDecidiu.current || isPending) return;
    jaDecidiu.current = true;

    if (isError) {
      definirOculto(true);
      return;
    }

    if (data?.modoPrivacidade.ativo && data.modoPrivacidade.sempreAbrirOculto) {
      definirOculto(true);
    } else {
      definirOculto(false);
    }
  }, [data, isPending, isError]);
}
