import type { MoedaAtivo, TipoAtivo } from "@/types/domain";

export const TIPO_LABEL: Record<TipoAtivo, string> = {
  acao: "Ação",
  fii: "FII",
  bdr: "BDR",
  etf_global: "ETF Global",
  acao_us: "Ação US",
  etf_us: "ETF US",
  tesouro_direto: "Tesouro Direto",
  cripto: "Cripto",
};

/** Cripto é cotada no par `XXX-USD` e convertida pela PTAX, como ação americana. */
export const MOEDA_POR_TIPO: Record<TipoAtivo, MoedaAtivo> = {
  acao: "BRL",
  fii: "BRL",
  bdr: "BRL",
  etf_global: "BRL",
  acao_us: "USD",
  etf_us: "USD",
  tesouro_direto: "BRL",
  cripto: "USD",
};
