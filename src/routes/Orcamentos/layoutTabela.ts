import type { CSSProperties } from "react";
import { Check, CircleAlert, Equal, Gauge, Minus, type LucideIcon } from "lucide-react";
import type { StatusOrcamento } from "@/lib/orcamento";

/** Dia · categoria e estado · gasto · meta · disponível. Um lugar só para as larguras (§3.4). */
export const COLUNAS: CSSProperties = {
  gridTemplateColumns: "3rem minmax(0, 1fr) minmax(7rem, auto) minmax(8rem, auto) minmax(8rem, auto)",
};

/** Três primeiras colunas (botão da linha), mantendo alinhamento com `COLUNAS`. */
export const COLUNAS_PRINCIPAL: CSSProperties = {
  gridTemplateColumns: "3rem minmax(0, 1fr) minmax(7rem, auto)",
};

/** §3.3: cor só no ícone; o rótulo diz o estado para quem não distingue a cor. */
export const ESTADO: Record<StatusOrcamento, { icone: LucideIcon; cor: string; rotulo: string }> = {
  estourou: { icone: CircleAlert, cor: "text-negative", rotulo: "Passou da meta" },
  limite: { icone: Equal, cor: "text-fg-muted", rotulo: "No limite da meta" },
  alerta: { icone: Gauge, cor: "text-warning", rotulo: "Perto do limite" },
  ok: { icone: Check, cor: "text-positive", rotulo: "Dentro da meta" },
  sem: { icone: Minus, cor: "text-fg-muted", rotulo: "Sem meta" },
};
