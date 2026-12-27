import type { DocumentoAnotacoes, ItemAnotacao, StatusAnotacao } from "@/types/domain";

export type ChaveColuna = "buscar" | "pagar" | "pago";

export interface ColunaAnotacoes {
  chave: ChaveColuna;
  rotulo: string;
  /** Na ordem de leitura do Rust. */
  itens: ItemAnotacao[];
  /** Soma dos itens com valor; null quando nenhum tem valor. */
  somaCentavos: number | null;
}

export interface ColunasDasAnotacoes {
  buscar: ColunaAnotacoes;
  pagar: ColunaAnotacoes;
  pago: ColunaAnotacoes;
}

export interface Movimento {
  coluna: ChaveColuna;
  /** Marca a gravar no `.txt`; null tira a marca. */
  status: StatusAnotacao | null;
}

export interface DestinosDaConta {
  avancar?: Movimento;
  voltar?: Movimento;
}

const ROTULOS: Record<ChaveColuna, string> = { buscar: "Buscar", pagar: "Pagar", pago: "Pago" };

/** Sem marca → Buscar; FALTA e PARCIAL → Pagar; OK → Pago. Não há marca «buscar» no arquivo. */
function colunaDe(item: ItemAnotacao): ChaveColuna {
  if (item.status === "ok") return "pago";
  return item.status === "falta" || item.status === "parcial" ? "pagar" : "buscar";
}

/** Soma dos itens com valor; null quando nenhum tem valor. */
function somaDe(itens: ItemAnotacao[]): number | null {
  const comValor = itens.filter((i) => i.valorCentavos != null);
  if (comValor.length === 0) return null;
  return comValor.reduce((soma, i) => soma + (i.valorCentavos ?? 0), 0);
}

/** Total do mês: todas as contas com valor, em qualquer coluna. */
export function totalAnotado(doc: DocumentoAnotacoes): number | null {
  return somaDe(doc.itens);
}

export function colunasDasAnotacoes(doc: DocumentoAnotacoes): ColunasDasAnotacoes {
  const porColuna: Record<ChaveColuna, ItemAnotacao[]> = { buscar: [], pagar: [], pago: [] };
  for (const indice of doc.ordemLeitura) {
    const item = doc.itens[indice];
    if (item) porColuna[colunaDe(item)].push(item);
  }
  const montar = (chave: ChaveColuna): ColunaAnotacoes => ({
    chave,
    rotulo: ROTULOS[chave],
    itens: porColuna[chave],
    somaCentavos: somaDe(porColuna[chave]),
  });
  return { buscar: montar("buscar"), pagar: montar("pagar"), pago: montar("pago") };
}

/**
 * Movimentos de uma conta: Buscar → Pagar grava `falta`; Pagar → Pago grava `ok`; Pago → Pagar grava `falta`;
 * Pagar → Buscar tira a marca. Pago só se alcança a partir de Pagar. Conta com mais de um status escrito não anda.
 */
export function destinosDe(item: ItemAnotacao): DestinosDaConta {
  if (item.ambiguo) return {};
  switch (colunaDe(item)) {
    case "buscar":
      return { avancar: { coluna: "pagar", status: "falta" } };
    case "pagar":
      return { avancar: { coluna: "pago", status: "ok" }, voltar: { coluna: "buscar", status: null } };
    case "pago":
      return { voltar: { coluna: "pagar", status: "falta" } };
  }
}
