import type { DecomposicaoContracheque } from "@/hooks/useCaixaEntrada";

export interface LinhaDaDecomposicao {
  rotulo: string;
  centavos: number;
  destaque: boolean;
}

/** Bruto, descontos e as categorias com valor; vazio quando o extrator não leu bruto nem descontos. */
export function linhasDoBruto(d: DecomposicaoContracheque | null | undefined): LinhaDaDecomposicao[] {
  if (!d || (d.brutoCentavos === null && d.descontosCentavos === null)) return [];
  const linhas: LinhaDaDecomposicao[] = [];
  if (d.brutoCentavos !== null) linhas.push({ rotulo: "Bruto", centavos: d.brutoCentavos, destaque: true });
  if (d.descontosCentavos !== null) {
    linhas.push({ rotulo: "Descontos", centavos: d.descontosCentavos, destaque: true });
  }
  const categorias: [string, number][] = [
    ["Saúde", d.saudeCentavos],
    ["Empréstimos", d.emprestimoCentavos],
    ["Previdência", d.previdenciaCentavos],
    ["Imposto de renda", d.impostoCentavos],
  ];
  for (const [rotulo, centavos] of categorias) {
    if (centavos > 0) linhas.push({ rotulo: `· ${rotulo}`, centavos, destaque: false });
  }
  return linhas;
}
