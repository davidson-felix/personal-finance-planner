/**
 * Zoom da interface (Ctrl + roda / Ctrl +/−/0), no molde dos navegadores.
 * Aqui só ficam funções puras + persistência. O efeito colateral (IPC com o
 * webview) mora em `hooks/useZoom.ts`.
 */

/** Degraus do Chrome/Edge recortados em 50%–200%: acima disso, a janela mínima (640px) cai abaixo de 320px úteis e o layout quebra. */
export const NIVEIS_ZOOM = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
export const ZOOM_PADRAO = 1;
export const ZOOM_MINIMO: number = NIVEIS_ZOOM[0];
export const ZOOM_MAXIMO: number = NIVEIS_ZOOM[NIVEIS_ZOOM.length - 1];

const CHAVE_ZOOM = "ui:zoom";
/** Folga para comparar floats vindos do localStorage. */
const EPSILON = 0.001;

export type DirecaoZoom = 1 | -1;

/** Próximo degrau a partir de `atual`, mesmo que `atual` não seja um degrau exato. */
export function proximoNivelZoom(atual: number, direcao: DirecaoZoom): number {
  if (direcao === 1) {
    return NIVEIS_ZOOM.find((nivel) => nivel > atual + EPSILON) ?? ZOOM_MAXIMO;
  }
  return [...NIVEIS_ZOOM].reverse().find((nivel) => nivel < atual - EPSILON) ?? ZOOM_MINIMO;
}

/** Aceita número ou string; qualquer coisa inválida vira 100%, e fora da faixa é recortado. */
export function normalizarZoom(valor: unknown): number {
  const numero = typeof valor === "string" && valor.trim() !== "" ? Number(valor) : valor;
  if (typeof numero !== "number" || !Number.isFinite(numero)) return ZOOM_PADRAO;
  return Math.min(ZOOM_MAXIMO, Math.max(ZOOM_MINIMO, numero));
}

export function lerZoomSalvo(): number {
  try {
    return normalizarZoom(localStorage.getItem(CHAVE_ZOOM));
  } catch (erro) {
    console.warn("[zoom] localStorage indisponível; usando 100%", erro);
    return ZOOM_PADRAO;
  }
}

export function salvarZoom(fator: number): void {
  try {
    localStorage.setItem(CHAVE_ZOOM, String(fator));
  } catch (erro) {
    console.warn("[zoom] não foi possível salvar o zoom", erro);
  }
}

export function formatarPercentualZoom(fator: number): string {
  return `${Math.round(fator * 100)}%`;
}
