import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invokeCommand } from "@/lib/tauri";

interface MiniaturaResultado {
  ok: boolean;
  caminho: string | null;
}

/**
 * Busca (ou gera, no backend) a miniatura `.webp` de um arquivo — só quando
 * `habilitada` (hover), nunca eager: gerar miniatura de toda linha do
 * Extrato de uma vez seria custo desnecessário. `staleTime: Infinity`
 * porque o cache real já é por hash de conteúdo no backend — o mesmo
 * arquivo nunca produz uma miniatura diferente.
 */
export function useMiniatura(caminho: string, habilitada: boolean) {
  return useQuery({
    queryKey: ["miniatura", caminho],
    queryFn: async () => {
      const resultado = await invokeCommand<MiniaturaResultado>("miniatura_obter", { caminho });
      return resultado.ok && resultado.caminho ? convertFileSrc(resultado.caminho) : null;
    },
    enabled: habilitada,
    staleTime: Infinity,
  });
}
