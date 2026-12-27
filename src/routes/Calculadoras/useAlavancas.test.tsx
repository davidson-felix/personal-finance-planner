import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATRASO_CALCULO_MS } from "@/hooks/useChaveAtrasada";
import type { IdadeDoMilhaoEntrada, Resposta } from "@/types/calculadoras";
import { loteCenarios } from "./tabelaCenarios";
import { useRespostasCenarios } from "./useAlavancas";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const MILHAO: IdadeDoMilhaoEntrada = {
  idadeAtualAnos: 30,
  patrimonioAtualCentavos: 5_000_000,
  aporteMensalCentavos: 100_000,
  taxaAnualBp: 1_000,
  metaCentavos: 100_000_000,
  inflacaoAnualBp: 450,
};

function responder(_cmd: string, { entradas }: { entradas: IdadeDoMilhaoEntrada[] }): Promise<Resposta[]> {
  return Promise.resolve(
    entradas.map((e) => ({ estado: "ok" as const, valor: 400 - Math.trunc(e.aporteMensalCentavos / 10_000) })),
  );
}

function criarWrapper() {
  const queryClient = new QueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useRespostasCenarios", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeCommandMock.mockReset();
    invokeCommandMock.mockImplementation(responder);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("uma chamada por pausa com o lote inteiro, nenhuma por tecla", async () => {
    const { result, rerender } = renderHook(
      ({ entrada }) => useRespostasCenarios("idade_do_milhao", entrada, (e) => loteCenarios("idade-do-milhao", e)),
      {
        initialProps: { entrada: MILHAO as IdadeDoMilhaoEntrada | null },
        wrapper: criarWrapper(),
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("calculadora_respostas", {
      calculadora: "idade_do_milhao",
      entradas: loteCenarios("idade-do-milhao", MILHAO),
    });
    expect(result.current.emDia).toBe(true);

    for (const aporte of [110_000, 120_000, 130_000, 140_000, 150_000]) {
      rerender({ entrada: { ...MILHAO, aporteMensalCentavos: aporte } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS / 5);
      });
    }
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.emDia).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
    expect(result.current.emDia).toBe(true);
  });

  it("entrada inválida não chama o Rust e mantém o último lote válido; volta ao cache sem repetir IPC", async () => {
    const { result, rerender } = renderHook(
      ({ entrada, ativo }) =>
        useRespostasCenarios("idade_do_milhao", entrada, (e) => loteCenarios("idade-do-milhao", e), ativo),
      {
        initialProps: { entrada: MILHAO as IdadeDoMilhaoEntrada | null, ativo: false },
        wrapper: criarWrapper(),
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(invokeCommandMock).not.toHaveBeenCalled();

    rerender({ entrada: MILHAO, ativo: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    const antes = result.current.lote;
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    rerender({ entrada: null, ativo: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(result.current.lote).toEqual(antes);
    expect(result.current.emDia).toBe(false);

    rerender({ entrada: { ...MILHAO, taxaAnualBp: 1_100 }, ativo: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    rerender({ entrada: MILHAO, ativo: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ATRASO_CALCULO_MS);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(2);
  });
});
