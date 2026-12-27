import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { NotificacoesStatus } from "@/types/configuracoes";

const QUERY_KEY = ["notificacoes"] as const;

export function useNotificacoesRead() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => invokeCommand<NotificacoesStatus>("notificacoes_read"),
  });
}

export function useNotificacoesDefinir() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ligadas: boolean) => invokeCommand<void>("notificacoes_definir", { ligadas }),
    onSuccess: (_, ligadas) => {
      queryClient.setQueryData<NotificacoesStatus>(QUERY_KEY, { ligadas });
    },
  });
}
