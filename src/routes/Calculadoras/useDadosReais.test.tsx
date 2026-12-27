import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida, TotalMes } from "@/types/domain";
import { useGastoMedio12Meses, usePatrimonioAtualCentavos } from "./useDadosReais";

const { invokeMock, relogio } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  relogio: { hoje: new Date(2026, 1, 15, 12) },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));
// O mês presente vem do calendário: o teste fixa o dia para não depender do relógio da máquina.
vi.mock("@/hooks/useHoje", () => ({ useHoje: () => relogio.hoje }));

const mes = (total: number): TotalMes => ({ total, contas: 1, pendentes: 0, porCategoria: {} });

/** Anos e meses de pasta (o «atual» é o mês do calendário fixado em `relogio.hoje`) e os totais por ano. */
function responder(anos: string[], meses: string[], totais: Record<string, Record<string, TotalMes>>) {
  invokeMock.mockImplementation((comando: string, args?: { ano?: string }) => {
    if (comando === "scan_list_years") return Promise.resolve(anos);
    if (comando === "scan_list_months") return Promise.resolve(meses);
    if (comando === "scan_year_total") return Promise.resolve(totais[args?.ano ?? ""] ?? {});
    return Promise.reject(new Error(`comando sem resposta de teste: ${comando}`));
  });
}

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const envolver = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
  );
  return renderHook(() => useGastoMedio12Meses(), { wrapper: envolver });
}

const pedidosDoAno = () =>
  invokeMock.mock.calls.filter(([comando]) => comando === "scan_year_total").map(([, args]) => args.ano);

describe("useGastoMedio12Meses", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    relogio.hoje = new Date(2026, 1, 15, 12);
  });

  it("em fevereiro soma março a dezembro do ano anterior com janeiro e fevereiro", async () => {
    responder(["2025", "2026"], ["JAN", "FEV"], {
      "2025": { FEV: mes(999_999), MAR: mes(10_000), DEZ: mes(20_000) },
      "2026": { JAN: mes(30_000), FEV: mes(40_000) },
    });
    const { result } = renderizar();
    expect(result.current).toEqual({ carregando: true, media: null });

    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.media).toEqual({ centavos: 25_000, meses: 4 });
  });

  it("em dezembro não varre o ano anterior", async () => {
    relogio.hoje = new Date(2026, 11, 15, 12);
    responder(["2025", "2026"], ["NOV", "DEZ"], { "2026": { NOV: mes(100), DEZ: mes(300) } });
    const { result } = renderizar();

    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.media).toEqual({ centavos: 200, meses: 2 });
    expect(pedidosDoAno()).toEqual(["2026"]);
  });

  it("sem pasta do ano anterior, fica só com o ano atual e não pede o que não existe", async () => {
    relogio.hoje = new Date(2026, 2, 15, 12);
    responder(["2026"], ["MAR"], { "2026": { MAR: mes(5_000) } });
    const { result } = renderizar();

    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.media).toEqual({ centavos: 5_000, meses: 1 });
    expect(pedidosDoAno()).toEqual(["2026"]);
  });

  // decisão B-CALC-11 de 18/11/2026: falha do ano anterior não fabrica média truncada
  it("B-CALC-11: falha na leitura do ano anterior devolve media: null em vez de média fabricada", async () => {
    invokeMock.mockImplementation((comando: string, args?: { ano?: string }) => {
      if (comando === "scan_list_years") return Promise.resolve(["2025", "2026"]);
      if (comando === "scan_list_months") return Promise.resolve(["JAN", "FEV"]);
      if (comando === "scan_year_total") {
        if (args?.ano === "2025") return Promise.reject(new Error("disco corrompido em 2025"));
        return Promise.resolve({ JAN: mes(30_000), FEV: mes(40_000) });
      }
      return Promise.reject(new Error(`comando sem resposta: ${comando}`));
    });
    const { result } = renderizar();
    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.media).toBeNull();
  });

  // decisão B-CALC-11 de 18/11/2026: virada do dia invalida cache de scan_year_total
  it("B-CALC-11: invalida scan_year_total quando o dia vira (meia-noite)", async () => {
    responder(["2026"], ["MAR"], { "2026": { MAR: mes(5_000) } });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(cliente, "invalidateQueries");
    const envolver = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );
    const { rerender } = renderHook(() => useGastoMedio12Meses(), { wrapper: envolver });
    await waitFor(() => expect(pedidosDoAno()).toEqual(["2026"]));

    // Simula a virada do dia
    relogio.hoje = new Date(2026, 2, 16, 0, 1);
    rerender();

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: ["scan", "year-total"] });
    });
  });

  it("invalida scan_year_total quando hiberna exatamente 1 mês (mesmo getDate(), toDateString() diferente)", async () => {
    relogio.hoje = new Date(2026, 2, 15, 12);
    responder(["2026"], ["MAR", "ABR"], { "2026": { MAR: mes(5_000), ABR: mes(7_000) } });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(cliente, "invalidateQueries");
    const envolver = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );
    const { rerender } = renderHook(() => useGastoMedio12Meses(), { wrapper: envolver });
    await waitFor(() => expect(pedidosDoAno()).toEqual(["2026"]));

    // Exatamente 1 mês depois: mesmo dia do mês (15), mas data completa diferente
    relogio.hoje = new Date(2026, 3, 15, 12);
    rerender();

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: ["scan", "year-total"] });
    });
  });
});


function contaPendente(valorFinal: number): ContaSaida {
  return {
    id: "c-1",
    entidadeChave: null,
    entidadeNome: "Aluguel",
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "MAI",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal,
    previstoCentavos: null,
    vencimento: "2026-05-10",
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
  };
}

describe("usePatrimonioAtualCentavos", () => {
  it("devolve null quando portfolio_listar falha mesmo havendo conta pendente", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "scan_list_years") return Promise.resolve(["2026"]);
      if (comando === "scan_list_months") return Promise.resolve(["MAI"]);
      if (comando === "scan_month") return Promise.resolve([contaPendente(200_000)]);
      if (comando === "portfolio_listar") return Promise.reject(new Error("falha no banco"));
      return Promise.reject(new Error(`comando sem resposta de teste: ${comando}`));
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePatrimonioAtualCentavos(), { wrapper });
    await waitFor(() => {
      expect(cliente.getQueryState(["portfolio"])?.status).toBe("error");
      expect(cliente.getQueryCache().findAll({ queryKey: ["scan", "month"] }).some((q) => q.state.status === "success")).toBe(true);
    });
    expect(result.current).toBeNull();
  });

  it("com carteira legitimamente vazia e conta pendente, devolve o saldo negativo real", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "scan_list_years") return Promise.resolve(["2026"]);
      if (comando === "scan_list_months") return Promise.resolve(["MAI"]);
      if (comando === "scan_month") return Promise.resolve([contaPendente(200_000)]);
      if (comando === "portfolio_listar") return Promise.resolve([]);
      return Promise.reject(new Error(`comando sem resposta de teste: ${comando}`));
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePatrimonioAtualCentavos(), { wrapper });
    await waitFor(() => expect(result.current).toBe(-200_000));
  });

  // decisão B-CALC-11 de 18/11/2026: carteira com ativos mas sem pasta de contas (scan_list_years = []) devolve total da carteira
  it("B-CALC-11: com carteira e sem pastas de contas (scan_list_years = []), devolve o total da carteira em vez de null", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "scan_list_years") return Promise.resolve([]);
      if (comando === "portfolio_listar") {
        return Promise.resolve([
          {
            id: "a-1",
            ticker: "PETR4",
            tipo: "acao",
            quantidade: 100,
            precoMedioCentavos: 3000,
            cotacaoCentavos: 3500,
            valorAtualCentavosBrl: 350_000,
            atualizadoEm: "2026-05-10T12:00:00Z",
            historicoPrecoMedio: [],
          },
        ]);
      }
      return Promise.reject(new Error(`comando sem resposta: ${comando}`));
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePatrimonioAtualCentavos(), { wrapper });
    await waitFor(() => expect(result.current).toBe(350_000));
  });

  // decisão B-CALC-17 de 18/11/2026: erro em scan_month ou scan_list_years com carteira carregada devolve null em vez de carteira bruta
  it("B-CALC-17: devolve null quando scan_month falha mesmo com portfolio_listar carregado", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "scan_list_years") return Promise.resolve(["2026"]);
      if (comando === "scan_list_months") return Promise.resolve(["MAI"]);
      if (comando === "scan_month") return Promise.reject(new Error("falha ao ler mês"));
      if (comando === "portfolio_listar") {
        return Promise.resolve([
          {
            id: "a-1",
            ticker: "PETR4",
            tipo: "acao",
            quantidade: 100,
            precoMedioCentavos: 3000,
            cotacaoCentavos: 3500,
            valorAtualCentavosBrl: 350_000,
            atualizadoEm: "2026-05-10T12:00:00Z",
            historicoPrecoMedio: [],
          },
        ]);
      }
      return Promise.reject(new Error(`comando sem resposta: ${comando}`));
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePatrimonioAtualCentavos(), { wrapper });
    await waitFor(() => {
      expect(cliente.getQueryState(["portfolio"])?.status).toBe("success");
      expect(cliente.getQueryCache().findAll({ queryKey: ["scan", "month"] }).some((q) => q.state.status === "error")).toBe(true);
    });
    expect(result.current).toBeNull();
  });

  it("B-CALC-17: devolve null quando scan_list_years falha mesmo com portfolio_listar carregado", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "scan_list_years") return Promise.reject(new Error("disco indisponível"));
      if (comando === "portfolio_listar") {
        return Promise.resolve([
          {
            id: "a-1",
            ticker: "PETR4",
            tipo: "acao",
            quantidade: 100,
            precoMedioCentavos: 3000,
            cotacaoCentavos: 3500,
            valorAtualCentavosBrl: 350_000,
            atualizadoEm: "2026-05-10T12:00:00Z",
            historicoPrecoMedio: [],
          },
        ]);
      }
      return Promise.reject(new Error(`comando sem resposta: ${comando}`));
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePatrimonioAtualCentavos(), { wrapper });
    await waitFor(() => {
      expect(cliente.getQueryState(["portfolio"])?.status).toBe("success");
      expect(cliente.getQueryState(["scan", "years"])?.status).toBe("error");
    });
    expect(result.current).toBeNull();
  });
});
