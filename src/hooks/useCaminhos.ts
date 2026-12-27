import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { AppRoot, EscolherRaizResultado } from "@/types/configuracoes";

const QUERY_KEY = ["app-root"] as const;

export function useAppRoot() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => invokeCommand<AppRoot>("app_get_root"),
  });
}

/**
 * Abre o diálogo nativo de escolher pasta. `ok:false` é recusa de negócio
 * (pasta sem estrutura AAAA/Contas, ou diálogo cancelado) — nunca lança,
 * mesmo contrato do resto do app (`caminhos::definir_raiz`).
 */
export function useEscolherRaiz() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => invokeCommand<EscolherRaizResultado>("caminhos_escolher_raiz"),
    onSuccess: (resultado) => {
      queryClient.setQueryData(QUERY_KEY, resultado.root);
      if (resultado.ok && resultado.root.discovered) {
        queryClient.invalidateQueries({ queryKey: ["scan"] });
        queryClient.invalidateQueries({ queryKey: ["anotacoes"] });
      }
    },
  });
}
