import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { usePdfExtractValues } from "./useExtracao";

describe("usePdfExtractValues", () => {
  it("ler os valores de novo recarrega as contas e o contracheque de pagamento, que usa a mesma leitura", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce({ ok: true, erro: null, total: 3, novos: 3 });
    const queryClient = criarQueryClient();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    queryClient.setQueryData(["renda", "contracheque", "2026", "05"], null);
    queryClient.setQueryData(["renda", "ano", "2026"], []);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePdfExtractValues(), { wrapper });
    await result.current.mutateAsync({ ano: "2026", mes: "05" });

    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["scan"] }));
    await waitFor(() => expect(queryClient.getQueryState(["renda", "contracheque", "2026", "05"])?.isInvalidated).toBe(true));
    // Regressão (S-CAR-5, 14/11/2026): a receita do mês (Visão Geral, Orçamentos, Carteira) ficava com o valor antigo.
    expect(queryClient.getQueryState(["renda", "ano", "2026"])?.isInvalidated).toBe(true);
  });

  it("extração que falha não recarrega nada", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "falhou", total: 0, novos: 0 });
    const queryClient = criarQueryClient();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => usePdfExtractValues(), { wrapper });
    await result.current.mutateAsync({});

    expect(invalidar).not.toHaveBeenCalled();
  });
});
