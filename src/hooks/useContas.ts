import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { ContaSaida, FaixaPagamento } from "@/types/domain";
import type { VisaoGeralScan } from "@/hooks/useScan";

const CHAVE_DATA_SAVE = ["data_save"] as const;

function comStatus(contas: ContaSaida[], id: string, statusManual: string | null): ContaSaida[] {
  return contas.map((c) => (c.id === id ? { ...c, statusManual } : c));
}

/**
 * Espelha `OverridePatch` (`contas/mod.rs`) — cada campo é "defina para
 * este valor"; campo ausente (`undefined`) preserva o que já está salvo
 * (`COALESCE` no backend), nunca apaga.
 */
export interface OverridePatch {
  valorCentavos?: number;
  previstoCentavos?: number;
  status?: string;
  observacao?: string;
  vencimento?: string;
  faixas?: FaixaPagamento[];
}

export function useDataSave() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: CHAVE_DATA_SAVE,
    mutationFn: ({ id, patch }: { id: string; patch: OverridePatch }) =>
      invokeCommand<void>("data_save", { id, patch }),
    onMutate: async ({ id, patch }) => {
      const chaves = Object.keys(patch);
      const apenasStatus = chaves.length === 1 && chaves[0] === "status";
      if (!apenasStatus) return undefined;

      await Promise.all([
        queryClient.cancelQueries({ queryKey: ["scan", "month"] }),
        queryClient.cancelQueries({ queryKey: ["scan", "visao-geral"] }),
      ]);

      const queries = queryClient.getQueriesData<ContaSaida[]>({ queryKey: ["scan", "month"] });
      const anterior: { queryKey: readonly unknown[]; id: string; statusAnterior: string | null }[] = [];

      for (const [queryKey, dados] of queries) {
        if (!dados) continue;
        const conta = dados.find((c) => c.id === id);
        if (!conta) continue;
        anterior.push({ queryKey, id, statusAnterior: conta.statusManual ?? null });
        queryClient.setQueryData<ContaSaida[]>(queryKey, (atual) =>
          atual?.map((c) => (c.id === id ? { ...c, statusManual: patch.status || null } : c)),
        );
      }

      // A Visão Geral lê a varredura combinada; sem isto o card da Próxima
      // Ação só trocava depois do refetch, bem acima dos 100 ms de resposta.
      const anteriorVisaoGeral: { queryKey: readonly unknown[]; statusAnterior: string | null }[] = [];
      for (const [queryKey, dados] of queryClient.getQueriesData<VisaoGeralScan>({
        queryKey: ["scan", "visao-geral"],
      })) {
        const conta = dados?.contasDoMes.find((c) => c.id === id);
        if (!conta) continue;
        anteriorVisaoGeral.push({ queryKey, statusAnterior: conta.statusManual ?? null });
        queryClient.setQueryData<VisaoGeralScan>(queryKey, (atual) =>
          atual && { ...atual, contasDoMes: comStatus(atual.contasDoMes, id, patch.status || null) },
        );
      }

      return { anterior, anteriorVisaoGeral, id };
    },
    onError: (_erro, _vars, contexto) => {
      if (contexto?.anterior) {
        for (const { queryKey, id, statusAnterior } of contexto.anterior) {
          queryClient.setQueryData<ContaSaida[]>(queryKey, (atual) =>
            atual?.map((c) => (c.id === id ? { ...c, statusManual: statusAnterior } : c)),
          );
        }
      }
      if (contexto?.anteriorVisaoGeral) {
        for (const { queryKey, statusAnterior } of contexto.anteriorVisaoGeral) {
          queryClient.setQueryData<VisaoGeralScan>(queryKey, (atual) =>
            atual && { ...atual, contasDoMes: comStatus(atual.contasDoMes, contexto.id, statusAnterior) },
          );
        }
      }
    },
    onSettled: () => {
      // Só a última gravação de conta em voo invalida (evita refetch por clique);
      // outras mutations (cotações, histórico) não podem adiar o refetch do scan.
      if (queryClient.isMutating({ mutationKey: CHAVE_DATA_SAVE }) <= 1) {
        queryClient.invalidateQueries({
          predicate: (q) =>
            q.queryKey[0] === "scan" && q.queryKey[1] !== "years" && q.queryKey[1] !== "months",
        });
      }
    },
  });
}

const CHAVE_CONTA_OVERRIDE_LIMPAR = ["conta_override_limpar"] as const;

export function useContaOverrideLimpar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: CHAVE_CONTA_OVERRIDE_LIMPAR,
    mutationFn: ({ id, campos }: { id: string; campos: string[] }) =>
      invokeCommand<void>("conta_override_limpar", { id, campos }),
    onSettled: () => {
      queryClient.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === "scan" && q.queryKey[1] !== "years" && q.queryKey[1] !== "months",
      });
    },
  });
}
