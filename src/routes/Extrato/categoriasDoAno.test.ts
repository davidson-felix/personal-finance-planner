import { describe, expect, it } from "vitest";
import { mediaMensalCentavos } from "@/lib/contas";
import type { TotalMes } from "@/types/domain";
import {
  categoriasDoAno,
  chaveCategoria,
  rotuloCategoria,
  textoDaParte,
} from "./categoriasDoAno";

const mes = (porCategoria: Record<string, number>, extra: Partial<TotalMes> = {}): TotalMes => {
  const total = Object.values(porCategoria).reduce((soma, v) => soma + v, 0);
  const contas = Object.keys(porCategoria).length;
  return { total, contas, pendentes: 0, porCategoria, ...extra };
};

describe("categoriasDoAno", () => {
  it("soma porCategoria de todos os meses", () => {
    const r = categoriasDoAno({
      JAN: mes({ Moradia: 100_00, Saúde: 30_00 }),
      FEV: mes({ Moradia: 120_00 }),
    });
    expect(r.categorias.map((c) => [c.rotulo, c.total])).toEqual([
      ["Moradia", 220_00],
      ["Saúde", 30_00],
    ]);
  });

  it("junta chaves com espaço e chama a vazia de «Sem categoria»", () => {
    const r = categoriasDoAno({
      JAN: mes({ " Moradia ": 10_00, "": 5_00 }),
      FEV: mes({ Moradia: 10_00, "  ": 5_00 }),
    });
    expect(r.categorias).toEqual([
      expect.objectContaining({ chave: "Moradia", rotulo: "Moradia", total: 20_00 }),
      expect.objectContaining({ chave: "", rotulo: "Sem categoria", total: 10_00 }),
    ]);
  });

  it("o total do ano é a soma dos meses e bate com a soma das categorias", () => {
    const totais = { JAN: mes({ A: 1_00, B: 2_00 }), MAR: mes({ A: 3_00 }) };
    const r = categoriasDoAno(totais);
    expect(r.total).toBe(6_00);
    expect(r.categorias.reduce((soma, c) => soma + c.total, 0)).toBe(r.total);
    expect(r.categorias.reduce((soma, c) => soma + c.parte, 0)).toBeCloseTo(1);
    expect(r.categorias[0]).toMatchObject({ chave: "A", parte: 4 / 6 });
  });

  it("a média divide pelos meses com valor, como a média do herói", () => {
    const totais = {
      JAN: mes({ Moradia: 90_00, Saúde: 30_00 }),
      FEV: mes({ Moradia: 90_00 }),
      MAR: mes({}, { contas: 2, pendentes: 2 }), // só contas sem valor: não entra
      ABR: mes({ Saúde: 0 }, { contas: 1 }),
    };
    const r = categoriasDoAno(totais);
    // JAN, FEV e ABR têm conta com valor (ABR com zero confirmado): 3 meses.
    expect(r.categorias.find((c) => c.chave === "Moradia")?.mediaMensal).toBe(60_00);
    expect(r.categorias.find((c) => c.chave === "Saúde")?.mediaMensal).toBe(10_00);
    expect(r.categorias.reduce((soma, c) => soma + (c.mediaMensal ?? 0), 0)).toBe(mediaMensalCentavos(totais));
  });

  it("deixa de fora a categoria com total zero", () => {
    const r = categoriasDoAno({ JAN: mes({ Moradia: 10_00, Lazer: 0 }) });
    expect(r.categorias.map((c) => c.chave)).toEqual(["Moradia"]);
  });

  it("ordena pelo maior total e desempata pelo nome", () => {
    const r = categoriasDoAno({ JAN: mes({ Saúde: 5_00, Água: 5_00, Moradia: 9_00 }) });
    expect(r.categorias.map((c) => c.rotulo)).toEqual(["Moradia", "Água", "Saúde"]);
  });

  it("sem dados devolve zero e lista vazia, sem dividir por zero", () => {
    expect(categoriasDoAno(undefined)).toEqual({ total: 0, categorias: [] });
    expect(categoriasDoAno({})).toEqual({ total: 0, categorias: [] });
    expect(categoriasDoAno({ JAN: mes({}, { contas: 1, pendentes: 1 }) })).toEqual({ total: 0, categorias: [] });
  });
});

describe("chaveCategoria e rotuloCategoria", () => {
  it("usam a mesma regra dos cartões de Contas", () => {
    expect(chaveCategoria("  Moradia ")).toBe("Moradia");
    expect(chaveCategoria(undefined)).toBe("");
    expect(rotuloCategoria("")).toBe("Sem categoria");
    expect(rotuloCategoria("Moradia")).toBe("Moradia");
  });
});


describe("textoDaParte", () => {
  it("arredonda e não mostra 0% para o que existe", () => {
    expect(textoDaParte(0.862)).toBe("86%");
    expect(textoDaParte(0.004)).toBe("<1%");
    expect(textoDaParte(0)).toBe("0%");
  });
});
