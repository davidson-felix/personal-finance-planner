// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ajudaDeFraseLigada, definirAjudaDeFrase } from "./ajudaDeFrase";

describe("ajudaDeFrase", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("retorna true por padrão quando a chave não existe no localStorage", () => {
    expect(ajudaDeFraseLigada()).toBe(true);
  });

  it("retorna false quando localStorage tem '0' ou 'false'", () => {
    localStorage.setItem("protecao:ajuda-de-frase", "0");
    expect(ajudaDeFraseLigada()).toBe(false);

    localStorage.setItem("protecao:ajuda-de-frase", "false");
    expect(ajudaDeFraseLigada()).toBe(false);
  });

  it("retorna true quando localStorage tem '1'", () => {
    localStorage.setItem("protecao:ajuda-de-frase", "1");
    expect(ajudaDeFraseLigada()).toBe(true);
  });

  it("grava a preferência no localStorage ao chamar definirAjudaDeFrase", () => {
    definirAjudaDeFrase(false);
    expect(localStorage.getItem("protecao:ajuda-de-frase")).toBe("0");
    expect(ajudaDeFraseLigada()).toBe(false);

    definirAjudaDeFrase(true);
    expect(localStorage.getItem("protecao:ajuda-de-frase")).toBe("1");
    expect(ajudaDeFraseLigada()).toBe(true);
  });

  it("vale o padrão true quando localStorage.getItem lança exceção", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Acesso negado");
    });
    expect(ajudaDeFraseLigada()).toBe(true);
  });

  it("não lança exceção quando localStorage.setItem falha", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => definirAjudaDeFrase(false)).not.toThrow();
  });
});
