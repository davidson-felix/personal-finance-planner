import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { ASSENTAMENTO_ROTA_MS, useTelemetriaRota } from "@/hooks/useTelemetriaRota";

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={["/extrato"]}>{children}</MemoryRouter>;
}

function useTelemetriaComNavegacao() {
  useTelemetriaRota();
  return useNavigate();
}

describe("useTelemetriaRota", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    invokeCommandMock.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("envia a amostra da rota só depois que ela assenta", () => {
    renderHook(() => useTelemetriaRota(), { wrapper });

    act(() => vi.advanceTimersByTime(ASSENTAMENTO_ROTA_MS - 1));
    expect(invokeCommandMock).not.toHaveBeenCalled();

    act(() => vi.runAllTimers());
    expect(invokeCommandMock).toHaveBeenCalledOnce();
    const [comando, { amostra }] = invokeCommandMock.mock.calls[0];
    expect(comando).toBe("apm_rota");
    expect(amostra.rota).toBe("/extrato");
    expect(amostra.nosDom).toBeGreaterThan(0);
  });

  it("sair da rota antes de assentar cancela a amostra dela", () => {
    const { result } = renderHook(() => useTelemetriaComNavegacao(), { wrapper });

    act(() => vi.advanceTimersByTime(ASSENTAMENTO_ROTA_MS / 2));
    act(() => result.current("/carteira"));
    act(() => vi.runAllTimers());

    expect(invokeCommandMock).toHaveBeenCalledOnce();
    expect(invokeCommandMock.mock.calls[0][1].amostra.rota).toBe("/carteira");
  });
});
