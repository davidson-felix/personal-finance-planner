import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { useContrachequeDoAno } from "./useRenda";

function criarWrapper() {
  const queryClient = criarQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useContrachequeDoAno", () => {
  it("chama contracheque_do_ano com o ano e fica parado sem ano", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce({ meses: [], mesesFora: [] });
    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useContrachequeDoAno("2026"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("contracheque_do_ano", { ano: "2026" });

    invokeCommandMock.mockClear();
    renderHook(() => useContrachequeDoAno(undefined), { wrapper });
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });
});
