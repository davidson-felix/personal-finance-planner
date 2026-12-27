import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { invokeCommandMock, invokeProtecaoMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  invokeProtecaoMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: invokeCommandMock,
  invokeProtecao: invokeProtecaoMock,
}));

import { useAnotacoesExportarMarkdown } from "./useAnotacoes";
import { useDadosExportarCsv } from "./useDb";
import { useGravarResumoIA } from "./useProtecao";
import { useRelatorioExportarMes } from "./useRelatorio";

afterEach(() => {
  invokeCommandMock.mockReset();
  invokeProtecaoMock.mockReset();
});

function montar() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("gcTime: 0 e limpeza de variáveis para mutações com PIN", () => {
  it("useRelatorioExportarMes: gcTime: 0 deixa MutationCache vazio após desmontar", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: true });
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useRelatorioExportarMes(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ ano: "2026", mes: "OUT", formato: "txt", pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useDadosExportarCsv: gcTime: 0 deixa MutationCache vazio após desmontar", async () => {
    invokeCommandMock.mockResolvedValueOnce({ arquivos: 1, pasta: "/tmp", cancelado: false });
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useDadosExportarCsv(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("1234");
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useAnotacoesExportarMarkdown: gcTime: 0 deixa MutationCache vazio após desmontar", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: true, cancelado: false, erro: null });
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useAnotacoesExportarMarkdown(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("1234");
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useGravarResumoIA: gcTime: 0 deixa MutationCache vazio após desmontar", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({ caminho: "/tmp/resumo.json" });
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useGravarResumoIA(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });
});
