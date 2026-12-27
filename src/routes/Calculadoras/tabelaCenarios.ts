import { formatCentavos, formatDuracao } from "@/lib/format";
import type { Resposta } from "@/types/calculadoras";
import { type CalculadoraComAlavanca, type EntradasComAlavanca, efeito, type SentidoAlavanca } from "./alavancas";
import type { TipoCampo } from "./useCampo";

/** O número que o Cenário varia: o que você mais controla em cada calculadora (prévia aprovada em 28/10/2026). */
interface DefinicaoCenario<E> {
  campo: keyof E & string;
  tipo: Extract<TipoCampo, "reais" | "anos">;
  /** Rótulo do campo em minúscula, para a frase «E se você mudar o aporte mensal?». */
  nome: string;
  artigo: "o" | "a";
  menos: (valor: number, entrada: E) => number;
  mais: (valor: number, entrada: E) => number;
}

const VALOR_MAXIMO_CENTAVOS = 10_000_000_000_000;

/** Metade arredondada para reais inteiros: «R$ 500,00», nunca «R$ 499,99». */
const metade = (centavos: number) => Math.round(centavos / 200) * 100;

/** Campo em zero não tem dobro: o «mais» vira um exemplo, senão as três colunas seriam iguais. */
const dobroOu = (exemplo: number) => (centavos: number) =>
  Math.min(VALOR_MAXIMO_CENTAVOS, centavos === 0 ? exemplo : centavos * 2);

export const CENARIOS: { [C in CalculadoraComAlavanca]: DefinicaoCenario<EntradasComAlavanca[C]> } = {
  "juros-compostos": { campo: "aporteCentavos", tipo: "reais", nome: "aporte mensal", artigo: "o", menos: metade, mais: dobroOu(50_000) },
  "sac-price": {
    campo: "meses",
    tipo: "anos",
    nome: "prazo",
    artigo: "o",
    menos: (meses) => Math.min(meses, Math.max(12, meses - 120)),
    mais: (meses) => Math.min(1200, meses + 60),
  },
  "amortizar-investir": {
    campo: "valorExtraCentavos",
    tipo: "reais",
    nome: "dinheiro disponível",
    artigo: "o",
    menos: metade,
    mais: (valor, entrada) => Math.min(entrada.saldoDevedorCentavos, dobroOu(1_000_000)(valor)),
  },
  "idade-do-milhao": { campo: "aporteMensalCentavos", tipo: "reais", nome: "aporte mensal", artigo: "o", menos: metade, mais: dobroOu(100_000) },
  "independencia-financeira": {
    campo: "aporteMensalCentavos",
    tipo: "reais",
    nome: "aporte mensal",
    artigo: "o",
    menos: metade,
    mais: dobroOu(100_000),
  },
};

type NomeColuna = "menos" | "atual" | "mais";

const TITULOS: Record<NomeColuna, string> = { menos: "Menos", atual: "Seu número", mais: "Mais" };

export function perguntaCenario(calculadora: CalculadoraComAlavanca): string {
  const { artigo, nome } = CENARIOS[calculadora];
  return `E se você mudar ${artigo} ${nome}?`;
}

/** Menos, o seu número e mais; a coluna que daria o mesmo valor do seu número some. */
export function colunasCenario<C extends CalculadoraComAlavanca>(
  calculadora: C,
  entrada: EntradasComAlavanca[C],
): { nome: NomeColuna; valor: number }[] {
  const definicao = CENARIOS[calculadora] as DefinicaoCenario<EntradasComAlavanca[C]>;
  const atual = entrada[definicao.campo] as number;
  const colunas = [
    { nome: "menos" as const, valor: definicao.menos(atual, entrada) },
    { nome: "atual" as const, valor: atual },
    { nome: "mais" as const, valor: definicao.mais(atual, entrada) },
  ];
  return colunas.filter((c) =>
    c.nome === "atual" ? true : c.nome === "mais" ? c.valor > atual : c.valor < atual,
  );
}

/** O lote que vai ao `calculadora_respostas`: a entrada com o campo de cada coluna, na ordem delas. */
export function loteCenarios<C extends CalculadoraComAlavanca>(calculadora: C, entrada: EntradasComAlavanca[C]): object[] {
  const { campo } = CENARIOS[calculadora];
  return colunasCenario(calculadora, entrada).map((c) => ({ ...entrada, [campo]: c.valor }));
}

export interface ColunaCenario {
  nome: NomeColuna;
  titulo: string;
  /** O inteiro do contrato que «Usar este» escreve no campo. */
  valor: number;
  /** O valor do campo como a tela mostra: «R$ 500,00», «20 anos». */
  campo: string;
  resposta: string;
  /** Diferença para o seu número; `null` na coluna do seu número e quando não dá para comparar. */
  comparacao: { sentido: SentidoAlavanca; texto: string } | null;
  /** O Rust recusou esta variação: sem «Usar este». */
  invalida: boolean;
}

const maiuscula = (texto: string) => texto.charAt(0).toUpperCase() + texto.slice(1);

function textoResposta<C extends CalculadoraComAlavanca>(calculadora: C, entrada: EntradasComAlavanca[C], r: Resposta): string {
  if (r.estado === "invalida") return "Fora do que a conta aceita";
  switch (calculadora) {
    case "idade-do-milhao": {
      if (r.estado === "nao_alcanca" || r.valor === null) return "Não chega em 80 anos";
      if (r.valor === 0) return "Meta já alcançada";
      const idade = (entrada as EntradasComAlavanca["idade-do-milhao"]).idadeAtualAnos * 12 + r.valor;
      return `aos ${formatDuracao(idade)}`;
    }
    case "independencia-financeira":
      if (r.estado === "nao_alcanca" || r.valor === null) return "Não chega em 70 anos";
      return r.valor === 0 ? "Hoje" : `em ${formatDuracao(r.valor)}`;
    case "sac-price":
      return `Economia de ${formatCentavos(r.valor ?? 0)}`;
    case "amortizar-investir": {
      const diferenca = r.valor ?? 0;
      if (diferenca === 0) return "Empate";
      return `${diferenca > 0 ? "Amortizar" : "Investir"} vence por ${formatCentavos(Math.abs(diferenca))}`;
    }
    default:
      return formatCentavos(r.valor ?? 0);
  }
}

function comparar(calculadora: CalculadoraComAlavanca, atual: Resposta, cenario: Resposta): ColunaCenario["comparacao"] {
  if (atual.estado === "invalida" || cenario.estado === "invalida") return null;
  if (atual.estado === "nao_alcanca" && cenario.estado === "ok") return { sentido: "ajuda", texto: "Passa a chegar" };
  if (atual.estado === "ok" && cenario.estado === "nao_alcanca") return { sentido: "atrapalha", texto: "Deixa de chegar" };
  const delta = (cenario.valor ?? 0) - (atual.valor ?? 0);
  if (delta === 0) return { sentido: "nao_muda", texto: "Não muda a resposta" };
  const { sentido, frase } = efeito(calculadora, delta);
  return { sentido, texto: maiuscula(frase) };
}

/**
 * Lê as respostas do lote de `loteCenarios` (feito com esta mesma `entrada`)
 * e monta as colunas. O texto tem dinheiro: montar a cada render, para
 * respeitar «Mostrar valores». Lote de outro tamanho = nenhuma coluna.
 */
export function lerCenarios<C extends CalculadoraComAlavanca>(
  calculadora: C,
  entrada: EntradasComAlavanca[C],
  respostas: readonly Resposta[],
): ColunaCenario[] {
  const { tipo } = CENARIOS[calculadora];
  const colunas = colunasCenario(calculadora, entrada);
  if (respostas.length !== colunas.length) return [];
  const atual = respostas[colunas.findIndex((c) => c.nome === "atual")];
  return colunas.map(({ nome, valor }, i) => ({
    nome,
    titulo: TITULOS[nome],
    valor,
    campo: tipo === "reais" ? formatCentavos(valor) : formatDuracao(valor),
    resposta: textoResposta(calculadora, entrada, respostas[i]),
    comparacao: nome === "atual" ? null : comparar(calculadora, atual, respostas[i]),
    invalida: respostas[i].estado === "invalida",
  }));
}
