import { describe, expect, it } from "vitest";

const fs = (await import("node:fs" as string)) as {
  readdirSync(c: URL, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(c: URL, e: "utf8"): string;
};
const RAIZ = new URL("../", import.meta.url);

function fontes(pasta: URL): URL[] {
  return fs.readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const alvo = new URL(e.name + (e.isDirectory() ? "/" : ""), pasta);
    if (e.isDirectory()) return fontes(alvo);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [alvo] : [];
  });
}
const ARQUIVOS = fontes(RAIZ).map((u) => ({ caminho: u.pathname.split("/src/")[1], texto: fs.readFileSync(u, "utf8") }));

/** Quem pode formatar moeda: o resto passa por `format.ts`, onde mora a máscara da privacidade. Arquivo novo aqui exige decisão escrita. */
const PODEM_FORMATAR_DINHEIRO = new Set(["lib/format.ts", "lib/moedas.ts"]);

describe("guarda dos formatadores de dinheiro", () => {
  it("formatador_de_dinheiro_novo_fora_de_lib_reprova", () => {
    const culpados = ARQUIVOS.filter(
      (a) => !PODEM_FORMATAR_DINHEIRO.has(a.caminho) && /style:\s*["']currency["']|currency:\s*["']/.test(a.texto),
    ).map((a) => a.caminho);
    expect(culpados).toEqual([]);
  });

  it("toLocaleString_de_numero_com_casas_de_dinheiro_so_nos_formatadores_centrais", () => {
    const culpados = ARQUIVOS.filter(
      (a) => !PODEM_FORMATAR_DINHEIRO.has(a.caminho) && /\/\s*100\)\.toLocaleString\(/.test(a.texto),
    ).map((a) => a.caminho);
    expect(culpados).toEqual([]);
  });
});
