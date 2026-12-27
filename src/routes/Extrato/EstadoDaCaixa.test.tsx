import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EstadoDaCaixa } from "./EstadoDaCaixa";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("EstadoDaCaixa — relógio periódico de 60s", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 16, 12, 0, 0));
    invokeCommandMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("atualiza o estado de em dia para parada após 60s sem refetch nem Date.now() no render", async () => {
    const agoraS = Math.floor(Date.now() / 1000);
    // 3590s atrás: ainda em dia (< 3600s). Depois de 60s passa para 3650s (> 3600s) -> parada.
    const ultima = agoraS - 3590;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "caixa_ultima_triagem") return Promise.resolve(ultima);
      if (cmd === "caixa_estado_sincronia") return Promise.resolve("rodando");
      if (cmd === "caixa_pendentes") return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchInterval: false } },
    });
    qc.setQueryData(["caixa", "ultima-triagem"], ultima);
    qc.setQueryData(["caixa", "sincronia"], "rodando");
    qc.setQueryData(["caixa", "pendentes"], []);

    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <EstadoDaCaixa />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain("Caixa em dia");

    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });

    expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain("Sem verificar desde");
    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });
});
