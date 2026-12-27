import { describe, expect, it } from "vitest";
import { brParaIso, expandirAnoData, isoParaBr, mascararData } from "./caixa";

describe("datas da caixa", () => {
  it("ISO vira DD/MM/AAAA", () => {
    expect(isoParaBr("2026-10-09")).toBe("09/10/2026");
    expect(isoParaBr(null)).toBe("");
  });
  it("DD/MM/AAAA vira ISO e data impossível vira null", () => {
    expect(brParaIso("09/10/2026")).toBe("2026-10-09");
    expect(brParaIso("31/02/2026")).toBeNull();
    expect(brParaIso("9/10/26")).toBeNull();
    expect(brParaIso("")).toBeNull();
  });
  it("aceita ano com 2 dígitos e recusa data impossível", () => {
    expect(brParaIso("09/10/26")).toBe("2026-10-09");
    expect(brParaIso("31/02/26")).toBeNull();
  });
  it("aceita ano bissexto e recusa 29/02 fora dele", () => {
    expect(brParaIso("29/02/2028")).toBe("2028-02-29");
    expect(brParaIso("29/02/2026")).toBeNull();
  });
  it("ida e volta preserva a data", () => {
    expect(brParaIso(isoParaBr("2026-01-31"))).toBe("2026-01-31");
  });
});

describe("mascararData", () => {
  it("formata 6 dígitos como DD/MM/AA", () => {
    expect(mascararData("091026")).toBe("09/10/26");
  });
  it("formata 8 dígitos como DD/MM/AAAA", () => {
    expect(mascararData("09102026")).toBe("09/10/2026");
  });
  it("formata 4 dígitos como DD/MM", () => {
    expect(mascararData("0910")).toBe("09/10");
  });
  it("mantém até 2 dígitos sem barra", () => {
    expect(mascararData("09")).toBe("09");
  });
  it("ignora letras", () => {
    expect(mascararData("09a10b26")).toBe("09/10/26");
  });
  it("corta em 8 dígitos", () => {
    expect(mascararData("09102026999")).toBe("09/10/2026");
  });
  it("apagar uma barra ('09/1' -> backspace) não trava a digitação", () => {
    expect(mascararData("09/1")).toBe("09/1");
    expect(mascararData("09/")).toBe("09");
  });
});

describe("expandirAnoData", () => {
  it("expande 09/10/26 para 09/10/2026", () => {
    expect(expandirAnoData("09/10/26")).toBe("09/10/2026");
  });
  it("mantém 09/10/2026 inalterada", () => {
    expect(expandirAnoData("09/10/2026")).toBe("09/10/2026");
  });
  it("mantém data incompleta inalterada", () => {
    expect(expandirAnoData("09/10")).toBe("09/10");
    expect(expandirAnoData("09")).toBe("09");
    expect(expandirAnoData("")).toBe("");
    expect(expandirAnoData("09/10/2")).toBe("09/10/2");
  });
});
