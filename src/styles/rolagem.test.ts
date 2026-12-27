import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

// Mesma leitura de disco de theme.test.ts (`?raw` de .css chega vazio no Vitest).
const { readFileSync } = (await import("node:fs" as string)) as { readFileSync(caminho: URL, codificacao: "utf8"): string };
const TEMA = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
const TAILWIND = readFileSync(new URL("../../node_modules/tailwindcss/index.css", import.meta.url), "utf8");

describe("rolagem sem barras (theme.css)", () => {
  it("esconde a barra em todo elemento sem desligar a rolagem", () => {
    expect(TEMA).toMatch(/\*\s*\{\s*scrollbar-width:\s*none;\s*\}/);
    expect(TEMA).toMatch(/\*::-webkit-scrollbar\s*\{\s*display:\s*none;\s*\}/);
  });

  it("nunca religa a barra", () => {
    expect(TEMA).not.toMatch(/scrollbar-width:\s*(auto|thin)/);
    expect(TEMA).not.toMatch(/::-webkit-scrollbar[^{]*\{[^}]*display:\s*(block|initial)/);
  });

  it(".fade-rolagem é guiado pela rolagem, nos dois eixos de borda", () => {
    expect(TEMA).toMatch(/\.fade-rolagem\s*\{/);
    expect(TEMA).toMatch(/animation-timeline:\s*scroll\(self block\),\s*scroll\(self block\)/);
    expect(TEMA).toMatch(/@property --fade-topo/);
    expect(TEMA).toMatch(/@property --fade-base/);
  });

  it("prefers-reduced-motion não mata o esmaecer (duração `auto` vence o 0.01ms global)", () => {
    expect(TEMA).toMatch(/\.fade-rolagem\s*\{\s*animation-duration:\s*auto\s*!important/);
  });

  it("define a margem lateral única das telas", () => {
    expect(TEMA).toMatch(/--pagina-gutter:\s*clamp\(/);
    expect(TEMA).toMatch(/\.pagina\s*\{/);
  });

  it("compila no Tailwind e as regras sobrevivem ao build", async () => {
    const compilado = await compile(TEMA, {
      base: "src/styles",
      loadStylesheet: async (id: string, base: string) => ({ path: id, base, content: id === "tailwindcss" ? TAILWIND : "" }),
    });
    const css = compilado.build([]);
    expect(css).toContain("scrollbar-width: none");
    expect(css).toContain(".fade-rolagem");
    expect(css).toContain(".pagina");
  });
});
