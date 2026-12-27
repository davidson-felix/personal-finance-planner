import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type {
  CandidatoRendaExtra,
  DecidirCandidatoPayload,
  LinhaRendaExtraDto,
  ListaRendaExtra,
  NovaRendaExtra,
  ResumoLeituraRendaExtra,
} from "@/types/rendaExtra";

const CHAVE = ["renda-extra"] as const;

const selectLinhas = (data: ListaRendaExtra): LinhaRendaExtraDto[] => {
  return data?.linhas ?? [];
};
const selectCandidatos = (data: ListaRendaExtra): CandidatoRendaExtra[] => {
  return data?.aConfirmar ?? [];
};

export function opcoesRendaExtra(ano: string | undefined, mes: string | undefined) {
  return {
    queryKey: [...CHAVE, ano, mes],
    queryFn: () => invokeCommand<ListaRendaExtra>("renda_extra_listar", { ano, mes }),
    enabled: !!ano && !!mes,
  };
}

/** Rendas extras ativas de um mês (`mes` de 01 a 12). */
export function useRendaExtraDoMes(ano: string | undefined, mes: string | undefined) {
  return useQuery({
    ...opcoesRendaExtra(ano, mes),
    select: selectLinhas,
  });
}

/** Candidatos a renda extra pendentes de confirmação. */
export function useCandidatosRendaExtra(ano: string | undefined, mes: string | undefined) {
  return useQuery({
    ...opcoesRendaExtra(ano, mes),
    select: selectCandidatos,
  });
}

/** Mexer em renda extra muda a receita do mês: renda anual e a própria lista recarregam; caixa só ao ler pastas ou decidir candidato. */
function useMutacaoRendaExtra<A, R>(fn: (a: A) => Promise<R>, invalidarCaixa = false) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: CHAVE });
      queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
      if (invalidarCaixa) {
        queryClient.invalidateQueries({ queryKey: ["caixa"] });
      }
    },
  });
}

export function useAdicionarRendaExtra() {
  return useMutacaoRendaExtra((nova: NovaRendaExtra) =>
    invokeCommand<LinhaRendaExtraDto>("renda_extra_adicionar_manual", { ...nova }),
  );
}

export function useDesfazerRendaExtra() {
  return useMutacaoRendaExtra((id: number) => invokeCommand<null>("renda_extra_desfazer", { id }));
}

export function useLerRendaExtra() {
  return useMutacaoRendaExtra(() => invokeCommand<ResumoLeituraRendaExtra>("renda_extra_ler_pastas"), true);
}

export function useDecidirCandidato() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dados: DecidirCandidatoPayload) =>
      invokeCommand<null>("renda_extra_candidato_decidir", {
        id: dados.id,
        decisao: dados.decisao,
        valorCentavos: dados.valorCentavos,
      }),
    onSuccess: (_data, variables) => {
      if (variables.decisao === "reabrir") return;
      queryClient.setQueriesData<ListaRendaExtra>({ queryKey: CHAVE }, (antigo) => {
        if (!antigo || !antigo.aConfirmar) return antigo;
        return {
          ...antigo,
          aConfirmar: antigo.aConfirmar.filter((c) => c.id !== variables.id),
        };
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: CHAVE });
      queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
      queryClient.invalidateQueries({ queryKey: ["caixa"] });
    },
  });
}

/** Receita do mês com as rendas extras somadas; sem renda extra devolve a receita como veio (inclusive `null`). */
export function somarRendaExtra(receitaCentavos: number | null, rendas: Pick<LinhaRendaExtraDto, "valorLiquidoCentavos">[]): number | null {
  // sem salário conhecido não há saldo; a renda extra fica no bloco dela
  if (receitaCentavos == null) return null;
  if (rendas.length === 0) return receitaCentavos;
  return receitaCentavos + rendas.reduce((soma, r) => soma + r.valorLiquidoCentavos, 0);
}
