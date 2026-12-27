import { type NivelDesvio } from "@/lib/desvioMedia";

interface EstiloNivel {
  seta: string;
  rotulo: string;
  /** Rótulo curto da legenda. */
  curto: string;
  cor: string;
}

/** Seta + cor por faixa: a seta simples/dupla repete a intensidade, então a cor nunca é o único canal. */
export const ESTILO_NIVEL: Record<NivelDesvio, EstiloNivel> = {
  "muito-abaixo": { seta: "▼▼", rotulo: "muito abaixo da média", curto: "Muito abaixo", cor: "var(--color-desvio-muito-abaixo)" },
  abaixo: { seta: "▼", rotulo: "abaixo da média", curto: "Abaixo", cor: "var(--color-desvio-abaixo)" },
  "na-media": { seta: "●", rotulo: "na média", curto: "Na média", cor: "var(--color-desvio-na-media)" },
  acima: { seta: "▲", rotulo: "acima da média", curto: "Acima", cor: "var(--color-desvio-acima)" },
  "muito-acima": { seta: "▲▲", rotulo: "muito acima da média", curto: "Muito acima", cor: "var(--color-desvio-muito-acima)" },
};
