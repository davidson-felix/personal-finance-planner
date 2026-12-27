import { describe, expect, it } from "vitest";

const fs = (await import("node:fs" as string)) as {
  readdirSync(c: URL): string[];
  readFileSync(c: URL, e: "utf8"): string;
};

const PASTAS = [new URL("./", import.meta.url), new URL("../../components/proxima-acao/", import.meta.url)];
const ARQUIVOS = PASTAS.flatMap((pasta) =>
  fs
    .readdirSync(pasta)
    .filter((nome) => /\.tsx$/.test(nome) && !/\.test\.tsx$/.test(nome))
    .map((nome) => ({ nome, texto: fs.readFileSync(new URL(nome, pasta), "utf8") })),
);

const ARQUIVOS_VISAO_GERAL = [
  "../../components/ticker/TickerBar.tsx",
  "./VisaoGeral.tsx",
  "../../components/ticker/FraseDoDiaBanner.tsx",
  "../../components/proxima-acao/ProximaAcaoCard.tsx",
  "../../components/layout/AppShell.tsx",
].map((caminho) => ({
  caminho,
  texto: fs.readFileSync(new URL(caminho, import.meta.url), "utf8"),
}));

describe("tokens da Visão Geral", () => {
  // decisão D-VG-15 de 03/11: o tamanho de rótulo da aba vem do token `--text-rotulo`, não de px solto.
  it("nenhum arquivo da aba usa text-[13px]", () => {
    expect(ARQUIVOS.length).toBeGreaterThan(5);
    expect(ARQUIVOS.filter((a) => a.texto.includes("text-[13px]")).map((a) => a.nome)).toEqual([]);
  });

  it("nenhum dos cinco arquivos da Visão Geral usa medida literal em classe Tailwind", () => {
    expect(ARQUIVOS_VISAO_GERAL).toHaveLength(5);
    const regexMedidaLiteral = /-\[\d[\d.]*(px|rem|em)\]/;
    expect(regexMedidaLiteral.test("rounded-[var(--radius-card)]")).toBe(false);
    expect(regexMedidaLiteral.test("transition-[width]")).toBe(false);
    expect(regexMedidaLiteral.test("gap-[18px]")).toBe(true);
    expect(regexMedidaLiteral.test("text-[0.9375rem]")).toBe(true);

    const violacoes = ARQUIVOS_VISAO_GERAL.filter((a) => regexMedidaLiteral.test(a.texto)).map(
      (a) => a.caminho,
    );
    expect(violacoes).toEqual([]);
  });
});
