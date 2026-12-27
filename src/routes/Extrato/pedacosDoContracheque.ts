import type { CorSerie } from "@/components/charts/estiloSerie";
import type { ContrachequeDoAnoDto, MesDoContrachequeDto, MesForaDoContrachequeDto } from "@/types/renda";

export type ChavePedaco = "liquido" | "imposto" | "previdencia" | "saude" | "emprestimo" | "outros";

/** Líquido em `--color-cta`, os descontos nas séries 1 a 4 (cor fixa por pedaço) e «Outros» em tom neutro. */
export type CorDoPedaco = "cta" | CorSerie | "neutra";

export interface RubricaDoPeriodo {
  nome: string;
  centavos: number;
  /** Em quantos meses do período a rubrica apareceu. */
  meses: number;
}

export interface Pedaco {
  chave: ChavePedaco;
  rotulo: string;
  centavos: number;
  /** Inteiro; os pedaços do período somam 100 (maior resto). */
  percentual: number;
  cor: CorDoPedaco;
  rubricas: RubricaDoPeriodo[];
}

export interface SomaDoContracheque {
  brutoCentavos: number;
  descontosCentavos: number;
  liquidoCentavos: number;
  pedacos: Pedaco[];
}

export interface CoberturaDoContracheque {
  /** Meses do período com contracheque guardado. */
  comContracheque: number;
  /** Desses, os que entraram na soma. */
  lidos: number;
  fora: MesForaDoContrachequeDto[];
}

/** Ordem, rótulo e cor fixos: a cor de um pedaço não muda de um período para outro. */
const PEDACOS: { chave: ChavePedaco; rotulo: string; cor: CorDoPedaco }[] = [
  { chave: "liquido", rotulo: "Líquido", cor: "cta" },
  { chave: "imposto", rotulo: "Imposto de renda", cor: 1 },
  { chave: "previdencia", rotulo: "Previdência", cor: 2 },
  { chave: "saude", rotulo: "Saúde", cor: 3 },
  { chave: "emprestimo", rotulo: "Empréstimos", cor: 4 },
  { chave: "outros", rotulo: "Outros descontos", cor: "neutra" },
];

const CATEGORIAS_CONHECIDAS = new Set<string>(["saude", "emprestimo", "previdencia", "imposto"]);

function valorDoPedaco(chave: ChavePedaco, m: MesDoContrachequeDto): number {
  switch (chave) {
    case "liquido":
      return m.liquidoCentavos;
    case "imposto":
      return m.impostoCentavos;
    case "previdencia":
      return m.previdenciaCentavos;
    case "saude":
      return m.saudeCentavos;
    case "emprestimo":
      return m.emprestimoCentavos;
    case "outros":
      return m.outrosCentavos;
  }
}

/** Categoria que o extrator não reconhece (seguro de vida, por exemplo) cai em «Outros descontos». */
const pedacoDaCategoria = (categoria: string): ChavePedaco =>
  CATEGORIAS_CONHECIDAS.has(categoria) ? (categoria as ChavePedaco) : "outros";

/** Gera os códigos de mês `"01"`..`"12"` da faixa sem estourar RangeError quando `de > ate`. */
export function faixaDeMeses(de: string, ate: string): string[] {
  const inicio = parseInt(de, 10);
  const fim = parseInt(ate, 10);
  if (!Number.isFinite(inicio) || !Number.isFinite(fim) || inicio > fim) return [];
  return Array.from({ length: fim - inicio + 1 }, (_, i) => String(inicio + i).padStart(2, "0"));
}

/** Percentuais inteiros que somam 100: piso de cada um e o resto vai para os maiores restos (empate: ordem fixa). */
function percentuaisPeloMaiorResto(valores: number[]): number[] {
  if (valores.some((v) => v < 0)) return valores.map(() => 0);
  const total = valores.reduce((a, b) => a + b, 0);
  if (total <= 0) return valores.map(() => 0);
  const bases = valores.map((v) => Math.floor((v * 100) / total));
  const restos = valores.map((v, i) => ({ i, resto: (v * 100) % total }));
  restos.sort((a, b) => b.resto - a.resto || a.i - b.i);
  let faltam = 100 - bases.reduce((a, b) => a + b, 0);
  for (const { i } of restos) {
    if (faltam <= 0) break;
    bases[i] = (bases[i] ?? 0) + 1;
    faltam -= 1;
  }
  return bases;
}

function rubricasDoPedaco(chave: ChavePedaco, meses: MesDoContrachequeDto[]): RubricaDoPeriodo[] {
  const porNome = new Map<string, { centavos: number; meses: Set<string> }>();
  for (const m of meses) {
    for (const r of m.rubricas) {
      if (pedacoDaCategoria(r.categoria) !== chave) continue;
      const nome = r.nome.trim();
      const atual = porNome.get(nome) ?? { centavos: 0, meses: new Set<string>() };
      atual.centavos += r.valorCentavos;
      atual.meses.add(m.mes);
      porNome.set(nome, atual);
    }
  }
  return [...porNome]
    .map(([nome, { centavos, meses: dosMeses }]) => ({ nome, centavos, meses: dosMeses.size }))
    .sort((a, b) => b.centavos - a.centavos || a.nome.localeCompare(b.nome, "pt-BR"));
}

/**
 * Soma o contracheque do período: `mesesEscolhidos` nulo é o ano todo. A conta de cada mês já veio conferida do Rust;
 * aqui só se soma, se arredonda o percentual e se agrupam as rubricas. `soma` é nula quando nenhum mês do período foi lido.
 */
export function pedacosDoContracheque(
  dto: ContrachequeDoAnoDto,
  mesesEscolhidos: readonly string[] | null,
): { soma: SomaDoContracheque | null; cobertura: CoberturaDoContracheque } {
  const noPeriodo = (mes: string) => mesesEscolhidos === null || mesesEscolhidos.includes(mes);
  const meses = dto.meses.filter((m) => noPeriodo(m.mes));
  const fora = dto.mesesFora.filter((m) => noPeriodo(m.mes));
  const cobertura: CoberturaDoContracheque = { comContracheque: meses.length + fora.length, lidos: meses.length, fora };
  if (meses.length === 0) return { soma: null, cobertura };

  const brutoCentavos = meses.reduce((s, m) => s + m.brutoCentavos, 0);
  const descontosCentavos = meses.reduce((s, m) => s + m.descontosCentavos, 0);
  const liquidoCentavos = meses.reduce((s, m) => s + m.liquidoCentavos, 0);
  const somas = PEDACOS.map((p) => ({ ...p, centavos: meses.reduce((s, m) => s + valorDoPedaco(p.chave, m), 0) }));
  const presentes = somas.filter((p) => p.chave === "liquido" || p.centavos > 0);
  const percentuais =
    liquidoCentavos <= 0 || brutoCentavos <= 0
      ? presentes.map(() => 0)
      : percentuaisPeloMaiorResto(presentes.map((p) => p.centavos));
  const pedacos = presentes.map((p, i) => ({
    ...p,
    percentual: percentuais[i] ?? 0,
    rubricas: p.chave === "liquido" ? [] : rubricasDoPedaco(p.chave, meses),
  }));

  return {
    soma: {
      brutoCentavos,
      descontosCentavos,
      liquidoCentavos,
      pedacos,
    },
    cobertura,
  };
}
