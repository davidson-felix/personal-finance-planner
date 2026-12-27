// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeCommand } from "@/lib/tauri";
import { useNavegacaoMes } from "./useNavegacaoMes";

vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn() }));

const DATA_HOJE = new Date(2026, 10, 5); // 2026-11-05
vi.mock("@/hooks/useHoje", () => ({
  useHoje: () => DATA_HOJE,
}));

function wrapperComQuery() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("useNavegacaoMes", () => {
  beforeEach(() => {
    vi.mocked(invokeCommand).mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("abre no mês corrente mesmo com pasta de mês futuro", async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months" && args?.ano === "2026") {
        return ["09", "10", "11", "12"];
      }
      return null;
    });

    const { result } = renderHook(() => useNavegacaoMes(), {
      wrapper: wrapperComQuery(),
    });

    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.ano).toBe("2026");
    expect(result.current.mes).toBe("11");
  });

  it("sem o mês corrente abre no mais recente que não seja futuro", async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months" && args?.ano === "2026") {
        return ["09", "10", "12"];
      }
      return null;
    });

    const { result } = renderHook(() => useNavegacaoMes(), {
      wrapper: wrapperComQuery(),
    });

    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.ano).toBe("2026");
    expect(result.current.mes).toBe("10");
  });
});
