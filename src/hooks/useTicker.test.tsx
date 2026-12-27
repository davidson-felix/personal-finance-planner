import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFrasePreferenciaDefinir, useTickerPreferenciaDefinir } from "./useTicker";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function criarWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useTicker — erro ao salvar preferência", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    vi.mocked(toast.error).mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("useTickerPreferenciaDefinir reverte cache e exibe erro claro em onError", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("banco bloqueado"));
    const { queryClient, wrapper } = criarWrapper();
    queryClient.setQueryData(["ticker", "preferencia"], true);
    const { result } = renderHook(() => useTickerPreferenciaDefinir(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(false).catch(() => undefined);
    });

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/Não foi possível salvar a preferência.*banco bloqueado/),
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
    await waitFor(() => expect(queryClient.getQueryData(["ticker", "preferencia"])).toBe(true));
  });

  it("useFrasePreferenciaDefinir reverte cache e exibe erro claro em onError", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("disco cheio"));
    const { queryClient, wrapper } = criarWrapper();
    queryClient.setQueryData(["frase", "preferencia"], false);
    const { result } = renderHook(() => useFrasePreferenciaDefinir(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(true).catch(() => undefined);
    });

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/Não foi possível salvar a preferência.*disco cheio/),
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
    await waitFor(() => expect(queryClient.getQueryData(["frase", "preferencia"])).toBe(false));
  });

  it("(B2-CASCA-3) retentativa bem-sucedida imediata após erro não é revertida pelo rollback atrasado", async () => {
    invokeCommandMock
      .mockRejectedValueOnce(new Error("falha transitória"))
      .mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = criarWrapper();
    queryClient.setQueryData(["ticker", "preferencia"], true);
    const { result } = renderHook(() => useTickerPreferenciaDefinir(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(false).catch(() => undefined);
      await result.current.mutateAsync(false);
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(queryClient.getQueryData(["ticker", "preferencia"])).toBe(false);
  });
});
