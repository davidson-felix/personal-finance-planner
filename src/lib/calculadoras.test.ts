import { describe, expect, it } from "vitest";
import { mesDaVirada, rotuloMes } from "./calculadoras";

const a = (p: { mes: number; a: number; b: number }) => p.a;
const b = (p: { mes: number; a: number; b: number }) => p.b;

describe("mesDaVirada", () => {
  it("devolve o mês em que o vencedor final assume a frente de vez", () => {
    const serie = [
      { mes: 0, a: 0, b: 0 },
      { mes: 12, a: 1, b: 5 },
      { mes: 24, a: 6, b: 6 },
      { mes: 36, a: 9, b: 7 },
      { mes: 48, a: 12, b: 8 },
    ];
    expect(mesDaVirada(serie, a, b)).toBe(24);
  });

  it("quem liderou o tempo todo não tem virada", () => {
    expect(mesDaVirada([{ mes: 0, a: 0, b: 0 }, { mes: 12, a: 5, b: 1 }], a, b)).toBeNull();
  });

  it("empate no fim ou série vazia não tem virada", () => {
    expect(mesDaVirada([{ mes: 12, a: 1, b: 5 }, { mes: 24, a: 3, b: 3 }], a, b)).toBeNull();
    expect(mesDaVirada([], a, b)).toBeNull();
  });
});

describe("rotuloMes", () => {
  it("mês zero é hoje; os demais dizem quando", () => {
    expect(rotuloMes(0)).toBe("Hoje");
    expect(rotuloMes(27)).toBe("em 2 anos e 3 meses");
  });
});
