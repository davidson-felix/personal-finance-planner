import { describe, expect, it } from "vitest";
import type { LinhaOrcamento } from "@/lib/orcamento";
import {
  categoriasContraMeta,
  formatPctComSinal,
  mesesDeGasto,
  patrimonioPorMes,
  semaforoDe,
} from "./analiseGastos";

describe("semaforoDe", () => {
  it("abaixo da média é verde, na média amarelo, acima vermelho", () => {
    expect(semaforoDe("muito-abaixo")).toBe("verde");
    expect(semaforoDe("abaixo")).toBe("verde");
    expect(semaforoDe("na-media")).toBe("amarelo");
    expect(semaforoDe("acima")).toBe("vermelho");
    expect(semaforoDe("muito-acima")).toBe("vermelho");
  });
});

describe("formatPctComSinal", () => {
  it("escreve o sinal com o menos tipográfico e arredonda", () => {
    expect(formatPctComSinal(12.4)).toBe("+12%");
    expect(formatPctComSinal(-3.6)).toBe("−4%");
    expect(formatPctComSinal(0.2)).toBe("0%");
  });

  it("aceita casas decimais para a variação do patrimônio", () => {
    expect(formatPctComSinal(7.71, 1)).toBe("+7,7%");
  });
});

describe("mesesDeGasto", () => {
  const pontos = [
    { periodo: "2026-02", totalCentavos: 500_00 },
    { periodo: "2026-03", totalCentavos: 1000_00 },
    { periodo: "2026-04", totalCentavos: 1100_00 },
    { periodo: "2026-10", totalCentavos: 900_00 },
  ];

  it("guarda os últimos meses, com o desvio contra a média e o mês corrente marcado", () => {
    const meses = mesesDeGasto(pontos, 1000_00, "2026-10", 3);
    expect(meses.map((m) => m.rotulo)).toEqual(["Mar", "Abr", "Out"]);
    expect(meses[0]).toMatchObject({ pct: 0, semaforo: "amarelo", atual: false });
    expect(meses[1]).toMatchObject({ pct: 10, semaforo: "vermelho" });
    expect(meses[2]).toMatchObject({ pct: -10, semaforo: "verde", atual: true });
  });

  it("sem média, não inventa desvio", () => {
    const [mes] = mesesDeGasto(pontos, null, null, 1);
    expect(mes).toMatchObject({ pct: null, semaforo: null, atual: false });
  });
});

describe("categoriasContraMeta", () => {
  const linha = (categoria: string, realizado: number, orcado: number | null): LinhaOrcamento => ({
    categoria,
    orcadoCentavos: orcado,
    realizadoCentavos: realizado,
    percentual: null,
    status: "ok",
  });

  it("só entram categorias com meta, das mais acima para as mais abaixo", () => {
    const itens = categoriasContraMeta([
      linha("Moradia", 380_00, 370_00),
      linha("Lazer", 50_00, null),
      linha("Cartão", 2140_00, 2000_00),
      linha("Saúde", 600_00, 900_00),
    ]);
    expect(itens.map((i) => i.categoria)).toEqual(["Cartão", "Moradia", "Saúde"]);
    expect(itens[0]).toMatchObject({ pct: 7, semaforo: "vermelho", acima: true });
    expect(itens[1]).toMatchObject({ pct: 3, semaforo: "amarelo", acima: false });
    expect(itens[2]).toMatchObject({ pct: -33, semaforo: "verde", acima: false });
  });
});

describe("patrimonioPorMes", () => {
  it("fica com o último ponto de cada mês e a variação contra o mês anterior", () => {
    const meses = patrimonioPorMes(
      [
        { data: "2026-08-03", valorCentavosBrl: 900_00 },
        { data: "2026-08-31", valorCentavosBrl: 1000_00 },
        { data: "2026-09-30", valorCentavosBrl: 1100_00 },
        { data: "2026-10-15", valorCentavosBrl: 1078_00 },
      ],
      6,
    );
    expect(meses.map((m) => m.rotulo)).toEqual(["Ago", "Set", "Out"]);
    expect(meses.map((m) => m.valorCentavos)).toEqual([1000_00, 1100_00, 1078_00]);
    expect(meses[0].variacaoPct).toBeNull();
    expect(meses[1].variacaoPct).toBeCloseTo(10);
    expect(meses[2].variacaoPct).toBeCloseTo(-2);
  });

  it("corta nos últimos meses pedidos", () => {
    const pontos = ["01", "02", "03", "04"].map((m) => ({ data: `2026-${m}-28`, valorCentavosBrl: 100_00 }));
    expect(patrimonioPorMes(pontos, 2).map((m) => m.rotulo)).toEqual(["Mar", "Abr"]);
  });
});
