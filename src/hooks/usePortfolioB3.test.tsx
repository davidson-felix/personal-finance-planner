import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumoImportacao, StatusB3 } from "@/types/domain";
import {
  CHAVE_STATUS_B3,
  useAberturaB3,
  useDesvincularB3,
  useEventosCarteira,
  useImportarB3,
  useMostrarArquivoB3,
  usePortfolioStatusB3,
  useVincularB3,
} from "./usePortfolioB3";

const { invokeCommandMock, listenMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  listenMock: vi.fn(),
  toastMock: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

type Callback = (evento: { payload: unknown }) => void;
let listeners: Record<string, Callback> = {};

function criarWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("usePortfolioB3", () => {
  beforeEach(() => {
    listeners = {};
    invokeCommandMock.mockReset();
    listenMock.mockReset();
    toastMock.success.mockReset();
    toastMock.warning.mockReset();
    toastMock.error.mockReset();

    listenMock.mockImplementation((evento: string, cb: Callback) => {
      listeners[evento] = cb;
      return Promise.resolve(vi.fn());
    });
  });

  it("evento cotacoes-atualizadas e b3:importado invalidam a carteira", async () => {
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    renderHook(() => useEventosCarteira(), { wrapper });

    expect(listenMock).toHaveBeenCalledWith("cotacoes-atualizadas", expect.any(Function));
    expect(listenMock).toHaveBeenCalledWith("b3:importado", expect.any(Function));

    listeners["cotacoes-atualizadas"]?.({ payload: null });
    const chamadaCotacoes = invalidateSpy.mock.calls.find(
      ([filtro]) => Array.isArray(filtro?.queryKey) && filtro.queryKey[0] === "portfolio" && typeof filtro.predicate === "function",
    )?.[0];
    expect(chamadaCotacoes).toBeDefined();
    expect(
      chamadaCotacoes?.predicate?.({ queryKey: ["portfolio", "status-b3"] } as never),
    ).toBe(false);
    expect(
      chamadaCotacoes?.predicate?.({ queryKey: ["portfolio"] } as never),
    ).toBe(true);
    expect(
      chamadaCotacoes?.predicate?.({ queryKey: ["portfolio", "sugestao-aportes", null] } as never),
    ).toBe(true);
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["portfolio", "status-b3"] });

    const resumo: ResumoImportacao = {
      arquivoNome: "movimentacao.xlsx",
      novas: 2,
      jaExistiam: 0,
      desconhecidas: 0,
      ativosAtualizados: 0,
      pendencias: 0,
      jaImportado: false,
      aviso: null,
    };
    listeners["b3:importado"]?.({ payload: [resumo] });
    expect(toastMock.success).toHaveBeenCalledWith("2 novas", { duration: 2000 });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio"] });
  });

  it("b3:importado com aviso emite toast.warning", async () => {
    const { wrapper } = criarWrapper();
    renderHook(() => useEventosCarteira(), { wrapper });

    const resumoComAviso: ResumoImportacao = {
      arquivoNome: "movimentacao.xlsx",
      novas: 1,
      jaExistiam: 0,
      desconhecidas: 0,
      ativosAtualizados: 0,
      pendencias: 0,
      jaImportado: false,
      aviso: "atenção necessária",
    };
    listeners["b3:importado"]?.({ payload: [resumoComAviso] });
    expect(toastMock.warning).toHaveBeenCalledWith("1 nova. atenção necessária.", { duration: Infinity });
  });

  it("useVincularB3 chama o comando com os nomes do Rust", async () => {
    const { wrapper } = criarWrapper();
    invokeCommandMock.mockResolvedValue({
      pastaConfigurada: true,
      ultimaImportacao: null,
      avisoMensal: false,
      semVinculo: [],
      incompletos: [],
      rendaFixaAberta: [],
    } satisfies StatusB3);

    const { result } = renderHook(() => useVincularB3(), { wrapper });
    result.current.mutate({ ativoChave: "TESOURO IPCA+ 2050", ativoId: "id-1" });

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_vincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
        ativoId: "id-1",
      }),
    );
  });

  it("useDesvincularB3 chama comando com ativoChave", async () => {
    const { wrapper } = criarWrapper();
    invokeCommandMock.mockResolvedValue({} as StatusB3);

    const { result } = renderHook(() => useDesvincularB3(), { wrapper });
    result.current.mutate("TESOURO IPCA+ 2050");

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_desvincular_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
      }),
    );
  });

  it("useAberturaB3 repassa dados de abertura", async () => {
    const { wrapper } = criarWrapper();
    invokeCommandMock.mockResolvedValue({} as StatusB3);

    const { result } = renderHook(() => useAberturaB3(), { wrapper });
    result.current.mutate({
      ativoChave: "TESOURO IPCA+ 2050",
      data: "2026-10-01",
      quantidadeMicros: 100_000,
      valorCentavos: 10_000,
    });

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_abertura_b3", {
        ativoChave: "TESOURO IPCA+ 2050",
        data: "2026-10-01",
        quantidadeMicros: 100_000,
        valorCentavos: 10_000,
      }),
    );
  });

  it("useMostrarArquivoB3 chama portfolio_b3_mostrar_arquivo", async () => {
    const { wrapper } = criarWrapper();
    invokeCommandMock.mockResolvedValue(undefined);

    const { result } = renderHook(() => useMostrarArquivoB3(), { wrapper });
    result.current.mutate();

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_b3_mostrar_arquivo"));
  });

  it("usePortfolioStatusB3 busca status da B3", async () => {
    const { wrapper } = criarWrapper();
    const statusEsperado: StatusB3 = {
      pastaConfigurada: true,
      ultimaImportacao: { arquivoNome: "mov.xlsx", importadoEm: "2026-10-01" },
      avisoMensal: false,
      semVinculo: [],
      incompletos: [],
      rendaFixaAberta: [],
    };
    invokeCommandMock.mockResolvedValue(statusEsperado);

    const { result } = renderHook(() => usePortfolioStatusB3(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(statusEsperado));
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_status_b3");
  });

  it("useImportarB3 chama portfolio_importar_b3_escolher e avisa resumo", async () => {
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const resumo: ResumoImportacao = {
      arquivoNome: "mov.xlsx",
      novas: 3,
      jaExistiam: 1,
      desconhecidas: 0,
      ativosAtualizados: 1,
      pendencias: 0,
      jaImportado: false,
      aviso: null,
    };
    invokeCommandMock.mockResolvedValue(resumo);

    const { result } = renderHook(() => useImportarB3(), { wrapper });
    result.current.mutate();

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_importar_b3_escolher"));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("3 novas · 1 já existia · 1 ativo atualizado", {
        duration: 2000,
      }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["portfolio"] });
  });

  it("useImportarB3 ignora quando diálogo é cancelado (null)", async () => {
    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    invokeCommandMock.mockResolvedValue(null);

    const { result } = renderHook(() => useImportarB3(), { wrapper });
    result.current.mutate();

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_importar_b3_escolher"));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("CHAVE_STATUS_B3 tem a chave esperada", () => {
    expect(CHAVE_STATUS_B3).toEqual(["portfolio", "status-b3"]);
  });

  it("rejeição de listen em useEventosCarteira não gera unhandledrejection ao montar nem ao desmontar", async () => {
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
    listenMock.mockRejectedValue(new Error("sem bridge Tauri"));
    try {
      const { wrapper } = criarWrapper();
      const { unmount } = renderHook(() => useEventosCarteira(), { wrapper });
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
