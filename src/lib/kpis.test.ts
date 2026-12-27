import { describe, expect, it } from "vitest";
import type { TotalMes } from "@/hooks/useScan";
import { mediaGastoMensal } from "./kpis";

function totalMes(overrides: Partial<TotalMes> = {}): TotalMes {
  // Mês com total lançado tem ao menos 1 conta com valor; o vazio real diz `contas: 0`.
  return { total: 0, contas: 1, pendentes: 0, porCategoria: {}, ...overrides };
}

describe("mediaGastoMensal", () => {
  it("sem outros meses devolve null", () => {
    expect(mediaGastoMensal({ SET: totalMes({ total: 100_00 }) }, "SET")).toBeNull();
  });

  it("média exclui o mês atual do cálculo", () => {
    const totais: Record<string, TotalMes> = {
      JUL: totalMes({ total: 100_00 }),
      AGO: totalMes({ total: 200_00 }),
      SET: totalMes({ total: 999_00 }),
    };
    expect(mediaGastoMensal(totais, "SET")).toBe(150_00);
  });

  it("arredonda a média pro centavo mais próximo", () => {
    const totais: Record<string, TotalMes> = {
      JAN: totalMes({ total: 100_00 }),
      FEV: totalMes({ total: 100_01 }),
      SET: totalMes({ total: 0 }),
    };
    expect(mediaGastoMensal(totais, "SET")).toBe(10001); // (10000+10001)/2 = 10000.5 -> 10001
  });

  it("mês só com contas ainda sem valor fica fora da média — é dado ausente, não R$ 0", () => {
    // Arrange
    const totais: Record<string, TotalMes> = {
      JAN: totalMes({ total: 100_00, contas: 1 }),
      FEV: totalMes({ total: 0, contas: 2, pendentes: 2 }),
      SET: totalMes({ total: 50_00, contas: 1 }),
    };

    // Act
    const media = mediaGastoMensal(totais, "SET");

    // Assert
    expect(media).toBe(100_00);
  });

  it("mês com conta anulada (0 confirmado) entra na média", () => {
    const totais: Record<string, TotalMes> = {
      JAN: totalMes({ total: 100_00, contas: 1 }),
      FEV: totalMes({ total: 0, contas: 1 }),
      SET: totalMes({ total: 0, contas: 1 }),
    };
    expect(mediaGastoMensal(totais, "SET")).toBe(50_00);
  });

  it("só meses sem valor além do atual devolve null, nunca média 0", () => {
    const totais: Record<string, TotalMes> = {
      FEV: totalMes({ total: 0, contas: 0 }),
      MAR: totalMes({ total: 0, contas: 3, pendentes: 3 }),
      SET: totalMes({ total: 80_00, contas: 1 }),
    };
    expect(mediaGastoMensal(totais, "SET")).toBeNull();
  });

  it("média negativa pequena arredonda para zero sem sinal", () => {
    // Arrange: estorno de 1 centavo diluído em 3 meses (-0,33 → -0)
    const totais: Record<string, TotalMes> = {
      JAN: totalMes({ total: -1, contas: 1 }),
      FEV: totalMes({ total: 0, contas: 1 }),
      MAR: totalMes({ total: 0, contas: 1 }),
      SET: totalMes({ total: 0, contas: 1 }),
    };

    // Act
    const media = mediaGastoMensal(totais, "SET");

    // Assert
    expect(Object.is(media, 0)).toBe(true);
  });
});
