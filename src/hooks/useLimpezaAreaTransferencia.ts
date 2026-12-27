import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";

export const CHAVE_LIMPEZA_AREA_TRANSFERENCIA = ["area-transferencia", "limpeza"] as const;

export function useLimpezaAreaTransferencia() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: CHAVE_LIMPEZA_AREA_TRANSFERENCIA,
    queryFn: () => invokeCommand<boolean>("area_transferencia_config_ler"),
  });

  const mutacao = useMutation({
    mutationFn: (ativo: boolean) =>
      invokeCommand<void>("area_transferencia_config_definir", { ativo }),
    onSuccess: (_data, novoAtivo) => {
      queryClient.setQueryData(CHAVE_LIMPEZA_AREA_TRANSFERENCIA, novoAtivo);
    },
  });

  // Enquanto a leitura não voltou ou falhou, `ativo` vale `true` (lado seguro).
  const ativo = query.data ?? true;

  return {
    ativo,
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
    definir: mutacao.mutateAsync,
    mutacao,
  };
}
