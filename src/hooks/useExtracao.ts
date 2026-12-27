import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";

export interface StatusExtracao {
  ok: boolean;
  exe: string | null;
  versao: string | null;
  senhaPdfFalta?: boolean;
}

export function useExtracaoStatus() {
  return useQuery({
    queryKey: ["extracao", "status"],
    queryFn: () => invokeCommand<StatusExtracao>("extracao_status"),
  });
}

interface ExtracaoResultado {
  ok: boolean;
  erro: string | null;
  total: number;
  novos: number;
}

export function usePdfExtractValues() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ano, mes }: { ano?: string; mes?: string }) =>
      invokeCommand<ExtracaoResultado>("pdf_extract_values", { ano, mes }),
    onSuccess: (resultado) => {
      if (resultado.ok) {
        queryClient.invalidateQueries({ queryKey: ["scan"] });
        // O contracheque de pagamento lê a decomposição que esta extração grava, e a receita do mês sai dele.
        queryClient.invalidateQueries({ queryKey: ["renda"] });
      }
    },
  });
}
