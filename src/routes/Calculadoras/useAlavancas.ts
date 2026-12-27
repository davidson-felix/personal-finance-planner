import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useChaveAtrasada } from "@/hooks/useChaveAtrasada";
import { invokeCommand } from "@/lib/tauri";
import type { CalculadoraResposta, Resposta } from "@/types/calculadoras";

/** As respostas do lote e a entrada que o gerou (com `keepPreviousData`, pode não ser a da tela). */
interface LoteRespondido<E> {
  entrada: E;
  respostas: Resposta[];
}

/**
 * Lote de cenários de `entrada` num `calculadora_respostas`, uma ida ao Rust
 * por pausa na digitação (o mesmo atraso do `useCalculadora`). A chave é o JSON
 * da entrada, que define o lote; voltar a uma entrada já vista não chama o
 * Rust de novo. `ativo: false` não pede nada (popover fechado).
 */
export function useRespostasCenarios<E extends object>(
  comando: CalculadoraResposta,
  entrada: E | null,
  montarLote: (entrada: E) => object[],
  ativo = true,
) {
  const [chave, atrasada] = useChaveAtrasada(entrada);

  const consulta = useQuery({
    queryKey: ["calculadora", "respostas", comando, "cenarios", atrasada],
    queryFn: async (): Promise<LoteRespondido<E>> => {
      const doLote = JSON.parse(atrasada as string) as E;
      const respostas = await invokeCommand<Resposta[]>("calculadora_respostas", {
        calculadora: comando,
        entradas: montarLote(doLote),
      });
      return { entrada: doLote, respostas };
    },
    enabled: ativo && atrasada !== null,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const emDia = chave !== null && chave === atrasada && consulta.isSuccess && !consulta.isPlaceholderData;
  return { lote: consulta.data, emDia, isError: consulta.isError };
}
