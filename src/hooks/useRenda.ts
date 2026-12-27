import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ORDEM_MESES } from "@/lib/format";
import { invokeCommand } from "@/lib/tauri";
import type {
  BaseRenda,
  ContrachequeDoAnoDto,
  RendaDoMesDto,
} from "@/types/renda";

const MENSAGEM_GENERICA = "Não foi possível salvar. Tente de novo.";

/** O Rust devolve `{ codigo, mensagem }` já em português; qualquer outra coisa vira o texto genérico. */
export function mensagemDoErroRenda(erro: unknown): string {
  if (typeof erro === "object" && erro !== null) {
    const { mensagem } = erro as { mensagem?: unknown };
    if (typeof mensagem === "string" && mensagem !== "") return mensagem;
  }
  return MENSAGEM_GENERICA;
}

export function useRendaDoAno(ano: string | undefined) {
  return useQuery({
    queryKey: ["renda", "ano", ano],
    queryFn: () => invokeCommand<RendaDoMesDto[]>("renda_do_ano", { ano }),
    enabled: !!ano,
  });
}

/** Soma do contracheque de pagamento por mês do ano; a tela filtra os meses escolhidos sem nova ida ao banco. */
export function useContrachequeDoAno(ano: string | undefined) {
  return useQuery({
    queryKey: ["renda", "contracheque", ano],
    queryFn: () => invokeCommand<ContrachequeDoAnoDto>("contracheque_do_ano", { ano }),
    enabled: !!ano,
  });
}

export interface ReceitaDoMes {
  /** Contracheque (ou prevista) mais extras; `null` quando o mês não tem receita conhecida. */
  receitaCentavos: number | null;
  /** `receitaCentavos` mais a renda extra do mês: é a que as contas de saldo usam. `null` sem receita-base. */
  receitaComRendaExtraCentavos: number | null;
  /** Receita mensal prevista pura (sem extras somados), para edição sem duplicar extras. */
  previstaCentavos: number | null;
  /** De onde veio o valor; `null` quando a renda não pôde ser lida e valeu a prevista do Orçamento. */
  base: BaseRenda | null;
  carregando: boolean;
}

/** Soma base + renda extra apenas quando já há receita-base conhecida (sem salário, extra não vira receita). */
export function receitaComRendaExtra(
  linha: Pick<RendaDoMesDto, "totalCentavos" | "rendaExtraCentavos">,
): number | null {
  return linha.totalCentavos == null ? null : linha.totalCentavos + (linha.rendaExtraCentavos ?? 0);
}

/**
 * Normaliza mês em sigla ("JAN"–"DEZ", qualquer caixa) ou número ("1"–"12", "01"–"12")
 * para a sigla canônica de 3 letras ("JAN"–"DEZ"). Devolve `null` para vazio ou inválido.
 */
export function normalizarSiglaMes(mes: string | undefined | null): (typeof ORDEM_MESES)[number] | null {
  if (!mes) return null;
  const limpo = mes.trim();
  if (!limpo) return null;
  const maiusculo = limpo.toUpperCase();
  const idxSigla = ORDEM_MESES.indexOf(maiusculo as (typeof ORDEM_MESES)[number]);
  if (idxSigla >= 0) return ORDEM_MESES[idxSigla];
  if (/^(0?[1-9]|1[0-2])$/.test(limpo)) {
    return ORDEM_MESES[Number(limpo) - 1] ?? null;
  }
  return null;
}

/**
 * Receita do mês exibido (`mes` no formato do scan «SET» ou numérico «09»). A conta é do Rust (`renda_do_ano`);
 * se ela não puder ser lida, vale a receita prevista do Orçamento, como antes de existir o contracheque.
 */
export function useReceitaDoMes(
  ano: string | undefined,
  mes: string | undefined,
  previstaCentavos: number | null,
): ReceitaDoMes {
  const renda = useRendaDoAno(ano);
  const sigla = normalizarSiglaMes(mes);
  const indice = sigla ? ORDEM_MESES.indexOf(sigla) : -1;
  const numero = indice >= 0 ? String(indice + 1).padStart(2, "0") : undefined;
  const linha = numero && Array.isArray(renda.data) ? renda.data.find((m) => m.mes === numero) : undefined;
  if (linha) {
    // sem salário conhecido não há saldo: a renda extra sozinha não vira receita
    const comExtra = receitaComRendaExtra(linha);
    return {
      receitaCentavos: linha.totalCentavos,
      receitaComRendaExtraCentavos: comExtra,
      previstaCentavos: linha.previstaCentavos !== undefined ? linha.previstaCentavos : previstaCentavos,
      base: linha.base,
      carregando: false,
    };
  }
  return {
    receitaCentavos: previstaCentavos,
    receitaComRendaExtraCentavos: previstaCentavos,
    previstaCentavos,
    base: null,
    carregando: !!ano && renda.isLoading,
  };
}

/** Texto curto de onde a receita veio, para ler depois de «receita»; `null` quando não há o que dizer. */
export function rotuloDaBase(base: BaseRenda | null): string | null {
  if (base === "contracheque") return "do contracheque de pagamento";
  if (base === "ultimo_contracheque") return "estimada pelo último contracheque de pagamento";
  if (base === "prevista") return "prevista";
  return null;
}

export function useDesfazerReceitaExtra() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => invokeCommand<void>("receitas_extras_desfazer", { id }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["renda"] });
    },
  });
}
