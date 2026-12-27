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

import { useLimpezaAreaTransferencia } from "./useLimpezaAreaTransferencia";

function wrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useLimpezaAreaTransferencia", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("padrao_ligado_enquanto_le", () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useLimpezaAreaTransferencia(), {
      wrapper: wrapper(),
    });

    expect(result.current.ativo).toBe(true);
    expect(result.current.isPending).toBe(true);
  });

  it("lê_o_valor_do_rust", async () => {
    invokeCommandMock.mockResolvedValueOnce(false);

    const { result } = renderHook(() => useLimpezaAreaTransferencia(), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.ativo).toBe(false);
  });

  it("definir_atualiza_o_cache", async () => {
    invokeCommandMock.mockResolvedValueOnce(true);
    invokeCommandMock.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() => useLimpezaAreaTransferencia(), {
      wrapper: wrapper(),
    });

    // `ativo` já vale true antes da leitura voltar; esperar o fim dela evita que a resposta velha sobrescreva o cache gravado depois.
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.ativo).toBe(true);

    await act(async () => {
      await result.current.definir(false);
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("area_transferencia_config_definir", {
      ativo: false,
    });
    // O TanStack Query avisa o hook em outro tick; `act` sozinho não espera esse render.
    await waitFor(() => expect(result.current.ativo).toBe(false));
  });
});
