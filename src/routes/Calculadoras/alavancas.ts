import { formatCentavos, formatDuracao } from "@/lib/format";
import type {
  AmortizarOuInvestirEntrada,
  CalculadoraResposta,
  FinanciamentoEntrada,
  IdadeDoMilhaoEntrada,
  IndependenciaEntrada,
  JurosCompostosEntrada,
} from "@/types/calculadoras";

/** Entrada de cada calculadora com sliders/cenários, pela chave da aba (`?aba=`). O Conversor é linear: não tem. */
export interface EntradasComAlavanca {
  "juros-compostos": JurosCompostosEntrada;
  "sac-price": FinanciamentoEntrada;
  "amortizar-investir": AmortizarOuInvestirEntrada;
  "idade-do-milhao": IdadeDoMilhaoEntrada;
  "independencia-financeira": IndependenciaEntrada;
}

export type CalculadoraComAlavanca = keyof EntradasComAlavanca;

interface CampoAlavanca<E> {
  campo: keyof E & string;
  passo: number;
  /** Menor inteiro aceito pelo Rust; campos positivos levam 1 para o slider não zerar. */
  minimo?: number;
  /** Maior inteiro aceito pelo Rust; impede passar do teto. */
  maximo?: number;
  /** Piso ergonômico da trilha do slider (digitar ainda aceita qualquer inteiro >= minimo). */
  pisoSlider?: number;
  /** Teto ergonômico da trilha do slider (se o usuário digitar acima, a trilha expande até maximo). */
  tetoSlider: number;
}

interface TabelaAlavancas<E> {
  comando: CalculadoraResposta;
  campos: CampoAlavanca<E>[];
}

const MAX_CENTAVOS = 10_000_000_000_000;
const MAX_TAXA_BP = 10_000;
const MAX_MESES = 1_200;

/** Passos e escalas confortáveis dos sliders por calculadora (centavos, pontos-base, meses, anos). */
export const ALAVANCAS: { [C in CalculadoraComAlavanca]: TabelaAlavancas<EntradasComAlavanca[C]> } = {
  "juros-compostos": {
    comando: "juros_compostos",
    campos: [
      { campo: "inicialCentavos", passo: 100_000, maximo: MAX_CENTAVOS, tetoSlider: 20_000_000 },
      { campo: "aporteCentavos", passo: 5_000, maximo: MAX_CENTAVOS, tetoSlider: 500_000 },
      { campo: "taxaAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 2_500 },
      { campo: "meses", passo: 12, minimo: 1, maximo: MAX_MESES, pisoSlider: 12, tetoSlider: 600 },
      { campo: "inflacaoAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 1_500 },
    ],
  },
  "sac-price": {
    comando: "financiamento",
    campos: [
      { campo: "principalCentavos", passo: 1_000_000, minimo: 1, maximo: MAX_CENTAVOS, pisoSlider: 1_000_000, tetoSlider: 200_000_000 },
      { campo: "taxaAnualBp", passo: 25, maximo: MAX_TAXA_BP, tetoSlider: 2_500 },
      { campo: "meses", passo: 12, minimo: 1, maximo: MAX_MESES, pisoSlider: 12, tetoSlider: 420 },
    ],
  },
  "amortizar-investir": {
    comando: "amortizar_ou_investir",
    campos: [
      { campo: "saldoDevedorCentavos", passo: 500_000, minimo: 1, maximo: MAX_CENTAVOS, pisoSlider: 500_000, tetoSlider: 100_000_000 },
      { campo: "taxaDividaAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 2_500 },
      { campo: "meses", passo: 12, minimo: 1, maximo: MAX_MESES, pisoSlider: 12, tetoSlider: 420 },
      { campo: "valorExtraCentavos", passo: 100_000, maximo: MAX_CENTAVOS, tetoSlider: 50_000_000 },
      { campo: "rendimentoAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 2_500 },
      { campo: "aliquotaIrBp", passo: 250, maximo: MAX_TAXA_BP, tetoSlider: 2_750 },
    ],
  },
  "idade-do-milhao": {
    comando: "idade_do_milhao",
    campos: [
      { campo: "idadeAtualAnos", passo: 1, maximo: 120, pisoSlider: 18, tetoSlider: 80 },
      { campo: "patrimonioAtualCentavos", passo: 500_000, maximo: MAX_CENTAVOS, tetoSlider: 50_000_000 },
      { campo: "aporteMensalCentavos", passo: 10_000, maximo: MAX_CENTAVOS, tetoSlider: 1_000_000 },
      { campo: "taxaAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 2_500 },
      { campo: "metaCentavos", passo: 5_000_000, minimo: 1, maximo: MAX_CENTAVOS, pisoSlider: 10_000_000, tetoSlider: 500_000_000 },
      { campo: "inflacaoAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 1_500 },
    ],
  },
  "independencia-financeira": {
    comando: "independencia",
    campos: [
      { campo: "gastoMensalCentavos", passo: 25_000, minimo: 1, maximo: MAX_CENTAVOS, pisoSlider: 100_000, tetoSlider: 3_000_000 },
      { campo: "patrimonioAtualCentavos", passo: 500_000, maximo: MAX_CENTAVOS, tetoSlider: 100_000_000 },
      { campo: "aporteMensalCentavos", passo: 10_000, maximo: MAX_CENTAVOS, tetoSlider: 1_000_000 },
      { campo: "taxaAnualBp", passo: 50, maximo: MAX_TAXA_BP, tetoSlider: 1_500 },
      { campo: "taxaRetiradaBp", passo: 25, minimo: 1, maximo: MAX_TAXA_BP, pisoSlider: 200, tetoSlider: 800 },
    ],
  },
};

/** Ícone + palavra nos Cenários: «ajuda», «atrapalha», «não muda»; «muda» onde a resposta não é boa nem ruim. */
export type SentidoAlavanca = "ajuda" | "atrapalha" | "nao_muda" | "muda";

/** A frase do efeito de um delta (`cenario − atual`) na resposta, por calculadora. */
export function efeito(calculadora: CalculadoraComAlavanca, delta: number): { sentido: SentidoAlavanca; frase: string } {
  const dinheiro = formatCentavos(Math.abs(delta));
  switch (calculadora) {
    case "juros-compostos":
      return delta > 0
        ? { sentido: "ajuda", frase: `termina com ${dinheiro} a mais` }
        : { sentido: "atrapalha", frase: `termina com ${dinheiro} a menos` };
    case "sac-price":
      return { sentido: "muda", frase: `a diferença entre SAC e Price ${delta > 0 ? "cresce" : "cai"} ${dinheiro}` };
    case "amortizar-investir":
      return { sentido: "muda", frase: `pende ${dinheiro} para ${delta > 0 ? "amortizar" : "investir"}` };
    default: {
      // Milhão e Independência respondem em meses: menos é melhor.
      const prazo = formatDuracao(Math.abs(delta));
      return delta < 0
        ? { sentido: "ajuda", frase: `chega ${prazo} antes` }
        : { sentido: "atrapalha", frase: `chega ${prazo} depois` };
    }
  }
}
