import { describe, expect, it } from "vitest";

const fs = (await import("node:fs" as string)) as {
  readFileSync(c: URL, e: "utf8"): string;
  readdirSync(c: URL): string[];
};
const PASTA = new URL("../routes/Orcamentos/", import.meta.url);

/** Telas da aba (sem os testes): o plano-redesenho-orcamentos.md §3.4 e §3.5 manda usar só tokens. */
const ARQUIVOS = fs.readdirSync(PASTA).filter((nome) => nome.endsWith(".tsx") && !nome.includes(".test."));

/** Valor solto em classe: medida ou variável entre colchetes, ou cor em hex. */
const VALOR_SOLTO = /\[[^\]]*(px|rem|var\(|#[0-9a-fA-F]{3})/;
/** `fg-subtle` reprova texto (4,5:1) e ícone com função (3:1); só ícone decorativo (`aria-hidden`) pode usá-lo. */
const SUBTLE_EM_TEXTO = (linha: string) => linha.includes("fg-subtle") && !linha.includes("aria-hidden");

function achados(texto: string): string[] {
  return texto
    .split("\n")
    .flatMap((linha, i) => (VALOR_SOLTO.test(linha) || SUBTLE_EM_TEXTO(linha) ? [`${i + 1}: ${linha.trim()}`] : []));
}

describe("tokens e contraste da aba Orçamentos (item 9)", () => {
  it("acha as telas da aba", () => {
    expect(ARQUIVOS).toEqual(expect.arrayContaining(["Orcamentos.tsx", "ListaVencimentos.tsx", "TopoOrcamento.tsx"]));
  });

  it.each(ARQUIVOS)("%s não tem valor solto nem fg-subtle em texto", (arquivo) => {
    expect(achados(fs.readFileSync(new URL(arquivo, PASTA), "utf8"))).toEqual([]);
  });

  it("o guarda acusa um arquivo ruim e deixa passar o ícone decorativo", () => {
    expect(achados('<div className="rounded-[var(--radius-card)]" />')).toHaveLength(1);
    expect(achados('<p className="pr-[1.1875rem]" />')).toHaveLength(1);
    expect(achados('<span className="text-fg-subtle">—</span>')).toHaveLength(1);
    expect(achados('<UploadCloud className="size-6 text-fg-subtle" aria-hidden="true" />')).toEqual([]);
    expect(achados('<div className="rounded-card text-fg-muted" />')).toEqual([]);
  });
});
