import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const { listenMock } = vi.hoisted(() => ({ listenMock: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn() }));

import { useVigiaDocumentos } from "./useScan";

describe("useVigiaDocumentos", () => {
  // Regressão (S-CAR-5, 14/11/2026): contracheque de pagamento novo na pasta não atualizava a receita do mês.
  it("arquivo novo na pasta recarrega contas, caixa de entrada e a receita do mês", async () => {
    let aoAtualizar: (() => void) | undefined;
    listenMock.mockImplementation((evento: string, cb: () => void) => {
      if (evento === "dados:atualizados") aoAtualizar = cb;
      return Promise.resolve(vi.fn());
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    for (const chave of [["scan", "month", "2026", "NOV"], ["caixa", "lista"], ["renda", "ano", "2026"], ["renda", "contracheque", "2026", "11"]]) {
      queryClient.setQueryData(chave, null);
    }
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    renderHook(() => useVigiaDocumentos(), { wrapper });
    expect(aoAtualizar).toBeDefined();
    act(() => aoAtualizar?.());

    const invalidada = (chave: string[]) => queryClient.getQueryState(chave)?.isInvalidated;
    expect(invalidada(["scan", "month", "2026", "NOV"])).toBe(true);
    expect(invalidada(["caixa", "lista"])).toBe(true);
    expect(invalidada(["renda", "ano", "2026"])).toBe(true);
    expect(invalidada(["renda", "contracheque", "2026", "11"])).toBe(true);
  });
});
