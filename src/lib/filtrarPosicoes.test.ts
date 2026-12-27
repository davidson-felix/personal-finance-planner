import { describe, expect, it } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import { filtrarPosicoes } from "./filtrarPosicoes";

function criarPosicao(ticker: string, tickerGlobal: string | null = null): PosicaoComCotacao {
  return {
    id: ticker,
    tipo: "acao",
    ticker,
    tickerGlobal,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: 10_000,
    moeda: "BRL",
    precoAtualCentavos: 10_000,
    valorAtualCentavos: 10_000,
    valorAtualCentavosBrl: 10_000,
    lucroPrejuizoCentavosBrl: 0,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  };
}

describe("filtrarPosicoes", () => {
  it("devolve o mesmo array quando a busca é vazia ou só espaços", () => {
    const lista = [criarPosicao("PETR4"), criarPosicao("VALE3")];
    expect(filtrarPosicoes(lista, "")).toBe(lista);
    expect(filtrarPosicoes(lista, "   ")).toBe(lista);
  });

  it("devolve o mesmo array quando todos os itens casam com a busca (nada mudou de lista)", () => {
    const lista = [criarPosicao("PETR4"), criarPosicao("PETR3")];
    expect(filtrarPosicoes(lista, "PETR")).toBe(lista);
  });

  it("filtra ativos casando pelo ticker", () => {
    const p1 = criarPosicao("PETR4");
    const p2 = criarPosicao("VALE3");
    const resultado = filtrarPosicoes([p1, p2], "VALE");
    expect(resultado).toEqual([p2]);
  });

  it("filtra ativos casando pelo tickerGlobal", () => {
    const p1 = criarPosicao("AAPL34", "Apple Inc.");
    const p2 = criarPosicao("VALE3", null);
    const resultado = filtrarPosicoes([p1, p2], "Apple");
    expect(resultado).toEqual([p1]);
  });

  it("ignora maiúsculas/minúsculas e acentuação tanto na busca quanto no ativo", () => {
    const p1 = criarPosicao("ITSA4", "Itaúsa Holding");
    const p2 = criarPosicao("BBDC4", "Bradesco");
    expect(filtrarPosicoes([p1, p2], "itau")).toEqual([p1]);
    expect(filtrarPosicoes([p1, p2], "ITAU")).toEqual([p1]);
    expect(filtrarPosicoes([p1, p2], "itáusa")).toEqual([p1]);
    expect(filtrarPosicoes([p1, p2], "bbdc")).toEqual([p2]);
  });

  it("devolve array vazio quando nenhum ativo casa", () => {
    const p1 = criarPosicao("PETR4");
    const p2 = criarPosicao("VALE3");
    expect(filtrarPosicoes([p1, p2], "INEXISTENTE")).toEqual([]);
  });

  it("preserva as referências dos objetos das posições filtradas", () => {
    const p1 = criarPosicao("PETR4");
    const p2 = criarPosicao("VALE3");
    const resultado = filtrarPosicoes([p1, p2], "PETR");
    expect(resultado[0]).toBe(p1);
  });
});
