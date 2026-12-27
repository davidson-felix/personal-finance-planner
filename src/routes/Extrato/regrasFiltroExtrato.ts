import { ehAnulada, estaPaga, situacaoVencimento, valorExibido } from "@/lib/contas";
import { formatVencimento } from "@/lib/format";
import { normalizarTexto } from "@/lib/normalizar";
import type { ContaSaida } from "@/types/domain";

export type OrdemExtrato = "padrao" | "pago-recente" | "pago-antigo" | "valor-maior" | "valor-menor";

export type SituacaoFiltro = "todas" | "pagas" | "pendentes" | "vencidas";

export interface FiltroExtrato {
  ordem: OrdemExtrato;
  /** Data do pagamento (ISO) a partir da qual a conta entra; vazio = sem limite. */
  pagoDe: string;
  pagoAte: string;
  /** Busca textual sem acento e sem caixa no nome da entidade. */
  busca: string;
  situacao: SituacaoFiltro;
  /** Categoria da conta; vazio = todas. */
  categoria: string;
}

export const FILTRO_VAZIO: FiltroExtrato = {
  ordem: "padrao",
  pagoDe: "",
  pagoAte: "",
  busca: "",
  situacao: "todas",
  categoria: "",
};

export const ROTULO_ORDEM: Record<OrdemExtrato, string> = {
  padrao: "Ordem padrão",
  "pago-recente": "Pago: mais recente",
  "pago-antigo": "Pago: mais antigo",
  "valor-maior": "Valor: maior primeiro",
  "valor-menor": "Valor: menor primeiro",
};

const ROTULO_CHIP_ORDEM: Record<Exclude<OrdemExtrato, "padrao">, string> = {
  "pago-recente": "Pago mais recente",
  "pago-antigo": "Pago mais antigo",
  "valor-maior": "Valor maior",
  "valor-menor": "Valor menor",
};

export const ROTULO_SITUACAO: Record<SituacaoFiltro, string> = {
  todas: "Todas",
  pagas: "Pagas",
  pendentes: "Pendentes",
  vencidas: "Vencidas",
};

export type ChaveFiltro = "busca" | "pago" | "situacao" | "categoria" | "ordem";

export interface ItemDescricaoFiltro {
  chave: ChaveFiltro;
  rotulo: string;
}

/** Remove acentos e converte para minúsculas para comparação de texto insensível a caixa e diacríticos. */
export const normalizarParaBusca = normalizarTexto;

export function filtroAtivo(f: FiltroExtrato): boolean {
  return (
    f.ordem !== "padrao" ||
    f.pagoDe !== "" ||
    f.pagoAte !== "" ||
    f.busca.trim() !== "" ||
    f.situacao !== "todas" ||
    f.categoria.trim() !== ""
  );
}

/** Data de pagamento ISO da conta paga; sem data (pendente ou paga à mão) fica fora do intervalo. */
function dataPaga(conta: ContaSaida): string | null {
  const data = conta.dataPagamento?.trim();
  return estaPaga(conta) && data ? data : null;
}

/** Quem não tem o campo vai sempre para o fim, qualquer que seja o sentido. */
function comparar<T>(a: T | null, b: T | null, sentido: 1 | -1, cmp: (x: T, y: T) => number): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return sentido * cmp(a, b);
}

function nomeDaConta(c: ContaSaida): string {
  return c.entidadeNome || c.entidadeChave || c.id || "";
}

/**
 * Filtra por busca, intervalo de pagamento, situação, categoria e ordena.
 * A ordem padrão devolve a lista na ordem de entrada; a ordenação por situação do vencimento
 * continua sendo da tabela quando a ordem padrão é usada.
 */
export function aplicarFiltroExtrato(contas: ContaSaida[], filtro: FiltroExtrato, hoje: Date): ContaSaida[] {
  if (!filtroAtivo(filtro)) return contas;

  let lista = contas;

  // 1. Busca textual
  const termo = normalizarParaBusca(filtro.busca);
  if (termo !== "") {
    lista = lista.filter((c) => normalizarParaBusca(nomeDaConta(c)).includes(termo));
  }

  // 2. Intervalo de pagamento
  if (filtro.pagoDe !== "" || filtro.pagoAte !== "") {
    lista = lista.filter((c) => {
      const data = dataPaga(c);
      if (data === null) return false;
      const dataDia = data.slice(0, 10);
      return (filtro.pagoDe === "" || dataDia >= filtro.pagoDe) && (filtro.pagoAte === "" || dataDia <= filtro.pagoAte);
    });
  }

  // 3. Situação do vencimento/pagamento
  if (filtro.situacao !== "todas") {
    lista = lista.filter((c) => {
      const paga = estaPaga(c);
      if (filtro.situacao === "pagas") return paga;
      const anulada = ehAnulada(c);
      const sit = situacaoVencimento(c.vencimento, paga, hoje);
      if (filtro.situacao === "vencidas") return !anulada && sit === "vencida";
      if (filtro.situacao === "pendentes") return !anulada && !paga && sit !== "vencida";
      return true;
    });
  }

  // 4. Categoria
  if (filtro.categoria.trim() !== "") {
    const catFiltro = filtro.categoria.trim();
    lista = lista.filter((c) => c.categoria?.trim() === catFiltro);
  }

  // 5. Ordenação
  const porTexto = (x: string, y: string) => x.localeCompare(y);
  const porNumero = (x: number, y: number) => x - y;
  switch (filtro.ordem) {
    case "pago-recente":
      return [...lista].sort((a, b) => comparar(dataPaga(a), dataPaga(b), -1, porTexto));
    case "pago-antigo":
      return [...lista].sort((a, b) => comparar(dataPaga(a), dataPaga(b), 1, porTexto));
    case "valor-maior":
      return [...lista].sort((a, b) => comparar(valorExibido(a, hoje), valorExibido(b, hoje), -1, porNumero));
    case "valor-menor":
      return [...lista].sort((a, b) => comparar(valorExibido(a, hoje), valorExibido(b, hoje), 1, porNumero));
    default:
      return lista === contas ? contas : [...lista];
  }
}

function descreverIntervaloPago(pagoDe: string, pagoAte: string): string {
  const de = formatVencimento(pagoDe);
  const ate = formatVencimento(pagoAte);
  if (de && ate) return `Pago: ${de}–${ate}`;
  if (de) return `Pago: a partir de ${de}`;
  return `Pago: até ${ate}`;
}

/** Descreve os critérios ativos em forma de chips para a barra superior. */
export function descreverFiltro(filtro: FiltroExtrato): ItemDescricaoFiltro[] {
  const chips: ItemDescricaoFiltro[] = [];

  if (filtro.busca.trim() !== "") {
    chips.push({ chave: "busca", rotulo: `Busca: "${filtro.busca.trim()}"` });
  }

  if (filtro.pagoDe !== "" || filtro.pagoAte !== "") {
    chips.push({ chave: "pago", rotulo: descreverIntervaloPago(filtro.pagoDe, filtro.pagoAte) });
  }

  if (filtro.situacao !== "todas") {
    chips.push({ chave: "situacao", rotulo: `Situação: ${ROTULO_SITUACAO[filtro.situacao]}` });
  }

  if (filtro.categoria.trim() !== "") {
    chips.push({ chave: "categoria", rotulo: `Categoria: ${filtro.categoria.trim()}` });
  }

  if (filtro.ordem !== "padrao") {
    chips.push({ chave: "ordem", rotulo: `Ordem: ${ROTULO_CHIP_ORDEM[filtro.ordem]}` });
  }

  return chips;
}

/** Remove o critério indicado mantendo os demais intactos. */
export function removerFiltro(filtro: FiltroExtrato, chave: ChaveFiltro): FiltroExtrato {
  switch (chave) {
    case "busca":
      return { ...filtro, busca: "" };
    case "pago":
      return { ...filtro, pagoDe: "", pagoAte: "" };
    case "situacao":
      return { ...filtro, situacao: "todas" };
    case "categoria":
      return { ...filtro, categoria: "" };
    case "ordem":
      return { ...filtro, ordem: "padrao" };
  }
}

/**
 * Ao mudar de mês exibido, o intervalo de datas do pagamento é zerado
 * (pois pertence ao mês onde foi definido), mas busca, situação, categoria e ordem permanecem.
 */
export function ajustarFiltroParaMes(filtro: FiltroExtrato, mesOrigem: string, mesAtual: string): FiltroExtrato {
  if (mesOrigem === mesAtual) return filtro;
  return { ...filtro, pagoDe: "", pagoAte: "" };
}
