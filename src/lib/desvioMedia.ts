/**
 * Quanto o gasto de um mês se afasta da média, em cinco faixas simétricas:
 *
 *   muito abaixo  ≤ −20%  |  abaixo  −20%…−5%  |  na média  −5%…+5%
 *   acima  +5%…+20%       |  muito acima  ≥ +20%
 *
 * ±5% absorve a oscilação normal de conta de consumo (luz, água); ±20% é o
 * mês que foge do padrão e merece olhar. A classificação usa a razão exata;
 * o `pct` devolvido é só para exibição (inteiro, sem sinal).
 */
export type NivelDesvio = "muito-abaixo" | "abaixo" | "na-media" | "acima" | "muito-acima";

const LIMIAR_NA_MEDIA_PCT = 5;
const LIMIAR_MUITO_PCT = 20;

export interface Desvio {
  nivel: NivelDesvio;
  /** |valor − média| / média, em % inteiro arredondado. */
  pct: number;
}

export function classificarDesvio(valor: number, media: number | null): Desvio | null {
  if (media == null || media <= 0) return null;
  const desvioPct = ((valor - media) * 100) / media;
  return { nivel: nivelDe(desvioPct), pct: Math.round(Math.abs(desvioPct)) };
}

function nivelDe(desvioPct: number): NivelDesvio {
  if (desvioPct <= -LIMIAR_MUITO_PCT) return "muito-abaixo";
  if (desvioPct <= -LIMIAR_NA_MEDIA_PCT) return "abaixo";
  if (desvioPct < LIMIAR_NA_MEDIA_PCT) return "na-media";
  if (desvioPct < LIMIAR_MUITO_PCT) return "acima";
  return "muito-acima";
}
