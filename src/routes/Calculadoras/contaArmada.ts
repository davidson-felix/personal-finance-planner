/**
 * «Entender a conta»: a resposta armada como no papel, em funções puras sobre
 * o resultado do Rust (e a entrada que o gerou). Só soma e subtração, para a
 * pessoa refazer de cabeça; cada «igual» bate com o acumulado das linhas acima.
 */
import type {
  AmortizarOuInvestirEntrada,
  AmortizarOuInvestirResultado,
  FinanciamentoEntrada,
  FinanciamentoResultado,
  IdadeDoMilhaoEntrada,
  IdadeDoMilhaoResultado,
  IndependenciaEntrada,
  IndependenciaResultado,
  JurosCompostosResultado,
} from "@/types/calculadoras";

/** Sem operador = a primeira linha da conta. */
export type Operador = "mais" | "menos" | "igual";

interface LinhaConta {
  operador?: Operador;
  rotulo: string;
  centavos: number;
}

export interface ContaArmada {
  titulo: string;
  linhas: LinhaConta[];
}

const linha = (rotulo: string, centavos: number, operador?: Operador): LinhaConta => ({ operador, rotulo, centavos });

export function contaJuros(r: JurosCompostosResultado): ContaArmada[] {
  return [
    {
      titulo: "De onde vem o saldo",
      linhas: [
        linha("Você coloca", r.totalAportadoCentavos),
        linha("Os juros fazem", r.totalJurosCentavos, "mais"),
        // «Saldo», não «Saldo ao final»: esse já é o título da resposta, logo acima.
        linha("Saldo", r.saldoFinalCentavos, "igual"),
        linha("A inflação come", r.perdaInflacaoCentavos, "menos"),
        linha("Em dinheiro de hoje", r.saldoRealCentavos, "igual"),
      ],
    },
  ];
}

export function contaSacPrice(r: FinanciamentoResultado, entrada: FinanciamentoEntrada | null): ContaArmada[] {
  const priceVence = r.maisVantajoso === "price";
  const [maior, menor] = priceVence
    ? [linha("Juros no SAC", r.sac.totalJurosCentavos), linha("Juros no Price", r.price.totalJurosCentavos, "menos")]
    : [linha("Juros no Price", r.price.totalJurosCentavos), linha("Juros no SAC", r.sac.totalJurosCentavos, "menos")];
  const vencedor = priceVence ? r.price : r.sac;
  const nome = priceVence ? "Price" : "SAC";
  const financiado = entrada?.principalCentavos ?? vencedor.totalPagoCentavos - vencedor.totalJurosCentavos;
  return [
    {
      titulo: "Quanto a escolha economiza",
      linhas: [maior, menor, linha(r.maisVantajoso === "empate" ? "Diferença" : `Economia com ${nome}`, r.economiaJurosCentavos, "igual")],
    },
    {
      titulo: `Quanto você paga no ${nome}`,
      linhas: [
        linha("Valor financiado", financiado),
        linha(`Juros no ${nome}`, vencedor.totalJurosCentavos, "mais"),
        linha("Total pago", vencedor.totalPagoCentavos, "igual"),
      ],
    },
  ];
}

export function contaAmortizar(
  r: AmortizarOuInvestirResultado,
  entrada: AmortizarOuInvestirEntrada | null,
): ContaArmada[] {
  const economia = linha("Juros que deixa de pagar", r.economiaJurosCentavos);
  const ganho = linha("Ganho investindo", r.ganhoInvestindoCentavos);
  const investirVence = r.vencedor === "investir";
  const vantagem: ContaArmada = {
    titulo: "A vantagem de quem vence",
    linhas: [
      investirVence ? ganho : economia,
      { ...(investirVence ? economia : ganho), operador: "menos" },
      linha(r.vencedor === "empate" ? "Diferença" : "Vantagem", r.diferencaCentavos, "igual"),
    ],
  };
  if (!entrada) return [vantagem];
  return [
    vantagem,
    {
      titulo: "O ganho investindo",
      linhas: [
        linha("O dinheiro rende", r.investimento.brutoCentavos - entrada.valorExtraCentavos),
        linha("Imposto de renda", r.investimento.irCentavos, "menos"),
        linha("Ganho investindo", r.ganhoInvestindoCentavos, "igual"),
      ],
    },
  ];
}

export function contaMilhao(r: IdadeDoMilhaoResultado, entrada: IdadeDoMilhaoEntrada | null): ContaArmada[] {
  // O Rust conta o patrimônio de hoje dentro do total aportado.
  const rendimento = linha("Rendimento", r.saldoFinalCentavos - r.totalAportadoCentavos, "mais");
  const total = linha(r.alcancou ? "Patrimônio ao chegar" : "Patrimônio em 80 anos", r.saldoFinalCentavos, "igual");
  const inicio = entrada
    ? [
        linha("Patrimônio de hoje", entrada.patrimonioAtualCentavos),
        linha("Seus aportes", r.totalAportadoCentavos - entrada.patrimonioAtualCentavos, "mais"),
      ]
    : [linha("Você coloca", r.totalAportadoCentavos)];
  return [{ titulo: "De onde vem o patrimônio", linhas: [...inicio, rendimento, total] }];
}

export function contaIndependencia(r: IndependenciaResultado, entrada: IndependenciaEntrada | null): ContaArmada[] {
  if (!entrada) return [];
  const contas: ContaArmada[] = [];
  // Quem já passou da meta não vê «falta»: a conta daria negativa.
  if (entrada.patrimonioAtualCentavos < r.numeroMagicoCentavos) {
    contas.push({
      titulo: "Quanto falta juntar",
      linhas: [
        linha("Número mágico", r.numeroMagicoCentavos),
        linha("Patrimônio de hoje", entrada.patrimonioAtualCentavos, "menos"),
        linha("Falta juntar", r.numeroMagicoCentavos - entrada.patrimonioAtualCentavos, "igual"),
      ],
    });
  }
  if (r.rendaPassivaAtualCentavos < entrada.gastoMensalCentavos) {
    contas.push({
      titulo: "Quanto a renda de hoje cobre",
      linhas: [
        linha("Seu gasto do mês", entrada.gastoMensalCentavos),
        linha("Renda passiva de hoje", r.rendaPassivaAtualCentavos, "menos"),
        linha("Falta cobrir por mês", entrada.gastoMensalCentavos - r.rendaPassivaAtualCentavos, "igual"),
      ],
    });
  }
  return contas;
}
