import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  redefinirVarreduraParaTestes,
  useEscutaExtracaoHistorica,
  useHistoricoGastosMensais,
  useMigracaoExtracaoHistoricaBackground,
  useMigracaoImportarJsonLegado,
  useMigracaoMaterializarHistorico,
  useProgressoVarreduraHistorica,
} from "./useHistorico";

const { invokeCommandMock, listenMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  listenMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

type Callback = (evento: { payload: unknown }) => void;

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("useHistoricoGastosMensais", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("expõe os dados devolvidos pela query", async () => {
    invokeCommandMock.mockResolvedValue([{ ano: "2025", mes: "JAN", totalCentavos: 1000 }]);
    const { result } = renderHook(() => useHistoricoGastosMensais(), { wrapper });

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(invokeCommandMock).toHaveBeenCalledWith("migracao_historico_gastos_mensais");
  });
});

describe("useMigracaoImportarJsonLegado", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("invalida scan e orcamento no sucesso", async () => {
    invokeCommandMock.mockResolvedValue({ overridesMigrados: 1, avulsosMigrados: 0, metasOrcamentoMigradas: 0, avisos: [] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useMigracaoImportarJsonLegado(), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });

    await act(async () => {
      await result.current.mutateAsync();
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["scan"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["orcamento"] });
  });
});

describe("useMigracaoMaterializarHistorico", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("invalida a query de gastos mensais no sucesso", async () => {
    invokeCommandMock.mockResolvedValue({ anosProcessados: 1, mesesProcessados: 1, contasGravadas: 1 });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useMigracaoMaterializarHistorico(), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });

    await act(async () => {
      await result.current.mutateAsync();
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["historico", "gastos-mensais"] });
  });
});

describe("useMigracaoExtracaoHistoricaBackground", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn());
    redefinirVarreduraParaTestes();
  });

  it("liga 'rodando' ao disparar a varredura", async () => {
    invokeCommandMock.mockResolvedValue(undefined);
    const { result } = renderHook(() => useMigracaoExtracaoHistoricaBackground(), { wrapper });

    await act(async () => {
      await result.current.iniciar.mutateAsync();
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("iniciar_extracao_historica_background");
    expect(result.current.rodando).toBe(true);
  });

  it("mantém 'rodando' depois que a tela desmonta e monta de novo (troca de aba)", async () => {
    invokeCommandMock.mockResolvedValue(undefined);
    const primeira = renderHook(() => useMigracaoExtracaoHistoricaBackground(), { wrapper });
    await act(async () => {
      await primeira.result.current.iniciar.mutateAsync();
    });
    primeira.unmount();

    const segunda = renderHook(() => useMigracaoExtracaoHistoricaBackground(), { wrapper });

    expect(segunda.result.current.rodando).toBe(true);
  });

  it("relê o status no backend quando o disparo falha", async () => {
    invokeCommandMock.mockImplementation((cmd: string) =>
      cmd === "iniciar_extracao_historica_background"
        ? Promise.reject("Já existe uma varredura em andamento.")
        : Promise.resolve(true),
    );
    const { result } = renderHook(() => useMigracaoExtracaoHistoricaBackground(), { wrapper });

    await act(async () => {
      await result.current.iniciar.mutateAsync().catch(() => undefined);
    });

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("extracao_historica_status"));
    expect(result.current.rodando).toBe(true);
  });
});

describe("useEscutaExtracaoHistorica", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    listenMock.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    redefinirVarreduraParaTestes();
  });

  it("hidrata 'rodando' pelo backend ao montar", async () => {
    invokeCommandMock.mockResolvedValue(true);
    listenMock.mockResolvedValue(vi.fn());

    const { result } = renderHook(
      () => {
        useEscutaExtracaoHistorica();
        return useMigracaoExtracaoHistoricaBackground();
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.rodando).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("extracao_historica_status");
  });

  it("assina cada evento uma única vez, atualiza o progresso e conclui invalidando e avisando", async () => {
    const callbacks: Record<string, Callback> = {};
    listenMock.mockImplementation((evento: string, cb: Callback) => {
      callbacks[evento] = cb;
      return Promise.resolve(vi.fn());
    });
    invokeCommandMock.mockResolvedValue(false);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(
      () => {
        useEscutaExtracaoHistorica();
        return { varredura: useMigracaoExtracaoHistoricaBackground(), progresso: useProgressoVarreduraHistorica() };
      },
      { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> },
    );

    expect(listenMock).toHaveBeenCalledTimes(2);

    act(() => {
      callbacks["historico:progresso"]?.({
        payload: { processados: 1, total: 5, valorEncontradoCentavos: 4500, arquivo: "fatura-luz.pdf" },
      });
    });
    expect(result.current.progresso).toEqual({
      processados: 1,
      total: 5,
      valorEncontradoCentavos: 4500,
      arquivo: "fatura-luz.pdf",
    });
    expect(result.current.varredura.rodando).toBe(true);

    const payload = {
      ok: true,
      arquivosProcessados: 12,
      materializacao: { anosProcessados: 3, mesesProcessados: 30, contasGravadas: 400 },
    };
    act(() => {
      callbacks["historico:concluido"]?.({ payload });
    });

    expect(result.current.varredura.rodando).toBe(false);
    expect(result.current.varredura.ultimoResultado).toEqual(payload);
    expect(result.current.progresso).toBeNull();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["historico", "gastos-mensais"] });
    expect(toastMock.success).toHaveBeenCalledWith("Histórico atualizado: 12 arquivo(s) processado(s).");
  });

  it("status lido no boot que chega depois de um evento de progresso não desliga a varredura", async () => {
    const callbacks: Record<string, Callback> = {};
    listenMock.mockImplementation((evento: string, cb: Callback) => {
      callbacks[evento] = cb;
      return Promise.resolve(vi.fn());
    });
    let responderStatus: (rodando: boolean) => void = () => undefined;
    invokeCommandMock.mockReturnValue(new Promise<boolean>((resolver) => (responderStatus = resolver)));

    const { result } = renderHook(
      () => {
        useEscutaExtracaoHistorica();
        return useMigracaoExtracaoHistoricaBackground();
      },
      { wrapper },
    );
    act(() => {
      callbacks["historico:progresso"]?.({
        payload: { processados: 1, total: 5, valorEncontradoCentavos: 0, arquivo: "a.pdf" },
      });
    });

    await act(async () => responderStatus(false));

    expect(result.current.rodando).toBe(true);
  });

  it("ao concluir a extração histórica, Contas e Contracheque recarregam", () => {
    const callbacks: Record<string, Callback> = {};
    listenMock.mockImplementation((evento: string, cb: Callback) => {
      callbacks[evento] = cb;
      return Promise.resolve(vi.fn());
    });
    invokeCommandMock.mockResolvedValue(false);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    queryClient.setQueryData(["renda", "contracheque", "2026", "05"], null);
    queryClient.setQueryData(["renda", "ano", "2026"], []);

    renderHook(() => useEscutaExtracaoHistorica(), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });

    act(() => {
      callbacks["historico:concluido"]?.({
        payload: { ok: true, arquivosProcessados: 2, erro: null },
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["scan"] });
    expect(queryClient.getQueryState(["renda", "contracheque", "2026", "05"])?.isInvalidated).toBe(true);
    // Regressão (S-CAR-5, 14/11/2026): a receita do mês ficava com o valor de antes da extração.
    expect(queryClient.getQueryState(["renda", "ano", "2026"])?.isInvalidated).toBe(true);
  });

  it("rejeição de listen em useEscutaExtracaoHistorica não gera unhandledrejection ao montar nem ao desmontar", async () => {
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
    invokeCommandMock.mockResolvedValue(false);
    listenMock.mockRejectedValue(new Error("sem bridge Tauri"));
    try {
      const { unmount } = renderHook(() => useEscutaExtracaoHistorica(), { wrapper });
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
