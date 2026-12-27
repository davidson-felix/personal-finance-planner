import { normalizarParaBusca } from "@/routes/Extrato/regrasFiltroExtrato";
import type { PosicaoComCotacao } from "@/types/domain";

/**
 * Filtra posições por ticker e tickerGlobal sem diferenciar acentos e caixa.
 * Devolve a mesma referência de array quando a busca for vazia ou quando todos os
 * itens da lista casarem com a busca.
 */
export function filtrarPosicoes(
  posicoes: PosicaoComCotacao[],
  busca: string,
): PosicaoComCotacao[] {
  const termo = normalizarParaBusca(busca);
  if (!termo) {
    return posicoes;
  }
  const filtradas = posicoes.filter((p) => {
    const ticker = normalizarParaBusca(p.ticker);
    const global = p.tickerGlobal ? normalizarParaBusca(p.tickerGlobal) : "";
    return ticker.includes(termo) || global.includes(termo);
  });
  if (filtradas.length === posicoes.length) {
    return posicoes;
  }
  return filtradas;
}
