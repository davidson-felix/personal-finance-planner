import { describe, expect, it } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import { idDeTeste } from "@/test/ids";
import { calcularPatrimonio } from "./patrimonio";

function posicao(overrides: Partial<PosicaoComCotacao> = {}): PosicaoComCotacao {
  return {
    id: idDeTeste("posicao"),
    tipo: "acao",
    ticker: "PETR4",
    tickerGlobal: null,
    quantidadeMicros: 100_000_000,
    precoMedioCentavos: 3000,
    moeda: "BRL",
    precoAtualCentavos: null,
    valorAtualCentavos: null,
    valorAtualCentavosBrl: null,
    lucroPrejuizoCentavosBrl: null,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
    ...overrides,
  };
}

describe("calcularPatrimonio", () => {
  it("sem posições e sem pendência devolve tudo zerado", () => {
    expect(calcularPatrimonio([], 0)).toEqual({
      totalCentavos: 0,
      carteiraCentavos: 0,
      pendenteCentavos: 0,
      posicoesComCotacao: 0,
      totalPosicoes: 0,
    });
  });

  it("soma valorAtualCentavosBrl das posições com cotação", () => {
    const resumo = calcularPatrimonio(
      [posicao({ valorAtualCentavosBrl: 5_043_00 }), posicao({ valorAtualCentavosBrl: 1_957_00 })],
      0,
    );
    expect(resumo.carteiraCentavos).toBe(7_000_00);
    expect(resumo.posicoesComCotacao).toBe(2);
    expect(resumo.totalPosicoes).toBe(2);
  });

  it("posição sem cotação ainda não conta na soma nem em posicoesComCotacao, mas conta no total", () => {
    const resumo = calcularPatrimonio(
      [posicao({ valorAtualCentavosBrl: 1_000_00 }), posicao({ valorAtualCentavosBrl: null })],
      0,
    );
    expect(resumo.carteiraCentavos).toBe(1_000_00);
    expect(resumo.posicoesComCotacao).toBe(1);
    expect(resumo.totalPosicoes).toBe(2);
  });

  it("pendência do mês subtrai do patrimônio total", () => {
    const resumo = calcularPatrimonio([posicao({ valorAtualCentavosBrl: 5_000_00 })], 1_200_00);
    expect(resumo.totalCentavos).toBe(3_800_00);
    expect(resumo.carteiraCentavos).toBe(5_000_00);
    expect(resumo.pendenteCentavos).toBe(1_200_00);
  });

  it("patrimônio fica negativo quando a pendência supera a carteira, sem travar em zero", () => {
    const resumo = calcularPatrimonio([posicao({ valorAtualCentavosBrl: 300_00 })], 900_00);
    expect(resumo.totalCentavos).toBe(-600_00);
  });
});
