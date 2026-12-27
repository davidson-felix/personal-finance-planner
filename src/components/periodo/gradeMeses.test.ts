import { describe, expect, it } from "vitest";
import {
  MESES_SIGLAS,
  converterMesParaNumero,
  numeroParaSigla,
  obterGradeMeses,
  trocarAno,
  obterHojePeriodo,
} from "./gradeMeses";

describe("gradeMeses — lógica pura do calendário", () => {
  it("normaliza mês para número e sigla", () => {
    expect(MESES_SIGLAS).toHaveLength(12);
    expect(converterMesParaNumero("jan")).toBe(1);
    expect(converterMesParaNumero("JAN")).toBe(1);
    expect(converterMesParaNumero("01")).toBe(1);
    expect(converterMesParaNumero("1")).toBe(1);
    expect(converterMesParaNumero("out")).toBe(10);
    expect(converterMesParaNumero("OUT")).toBe(10);
    expect(converterMesParaNumero("10")).toBe(10);
    expect(numeroParaSigla(10)).toBe("out");
  });

  it("identifica mês indisponível quando a lista é informada", () => {
    const grade = obterGradeMeses({
      ano: 2026,
      mesSelecionado: "out",
      mesesDisponiveis: ["out", "nov"],
      hoje: new Date(2026, 9, 15),
    });

    expect(grade).toHaveLength(12);
    expect(grade[0].sigla).toBe("jan");
    expect(grade[0].disponivel).toBe(false);

    expect(grade[9].sigla).toBe("out");
    expect(grade[9].disponivel).toBe(true);
    expect(grade[9].selecionado).toBe(true);
    expect(grade[9].ehHoje).toBe(true);
  });

  it("troca de ano corretamente", () => {
    expect(trocarAno(2026, 1)).toBe(2027);
    expect(trocarAno(2026, -1)).toBe(2025);
  });

  it("retorna o período de hoje", () => {
    const dataFixa = new Date(2026, 9, 20);
    const periodo = obterHojePeriodo(dataFixa);
    expect(periodo.ano).toBe("2026");
    expect(periodo.mes).toBe("out");
    expect(periodo.mesNumero).toBe(10);
  });
});
