import { formatDuracao } from "@/lib/format";
import type { ConversorTaxas } from "@/hooks/useConversor";
import type {
  AmortizarOuInvestirEntrada,
  AmortizarOuInvestirResultado,
  FinanciamentoEntrada,
  FinanciamentoResultado,
  IdadeDoMilhaoEntrada,
  IdadeDoMilhaoResultado,
  IndependenciaEntrada,
  IndependenciaResultado,
  JurosCompostosEntrada,
  JurosCompostosResultado,
} from "@/types/calculadoras";

/** Prazo até onde Milhão e Independência ficam verdes: 25 anos. */
export const LIMITE_PRAZO_VERDE_MESES = 300;

/** Cada tom tem ícone + palavra na tela; a cor nunca fala sozinha. */
export type TomSelo = "bom" | "atencao" | "ruim" | "neutro";

export interface Selo {
  tom: TomSelo;
  texto: string;
}

/** Entrada e resultado de cada calculadora, pela chave da aba (`?aba=`). */
export interface ContasDoSelo {
  "juros-compostos": [JurosCompostosEntrada, JurosCompostosResultado];
  "sac-price": [FinanciamentoEntrada, FinanciamentoResultado];
  "amortizar-investir": [AmortizarOuInvestirEntrada, AmortizarOuInvestirResultado];
  "idade-do-milhao": [IdadeDoMilhaoEntrada, IdadeDoMilhaoResultado];
  "independencia-financeira": [IndependenciaEntrada, IndependenciaResultado];
  /** Entrada opcional: códigos de moedas envolvidas; exige cotação de todas (exceto BRL). */
  conversor: [readonly string[] | undefined, ConversorTaxas | null];
}

export type CalculadoraComSelo = keyof ContasDoSelo;

function seloJuros(e: JurosCompostosEntrada, r: JurosCompostosResultado): Selo {
  if (e.inicialCentavos + e.aporteCentavos === 0) return { tom: "neutro", texto: "Sem aporte para render" };
  if (e.taxaAnualBp < e.inflacaoAnualBp) return { tom: "ruim", texto: "Rende menos que a inflação" };
  if (r.totalJurosCentavos >= r.totalAportadoCentavos) return { tom: "bom", texto: "Os juros já fazem mais que você" };
  return { tom: "atencao", texto: "Seu esforço ainda é a maior parte" };
}

function seloFinanciamento(r: FinanciamentoResultado): Selo {
  if (r.economiaJurosCentavos === 0 || r.maisVantajoso === "empate") {
    return { tom: "neutro", texto: "Empate: custam o mesmo" };
  }
  return { tom: "bom", texto: r.maisVantajoso === "sac" ? "SAC sai mais barato" : "Price sai mais barato" };
}

function seloAmortizar(e: AmortizarOuInvestirEntrada, r: AmortizarOuInvestirResultado): Selo {
  if (e.valorExtraCentavos === 0) return { tom: "neutro", texto: "Sem dinheiro disponível" };
  if (r.vencedor === "empate") return { tom: "neutro", texto: "Empate" };
  return { tom: "bom", texto: r.vencedor === "amortizar" ? "Amortizar vence" : "Investir vence" };
}

/** Milhão e Independência: mesma régua de prazo, textos próprios. */
function seloPrazo(
  r: { alcancou: boolean; meses: number | null },
  textos: { naoChega: string; jaChegou: string; prefixo: string },
): Selo {
  if (!r.alcancou || r.meses === null) return { tom: "ruim", texto: textos.naoChega };
  if (r.meses === 0) return { tom: "bom", texto: textos.jaChegou };
  const tom = r.meses <= LIMITE_PRAZO_VERDE_MESES ? "bom" : "atencao";
  return { tom, texto: `${textos.prefixo} ${formatDuracao(r.meses)}` };
}

function seloConversor(moedas: readonly string[] | undefined, taxas: ConversorTaxas | null): Selo {
  if (!taxas || Object.keys(taxas.taxas).length === 0) return { tom: "neutro", texto: "Sem cotação agora" };
  // decisão B-CALC-14 de 18/11/2026: não diz "Cotação de DD/MM" quando falta taxa do par/moeda consultado
  if (moedas?.some((codigo) => codigo !== "BRL" && taxas.taxas[codigo] == null)) {
    return { tom: "neutro", texto: "Sem cotação agora" };
  }
  const data = new Date(taxas.obtidoEm).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  return { tom: "neutro", texto: `Cotação de ${data}` };
}

/**
 * Selo da resposta de uma calculadora. A Mesa e a calculadora aberta usam esta
 * mesma função, então nunca divergem. O primeiro critério que casa vence.
 */
export function selo<C extends CalculadoraComSelo>(
  calculadora: C,
  entrada: ContasDoSelo[C][0],
  resultado: ContasDoSelo[C][1],
): Selo {
  // O genérico não estreita no switch; o par entrada/resultado já foi checado na chamada.
  const e = entrada as never;
  const r = resultado as never;
  switch (calculadora) {
    case "juros-compostos":
      return seloJuros(e, r);
    case "sac-price":
      return seloFinanciamento(r);
    case "amortizar-investir":
      return seloAmortizar(e, r);
    case "idade-do-milhao":
      return seloPrazo(r, { naoChega: "Não chega em 80 anos", jaChegou: "Meta já alcançada", prefixo: "Faltam" });
    case "independencia-financeira":
      return seloPrazo(r, { naoChega: "Não chega em 70 anos", jaChegou: "Você já é independente", prefixo: "Chega em" });
    default:
      return seloConversor(e, r);
  }
}
