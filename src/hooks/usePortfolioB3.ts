import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { invokeCommand } from "@/lib/tauri";
import { CHAVE_STATUS_B3, FILA_CARTEIRA } from "@/hooks/usePortfolio";
import { textoResumoImportacao } from "@/lib/b3";
import type { ResumoImportacao, StatusB3 } from "@/types/domain";

export { CHAVE_STATUS_B3 };
const CHAVE_CARTEIRA = ["portfolio"] as const;

function recarregarCarteira(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: CHAVE_CARTEIRA });
}

function recarregarPosicoesSemStatusB3(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    queryKey: CHAVE_CARTEIRA,
    predicate: (q) => q.queryKey[1] !== "status-b3",
  });
}

export function usePortfolioStatusB3() {
  return useQuery({
    queryKey: CHAVE_STATUS_B3,
    queryFn: () => invokeCommand<StatusB3>("portfolio_status_b3"),
    staleTime: Infinity,
  });
}

export function avisarResumo(r: ResumoImportacao) {
  const texto = textoResumoImportacao(r);
  if (r.aviso) toast.warning(`${texto}. ${r.aviso}.`, { duration: Infinity });
  else toast.success(texto, { duration: 2000 });
}

export function useImportarB3() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => invokeCommand<ResumoImportacao | null>("portfolio_importar_b3_escolher"),
    scope: FILA_CARTEIRA,
    onSuccess: (r) => {
      if (!r) return; // cancelou o diálogo
      avisarResumo(r);
      void recarregarCarteira(queryClient);
    },
  });
}

function useGravarB3<V>(comando: string, argumentos: (v: V) => Record<string, unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => invokeCommand<StatusB3>(comando, argumentos(v)),
    scope: FILA_CARTEIRA,
    onSuccess: (status) => {
      queryClient.setQueryData(CHAVE_STATUS_B3, status);
      void recarregarPosicoesSemStatusB3(queryClient);
    },
  });
}

export const useVincularB3 = () =>
  useGravarB3<{ ativoChave: string; ativoId: string | null }>("portfolio_vincular_b3", (v) => ({ ...v }));
export const useDesvincularB3 = () => useGravarB3<string>("portfolio_desvincular_b3", (ativoChave) => ({ ativoChave }));
export const useAberturaB3 = () =>
  useGravarB3<{ ativoChave: string; data: string; quantidadeMicros: number; valorCentavos: number }>(
    "portfolio_abertura_b3",
    (v) => ({ ...v }),
  );

export function useMostrarArquivoB3() {
  return useMutation({ mutationFn: () => invokeCommand<void>("portfolio_b3_mostrar_arquivo") });
}

/** Montado uma vez no AppShell: preço novo e planilha que entrou sozinha atualizam a Carteira em qualquer tela. */
export function useEventosCarteira() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const cotacoes = listen("cotacoes-atualizadas", () => void recarregarPosicoesSemStatusB3(queryClient)).catch(
      () => null,
    );
    const importado = listen<ResumoImportacao[]>("b3:importado", ({ payload }) => {
      payload.forEach(avisarResumo);
      void recarregarCarteira(queryClient);
    }).catch(() => null);
    return () => {
      void cotacoes.then((parar) => parar?.()).catch(() => {});
      void importado.then((parar) => parar?.()).catch(() => {});
    };
  }, [queryClient]);
}
