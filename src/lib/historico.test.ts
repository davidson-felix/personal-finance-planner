import { describe, expect, it } from "vitest";
import { mesclarGastoMensal, pontosDeGastoMensal } from "./historico";

describe("pontosDeGastoMensal", () => {
  it("ordena cronologicamente apesar da ordem alfabética do SQL", () => {
    const pontos = pontosDeGastoMensal([
      { ano: "2024", mes: "JAN", totalCentavos: 1000 },
      { ano: "2023", mes: "DEZ", totalCentavos: 2000 },
      { ano: "2024", mes: "ABR", totalCentavos: 3000 },
    ]);

    expect(pontos.map((p) => p.periodo)).toEqual(["2023-12", "2024-01", "2024-04"]);
  });

  it("lista vazia devolve lista vazia", () => {
    expect(pontosDeGastoMensal([])).toEqual([]);
  });

  it("formata período com zero à esquerda", () => {
    const pontos = pontosDeGastoMensal([{ ano: "2024", mes: "JAN", totalCentavos: 500 }]);

    expect(pontos[0].periodo).toBe("2024-01");
  });
});

describe("mesclarGastoMensal", () => {
  const total = (valor: number, contas = 3, pendentes = 0) => ({ total: valor, contas, pendentes, porCategoria: {} });

  it("o ano vivo substitui o snapshot do histórico mês a mês", () => {
    const historico = [
      { ano: "2025", mes: "DEZ", totalCentavos: 9000 },
      { ano: "2026", mes: "SET", totalCentavos: 100 },
    ];

    const mesclado = mesclarGastoMensal(historico, { SET: total(235910) }, "2026");

    expect(mesclado).toEqual([
      { ano: "2025", mes: "DEZ", totalCentavos: 9000 },
      { ano: "2026", mes: "SET", totalCentavos: 235910 },
    ]);
  });

  it("mês do histórico que sumiu do ano vivo não volta pelo snapshot", () => {
    const historico = [{ ano: "2026", mes: "JAN", totalCentavos: 500 }];

    expect(mesclarGastoMensal(historico, { FEV: total(700) }, "2026")).toEqual([
      { ano: "2026", mes: "FEV", totalCentavos: 700 },
    ]);
  });

  it("sem histórico materializado o gráfico ainda mostra o ano vivo", () => {
    expect(mesclarGastoMensal([], { JAN: total(1200) }, "2026")).toEqual([
      { ano: "2026", mes: "JAN", totalCentavos: 1200 },
    ]);
  });

  it("mês vivo só com contas sem valor fica de fora, como no SQL do histórico", () => {
    expect(mesclarGastoMensal([], { OUT: total(0, 2, 2) }, "2026")).toEqual([]);
  });

  it("mês anulado (valor 0 confirmado) entra com zero", () => {
    expect(mesclarGastoMensal([], { OUT: total(0, 1, 0) }, "2026")).toEqual([
      { ano: "2026", mes: "OUT", totalCentavos: 0 },
    ]);
  });

  it("sem ano vivo devolve o histórico intacto", () => {
    const historico = [{ ano: "2024", mes: "MAR", totalCentavos: 10 }];

    expect(mesclarGastoMensal(historico, undefined, undefined)).toBe(historico);
  });
});
