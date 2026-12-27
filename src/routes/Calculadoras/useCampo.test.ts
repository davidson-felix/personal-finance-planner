import { describe, expect, it, vi } from "vitest";
import { parseMesesDeAnosInput, parsePercentualInput } from "@/lib/format";
import { type EstadoCampo, type TipoCampo, restaurarCampos, textoDoCampo } from "./useCampo";

const MESES_MAXIMOS = 1_200;
const TAXA_MAXIMA_BP = 10_000;

function campoFalso(tipo: TipoCampo): EstadoCampo {
  return { tipo, texto: "", definir: vi.fn(), valor: null, invalido: false, tocado: false };
}

describe("textoDoCampo ↔ leitor do campo", () => {
  it("todo prazo de 1 a 1.200 meses volta ao mesmo mês depois de virar anos no campo", () => {
    const fora: number[] = [];
    for (let meses = 1; meses <= MESES_MAXIMOS; meses++) {
      if (parseMesesDeAnosInput(textoDoCampo("anos", meses)) !== meses) fora.push(meses);
    }
    expect(fora).toEqual([]);
  });

  it("toda taxa de 0 a 100% em pontos-base volta igual depois de virar texto no campo", () => {
    const fora: number[] = [];
    for (let bp = 0; bp <= TAXA_MAXIMA_BP; bp++) {
      if (parsePercentualInput(textoDoCampo("percentual", bp)) !== bp) fora.push(bp);
    }
    expect(fora).toEqual([]);
  });
});

describe("restaurarCampos", () => {
  const chaves = { taxa: "taxaAnualBp", prazo: "meses" } as const;

  it.each([
    ["float", { taxaAnualBp: 10.5, meses: 24 }],
    ["texto", { taxaAnualBp: 1_000, meses: "24" }],
    ["NaN", { taxaAnualBp: Number.NaN, meses: 24 }],
    ["campo faltando", { taxaAnualBp: 1_000 }],
  ])("entrada salva com %s não mexe em nenhum campo", (_, entrada) => {
    // Arrange
    const campos = { taxa: campoFalso("percentual"), prazo: campoFalso("anos") };
    // Act
    const restaurou = restaurarCampos(campos, chaves, entrada);
    // Assert
    expect(restaurou).toBe(false);
    expect(campos.taxa.definir).not.toHaveBeenCalled();
    expect(campos.prazo.definir).not.toHaveBeenCalled();
  });

  it("entrada salva válida devolve aos campos o texto que eles mostram", () => {
    const campos = { taxa: campoFalso("percentual"), prazo: campoFalso("anos") };
    expect(restaurarCampos(campos, chaves, { taxaAnualBp: 1_050, meses: 30 })).toBe(true);
    expect(campos.taxa.definir).toHaveBeenCalledWith("10,5");
    expect(campos.prazo.definir).toHaveBeenCalledWith("2,5");
  });
});
