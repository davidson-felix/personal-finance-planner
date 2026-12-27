import { describe, expect, it } from "vitest";
import { temaEfetivo } from "./temaIcone";

describe("temaEfetivo", () => {
  it("sem leitura ainda ou com ouro, vale o Ouro (padrão)", () => {
    expect(temaEfetivo(undefined)).toBe("ouro");
    expect(temaEfetivo("ouro")).toBe("ouro");
  });

  it("barras e escovado valem por si mesmos", () => {
    expect(temaEfetivo("barras")).toBe("barras");
    expect(temaEfetivo("escovado")).toBe("escovado");
  });

  it("prata e o alias monogram viram silver", () => {
    expect(temaEfetivo("silver")).toBe("silver");
    expect(temaEfetivo("monogram")).toBe("silver");
  });

  it("cobre e o alias prism viram copper", () => {
    expect(temaEfetivo("copper")).toBe("copper");
    expect(temaEfetivo("prism")).toBe("copper");
  });
});
