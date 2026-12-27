import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida, TotalMes } from "@/types/domain";
import { useScanMonth, useScanPeriodoAtual, useScanYearTotal, useVigiaDocumentos, useVisaoGeralScan } from "./useScan";

const { invokeCommandMock, listenMock, relogio } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  listenMock: vi.fn(),
  relogio: { hoje: new Date(2026, 10, 16, 12) },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("./useHoje", () => ({ useHoje: () => relogio.hoje }));

function criarWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 5 * 60 * 1000,
      },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useScan — semeadura de cache (F7 / E5b)", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("useVisaoGeralScan semeia scan_month e scan_year_total: trocas de aba subsequentes não chamam IPC", async () => {
    const contasSimuladas: ContaSaida[] = [
      {
        id: "c1",
        entidadeChave: "luz",
        entidadeNome: "Energia Elétrica",
        categoria: "Moradia",
        competenciaAno: "2026",
        competenciaMes: "SET",
        competenciaOrigem: "pasta",
        parcela: null,
        arquivos: [],
        valorFinal: 150_00,
        previstoCentavos: null,
        vencimento: "2026-09-20",
        descontoValor: null,
        descontoAte: null,
        origem: "documento",
        consolidado: false,
        valoresDivergentes: false,
        confiancaBaixa: false,
        observacao: null,
        observacaoManual: null,
        statusManual: null,
        naoClassificado: false,
        avulso: false,
      },
    ];

    const totaisSimulados: Record<string, TotalMes> = {
      SET: {
        total: 150_00,
        pendentes: 150_00,
        contas: 1,
        porCategoria: { Moradia: 150_00 },
      },
    };

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "scan_visao_geral") {
        return {
          contasDoMes: contasSimuladas,
          totais: totaisSimulados,
        };
      }
      throw new Error(`Comando inesperado: ${cmd}`);
    });

    const { wrapper } = criarWrapper();

    // 1. Visão Geral executa scan_visao_geral
    const { result: visaoGeralResult } = renderHook(
      () => useVisaoGeralScan("2026", "SET"),
      { wrapper },
    );

    await waitFor(() => expect(visaoGeralResult.current.isSuccess).toBe(true));
    expect(visaoGeralResult.current.data?.contasDoMes).toEqual(contasSimuladas);
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("scan_visao_geral", { ano: "2026", mes: "SET" });

    // 2. Extrato ou Orçamentos monta useScanMonth para o mesmo período:
    // Deve responder instantaneamente a partir do cache sem chamar scan_month no backend!
    const { result: scanMonthResult } = renderHook(
      () => useScanMonth("2026", "SET"),
      { wrapper },
    );

    expect(scanMonthResult.current.data).toEqual(contasSimuladas);
    // ZERO novas chamadas IPC (continua 1, que foi o scan_visao_geral)
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    // 3. Calculadoras ou Visão do Ano monta useScanYearTotal para o mesmo ano:
    // Deve responder instantaneamente a partir do cache sem chamar scan_year_total no backend!
    const { result: scanYearTotalResult } = renderHook(
      () => useScanYearTotal("2026"),
      { wrapper },
    );

    expect(scanYearTotalResult.current.data).toEqual(totaisSimulados);
    // ZERO novas chamadas IPC (continua exatamente 1)
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("varredura cancelada pela atualização otimista não sobrescreve o cache semeado", async () => {
    let responder!: (valor: unknown) => void;
    invokeCommandMock.mockImplementation(
      () => new Promise((resolve) => {
        responder = resolve;
      }),
    );
    const { queryClient, wrapper } = criarWrapper();
    const pago = [{ id: "c1", statusManual: "pago" }];
    const pendente = [{ id: "c1", statusManual: null }];

    renderHook(() => useVisaoGeralScan("2026", "SET"), { wrapper });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));

    // useDataSave.onMutate: cancela a varredura em voo e grava o status otimista.
    await queryClient.cancelQueries({ queryKey: ["scan", "visao-geral"] });
    queryClient.setQueryData(["scan", "month", "2026", "SET"], pago);

    // A resposta velha (anterior ao "pago") chega depois do cancelamento.
    responder({ contasDoMes: pendente, totais: {} });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(queryClient.getQueryData(["scan", "month", "2026", "SET"])).toEqual(pago);
  });
});

describe("useScanPeriodoAtual escolhe o mês do calendário", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    relogio.hoje = new Date(2026, 10, 16, 12);
  });

  it("anos [2025, 2026] e meses de 2026 JAN a DEZ, hoje 16/11/2026: o resultado tem ano 2026 e mês NOV (não DEZ)", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "scan_list_years") return ["2025", "2026"];
      if (cmd === "scan_list_months" && (args as { ano?: string })?.ano === "2026") {
        return ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];
      }
      throw new Error(`Comando inesperado: ${cmd}`);
    });

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useScanPeriodoAtual(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.mes).toBeDefined();
    });
    expect(result.current.ano).toBe("2026");
    expect(result.current.mes).toBe("NOV");
  });

  it("meses de 2026 só JAN a OUT, hoje 16/11/2026: mês OUT (último não futuro)", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "scan_list_years") return ["2025", "2026"];
      if (cmd === "scan_list_months" && (args as { ano?: string })?.ano === "2026") {
        return ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT"];
      }
      throw new Error(`Comando inesperado: ${cmd}`);
    });

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useScanPeriodoAtual(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.mes).toBeDefined();
    });
    expect(result.current.ano).toBe("2026");
    expect(result.current.mes).toBe("OUT");
  });

  it("anos [2025] apenas, hoje em 2026: ano 2025 e o último mês de 2025", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "scan_list_years") return ["2025"];
      if (cmd === "scan_list_months" && (args as { ano?: string })?.ano === "2025") {
        return ["OUT", "NOV", "DEZ"];
      }
      throw new Error(`Comando inesperado: ${cmd}`);
    });

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useScanPeriodoAtual(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.mes).toBeDefined();
    });
    expect(result.current.ano).toBe("2025");
    expect(result.current.mes).toBe("DEZ");
  });

  it("lista de meses vazia: mes undefined", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months" && (args as { ano?: string })?.ano === "2026") {
        return [];
      }
      throw new Error(`Comando inesperado: ${cmd}`);
    });

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useScanPeriodoAtual(), { wrapper });

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("scan_list_months", { ano: "2026" }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.ano).toBe("2026");
    expect(result.current.mes).toBeUndefined();
  });
});

describe("useVigiaDocumentos", () => {
  beforeEach(() => {
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn());
  });

  it("assina dados:atualizados, invalida scan/caixa/renda e desliga ao desmontar", async () => {
    const parar = vi.fn();
    let aoEmitir: (() => void) | undefined;
    listenMock.mockImplementation((_evento: string, cb: () => void) => {
      aoEmitir = cb;
      return Promise.resolve(parar);
    });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { unmount } = renderHook(() => useVigiaDocumentos(), { wrapper });

    expect(listenMock).toHaveBeenCalledWith("dados:atualizados", expect.any(Function));
    aoEmitir?.();
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["scan"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda"] });

    unmount();
    await waitFor(() => expect(parar).toHaveBeenCalledTimes(1));
  });

  it("rejeição de listen não gera unhandledrejection ao montar nem ao desmontar", async () => {
    const nodeProcess = (
      globalThis as unknown as {
        process?: {
          on(e: "unhandledRejection", fn: (r: unknown) => void): void;
          off(e: "unhandledRejection", fn: (r: unknown) => void): void;
        };
      }
    ).process;
    expect(nodeProcess).toBeDefined();
    const rejeicoes: unknown[] = [];
    const aoRejeitar = (motivo: unknown) => {
      rejeicoes.push(motivo);
    };
    nodeProcess?.on("unhandledRejection", aoRejeitar);
    listenMock.mockRejectedValueOnce(new Error("sem bridge Tauri"));
    try {
      const { wrapper } = criarWrapper();
      const { unmount } = renderHook(() => useVigiaDocumentos(), { wrapper });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      unmount();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(rejeicoes).toEqual([]);
    } finally {
      nodeProcess?.off("unhandledRejection", aoRejeitar);
    }
  });
});
