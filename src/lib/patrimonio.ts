import type { PosicaoComCotacao } from "@/types/domain";

export interface ResumoPatrimonio {
  totalCentavos: number;
  carteiraCentavos: number;
  pendenteCentavos: number;
  posicoesComCotacao: number;
  totalPosicoes: number;
}

/**
 * Patrimônio Total = valor da carteira (soma de `valorAtualCentavosBrl`,
 * mesma lógica de `segmentosAlocacao` em `Carteira.tsx`) menos o que ainda
 * falta pagar no mês (`resumoPendente`, `lib/contas.ts`). Não existe saldo
 * bancário rastreado neste app — pendência em aberto é a única obrigação
 * conhecida, por isso ela reduz o patrimônio em vez de somar. Pode dar
 * negativo (pendência maior que a carteira) — reflete a realidade, não trava
 * em zero.
 */
export function calcularPatrimonio(posicoes: PosicaoComCotacao[], pendenteCentavos: number): ResumoPatrimonio {
  const carteiraCentavos = posicoes.reduce((soma, p) => soma + (p.valorAtualCentavosBrl ?? 0), 0);
  const posicoesComCotacao = posicoes.filter((p) => p.valorAtualCentavosBrl != null).length;

  return {
    totalCentavos: carteiraCentavos - pendenteCentavos,
    carteiraCentavos,
    pendenteCentavos,
    posicoesComCotacao,
    totalPosicoes: posicoes.length,
  };
}
