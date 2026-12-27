import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { ItemLoteHolerite, ResultadoLoteHolerite } from "@/types/proventos";

export function useGuardarHoleritesEmLote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itens: ItemLoteHolerite[]) =>
      invokeCommand<ResultadoLoteHolerite>("proventos_historico_confirmar_lote", { itens }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["caixa"] });
      queryClient.invalidateQueries({ queryKey: ["proventos"] });
      queryClient.invalidateQueries({ queryKey: ["renda"] });
    },
  });
}

export function useDesfazerProventosEmLote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: number[]) =>
      invokeCommand<void>("proventos_historico_desfazer_lote", { ids }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["caixa"] });
      queryClient.invalidateQueries({ queryKey: ["proventos"] });
      queryClient.invalidateQueries({ queryKey: ["renda"] });
    },
  });
}
