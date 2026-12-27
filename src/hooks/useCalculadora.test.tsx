import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCalculadora } from "./useCalculadora";
import { ATRASO_CALCULO_MS } from "./useChaveAtrasada";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

interface EntradaTeste {
  valor: number;
}

interface SaidaTeste {
  total: number;
}

function criarWrapper() {
  // Padrão da biblioteca (3 tentativas): o "sem retry" do hook tem de vir do próprio hook.
  const queryClient = new QueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useCalculadora", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeCommandMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("entrada null nao chama o IPC e mantem o ultimo resultado", async () => {
    invokeCommandMock.mockResolvedValue({ total: 100 });
    const wrapper = criarWrapper();
    const { result, rerender } = renderHook(
      ({ entrada }) => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", entrada),
      {
        initialProps: { entrada: { valor: 10 } as EntradaTeste | null },
        wrapper,
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({ total: 100 });

    rerender({ entrada: null });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });

    // Nenhuma chamada nova do IPC e data continua o último resultado
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({ total: 100 });
  });

  it("5 mudancas de entrada dentro da pausa resulta em uma chamada so", async () => {
    invokeCommandMock.mockImplementation((_cmd, { entrada }: { entrada: EntradaTeste }) =>
      Promise.resolve({ total: entrada.valor * 10 }),
    );
    const wrapper = criarWrapper();
    const { result, rerender } = renderHook(
      ({ entrada }) => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", entrada),
      {
        initialProps: { entrada: null as EntradaTeste | null },
        wrapper,
      },
    );

    expect(invokeCommandMock).not.toHaveBeenCalled();

    // 5 mudanças de entrada dentro da janela de 150 ms
    for (let i = 1; i <= 5; i++) {
      rerender({ entrada: { valor: i } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
    }

    expect(invokeCommandMock).not.toHaveBeenCalled();

    // Avança o restante da pausa após a última tecla
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("calcular_teste", { entrada: { valor: 5 } });
    expect(result.current.data).toEqual({ total: 50 });
  });

  it("L9: resposta em tempo real — a pausa é de no máximo 50 ms e a resposta chega logo depois dela", async () => {
    expect(ATRASO_CALCULO_MS).toBeLessThanOrEqual(50);
    invokeCommandMock.mockImplementation((_cmd, { entrada }: { entrada: EntradaTeste }) =>
      Promise.resolve({ total: entrada.valor * 10 }),
    );
    const { result } = renderHook(() => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", { valor: 7 }), {
      wrapper: criarWrapper(),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS + 1);
    });

    expect(result.current.data).toEqual({ total: 70 });
  });

  it("a mesma entrada de novo nao gera chamadas novas (staleTime infinito)", async () => {
    invokeCommandMock.mockResolvedValue({ total: 100 });
    const wrapper = criarWrapper();
    const { result, rerender } = renderHook(
      ({ entrada }) => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", entrada),
      {
        initialProps: { entrada: { valor: 10 } as EntradaTeste | null },
        wrapper,
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({ total: 100 });

    // Nova referência com o mesmo valor JSON
    rerender({ entrada: { valor: 10 } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({ total: 100 });
  });

  it("voltar a uma entrada ja vista e instantaneo sem nova chamada do IPC", async () => {
    invokeCommandMock.mockImplementation((_cmd, { entrada }: { entrada: EntradaTeste }) =>
      Promise.resolve({ total: entrada.valor * 10 }),
    );
    const wrapper = criarWrapper();
    const { result, rerender } = renderHook(
      ({ entrada }) => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", entrada),
      {
        initialProps: { entrada: { valor: 10 } as EntradaTeste | null },
        wrapper,
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({ total: 100 });

    // Muda para valor 20
    rerender({ entrada: { valor: 20 } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    expect(result.current.data).toEqual({ total: 200 });

    // Volta para valor 10
    rerender({ entrada: { valor: 10 } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    // Nenhuma chamada nova do IPC e resultado do cache imediatamente disponível
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    expect(result.current.data).toEqual({ total: 100 });
  });

  it("emDia so e true quando o resultado e o da entrada atual", async () => {
    let resolverPromessa: ((res: SaidaTeste) => void) | null = null;
    invokeCommandMock.mockImplementation(
      () =>
        new Promise<SaidaTeste>((resolve) => {
          resolverPromessa = resolve;
        }),
    );

    const wrapper = criarWrapper();
    const { result, rerender } = renderHook(
      ({ entrada }) => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", entrada),
      {
        initialProps: { entrada: null as EntradaTeste | null },
        wrapper,
      },
    );

    // Entrada null: false
    expect(result.current.emDia).toBe(false);

    // Muda para valor 10
    rerender({ entrada: { valor: 10 } });

    // Logo após mudar (antes da pausa): false
    expect(result.current.emDia).toBe(false);

    // Avança o atraso de cálculo para disparar o IPC
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });

    // Em voo (resultado ainda não chegou): false
    expect(result.current.emDia).toBe(false);

    // Resposta chega
    await act(async () => {
      resolverPromessa?.({ total: 100 });
      await vi.advanceTimersByTimeAsync(1);
    });

    // Depois que o resultado da entrada atual chega: true
    expect(result.current.emDia).toBe(true);
    expect(result.current.data).toEqual({ total: 100 });

    // Logo após mudar a entrada (antes da pausa): false
    rerender({ entrada: { valor: 20 } });
    expect(result.current.emDia).toBe(false);

    // Com entrada null: false
    rerender({ entrada: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(result.current.emDia).toBe(false);
  });

  it("erro do comando nao faz retry: uma unica chamada e isError true", async () => {
    const erroIpc = new Error("falha IPC no rust");
    invokeCommandMock.mockRejectedValue(erroIpc);

    const wrapper = criarWrapper();
    const { result } = renderHook(
      () => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", { valor: 10 }),
      { wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.isError).toBe(true);
    expect(result.current.error).toEqual(erroIpc);
    expect(result.current.emDia).toBe(false);

    // Avança tempo adicional para assegurar que não ocorre retry
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("entradaDoResultado é a entrada que gerou o dado na tela, estável enquanto se digita", async () => {
    invokeCommandMock.mockImplementation(async (_c: string, { entrada }: { entrada: EntradaTeste }) => ({
      total: entrada.valor * 10,
    }));
    const wrapper = criarWrapper();
    const { result, rerender } = renderHook(
      ({ entrada }) => useCalculadora<EntradaTeste, SaidaTeste>("calcular_teste", entrada),
      { initialProps: { entrada: { valor: 1 } as EntradaTeste | null }, wrapper },
    );
    expect(result.current.entradaDoResultado).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    const primeira = result.current.entradaDoResultado;
    expect(primeira).toEqual({ valor: 1 });

    // Digitando: o dado ainda é o da entrada 1, e o objeto não muda (memo de quem lê não re-renderiza).
    rerender({ entrada: { valor: 2 } });
    rerender({ entrada: { valor: 23 } });
    expect(result.current.entradaDoResultado).toBe(primeira);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.data).toEqual({ total: 230 });
    expect(result.current.entradaDoResultado).toEqual({ valor: 23 });
  });
});