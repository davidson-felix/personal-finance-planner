import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeCommandMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: invokeCommandMock,
}));

import { useSenhasPdfListar, useSenhasPdfSalvar, useSenhasPdfRemover } from "./useSenhasPdf";

function criarAmbiente() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const spyInvalidar = vi.spyOn(queryClient, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, spyInvalidar, wrapper };
}

describe("useSenhasPdf", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("useSenhasPdfListar lê lista de emissores do backend", async () => {
    invokeCommandMock.mockResolvedValueOnce([{ id: "1", rotulo: "Claro", padrao: "claro" }]);
    const { wrapper } = criarAmbiente();
    const { result } = renderHook(() => useSenhasPdfListar(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([{ id: "1", rotulo: "Claro", padrao: "claro" }]);
  });

  it("useSenhasPdfSalvar invalida senhas-pdf, scan e extracao/status (B-CFG-4)", async () => {
    invokeCommandMock.mockResolvedValueOnce({ reprocessados: 1 });
    const { spyInvalidar, wrapper } = criarAmbiente();
    const { result } = renderHook(() => useSenhasPdfSalvar(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ rotulo: "Claro", padrao: "claro", senha: "123" });
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("senhas_pdf_salvar", {
      rotulo: "Claro",
      padrao: "claro",
      senha: "123",
    });
    expect(spyInvalidar).toHaveBeenCalledWith({ queryKey: ["senhas-pdf"] });
    expect(spyInvalidar).toHaveBeenCalledWith({ queryKey: ["scan"] });
    expect(spyInvalidar).toHaveBeenCalledWith({ queryKey: ["extracao", "status"] });
  });

  it("useSenhasPdfRemover invalida senhas-pdf e extracao/status (B-CFG-4)", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { spyInvalidar, wrapper } = criarAmbiente();
    const { result } = renderHook(() => useSenhasPdfRemover(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("id-123");
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("senhas_pdf_remover", { id: "id-123" });
    expect(spyInvalidar).toHaveBeenCalledWith({ queryKey: ["senhas-pdf"] });
    expect(spyInvalidar).toHaveBeenCalledWith({ queryKey: ["extracao", "status"] });
  });
});
