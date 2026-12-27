import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavos } from "@/lib/format";
import { mensagemErroOrcamento } from "@/lib/mensagemErroOrcamento";
import { invokeCommand } from "@/lib/tauri";
import type { OrcamentoLeitura, OrcamentoSalvarResultado } from "@/types/domain";

const CHAVE_ORCAMENTO = ["orcamento"] as const;

export function useOrcamentoRead() {
  return useQuery({
    queryKey: CHAVE_ORCAMENTO,
    queryFn: () => invokeCommand<OrcamentoLeitura>("orcamento_read"),
  });
}

type MetaVariaveis = { categoria: string; valorCentavos: number | null; desfazendo?: boolean };

const FRASE_DESFAZER = "Não foi possível desfazer. Tente de novo.";

// Traduz códigos de erro recusados pelo Rust via mensagemErroOrcamento e evita ": ." quando vier vazio.
const motivoDoDesfazerRecusado = (erro: string | null | undefined): string => {
  const limpo = (erro ?? "").trim();
  if (!limpo) return FRASE_DESFAZER;
  const traduzido = mensagemErroOrcamento(limpo, "Não foi possível desfazer.");
  if (traduzido === FRASE_DESFAZER) return FRASE_DESFAZER;
  return `Não foi possível desfazer: ${traduzido}`;
};

/**
 * `valorCentavos: null` remove a meta da categoria (nunca grava zero no lugar). Gravar ou limpar
 * oferece «Desfazer» por 5 s e Ctrl+Z (plano-redesenho-orcamentos.md §3.7). A meta de antes é
 * lida do cache dentro do `mutationFn`, quando a vez na fila chega: lida no `mutate`, a segunda de
 * duas gravações em fila guardaria o valor de antes da primeira.
 */
export function useOrcamentoSave() {
  const queryClient = useQueryClient();
  const metaNoCache = (categoria: string) =>
    queryClient.getQueryData<OrcamentoLeitura>(CHAVE_ORCAMENTO)?.metas[categoria] ?? null;
  const gravarRef = useRef<(v: MetaVariaveis) => Promise<OrcamentoSalvarResultado>>(null);

  const mutacao = useMutation({
    mutationFn: async ({ categoria, valorCentavos }: MetaVariaveis) => {
      const anterior = metaNoCache(categoria);
      const resultado = await invokeCommand<OrcamentoSalvarResultado>("orcamento_save", { categoria, valorCentavos });
      return { ...resultado, anterior };
    },
    scope: { id: "orcamento" },
    // No hook (e não no `mutate`): com gravações em fila, o callback do `mutate` só vale para a última.
    onSuccess: (resultado, { categoria, valorCentavos, desfazendo }) => {
      queryClient.setQueryData(CHAVE_ORCAMENTO, resultado.orcamento);
      if (!resultado.ok) return;
      if (desfazendo) {
        avisarGravado(
          valorCentavos == null
            ? `Meta de ${categoria} removida de novo.`
            : `Meta de ${categoria} voltou a ${formatCentavos(valorCentavos)}.`,
        );
        return;
      }
      const { anterior } = resultado;
      oferecerDesfazer(
        valorCentavos == null ? `Meta de ${categoria} removida.` : `Meta de ${categoria}: ${formatCentavos(valorCentavos)}.`,
        () => {
          // A meta mudou depois desta gravação: voltar ao valor antigo apagaria a mudança nova.
          if (metaNoCache(categoria) !== valorCentavos) {
            avisarErro("A meta mudou de novo; nada foi desfeito.");
            return;
          }
          return gravarRef.current?.({ categoria, valorCentavos: anterior, desfazendo: true }).then(
            (r) => {
              if (!r.ok) avisarErro(motivoDoDesfazerRecusado(r.erro));
            },
            (erro: unknown) =>
              avisarErro(mensagemErroOrcamento(erro, "Não foi possível desfazer.")),
          );
        },
        "toast-orcamento",
      );
    },
  });
  // O Desfazer pode chegar depois de o detalhe fechar: `mutateAsync` segue valendo sem o componente.
  useEffect(() => {
    gravarRef.current = mutacao.mutateAsync;
  });
  return mutacao;
}

type ReceitaVariaveis = number | null | { valorCentavos: number | null; desfazendo?: boolean };

function extrairReceitaVariaveis(v: ReceitaVariaveis): { valorCentavos: number | null; desfazendo: boolean } {
  if (typeof v === "object" && v !== null && "valorCentavos" in v) {
    return { valorCentavos: v.valorCentavos, desfazendo: !!v.desfazendo };
  }
  return { valorCentavos: v, desfazendo: false };
}

/** `valorCentavos: null` remove a receita mensal prevista configurada. */
export function useOrcamentoReceitaSave() {
  const queryClient = useQueryClient();
  const receitaNoCache = () =>
    queryClient.getQueryData<OrcamentoLeitura>(CHAVE_ORCAMENTO)?.receitaMensalPrevista ?? null;
  const gravarRef = useRef<(v: ReceitaVariaveis) => Promise<OrcamentoSalvarResultado>>(null);

  const mutacao = useMutation({
    mutationFn: async (variaveis: ReceitaVariaveis) => {
      const { valorCentavos, desfazendo } = extrairReceitaVariaveis(variaveis);
      const anterior = receitaNoCache();
      const resultado = await invokeCommand<OrcamentoSalvarResultado>(
        "orcamento_receita_save",
        desfazendo ? { valorCentavos, desfazendo: true } : { valorCentavos },
      );
      return { ...resultado, anterior };
    },
    scope: { id: "orcamento" },
    onSuccess: (resultado, variaveis) => {
      queryClient.setQueryData(CHAVE_ORCAMENTO, resultado.orcamento);
      void queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
      if (!resultado.ok) return;
      const { valorCentavos, desfazendo } = extrairReceitaVariaveis(variaveis);
      if (desfazendo) {
        avisarGravado(
          valorCentavos == null
            ? "Receita prevista removida de novo."
            : `Receita prevista voltou a ${formatCentavos(valorCentavos)}.`,
        );
        return;
      }
      const { anterior } = resultado;
      oferecerDesfazer(
        valorCentavos == null ? "Receita prevista removida." : `Receita prevista: ${formatCentavos(valorCentavos)}.`,
        () => {
          if (receitaNoCache() !== valorCentavos) {
            avisarErro("A receita mudou de novo; nada foi desfeito.");
            return;
          }
          return gravarRef.current?.({ valorCentavos: anterior, desfazendo: true }).then(
            (r) => {
              if (!r.ok) avisarErro(motivoDoDesfazerRecusado(r.erro));
            },
            (erro: unknown) =>
              avisarErro(mensagemErroOrcamento(erro, "Não foi possível desfazer.")),
          );
        },
        "toast-orcamento",
      );
    },
  });

  useEffect(() => {
    gravarRef.current = mutacao.mutateAsync;
  });

  return mutacao;
}
