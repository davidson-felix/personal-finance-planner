import { useQuery } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";

/** Médias dos últimos 3 meses por categoria (`orcamento_medias_3m`); só consulta quando habilitado com ano e mês. */
export function useOrcamentoMedias3m(ano?: string, mes?: string, enabled = true) {
  return useQuery({
    queryKey: ["orcamento", "medias3m", ano, mes],
    queryFn: async () => (await invokeCommand<Record<string, number> | null>("orcamento_medias_3m", { ano, mes })) ?? {},
    enabled: Boolean(enabled && ano && mes),
    staleTime: 60_000,
  });
}
