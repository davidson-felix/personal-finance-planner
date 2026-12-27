import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro } from "@/lib/feedback";
import { invokeCommand } from "@/lib/tauri";

const QUERY_KEY_PREFERENCIA = ["ticker", "preferencia"] as const;
const QUERY_KEY_DADOS = ["ticker", "dados"] as const;
const QUERY_KEY_FRASE = ["frase", "preferencia"] as const;

/** Bitcoin/Ibovespa via Yahoo mudam minuto a minuto — 5 min equilibra
 * atualidade com não martelar a API a cada render. */
const INTERVALO_ATUALIZACAO_MS = 5 * 60 * 1000;

export interface TickerItem {
  rotulo: string;
  valorCentavos: number;
  /** Quantas unidades `valorCentavos` cota: 1, ou 100/1.000/10.000… para moeda abaixo de R$ 1,00 (`ticker::lote_e_valor`). */
  lote: number;
  unidade: string;
  fonteNome: string | null;
  fonteUrl: string | null;
  obtidoEm: string | null;
  /** Variação desde o fechamento anterior em pontos-base (41 = +0,41%); `null` = sem fechamento anterior conhecido. */
  variacaoBps?: number | null;
  marcador?: string | null;
}

export interface TickerDados {
  itens: TickerItem[];
  obtidoEm: string;
}

/** As duas faixas do rodapé (cotações e frase do dia) ligam e desligam do
 * mesmo jeito, cada uma com a própria chave no backend. */
function usePreferenciaVisivel(queryKey: readonly string[], comandoLer: string) {
  return useQuery({ queryKey, queryFn: () => invokeCommand<boolean>(comandoLer) });
}

function usePreferenciaVisivelDefinir(queryKey: readonly string[], comandoDefinir: string) {
  const queryClient = useQueryClient();
  const sequenciaRef = useRef(0);
  return useMutation({
    mutationFn: (visivel: boolean) => invokeCommand<void>(comandoDefinir, { visivel }),
    onMutate: async (visivel: boolean) => {
      const seq = ++sequenciaRef.current;
      await queryClient.cancelQueries({ queryKey });
      const anterior = queryClient.getQueryData<boolean>(queryKey);
      queryClient.setQueryData<boolean>(queryKey, visivel);
      return { anterior, seq };
    },
    onError: (erro, _vars, context) => {
      if (context?.anterior !== undefined && sequenciaRef.current === context.seq) {
        queryClient.setQueryData<boolean>(queryKey, context.anterior);
      }
      avisarErro(`Não foi possível salvar a preferência: ${mensagemDeErro(erro)}`);
    },
    onSuccess: (_, visivel, context) => {
      if (sequenciaRef.current === context?.seq) {
        queryClient.setQueryData<boolean>(queryKey, visivel);
      }
    },
  });
}

export function useTickerPreferencia() {
  return usePreferenciaVisivel(QUERY_KEY_PREFERENCIA, "ticker_preferencia_ler");
}

export function useTickerPreferenciaDefinir() {
  return usePreferenciaVisivelDefinir(QUERY_KEY_PREFERENCIA, "ticker_preferencia_definir");
}

export function useFrasePreferencia() {
  return usePreferenciaVisivel(QUERY_KEY_FRASE, "frase_preferencia_ler");
}

export function useFrasePreferenciaDefinir() {
  return usePreferenciaVisivelDefinir(QUERY_KEY_FRASE, "frase_preferencia_definir");
}

export function useTickerDados(ativo: boolean) {
  return useQuery({
    queryKey: QUERY_KEY_DADOS,
    queryFn: () => invokeCommand<TickerDados>("ticker_dados"),
    enabled: ativo,
    staleTime: INTERVALO_ATUALIZACAO_MS,
    refetchInterval: INTERVALO_ATUALIZACAO_MS,
  });
}
