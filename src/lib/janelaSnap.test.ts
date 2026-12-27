import { describe, expect, it } from "vitest";
import { EVENTO_SNAP, mesmoRetangulo, retanguloFisico } from "./janelaSnap";

const { readFileSync } = (await import("node:fs" as string)) as { readFileSync(caminho: URL, codificacao: "utf8"): string };

describe("retanguloFisico", () => {
  it("converte CSS px em pixels físicos com o devicePixelRatio (DPI × zoom) e arredonda", () => {
    expect(retanguloFisico({ left: 1100.4, top: 0, width: 46, height: 36 }, 1.5)).toEqual({
      x: 1651, y: 0, largura: 69, altura: 54,
    });
  });
});

describe("mesmoRetangulo", () => {
  const a = { x: 1, y: 2, largura: 3, altura: 4 };
  it("compara por valor e trata null como diferente", () => {
    expect(mesmoRetangulo(a, { ...a })).toBe(true);
    expect(mesmoRetangulo(a, { ...a, x: 2 })).toBe(false);
    expect(mesmoRetangulo(null, a)).toBe(false);
  });
});

describe("contrato com o Rust", () => {
  const rust = readFileSync(new URL("../../src-tauri/src/janela/snap.rs", import.meta.url), "utf8");
  it("o nome do evento e os quatro sinais são idênticos nos dois lados", () => {
    expect(rust).toContain(`pub const EVENTO_FRONT: &str = "${EVENTO_SNAP}";`);
    for (const sinal of ["enter", "leave", "down", "click"]) expect(rust).toContain(`=> "${sinal}"`);
  });
  it("a capacidade para saber se está maximizada está concedida", () => {
    const cap = readFileSync(new URL("../../src-tauri/capabilities/default.json", import.meta.url), "utf8");
    expect(cap).toContain("core:window:allow-is-maximized");
  });
});
