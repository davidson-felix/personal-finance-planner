import { describe, expect, it } from "vitest";
import { textoResumoImportacao, totalPendencias } from "./b3";

const base = {
  arquivoNome: "m.xlsx",
  novas: 0,
  jaExistiam: 0,
  desconhecidas: 0,
  ativosAtualizados: 0,
  pendencias: 0,
  jaImportado: false,
  aviso: null,
};

describe("textoResumoImportacao", () => {
  it("junta só as partes que existem", () => {
    expect(
      textoResumoImportacao({ ...base, novas: 12, jaExistiam: 29, ativosAtualizados: 1, pendencias: 1 }),
    ).toBe("12 novas · 29 já existiam · 1 ativo atualizado · 1 precisa de saldo de abertura");
  });
  it("singular e plural", () => {
    expect(textoResumoImportacao({ ...base, novas: 1 })).toBe("1 nova");
    expect(textoResumoImportacao({ ...base, ativosAtualizados: 2 })).toBe("0 novas · 2 ativos atualizados");
  });
  it("arquivo já importado", () => {
    expect(textoResumoImportacao({ ...base, jaImportado: true, jaExistiam: 41 })).toBe(
      "0 novas · 41 já existiam",
    );
  });
  it("conta movimento desconhecido", () => {
    expect(textoResumoImportacao({ ...base, novas: 3, desconhecidas: 1 })).toBe(
      "3 novas · 1 movimento não reconhecido",
    );
  });
});

describe("totalPendencias", () => {
  it("soma as três listas", () => {
    const s = {
      pastaConfigurada: true,
      ultimaImportacao: null,
      avisoMensal: false,
      semVinculo: [{} as never],
      incompletos: [{} as never, {} as never],
      rendaFixaAberta: [],
    };
    expect(totalPendencias(s)).toBe(3);
  });
});
