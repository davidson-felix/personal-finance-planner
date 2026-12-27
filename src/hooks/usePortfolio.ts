import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { invokeCommand } from "@/lib/tauri";
import type {
  AtualizarCotacoesResultado,
  MetaAlocacao,
  MetasSalvarResultado,
  MoedaAtivo,
  PontoEvolucao,
  PortfolioAtivoResultado,
  PortfolioVendaResultado,
  PosicaoComCotacao,
  SugestaoAporteResultado,
  SugestaoAtivo,
  TipoAtivo,
  TituloTesouro,
} from "@/types/domain";

export const CHAVE_POSICOES = ["portfolio"] as const;
export const CHAVE_EVOLUCAO = ["portfolio", "evolucao"] as const;
const CHAVE_SUGESTAO = ["portfolio", "sugestao-aportes"] as const;
export const CHAVE_APORTADO = ["portfolio", "aportado"] as const;
export const CHAVE_STATUS_B3 = ["portfolio", "status-b3"] as const;

export interface AportadoNoMes {
  totalCentavos: number;
  /** Aportes em dólar sem câmbio no banco: ficam fora do total. */
  ativosSemCambio: number;
}

/** Quanto já foi aportado no mês; `mesNumero` com dois dígitos («11»), como em `renda_do_ano`. */
export function usePortfolioAportadoNoMes(ano: string | undefined, mesNumero: string | undefined) {
  return useQuery({
    queryKey: [...CHAVE_APORTADO, ano, mesNumero],
    queryFn: () => invokeCommand<AportadoNoMes>("portfolio_aportado_no_mes", { ano, mes: mesNumero }),
    enabled: !!ano && !!mesNumero,
  });
}

export function usePortfolioListar() {
  return useQuery({
    queryKey: CHAVE_POSICOES,
    queryFn: () => invokeCommand<PosicaoComCotacao[]>("portfolio_listar"),
  });
}

/**
 * Toda gravação devolve as posições já atualizadas: vão direto para o
 * cache, sem um `portfolio_listar` de volta. Só o que deriva delas
 * (sugestão de aporte, aportado do mês, evolução) é marcado para reler — e só relê quem
 * estiver na tela. `exact` impede que invalidar ["portfolio", …] derrube
 * a própria lista gravada agora.
 */
function gravarPosicoes(
  queryClient: QueryClient,
  posicoes: PosicaoComCotacao[],
  invalidarStatusB3 = true,
) {
  queryClient.setQueryData(CHAVE_POSICOES, posicoes);
  queryClient.invalidateQueries({ queryKey: CHAVE_SUGESTAO });
  queryClient.invalidateQueries({ queryKey: CHAVE_APORTADO });
  queryClient.invalidateQueries({ queryKey: CHAVE_EVOLUCAO, exact: true });
  if (invalidarStatusB3) {
    queryClient.invalidateQueries({ queryKey: CHAVE_STATUS_B3 });
  }
}

/**
 * Gravações da carteira numa fila só (`scope`): cada resposta traz a lista
 * inteira, então duas em paralelo podiam terminar fora de ordem e a mais
 * velha sobrescrever o cache — mesmo motivo de `useGravarOrcamento`.
 */
export const FILA_CARTEIRA = { id: "portfolio" } as const;

function useGravarAtivo<V, R extends PortfolioAtivoResultado = PortfolioAtivoResultado>(
  gravar: (variaveis: V) => Promise<R>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: gravar,
    scope: FILA_CARTEIRA,
    onSuccess: (resultado) => gravarPosicoes(queryClient, resultado.posicoes),
  });
}

export interface NovoPortfolioAtivo {
  tipo: TipoAtivo;
  ticker: string;
  tickerGlobal?: string;
  quantidadeMicros: number;
  precoMedioCentavos: number;
  moeda: MoedaAtivo;
}

export function usePortfolioAtivoCriar() {
  return useGravarAtivo((novo: NovoPortfolioAtivo) =>
    invokeCommand<PortfolioAtivoResultado>("portfolio_ativo_criar", { novo }),
  );
}

export interface PortfolioAtivoPatch {
  quantidadeMicros?: number;
  precoMedioCentavos?: number;
}

export function usePortfolioAtivoAtualizar() {
  return useGravarAtivo(({ id, patch }: { id: string; patch: PortfolioAtivoPatch }) =>
    invokeCommand<PortfolioAtivoResultado>("portfolio_ativo_atualizar", { id, patch }),
  );
}

export function usePortfolioAtivoRemover() {
  return useGravarAtivo((id: string) => invokeCommand<PortfolioAtivoResultado>("portfolio_ativo_remover", { id }));
}

export function usePortfolioAtivoRestaurar() {
  return useGravarAtivo((id: string) =>
    invokeCommand<PortfolioAtivoResultado>("portfolio_ativo_restaurar", { id }),
  );
}

export interface VendaAtivo {
  quantidadeMicros: number;
  /** Preço unitário na moeda do ativo. */
  precoVendaCentavos: number;
}

/** Venda com preço: baixa a quantidade (ou zera a posição) e registra o resultado realizado. */
export function usePortfolioAtivoVender() {
  return useGravarAtivo(({ id, venda }: { id: string; venda: VendaAtivo }) =>
    invokeCommand<PortfolioVendaResultado>("portfolio_ativo_vender", { id, venda }),
  );
}

/** Desfaz uma venda anterior (seja parcial ou que zerou a posição). */
export function usePortfolioVendaDesfazer() {
  return useGravarAtivo(({ vendaId }: { vendaId: number }) =>
    invokeCommand<PortfolioAtivoResultado>("portfolio_venda_desfazer", { vendaId }),
  );
}

export function usePortfolioEvolucao(habilitado = true) {
  return useQuery({
    queryKey: CHAVE_EVOLUCAO,
    queryFn: () => invokeCommand<PontoEvolucao[]>("portfolio_evolucao_patrimonial"),
    enabled: habilitado,
  });
}

export function usePortfolioAtualizarCotacoes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => invokeCommand<AtualizarCotacoesResultado>("portfolio_atualizar_cotacoes"),
    scope: FILA_CARTEIRA,
    onSuccess: (resultado) => gravarPosicoes(queryClient, resultado.posicoes, false),
  });
}

/**
 * Sempre habilitada: o radar de alocação não depende da receita.
 * `capacidadeAporteCentavos: null` (sem receita em Orçamentos) vai como
 * `null` e o backend devolve as classes sem sugestão — nunca um 0 fabricado.
 */
export function useSugestaoAportes(capacidadeAporteCentavos: number | null) {
  return useQuery({
    queryKey: [...CHAVE_SUGESTAO, capacidadeAporteCentavos],
    queryFn: () =>
      invokeCommand<SugestaoAporteResultado>("calcular_sugestao_aportes", { capacidadeAporteCentavos }),
    placeholderData: keepPreviousData,
  });
}

export interface GravacaoMetas {
  metas: MetaAlocacao[];
  capacidadeAporteCentavos: number | null;
}

/**
 * Grava as metas e põe a sugestão recalculada no cache da capacidade atual
 * (uma chamada). Sugestões guardadas para outras capacidades ficam velhas
 * e são marcadas para reler — sem isso o `staleTime` de 5 min as serviria.
 */
export function usePortfolioMetasSalvar() {
  const queryClient = useQueryClient();
  return useMutation({
    // A capacidade viaja com a gravação: numa fila, a do render já pode ter mudado quando a resposta chega.
    mutationFn: ({ metas, capacidadeAporteCentavos }: GravacaoMetas) =>
      invokeCommand<MetasSalvarResultado>("portfolio_metas_salvar", { metas, capacidadeAporteCentavos }),
    scope: FILA_CARTEIRA,
    onSuccess: (resultado, { capacidadeAporteCentavos }) => {
      queryClient.setQueryData([...CHAVE_SUGESTAO, capacidadeAporteCentavos], resultado.sugestao);
      queryClient.invalidateQueries({
        queryKey: CHAVE_SUGESTAO,
        predicate: (query) => query.queryKey[2] !== capacidadeAporteCentavos,
      });
    },
  });
}

/** Espera depois da última tecla antes de buscar na rede. */
export const ATRASO_BUSCA_MS = 250;
/** O backend também ignora termos menores; aqui evita até o IPC. */
export const TERMO_MINIMO_BUSCA = 2;
/** Resultado de busca muda pouco: repetir o mesmo termo não vai à rede. */
const VALIDADE_BUSCA_MS = 10 * 60 * 1000;

/**
 * Sugestões do Yahoo para o termo digitado, `ATRASO_BUSCA_MS` depois da
 * última tecla. Termo normalizado na chave: "petr4" e "PETR4 " reusam o
 * mesmo cache. `keepPreviousData` segura a lista anterior enquanto a nova
 * chega, sem piscar.
 */
export function useBuscarAtivos(termo: string) {
  const normalizado = termo.trim().toUpperCase();
  const [atrasado, setAtrasado] = useState(normalizado);
  useEffect(() => {
    const espera = setTimeout(() => setAtrasado(normalizado), ATRASO_BUSCA_MS);
    return () => clearTimeout(espera);
  }, [normalizado]);

  return useQuery({
    queryKey: ["busca-ativos", atrasado],
    queryFn: () => invokeCommand<SugestaoAtivo[]>("portfolio_buscar_ativos", { termo: atrasado }),
    enabled: atrasado.length >= TERMO_MINIMO_BUSCA,
    staleTime: VALIDADE_BUSCA_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** Títulos do Tesouro à venda (CSV em cache do dia): lido uma vez por sessão. */
export function useTitulosTesouro(habilitado: boolean) {
  return useQuery({
    queryKey: ["titulos-tesouro"],
    queryFn: () => invokeCommand<TituloTesouro[]>("portfolio_titulos_tesouro"),
    enabled: habilitado,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
