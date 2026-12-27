import { describe, expect, it } from "vitest";
import { MOEDAS } from "./moedas";

/**
 * As bandeiras são exibidas a 20×15 px (Conversor e Ticker). Teto por
 * arquivo pra nenhuma voltar a pesar 100+ KB por um brasão invisível
 * nesse tamanho.
 */
const TAMANHO_MAXIMO_BANDEIRA = 30_000;

const BANDEIRAS = import.meta.glob<string>("/public/bandeiras/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

function codigoDoCaminho(caminho: string): string {
  return caminho.slice(caminho.lastIndexOf("/") + 1, -".svg".length);
}

describe("public/bandeiras", () => {
  it("toda moeda do catálogo tem bandeira", () => {
    const codigos = new Set(Object.keys(BANDEIRAS).map(codigoDoCaminho));
    for (const m of MOEDAS) {
      expect(codigos.has(m.codigo), m.codigo).toBe(true);
    }
  });

  it("nenhuma bandeira passa do teto de tamanho", () => {
    for (const [caminho, svg] of Object.entries(BANDEIRAS)) {
      expect(svg.length, caminho).toBeLessThanOrEqual(TAMANHO_MAXIMO_BANDEIRA);
    }
  });

  it("toda bandeira é um SVG com viewBox", () => {
    for (const [caminho, svg] of Object.entries(BANDEIRAS)) {
      expect(svg, caminho).toMatch(/<svg[^>]*viewBox="/);
    }
  });
});
