import { describe, expect, it } from "vitest";
import { idDeTeste } from "./ids";

describe("idDeTeste", () => {
  it("devolve ids distintos para o mesmo prefixo", () => {
    expect(idDeTeste("conta")).not.toBe(idDeTeste("conta"));
  });

  it("começa pelo prefixo e termina com a sequência, sem aleatoriedade", () => {
    expect(idDeTeste("pos")).toMatch(/^pos-\d+$/);
  });

  it("é crescente: a ordem de criação é a ordem dos ids", () => {
    const a = Number(idDeTeste("x").split("-")[1]);
    const b = Number(idDeTeste("x").split("-")[1]);
    expect(b).toBe(a + 1);
  });
});
