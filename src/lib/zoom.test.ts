// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { lerZoomSalvo, normalizarZoom, proximoNivelZoom, salvarZoom } from "./zoom";

describe("proximoNivelZoom", () => {
  it("sobe e desce um degrau a partir de 100%", () => {
    expect(proximoNivelZoom(1, 1)).toBe(1.1);
    expect(proximoNivelZoom(1, -1)).toBe(0.9);
  });

  it("para nos limites de 50% e 200%", () => {
    expect(proximoNivelZoom(2, 1)).toBe(2);
    expect(proximoNivelZoom(0.5, -1)).toBe(0.5);
  });

  it("encaixa num degrau quando o valor atual está entre dois", () => {
    expect(proximoNivelZoom(1.05, 1)).toBe(1.1);
    expect(proximoNivelZoom(1.05, -1)).toBe(1);
  });
});

describe("normalizarZoom", () => {
  it("aceita string numérica e recorta fora da faixa", () => {
    expect(normalizarZoom("1.25")).toBe(1.25);
    expect(normalizarZoom(5)).toBe(2);
    expect(normalizarZoom(0.1)).toBe(0.5);
  });

  it("volta a 100% para valor ausente ou inválido", () => {
    expect(normalizarZoom(null)).toBe(1);
    expect(normalizarZoom("abc")).toBe(1);
    expect(normalizarZoom("")).toBe(1);
  });
});

describe("persistência do zoom", () => {
  beforeEach(() => localStorage.clear());

  it("retorna 100% quando nada foi salvo", () => {
    expect(lerZoomSalvo()).toBe(1);
  });

  it("lê de volta o fator salvo", () => {
    salvarZoom(1.5);
    expect(lerZoomSalvo()).toBe(1.5);
  });
});
