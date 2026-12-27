import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgora, useAgoraNoInstante } from "./useAgora";

describe("useAgora", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 28, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("avança a cada intervalo com o componente montado", () => {
    const { result } = renderHook(() => useAgora(60_000));
    const inicio = result.current.getTime();

    act(() => {
      vi.advanceTimersByTime(59_999);
    });
    expect(result.current.getTime()).toBe(inicio);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.getTime()).toBe(inicio + 60_000);
  });

  it("para o intervalo ao desmontar", () => {
    const { unmount } = renderHook(() => useAgora(60_000));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("com ativo=false não cria setInterval e passa a atualizar quando ativo vira true", () => {
    const { result, rerender } = renderHook(({ ativo }) => useAgora(60_000, ativo), {
      initialProps: { ativo: false },
    });
    const inicio = result.current.getTime();
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(result.current.getTime()).toBe(inicio);

    rerender({ ativo: true });
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current.getTime()).toBe(inicio + 180_000);

    rerender({ ativo: false });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useAgoraNoInstante", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 28, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("avança uma vez, exatamente no instante pedido", () => {
    const inicio = Date.now();
    const { result } = renderHook(() => useAgoraNoInstante(inicio + 90_000));

    act(() => {
      vi.advanceTimersByTime(89_999);
    });
    expect(result.current.getTime()).toBe(inicio);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.getTime()).toBe(inicio + 90_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sem instante não agenda nada", () => {
    renderHook(() => useAgoraNoInstante(null));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("instante que já passou depois de montar atualiza na hora", () => {
    const { result, rerender } = renderHook(({ instante }) => useAgoraNoInstante(instante), {
      initialProps: { instante: null as number | null },
    });
    const montagem = result.current.getTime();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    rerender({ instante: montagem + 1_000 });
    expect(result.current.getTime()).toBe(montagem + 5_000);
  });

  it("cancela o agendamento ao desmontar", () => {
    const { unmount } = renderHook(() => useAgoraNoInstante(Date.now() + 60_000));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
