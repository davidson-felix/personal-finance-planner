import { describe, expect, it } from "vitest";
import { formatarEixoMeses } from "@/lib/format";
import { ticksAnuais, ticksDoEixoMeses } from "./eixoTempo";

const rotulos = (total: number) => ticksDoEixoMeses(total).map(formatarEixoMeses(total));

describe("ticksDoEixoMeses", () => {
  // Regressão v2.9.0: 5 anos saíam "0a, 1a, 3a, 4a, 5a" (marcas em 0/15/30/45/60 meses).
  it("5 anos marcam todo ano, sem pular o 2º", () => {
    expect(ticksDoEixoMeses(60)).toEqual([0, 12, 24, 36, 48, 60]);
    expect(rotulos(60)).toEqual(["0a", "1a", "2a", "3a", "4a", "5a"]);
  });

  it("prazos longos marcam anos redondos e nunca repetem rótulo", () => {
    for (const total of [37, 62, 120, 240, 360, 419, 1200]) {
      const r = rotulos(total);
      expect(new Set(r).size, `total ${total}`).toBe(r.length);
      expect(r.length, `total ${total}`).toBeLessThanOrEqual(7);
      expect(ticksDoEixoMeses(total).every((m) => m % 12 === 0)).toBe(true);
    }
    expect(rotulos(240)).toEqual(["0a", "5a", "10a", "15a", "20a"]);
    expect(rotulos(360)).toEqual(["0a", "5a", "10a", "15a", "20a", "25a", "30a"]);
  });

  it("até 3 anos o passo é em meses inteiros", () => {
    expect(rotulos(12)).toEqual(["0m", "2m", "4m", "6m", "8m", "10m", "12m"]);
    expect(rotulos(36)).toEqual(["0m", "6m", "12m", "18m", "24m", "30m", "36m"]);
    expect(ticksDoEixoMeses(5)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe("ticksAnuais", () => {
  it("idade: marca onde o ano completo muda, contando a idade atual", () => {
    // 30 anos e 5 meses hoje, 10 anos de simulação → aniversários de 31 a 40 (passo 2).
    const idade = 30 * 12 + 5;
    const marcas = ticksAnuais(120, idade);
    expect(marcas.map((m) => (idade + m) / 12)).toEqual([32, 34, 36, 38, 40]);
  });

  it("período curto sem duas fronteiras ainda mostra o ponto de partida", () => {
    expect(ticksAnuais(8, 30 * 12 + 10)).toEqual([0, 2]);
  });
});
