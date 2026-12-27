import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { invokeCommand } from "@/lib/tauri";
import { useChaveAtrasada } from "./useChaveAtrasada";

/**
 * Resultado de uma calculadora (`calculadora_*` no Rust) para `entrada`.
 * `null` = algum campo inválido: nada é pedido e o último resultado fica
 * na tela (`keepPreviousData`, sem piscar).
 *
 * Uma chamada por pausa na digitação, não por tecla. A chave é o JSON da
 * entrada: simulação é função pura, então a mesma entrada nunca recalcula
 * (`staleTime` infinito) — voltar a um valor já visto é instantâneo.
 *
 * `emDia`: o resultado na tela é o da entrada digitada AGORA (não o
 * anterior esperando a pausa, nem o esmaecido de uma entrada inválida) —
 * é o que o histórico de simulações exige para gravar.
 */
export function useCalculadora<E extends object, R>(comando: string, entrada: E | null) {
  const [chave, atrasada] = useChaveAtrasada(entrada);

  const consulta = useQuery({
    queryKey: ["calculadora", comando, atrasada],
    queryFn: () => invokeCommand<R>(comando, { entrada: JSON.parse(atrasada as string) as E }),
    enabled: atrasada !== null,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const emDia = chave !== null && chave === atrasada && consulta.isSuccess && !consulta.isPlaceholderData;
  // Com `keepPreviousData` o dado na tela pode ser de uma entrada anterior: guarda a chave de quem o gerou.
  const chaveDoDado = useRef<string | null>(null);
  if (consulta.isSuccess && !consulta.isPlaceholderData) chaveDoDado.current = atrasada;
  const chaveDoResultado = consulta.data === undefined ? null : chaveDoDado.current;
  const entradaDoResultado = useMemo(
    () => (chaveDoResultado === null ? null : (JSON.parse(chaveDoResultado) as E)),
    [chaveDoResultado],
  );
  return { ...consulta, emDia, entradaDoResultado };
}
