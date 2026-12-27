// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marcarBloqueado, marcarDesbloqueado, precisaTravar, registrarAtividade } from "./trava";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn(async () => undefined) }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const MINUTOS = 15;
const INICIO = new Date(2026, 9, 10, 9, 0, 0).getTime();

function passados(ms: number) {
  vi.setSystemTime(INICIO + ms);
}

describe("precisaTravar", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(INICIO);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("trava quando a sessão nunca foi desbloqueada", () => {
    expect(precisaTravar(MINUTOS)).toBe(true);
  });

  it("não trava com exatamente 15 min parado", () => {
    marcarDesbloqueado();
    passados(15 * 60_000);
    expect(precisaTravar(MINUTOS)).toBe(false);
  });

  it("trava 1 ms depois dos 15 min parado", () => {
    marcarDesbloqueado();
    passados(15 * 60_000 + 1);
    expect(precisaTravar(MINUTOS)).toBe(true);
  });

  it.each([1, 5, 15])("trava_com_%i_minutos_na_fronteira_exata", (minutos) => {
    marcarDesbloqueado();
    passados(minutos * 60_000);
    expect(precisaTravar(minutos)).toBe(false);
    passados(minutos * 60_000 + 1);
    expect(precisaTravar(minutos)).toBe(true);
  });

  it("trava logo depois de marcarBloqueado, mesmo com atividade recente", () => {
    marcarDesbloqueado();
    marcarBloqueado();
    expect(precisaTravar(MINUTOS)).toBe(true);
  });

  it("trava quando está desbloqueada mas sem atividade gravada", () => {
    sessionStorage.setItem("trava:desbloqueado", "1");
    expect(precisaTravar(MINUTOS)).toBe(true);
  });

  it("registrarAtividade conta o prazo de novo a partir dela", () => {
    marcarDesbloqueado();
    passados(10 * 60_000);
    registrarAtividade();

    passados(25 * 60_000);
    expect(precisaTravar(MINUTOS)).toBe(false);
    passados(25 * 60_000 + 1);
    expect(precisaTravar(MINUTOS)).toBe(true);
  });

  describe("com_inatividade_desligada_so_trava_ao_abrir (T-F10)", () => {
    it("desbloqueada e parada uma hora, não trava", () => {
      marcarDesbloqueado();
      passados(60 * 60_000);
      expect(precisaTravar(null)).toBe(false);
    });

    it("nunca desbloqueada nesta sessão, trava", () => {
      expect(precisaTravar(null)).toBe(true);
    });

    it("depois de marcarBloqueado, trava", () => {
      marcarDesbloqueado();
      marcarBloqueado();
      expect(precisaTravar(null)).toBe(true);
    });
  });

  describe("fail-closed em caso de timestamp corrompido ou inválido (B-BLQ-3)", () => {
    it("com a atividade gravada ilegível, trava imediatamente", () => {
      marcarDesbloqueado();
      sessionStorage.setItem("trava:ultima-atividade", "lixo");
      expect(precisaTravar(MINUTOS)).toBe(true);
    });

    it("com a atividade zerada ou negativa, trava imediatamente", () => {
      marcarDesbloqueado();
      sessionStorage.setItem("trava:ultima-atividade", "0");
      expect(precisaTravar(MINUTOS)).toBe(true);
      sessionStorage.setItem("trava:ultima-atividade", "-1");
      expect(precisaTravar(MINUTOS)).toBe(true);
    });

    it("com a atividade gravada 1 h no futuro", () => {
      marcarDesbloqueado();
      sessionStorage.setItem("trava:ultima-atividade", String(INICIO + 60 * 60_000));
      expect(precisaTravar(MINUTOS)).toBe(false);
    });

    it("trava (fail-closed) quando atividade é Infinity/1e999 ou minutosAutoTrava não é finito positivo (B2-BLQ-3)", () => {
      marcarDesbloqueado();
      sessionStorage.setItem("trava:ultima-atividade", "Infinity");
      expect(precisaTravar(MINUTOS)).toBe(true);
      sessionStorage.setItem("trava:ultima-atividade", "1e999");
      expect(precisaTravar(MINUTOS)).toBe(true);
      sessionStorage.setItem("trava:ultima-atividade", "-Infinity");
      expect(precisaTravar(MINUTOS)).toBe(true);

      marcarDesbloqueado();
      expect(precisaTravar(Number.NaN)).toBe(true);
      expect(precisaTravar(Number.POSITIVE_INFINITY)).toBe(true);
      expect(precisaTravar(Number.NEGATIVE_INFINITY)).toBe(true);
      expect(precisaTravar(0)).toBe(true);
      expect(precisaTravar(-5)).toBe(true);
    });
  });
});

describe("marcarBloqueado avisa o Rust", () => {
  beforeEach(() => {
    sessionStorage.clear();
    invokeCommandMock.mockClear();
  });

  it("chama seguranca_travar: a trava não pode existir só na tela", () => {
    marcarDesbloqueado();
    marcarBloqueado();
    expect(invokeCommandMock).toHaveBeenCalledWith("seguranca_travar");
  });

  it("se o aviso ao Rust falha, tenta de novo uma vez", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("fora do ar"));
    marcarBloqueado();
    await Promise.resolve();
    await Promise.resolve();
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
  });

  it("não insiste além da segunda tentativa", async () => {
    invokeCommandMock.mockRejectedValue(new Error("fora do ar"));
    marcarBloqueado();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(undefined);
  });

  it("falha do Rust ao travar não derruba a tela de bloqueio", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("fora do ar"));
    expect(() => marcarBloqueado()).not.toThrow();
    await Promise.resolve();
    expect(precisaTravar(MINUTOS)).toBe(true);
  });
});
