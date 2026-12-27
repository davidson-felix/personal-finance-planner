import { describe, expect, it } from "vitest";
import { classificarDesvio } from "./desvioMedia";

const MEDIA = 10_000;

describe("classificarDesvio", () => {
  it.each([
    [7_500, "muito-abaixo", 25],
    [8_000, "muito-abaixo", 20],
    [8_500, "abaixo", 15],
    [9_500, "abaixo", 5],
    [9_600, "na-media", 4],
    [10_000, "na-media", 0],
    [10_400, "na-media", 4],
    [10_500, "acima", 5],
    [11_900, "acima", 19],
    [12_000, "muito-acima", 20],
    [15_000, "muito-acima", 50],
  ])("gasto %i contra média 10.000 cai na faixa %s com %i%% de desvio", (valor, nivel, pct) => {
    expect(classificarDesvio(valor, MEDIA)).toEqual({ nivel, pct });
  });

  it("não classifica quando não há média ou ela é zero", () => {
    expect(classificarDesvio(5_000, null)).toBeNull();
    expect(classificarDesvio(5_000, 0)).toBeNull();
  });
});
