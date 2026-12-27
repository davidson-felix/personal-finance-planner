import { describe, expect, it } from "vitest";

const { readFileSync, existsSync } = (await import("node:fs" as string)) as {
  readFileSync(caminho: URL, codificacao: "utf8"): string;
  existsSync(caminho: URL): boolean;
};

const URL_EXTRATO = new URL("../../routes/Extrato/Extrato.tsx", import.meta.url);
const URL_ANOTACOES = new URL("../../routes/Extrato/Anotacoes/Anotacoes.tsx", import.meta.url);
const URL_ORCAMENTOS = new URL("../../routes/Orcamentos/Orcamentos.tsx", import.meta.url);

const URL_SELETOR_ANTIGO_EXTRATO = new URL("../../routes/Extrato/SeletorPeriodo.tsx", import.meta.url);
const URL_SELETOR_ANTIGO_ANOTACOES = new URL("../../routes/Extrato/Anotacoes/SeletorMesAnotacoes.tsx", import.meta.url);

describe("Guardião de uniformidade do calendário", () => {
  it("Extrato, Anotações e Orçamentos importam SeletorPeriodoCapsula", () => {
    const extrato = readFileSync(URL_EXTRATO, "utf8");
    const anotacoes = readFileSync(URL_ANOTACOES, "utf8");
    const orcamentos = readFileSync(URL_ORCAMENTOS, "utf8");

    expect(extrato).toMatch(/import\s+.*SeletorPeriodoCapsula/);
    expect(anotacoes).toMatch(/import\s+.*SeletorPeriodoCapsula/);
    expect(orcamentos).toMatch(/import\s+.*SeletorPeriodoCapsula/);
  });

  it("nenhuma tela usa o SeletorPeriodo antigo nem SeletorMesAnotacoes", () => {
    expect(existsSync(URL_SELETOR_ANTIGO_EXTRATO)).toBe(false);
    expect(existsSync(URL_SELETOR_ANTIGO_ANOTACOES)).toBe(false);

    const extrato = readFileSync(URL_EXTRATO, "utf8");
    const anotacoes = readFileSync(URL_ANOTACOES, "utf8");
    const orcamentos = readFileSync(URL_ORCAMENTOS, "utf8");

    expect(extrato).not.toMatch(/SeletorPeriodo['"]|SeletorMesAnotacoes/);
    expect(anotacoes).not.toMatch(/SeletorPeriodo['"]|SeletorMesAnotacoes/);
    expect(orcamentos).not.toMatch(/SeletorPeriodo['"]|SeletorMesAnotacoes/);
  });

  it("nenhuma das três telas usa Select de mês no cabeçalho", () => {
    const extrato = readFileSync(URL_EXTRATO, "utf8");
    const anotacoes = readFileSync(URL_ANOTACOES, "utf8");
    const orcamentos = readFileSync(URL_ORCAMENTOS, "utf8");

    expect(extrato).not.toMatch(/<Select\s+.*(?:mes|periodo)/i);
    expect(anotacoes).not.toMatch(/<Select\s+.*(?:mes|periodo)/i);
    expect(orcamentos).not.toMatch(/<Select\s+.*(?:mes|periodo)/i);
  });
});
