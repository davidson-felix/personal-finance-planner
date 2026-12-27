import { describe, expect, it } from "vitest";
import { ordenarFaixas, sufixoEncargo, valorDevido } from "./faixas";
import type { FaixaPagamento } from "@/types/domain";

describe("valorDevido", () => {
  it("devolve null quando faixas é nula, indefinida ou vazia (nunca 0)", () => {
    expect(valorDevido(null, "2026-05-10")).toBeNull();
    expect(valorDevido(undefined, "2026-05-10")).toBeNull();
    expect(valorDevido([], "2026-05-10")).toBeNull();
  });

  it("trata documento com faixa única sem data (ate: null)", () => {
    const faixas: FaixaPagamento[] = [
      { ate: null, valorCentavos: 15000, tipo: "normal" },
    ];
    const res = valorDevido(faixas, "2026-09-28");
    expect(res).not.toBeNull();
    expect(res?.valorCentavos).toBe(15000);
    expect(res?.faixaAtual).toEqual(faixas[0]);
    expect(res?.proximaMudanca).toBeNull();
    expect(res?.economiaSePagarHoje).toBe(0);
  });

  it("trata documento comum com uma única faixa normal até o vencimento", () => {
    const faixas: FaixaPagamento[] = [
      { ate: "2026-10-15", valorCentavos: 8990, tipo: "normal" },
    ];
    const antes = valorDevido(faixas, "2026-10-14");
    expect(antes?.valorCentavos).toBe(8990);
    expect(antes?.proximaMudanca).toBeNull();

    // No dia do vencimento ainda é a faixa normal
    const noDia = valorDevido(faixas, "2026-10-15");
    expect(noDia?.valorCentavos).toBe(8990);

    // Após o vencimento, como não há outra faixa, permanece na última conhecida
    const depois = valorDevido(faixas, "2026-10-16");
    expect(depois?.valorCentavos).toBe(8990);
  });

  it("respeita virada de dia em faixas com desconto (Clube Exemplo)", () => {
    // Clube Exemplo: até 05/12 R$ 190,00; até 10/12 R$ 200,00; até 18/12 R$ 200,00 (+ tolerância/encargo)
    const faixasClube: FaixaPagamento[] = [
      { ate: "2025-12-05", valorCentavos: 19000, tipo: "desconto" },
      { ate: "2025-12-10", valorCentavos: 20000, tipo: "normal" },
      { ate: "2025-12-18", valorCentavos: 20000, tipo: "encargo" },
    ];

    // Antes do fim do desconto
    const r1 = valorDevido(faixasClube, "2025-12-04");
    expect(r1?.valorCentavos).toBe(19000);
    expect(r1?.faixaAtual.tipo).toBe("desconto");
    expect(r1?.proximaMudanca).toEqual({
      data: "2025-12-05",
      valorCentavos: 20000,
    });
    expect(r1?.economiaSePagarHoje).toBe(1000); // 200,00 - 190,00 = 10,00

    // Exatamente no último dia do desconto (virada de dia inclusiva)
    const rNoDia = valorDevido(faixasClube, "2025-12-05");
    expect(rNoDia?.valorCentavos).toBe(19000);
    expect(rNoDia?.faixaAtual.tipo).toBe("desconto");
    expect(rNoDia?.economiaSePagarHoje).toBe(1000);

    // No dia seguinte ao desconto: passa para o valor normal!
    const rDepois = valorDevido(faixasClube, "2025-12-06");
    expect(rDepois?.valorCentavos).toBe(20000);
    expect(rDepois?.faixaAtual.tipo).toBe("normal");
    expect(rDepois?.economiaSePagarHoje).toBe(0);
    expect(rDepois?.proximaMudanca).toEqual({
      data: "2025-12-10",
      valorCentavos: 20000,
    });

    // No vencimento normal
    const rVenc = valorDevido(faixasClube, "2025-12-10");
    expect(rVenc?.valorCentavos).toBe(20000);
    expect(rVenc?.faixaAtual.tipo).toBe("normal");

    // Após o vencimento normal, entra na faixa de encargo
    const rMora = valorDevido(faixasClube, "2025-12-11");
    expect(rMora?.valorCentavos).toBe(20000);
    expect(rMora?.faixaAtual.tipo).toBe("encargo");
    expect(rMora?.proximaMudanca).toBeNull();
  });

  it("calcula economia em multa com desconto até o vencimento (valor com desconto até o vencimento, cheio depois)", () => {
    // Multa: até 26/06 R$ 80,00 (normal); depois R$ 100,00 (encargo sem data limite)
    const faixasMulta: FaixaPagamento[] = [
      { ate: "2026-05-20", valorCentavos: 8000, tipo: "normal" },
      { ate: null, valorCentavos: 10000, tipo: "encargo" },
    ];

    const rHoje = valorDevido(faixasMulta, "2026-05-19");
    expect(rHoje?.valorCentavos).toBe(8000);
    expect(rHoje?.faixaAtual.tipo).toBe("normal");
    expect(rHoje?.proximaMudanca).toEqual({
      data: "2026-05-20",
      valorCentavos: 10000,
    });
    expect(rHoje?.economiaSePagarHoje).toBe(2000); // 100,00 - 80,00 = 20,00

    // Exatamente no vencimento
    const rVenc = valorDevido(faixasMulta, "2026-05-20");
    expect(rVenc?.valorCentavos).toBe(8000);
    expect(rVenc?.economiaSePagarHoje).toBe(2000);

    // Passou do vencimento
    const rDepois = valorDevido(faixasMulta, "2026-05-21");
    expect(rDepois?.valorCentavos).toBe(10000);
    expect(rDepois?.faixaAtual.tipo).toBe("encargo");
    expect(rDepois?.proximaMudanca).toBeNull();
    expect(rDepois?.economiaSePagarHoje).toBe(0);
  });

  it("aceita objeto Date como parâmetro hoje", () => {
    const faixas: FaixaPagamento[] = [
      { ate: "2026-04-10", valorCentavos: 5000, tipo: "normal" },
      { ate: null, valorCentavos: 6000, tipo: "encargo" },
    ];
    const data = new Date(2026, 3, 10); // 10 de Abril de 2026 (mês 0-indexed)
    const res = valorDevido(faixas, data);
    expect(res?.valorCentavos).toBe(5000);
    expect(res?.proximaMudanca?.data).toBe("2026-04-10");
  });

  it("ordena faixas desordenadas preservando null no final", () => {
    const desordenadas: FaixaPagamento[] = [
      { ate: null, valorCentavos: 300, tipo: "encargo" },
      { ate: "2026-01-20", valorCentavos: 200, tipo: "normal" },
      { ate: "2026-01-10", valorCentavos: 100, tipo: "desconto" },
    ];
    const ordenadas = ordenarFaixas(desordenadas);
    expect(ordenadas[0].ate).toBe("2026-01-10");
    expect(ordenadas[1].ate).toBe("2026-01-20");
    expect(ordenadas[2].ate).toBeNull();

    const r = valorDevido(desordenadas, "2026-01-05");
    expect(r?.valorCentavos).toBe(100);
    expect(r?.proximaMudanca?.data).toBe("2026-01-10");
  });
});

describe("sufixoEncargo", () => {
  const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;
  it("mostra juros por dia impressos no documento", () => {
    expect(sufixoEncargo({ multaBp: 200, jurosDiaCentavos: 31 }, brl)).toBe(" + R$ 0,31/dia");
  });
  it("mostra só '+ juros' quando o juro é percentual", () => {
    expect(sufixoEncargo({ multaBp: 200, jurosDiaPpm: 330 }, brl)).toBe(" + juros");
  });
  it("nada quando não há regra ou só multa", () => {
    expect(sufixoEncargo(undefined, brl)).toBe("");
    expect(sufixoEncargo({ multaBp: 200 }, brl)).toBe("");
  });
});

it("valorDevido leva a regra da próxima faixa", () => {
  const r = valorDevido(
    [
      { ate: "2025-02-15", valorCentavos: 50000, tipo: "normal" },
      { ate: "2025-04-16", valorCentavos: 96173, tipo: "encargo", regra: { multaBp: 200, jurosDiaCentavos: 31 } },
    ],
    "2025-02-10",
  );
  expect(r?.proximaMudanca?.regra).toEqual({ multaBp: 200, jurosDiaCentavos: 31 });
});

