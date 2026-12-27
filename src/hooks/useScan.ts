import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "@/lib/tauri";
import type { ContaSaida, TotalMes } from "@/types/domain";
import { useHoje } from "./useHoje";
import { escolherAnoInicial, escolherMesInicial } from "@/lib/periodoAtual";

export type { TotalMes };

/**
 * Assina `dados:atualizados`, emitido por `vigia_documentos`, `senhas` e
 * mutações da Caixa que alteram contas/renda (Rust). Ações exclusivas da Caixa
 * emitem `caixa:atualizada`, evitando recarregar `scan`/`renda` sem motivo.
 */
export function useVigiaDocumentos() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const unlisten = listen("dados:atualizados", () => {
      queryClient.invalidateQueries({ queryKey: ["scan"] });
      // Arquivo novo na pasta pode ser comprovante: a linha da caixa de entrada recarrega junto.
      queryClient.invalidateQueries({ queryKey: ["caixa"] });
      // Pode ser um contracheque de pagamento: a receita do mês recarrega em todas as abas.
      queryClient.invalidateQueries({ queryKey: ["renda"] });
    }).catch(() => null);
    return () => {
      void unlisten.then((parar) => parar?.()).catch(() => {});
    };
  }, [queryClient]);
}

export function useScanListYears() {
  return useQuery({
    queryKey: ["scan", "years"],
    queryFn: () => invokeCommand<string[]>("scan_list_years"),
  });
}

export function useScanListMonths(ano: string | undefined) {
  return useQuery({
    queryKey: ["scan", "months", ano],
    queryFn: () => invokeCommand<string[]>("scan_list_months", { ano }),
    enabled: ano !== undefined,
  });
}

export function opcoesScanMonth(ano: string | undefined, mes: string | undefined) {
  return {
    queryKey: ["scan", "month", ano, mes] as const,
    queryFn: () => invokeCommand<ContaSaida[]>("scan_month", { ano, mes }),
  };
}

export function useScanMonth(
  ano: string | undefined,
  mes: string | undefined,
  extra?: { enabled?: boolean },
) {
  return useQuery({
    ...opcoesScanMonth(ano, mes),
    enabled: ano !== undefined && mes !== undefined && (extra?.enabled ?? true),
  });
}

export function opcoesScanYearTotal(ano: string | undefined) {
  return {
    queryKey: ["scan", "year-total", ano] as const,
    queryFn: () => invokeCommand<Record<string, TotalMes>>("scan_year_total", { ano }),
  };
}

/** Totais dos 12 meses do ano — mesma varredura de `scan_month`, agregada
 * mês a mês num laço só do lado Rust (`contas::totais_do_ano`), pra "Visão
 * do Ano" nunca divergir do Extrato sobre o que existe em cada mês. */
export function useScanYearTotal(ano: string | undefined) {
  return useQuery({
    ...opcoesScanYearTotal(ano),
    enabled: ano !== undefined,
  });
}

export interface VisaoGeralScan {
  totais: Record<string, TotalMes>;
  contasDoMes: ContaSaida[];
}

/**
 * Varredura combinada para a Visão Geral: tabela do mês corrente E totais do
 * ano numa chamada IPC só, evitando a varredura dupla do mês corrente e
 * garantindo consistência sob o mesmo snapshot.
 */
export function useVisaoGeralScan(ano: string | undefined, mes: string | undefined) {
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: ["scan", "visao-geral", ano, mes],
    queryFn: async ({ signal }) => {
      const res = await invokeCommand<VisaoGeralScan>("scan_visao_geral", { ano, mes });
      // cancelQueries não interrompe o IPC: uma resposta anterior ao status otimista
      // não pode semear o cache por cima dele.
      if (ano && mes && !signal.aborted) {
        queryClient.setQueryData(["scan", "month", ano, mes], res.contasDoMes);
        queryClient.setQueryData(["scan", "year-total", ano], res.totais);
      }
      return res;
    },
    enabled: ano !== undefined && mes !== undefined,
  });
}

/**
 * Ano/mês presente: o do calendário se existir na lista; senão o último não futuro; senão o último
 * da lista (mesma regra do Extrato, em `@/lib/periodoAtual`). Antes pegava sempre o último da lista:
 * com meses à frente (a pasta do ano inteira) ou sem planilha nova, a «Sobra do mês» ficava presa
 * num mês errado. Exposto como hook pra uso em lugares (como o Central de Comandos) que não têm
 * um seletor de período próprio.
 */
export function useScanPeriodoAtual() {
  return useScanPeriodoAtualEm(useHoje());
}

/**
 * Mesma escolha de `useScanPeriodoAtual`, com o «hoje» dado pelo chamador: quem já tem um relógio
 * montado (o Extrato, em `useNavegacaoMes`) passa o seu e não abre um segundo timer de meia-noite.
 */
export function useScanPeriodoAtualEm(hoje: Date) {
  const anosQuery = useScanListYears();
  const anos = anosQuery.data ?? [];
  const ano = escolherAnoInicial(anos, String(hoje.getFullYear()), undefined);

  const mesesQuery = useScanListMonths(ano);
  const meses = mesesQuery.data ?? [];
  const mes = escolherMesInicial(meses, ano, hoje);

  return {
    ano,
    mes,
    anos,
    isLoading: anosQuery.isLoading || mesesQuery.isLoading,
    erro: anosQuery.error ?? mesesQuery.error,
    refazer: () => Promise.all([anosQuery.refetch(), mesesQuery.refetch()]),
  };
}
