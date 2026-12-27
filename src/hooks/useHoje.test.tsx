import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHoje } from "./useHoje";

describe("useHoje", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 27, 23, 59, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("devolve a data de agora na primeira renderização", () => {
    const { result } = renderHook(() => useHoje());
    expect(result.current.getDate()).toBe(27);
  });

  it("vira o dia sozinho quando passa da meia-noite local com o app aberto", () => {
    const { result } = renderHook(() => useHoje());

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 1000);
    });

    expect(result.current.getDate()).toBe(28);
  });
});
