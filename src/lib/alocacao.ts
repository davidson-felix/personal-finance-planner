import type { ClasseAlocacaoDetalhe, PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { calcularRetornoBp } from "./format";

export interface ResumoPatrimonioAlocado {
  totalCentavos: number;
  custoTotalCentavos: number;
  lucroCentavosBrl: number;
  /** `null` sem custo de aquisição pra comparar. */
  retornoBp: number | null;
  /** Quantidade de posições sem valor em BRL (sem cotação ou sem PTAX). */
  semValor: number;
  semCotacao: number;
  semCambio: number;
  liquidoCentavos: number;
  impostosCustodiaCentavos: number;
}

/**
 * Resumo do topo do cockpit da Carteira: soma `valorAtualCentavosBrl` e
 * `lucroPrejuizoCentavosBrl` de todas as posições (ambos `null` = ativo sem
 * cotação, ou em dólar sem câmbio — entra como zero, mesma regra do
 * backend). Custo total é derivado de `valor - lucro`, nunca recalculado a
 * partir de preço médio × quantidade, pra ficar consistente com o valor que
 * o backend já expôs. Posições sem valor são contabilizadas em `semValor`.
 */
export function resumoPatrimonioAlocado(posicoes: readonly PosicaoComCotacao[]): ResumoPatrimonioAlocado {
  let totalCentavos = 0;
  let liquidoCentavos = 0;
  let lucroCentavosBrl = 0;
  let semValor = 0;
  let semCotacao = 0;
  let semCambio = 0;

  for (const p of posicoes) {
    if (p.valorAtualCentavosBrl === null) {
      semValor++;
      if (p.valorAtualCentavos !== null) {
        semCambio++;
      } else {
        semCotacao++;
      }
    } else {
      totalCentavos += p.valorAtualCentavosBrl;
    }
    liquidoCentavos += p.valorLiquidoCentavos ?? p.valorAtualCentavosBrl ?? 0;
    lucroCentavosBrl += p.lucroPrejuizoCentavosBrl ?? 0;
  }

  const custoTotalCentavos = totalCentavos - lucroCentavosBrl;
  const retornoBp = calcularRetornoBp(lucroCentavosBrl, custoTotalCentavos);
  const impostosCustodiaCentavos = totalCentavos - liquidoCentavos;

  return {
    totalCentavos,
    custoTotalCentavos,
    lucroCentavosBrl,
    retornoBp,
    semValor,
    semCotacao,
    semCambio,
    liquidoCentavos,
    impostosCustodiaCentavos,
  };
}


/**
 * Devolve o carimbo ISO da cotação mais antiga entre as posições que possuem
 * data (`cotacaoObtidaEm`). `null` quando nenhuma tem cotação ou a lista está vazia.
 */
export function cotacaoMaisAntiga(posicoes: readonly PosicaoComCotacao[]): string | null {
  let maisAntiga: string | null = null;
  let timestampMin = Number.POSITIVE_INFINITY;

  for (const p of posicoes) {
    if (!p.cotacaoObtidaEm) continue;
    const ts = Date.parse(p.cotacaoObtidaEm);
    if (!Number.isNaN(ts) && ts < timestampMin) {
      timestampMin = ts;
      maisAntiga = p.cotacaoObtidaEm;
    }
  }

  return maisAntiga;
}

/**
 * Valor representativo da posição: líquido se houver tributação/custódia calculada,
 * senão o valor de mercado (bruto em BRL).
 */
export function valorPosicaoCentavos(p: PosicaoComCotacao): number | null {
  return p.valorLiquidoCentavos ?? p.valorAtualCentavosBrl;
}

/**
 * Retorno em pontos-base de uma posição (mesma conta usada na linha da tabela).
 * `null` quando não há cotação/lucro ou o custo de aquisição é zero/negativo.
 */
export function retornoPosicaoBp(posicao: PosicaoComCotacao): number | null {
  const custoCentavosBrl =
    posicao.valorAtualCentavosBrl !== null && posicao.lucroPrejuizoCentavosBrl !== null
      ? posicao.valorAtualCentavosBrl - posicao.lucroPrejuizoCentavosBrl
      : null;
  if (posicao.lucroPrejuizoCentavosBrl === null || custoCentavosBrl === null) {
    return null;
  }
  return calcularRetornoBp(posicao.lucroPrejuizoCentavosBrl, custoCentavosBrl);
}

export type ColunaOrdenacaoCarteira = "ativo" | "valor" | "retorno";
export type DirecaoOrdenacao = "asc" | "desc";

export interface OpcoesOrdenacaoCarteira {
  coluna: ColunaOrdenacaoCarteira;
  direcao: DirecaoOrdenacao;
}

/**
 * Ordena posições por coluna (ativo, valor ou retorno) e direção (asc ou desc).
 * - `valor` usa `valorPosicaoCentavos` (o mesmo do herói);
 * - `retorno` usa `retornoPosicaoBp`;
 * - `ativo` usa `ticker` com `localeCompare(..., "pt-BR")`.
 * Nulos sempre no fim nas duas direções; empate estável (ordem de entrada).
 */
export function ordenarPosicoes(
  posicoes: readonly PosicaoComCotacao[],
  opcoes: OpcoesOrdenacaoCarteira,
): PosicaoComCotacao[] {
  const { coluna, direcao } = opcoes;
  return [...posicoes].sort((a, b) => {
    if (coluna === "ativo") {
      const tickA = a.ticker ?? "";
      const tickB = b.ticker ?? "";
      if (!tickA && !tickB) return 0;
      if (!tickA) return 1;
      if (!tickB) return -1;
      const comp = tickA.localeCompare(tickB, "pt-BR");
      return direcao === "asc" ? comp : -comp;
    }

    if (coluna === "retorno") {
      const retA = retornoPosicaoBp(a);
      const retB = retornoPosicaoBp(b);
      if (retA === null && retB === null) return 0;
      if (retA === null) return 1;
      if (retB === null) return -1;
      return direcao === "asc" ? retA - retB : retB - retA;
    }

    // coluna === "valor"
    const valA = valorPosicaoCentavos(a);
    const valB = valorPosicaoCentavos(b);
    if (valA === null && valB === null) return 0;
    if (valA === null) return 1;
    if (valB === null) return -1;
    return direcao === "asc" ? valA - valB : valB - valA;
  });
}

export type StatusDesvio = "ok" | "alerta" | "estourou";

/** Até 5 pontos percentuais de distância da meta ainda é "ok". */
const LIMITE_OK_BP = 500;
/** Até 10 pontos percentuais é "alerta"; acima disso, "estourou". */
const LIMITE_ALERTA_BP = 1_000;

/**
 * Mesma linguagem de `desvioAlocacao` do app legado (Electron), aplicada ao
 * valor absoluto do desvio em pontos-base (não importa se está acima ou
 * abaixo da meta, só o quão longe).
 */
function statusDesvio(desvioBp: number): StatusDesvio {
  const desvio = Math.abs(desvioBp);
  if (desvio <= LIMITE_OK_BP) return "ok";
  if (desvio <= LIMITE_ALERTA_BP) return "alerta";
  return "estourou";
}

/**
 * Classe com maior distância da meta em módulo, preservando o sinal do
 * desvio (pra saber se está acima ou abaixo). `null` para lista vazia. Em
 * empate exato, mantém a primeira da lista — a ordem canônica já vem
 * pronta do backend.
 */
export function desvioMaximo(classes: readonly ClasseAlocacaoDetalhe[]): { classe: string; desvioBp: number } | null {
  let maior: ClasseAlocacaoDetalhe | null = null;
  for (const c of classes) {
    if (maior === null || Math.abs(c.desvioBp) > Math.abs(maior.desvioBp)) maior = c;
  }
  return maior && { classe: maior.classe, desvioBp: maior.desvioBp };
}

export type NivelRespostaMeta = "sim" | "quase" | "nao";

export interface RespostaMeta {
  nivel: NivelRespostaMeta;
  classe: string | null;
  desvioBp: number;
}

/**
 * Responde à pergunta "Estou na meta?" com base no desvio máximo entre as classes.
 * - até 500 bp (5 pp): "sim"
 * - de 501 a 1000 bp (10 pp): "quase"
 * - acima de 1000 bp: "nao"
 * Lista vazia devolve "sim" com classe null e desvio 0.
 */
export function respostaMeta(classes: readonly ClasseAlocacaoDetalhe[]): RespostaMeta {
  const maior = desvioMaximo(classes);
  if (!maior) {
    return { nivel: "sim", classe: null, desvioBp: 0 };
  }
  const status = statusDesvio(maior.desvioBp);
  const nivel: NivelRespostaMeta = status === "ok" ? "sim" : status === "alerta" ? "quase" : "nao";
  return {
    nivel,
    classe: maior.classe,
    desvioBp: maior.desvioBp,
  };
}

export type ClasseCarteira = "Renda Fixa" | "Ações BR" | "FIIs" | "Internacional" | "Cripto";
export type SlugClasseCarteira = "renda-fixa" | "acoes-br" | "fiis" | "internacional" | "cripto";

export const CLASSES_CARTEIRA: readonly ClasseCarteira[] = [
  "Renda Fixa",
  "Ações BR",
  "FIIs",
  "Internacional",
  "Cripto",
];

export const SLUG_POR_CLASSE: Record<ClasseCarteira, SlugClasseCarteira> = {
  "Renda Fixa": "renda-fixa",
  "Ações BR": "acoes-br",
  FIIs: "fiis",
  Internacional: "internacional",
  Cripto: "cripto",
};

const CLASSE_POR_SLUG: Record<SlugClasseCarteira, ClasseCarteira> = {
  "renda-fixa": "Renda Fixa",
  "acoes-br": "Ações BR",
  fiis: "FIIs",
  internacional: "Internacional",
  cripto: "Cripto",
};

/**
 * Espelho de `classe_por_tipo` de `src-tauri/src/portfolio/metas.rs:52`.
 * O Record força cobrir todos os 8 tipos de ativo conhecidos.
 */
export const CLASSE_POR_TIPO: Record<TipoAtivo, ClasseCarteira> = {
  tesouro_direto: "Renda Fixa",
  acao: "Ações BR",
  fii: "FIIs",
  bdr: "Internacional",
  etf_global: "Internacional",
  acao_us: "Internacional",
  etf_us: "Internacional",
  cripto: "Cripto",
};

/**
 * Tipo de ativo inicial padrão ao criar um ativo por dentro de uma classe.
 */
export const TIPO_PADRAO_POR_CLASSE: Record<ClasseCarteira, TipoAtivo> = {
  "Renda Fixa": "tesouro_direto",
  "Ações BR": "acao",
  FIIs: "fii",
  Internacional: "bdr",
  Cripto: "cripto",
};

/**
 * Devolve o tipo de ativo inicial padrão para uma classe patrimonial informada como string.
 * Só olha chaves próprias da tabela (o target é ES2020, sem Object.hasOwn): constructor e toString caem em «acao».
 */
export function tipoPadraoDaClasse(classe: string): TipoAtivo {
  if (Object.prototype.hasOwnProperty.call(TIPO_PADRAO_POR_CLASSE, classe)) {
    return TIPO_PADRAO_POR_CLASSE[classe as ClasseCarteira];
  }
  return "acao";
}

/**
 * Agrupa posições por classe patrimonial, numa passada só.
 * Separa Ações BR e FIIs, alinhando com as metas.
 */
export function agruparPorClasse(
  posicoes: readonly PosicaoComCotacao[],
): Record<ClasseCarteira, PosicaoComCotacao[]> {
  const grupos: Record<ClasseCarteira, PosicaoComCotacao[]> = {
    "Renda Fixa": [],
    "Ações BR": [],
    FIIs: [],
    Internacional: [],
    Cripto: [],
  };
  for (const p of posicoes) {
    const classe = CLASSE_POR_TIPO[p.tipo];
    grupos[classe].push(p);
  }
  return grupos;
}

/**
 * Resolve o filtro de classe da URL, aceitando ?classe= e retrocompatível com ?aba=.
 */
export function resolverClasseDaUrl(searchParams: URLSearchParams): ClasseCarteira | null {
  const classeParam = searchParams.get("classe");
  if (classeParam && Object.prototype.hasOwnProperty.call(CLASSE_POR_SLUG, classeParam)) {
    return CLASSE_POR_SLUG[classeParam as SlugClasseCarteira];
  }
  const abaParam = searchParams.get("aba");
  if (abaParam) {
    if (abaParam === "renda-fixa") return "Renda Fixa";
    if (abaParam === "internacional") return "Internacional";
    if (abaParam === "cripto") return "Cripto";
    // "brasil" e "geral" viram sem filtro (null)
    return null;
  }
  return null;
}

