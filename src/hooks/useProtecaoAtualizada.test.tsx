import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const ouvintes = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: (evento: string, aoOuvir: () => void) => {
    ouvintes.set(evento, aoOuvir);
    return Promise.resolve(() => ouvintes.delete(evento));
  },
}));

import { useProtecaoAtualizada } from "./useProtecao";

describe("useProtecaoAtualizada", () => {
  it("o aviso da varredura de fundo faz o status da proteção ser relido", async () => {
    const cliente = new QueryClient();
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    const envolver = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
    );
    const { unmount } = renderHook(() => useProtecaoAtualizada(), { wrapper: envolver });
    await act(async () => {});

    act(() => ouvintes.get("protecao:atualizada")?.());
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["protecao", "status"] });

    unmount();
    await act(async () => {});
    expect(ouvintes.has("protecao:atualizada")).toBe(false);
  });
});
