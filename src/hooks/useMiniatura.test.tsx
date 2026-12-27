import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useMiniatura } from "./useMiniatura";

const { invokeCommandMock, convertFileSrcMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  convertFileSrcMock: vi.fn((caminho: string) => `asset://${caminho}`),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: convertFileSrcMock }));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useMiniatura", () => {
  it("não chama o backend quando desabilitada (sem hover)", () => {
    renderHook(() => useMiniatura("C:/x/fatura.pdf", false), { wrapper });
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("busca e converte o caminho retornado quando habilitada", async () => {
    invokeCommandMock.mockResolvedValue({ ok: true, caminho: "C:/cache/hash.webp" });

    const { result } = renderHook(() => useMiniatura("C:/x/fatura.pdf", true), { wrapper });

    await waitFor(() => expect(result.current.data).toBe("asset://C:/cache/hash.webp"));
    expect(invokeCommandMock).toHaveBeenCalledWith("miniatura_obter", { caminho: "C:/x/fatura.pdf" });
  });

  it("devolve null quando o backend não tem miniatura disponível, sem lançar", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, caminho: null });

    const { result } = renderHook(() => useMiniatura("C:/x/fatura.pdf", true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });
});
