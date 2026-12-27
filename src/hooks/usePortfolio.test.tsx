import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import {
  usePortfolioAtivoRemover,
  usePortfolioAtivoRestaurar,
  usePortfolioAtualizarCotacoes,
  usePortfolioListar,
  usePortfolioVendaDesfazer,
  useSugestaoAportes,
} from "./usePortfolio";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

function criarWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

function posicao(id: string): PosicaoComCotacao {
  return {
    id,
    tipo: "acao",
    ticker: id,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: 1_000,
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
  };
}

describe("useSugestaoAportes", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue({ classes: [], classePrioritaria: null, valorSugeridoCentavos: null });
  });

  it("sem receita pede o radar com capacidade null, nunca com um zero fabricado", async () => {
    const { wrapper } = criarWrapper();
    renderHook(() => useSugestaoAportes(null), { wrapper });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("calcular_sugestao_aportes", { capacidadeAporteCentavos: null }),
    );
  });

  it("repassa a capacidade de aporte quando há receita", async () => {
    const { wrapper } = criarWrapper();
    renderHook(() => useSugestaoAportes(50_000), { wrapper });
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("calcular_sugestao_aportes", { capacidadeAporteCentavos: 50_000 }),
    );
  });
});

describe("gravações da carteira", () => {
  beforeEach(() => invokeCommandMock.mockReset());

  it("a resposta vai direto para o cache, sem reler portfolio_listar", async () => {
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4"), posicao("VALE3")];
      return { ok: true, erro: null, posicoes: [posicao("VALE3")] };
    });
    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => ({ lista: usePortfolioListar(), remover: usePortfolioAtivoRemover() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.lista.data).toHaveLength(2));

    await act(() => result.current.remover.mutateAsync("PETR4"));

    await waitFor(() => expect(result.current.lista.data?.map((p) => p.id)).toEqual(["VALE3"]));
    const listagens = invokeCommandMock.mock.calls.filter(([comando]) => comando === "portfolio_listar");
    expect(listagens).toHaveLength(1);
  });

  it("gravar na carteira invalida o aportado do mês, que a sobra desconta", async () => {
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null, posicoes: [posicao("VALE3")] });
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => usePortfolioAtivoRemover(), { wrapper });

    await act(() => result.current.mutateAsync("PETR4"));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "aportado"] });
  });

  it("B-CAR-1: gravarPosicoes invalida também o status-b3 para atualizar sugestões de vínculo", async () => {
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null, posicoes: [posicao("VALE3")] });
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => usePortfolioAtivoRemover(), { wrapper });

    await act(() => result.current.mutateAsync("PETR4"));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "status-b3"] });
  });

  it("usePortfolioAtualizarCotacoes não invalida status-b3 ao gravar apenas cotações", async () => {
    invokeCommandMock.mockResolvedValue({
      atualizados: 1,
      falhas: [],
      posicoes: [posicao("VALE3")],
    });
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => usePortfolioAtualizarCotacoes(), { wrapper });

    await act(() => result.current.mutateAsync());

    expect(queryClient.getQueryData(["portfolio"])).toEqual([posicao("VALE3")]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "sugestao-aportes"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "aportado"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "evolucao"], exact: true });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["portfolio", "status-b3"] });
  });

  it("gravações seguidas vão em fila: a segunda só sai depois da primeira responder", async () => {
    let responderPrimeira: (valor: unknown) => void = () => {};
    invokeCommandMock
      .mockImplementationOnce(() => new Promise((resolve) => (responderPrimeira = resolve)))
      .mockResolvedValue({ ok: true, erro: null, posicoes: [] });
    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => usePortfolioAtivoRemover(), { wrapper });

    act(() => {
      result.current.mutate("A");
      result.current.mutate("B");
    });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));

    responderPrimeira({ ok: true, erro: null, posicoes: [posicao("B")] });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    expect(invokeCommandMock).toHaveBeenLastCalledWith("portfolio_ativo_remover", { id: "B" });
  });
});

describe("usePortfolioAtivoRestaurar", () => {
  beforeEach(() => invokeCommandMock.mockReset());

  it("chama portfolio_ativo_restaurar com id, atualiza posicoes e invalida sugestao e evolucao", async () => {
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [posicao("PETR4"), posicao("VALE3")],
    });

    const { result } = renderHook(() => usePortfolioAtivoRestaurar(), { wrapper });
    const res = await act(() => result.current.mutateAsync("VALE3"));

    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_restaurar", { id: "VALE3" });
    expect(res.ok).toBe(true);
    expect(queryClient.getQueryData(["portfolio"])).toEqual([posicao("PETR4"), posicao("VALE3")]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "sugestao-aportes"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "evolucao"], exact: true });
  });

  it("devolve ok false sem lançar exceção quando o backend recusa", async () => {
    const { wrapper } = criarWrapper();
    invokeCommandMock.mockResolvedValue({
      ok: false,
      erro: "o ativo não está removido",
      posicoes: [posicao("PETR4")],
    });

    const { result } = renderHook(() => usePortfolioAtivoRestaurar(), { wrapper });
    const res = await act(() => result.current.mutateAsync("PETR4"));

    expect(res.ok).toBe(false);
    expect(res.erro).toBe("o ativo não está removido");
  });
});

describe("usePortfolioVendaDesfazer", () => {
  beforeEach(() => invokeCommandMock.mockReset());

  it("chama portfolio_venda_desfazer com vendaId, atualiza posicoes e invalida sugestao e evolucao", async () => {
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [posicao("PETR4")],
    });

    const { result } = renderHook(() => usePortfolioVendaDesfazer(), { wrapper });
    const res = await act(() => result.current.mutateAsync({ vendaId: 42 }));

    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_venda_desfazer", { vendaId: 42 });
    expect(res.ok).toBe(true);
    expect(queryClient.getQueryData(["portfolio"])).toEqual([posicao("PETR4")]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "sugestao-aportes"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio", "evolucao"], exact: true });
  });

  it("devolve ok false sem lançar exceção quando a venda não pode ser desfeita", async () => {
    const { wrapper } = criarWrapper();
    invokeCommandMock.mockResolvedValue({
      ok: false,
      erro: "venda já foi desfeita",
      posicoes: [posicao("PETR4")],
    });

    const { result } = renderHook(() => usePortfolioVendaDesfazer(), { wrapper });
    const res = await act(() => result.current.mutateAsync({ vendaId: 42 }));

    expect(res.ok).toBe(false);
    expect(res.erro).toBe("venda já foi desfeita");
  });
});

