import { describe, expect, it } from "vitest";
import { descricaoBuild, rotuloVersao, type InfoBuild } from "./versao";

const LIMPO: InfoBuild = {
  versao: "2.0.0",
  commit: "a1b2c3d",
  dataIso: "2026-09-22T23:40:00.000Z",
  alteracoesPendentes: false,
};

describe("rotuloVersao", () => {
  it("mostra a versão com prefixo v quando o build veio de um commit limpo", () => {
    expect(rotuloVersao(LIMPO)).toBe("v2.0.0");
  });

  it("marca -dev quando o build tinha alterações não commitadas", () => {
    expect(rotuloVersao({ ...LIMPO, alteracoesPendentes: true })).toBe("v2.0.0-dev");
  });
});

describe("descricaoBuild", () => {
  it("junta versão, commit e data do build em pt-BR", () => {
    expect(descricaoBuild(LIMPO)).toBe("v2.0.0 · commit a1b2c3d · build 22/09/2026");
  });

  it("avisa quando o build tinha alterações não commitadas", () => {
    expect(descricaoBuild({ ...LIMPO, alteracoesPendentes: true })).toBe(
      "v2.0.0-dev · commit a1b2c3d · build 22/09/2026 · com alterações não commitadas",
    );
  });

  it("omite o commit quando o build foi feito fora de um repositório git", () => {
    expect(descricaoBuild({ ...LIMPO, commit: null })).toBe("v2.0.0 · build 22/09/2026");
  });
});
