/** Nome do evento do Rust (`janela::snap::EVENTO_FRONT`); `janelaSnap.test.ts` trava os dois lados. */
export const EVENTO_SNAP = "janela:snap";

export type SinalSnap = "enter" | "leave" | "down" | "click";

export interface RetanguloFisico {
  x: number;
  y: number;
  largura: number;
  altura: number;
}

/** Caixa do botão (CSS px, relativa à janela) → pixels físicos da área cliente. `dpr` já inclui DPI e zoom. */
export function retanguloFisico(
  caixa: { left: number; top: number; width: number; height: number },
  dpr: number,
): RetanguloFisico {
  return {
    x: Math.round(caixa.left * dpr),
    y: Math.round(caixa.top * dpr),
    largura: Math.round(caixa.width * dpr),
    altura: Math.round(caixa.height * dpr),
  };
}

export function mesmoRetangulo(a: RetanguloFisico | null, b: RetanguloFisico): boolean {
  return a !== null && a.x === b.x && a.y === b.y && a.largura === b.largura && a.altura === b.altura;
}
