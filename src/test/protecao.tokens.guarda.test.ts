import { describe, expect, it } from "vitest";

const fs = (await import("node:fs" as string)) as { readFileSync(c: URL, e: "utf8"): string };
const RAIZ = new URL("../", import.meta.url);

/** Arquivos da Proteção que o P8 §2 manda manter só com tokens. A `Titlebar.tsx` e o botão de maximizar entram com o item 2 do. */
const ARQUIVOS = [
  "routes/Configuracoes/SecaoProtecao.tsx",
  "routes/Configuracoes/LinhaCamada.tsx",
  "routes/Configuracoes/PinInline.tsx",
  "components/layout/Titlebar.tsx",
  "components/layout/BotaoMaximizar.tsx",
  "components/layout/AtalhosGlobais.tsx",
];

/** `fg-subtle` falha o contraste em texto; o resto é cor, tamanho ou sombra fora da escala do tema. */
const VALOR_SOLTO = /fg-subtle|amber-|emerald-|text-\[11px\]|shadow-\[|bg-\[#|white\/\[|outline-cta|ring-cta/;

describe("tokens da Proteção (T-UX28)", () => {
  it.each(ARQUIVOS)("%s não tem valor solto", (arquivo) => {
    const texto = fs.readFileSync(new URL(arquivo, RAIZ), "utf8");
    const achados = texto.split("\n").flatMap((linha, i) => (VALOR_SOLTO.test(linha) ? [`${i + 1}: ${linha.trim()}`] : []));

    expect(achados).toEqual([]);
  });

  it("o guarda acusa um arquivo ruim", () => {
    expect(VALOR_SOLTO.test('<span className="text-[11px] text-fg-subtle" />')).toBe(true);
    expect(VALOR_SOLTO.test('<span className="text-xs text-fg-muted" />')).toBe(false);
  });
});
