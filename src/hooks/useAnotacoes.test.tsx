import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAnotacoesLer } from "./useAnotacoes";

const { invokeCommandMock, listenMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

function criarWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useAnotacoesLer", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue({ doc: null });
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn());
  });

  it("assina anotacoes:atualizadas, invalida as queries e desliga ao desmontar", async () => {
    const parar = vi.fn();
    let aoEmitir: (() => void) | undefined;
    listenMock.mockImplementation((_evento: string, cb: () => void) => {
      aoEmitir = cb;
      return Promise.resolve(parar);
    });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { unmount } = renderHook(() => useAnotacoesLer("2026-09"), { wrapper });

    expect(listenMock).toHaveBeenCalledWith("anotacoes:atualizadas", expect.any(Function));
    aoEmitir?.();
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["anotacoes"], exact: true });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["anotacoes", "2026-09"], exact: true });
    expect(invalidar).not.toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["anotacoes", "meses"] }));

    unmount();
    await waitFor(() => expect(parar).toHaveBeenCalledTimes(1));
  });

  it("invalida [anotacoes, meses] com exact: true apenas quando a competência do vivo muda", async () => {
    let aoEmitir: (() => void) | undefined;
    listenMock.mockImplementation((_evento: string, cb: () => void) => {
      aoEmitir = cb;
      return Promise.resolve(vi.fn());
    });
    invokeCommandMock
      .mockResolvedValueOnce({
        ok: true,
        doc: { competencia: { ano: 2026, mes: "OUT" }, itens: [], ordemLeitura: [], livre: "", pendentes: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        doc: { competencia: { ano: 2026, mes: "OUT" }, itens: [], ordemLeitura: [], livre: "", pendentes: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        doc: { competencia: { ano: 2026, mes: "NOV" }, itens: [], ordemLeitura: [], livre: "", pendentes: 0 },
      });

    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    renderHook(() => useAnotacoesLer(), { wrapper });

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["anotacoes", "meses"], exact: true });

    // Mesma competência (OUT -> OUT): não invalida meses.
    act(() => {
      aoEmitir?.();
    });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["anotacoes"], exact: true });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["anotacoes", "meses"], exact: true });

    // Mudança de competência (OUT -> NOV): invalida meses com exact: true.
    act(() => {
      aoEmitir?.();
    });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["anotacoes", "meses"], exact: true }),
    );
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
      const { unmount } = renderHook(() => useAnotacoesLer("2026-09"), { wrapper });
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
