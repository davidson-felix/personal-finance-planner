import { useCallback, useEffect, useRef } from "react";

/**
 * Trava síncrona contra clique ou Enter duplo numa gravação: o `isPending` da
 * mutation só chega no render seguinte, tarde para o 2º evento do mesmo tick.
 * `enviar` recebe `liberar`, para chamar quando a gravação terminar (`finally`).
 */
export function useTravaDeEnvio() {
  const emVoo = useRef(false);
  return useCallback((enviar: (liberar: () => void) => void) => {
    if (emVoo.current) return;
    emVoo.current = true;
    enviar(() => {
      emVoo.current = false;
    });
  }, []);
}

/** Devolve o foco ao botão que abriu o campo/confirmação quando ele fecha. */
export function useVoltarFoco(aberto: boolean) {
  const botao = useRef<HTMLButtonElement>(null);
  const abriu = useRef(false);
  useEffect(() => {
    if (aberto) {
      abriu.current = true;
      return;
    }
    if (!abriu.current) return;
    abriu.current = false;
    botao.current?.focus();
  }, [aberto]);
  return botao;
}
