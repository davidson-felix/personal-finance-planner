import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { proximoNivelZoom } from "@/lib/zoom";

const { setZoomMock } = vi.hoisted(() => ({ setZoomMock: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: setZoomMock }) }));
vi.mock("sonner", () => ({ toast: vi.fn() }));

import { useAtalhosZoom, useZoomFator } from "./useZoom";

function rolar(deltaY: number, ctrlKey = true) {
  const evento = new WheelEvent("wheel", { deltaY, ctrlKey, cancelable: true });
  window.dispatchEvent(evento);
  return evento;
}

function montar() {
  return renderHook(() => {
    useAtalhosZoom();
    return useZoomFator();
  });
}

describe("useAtalhosZoom", () => {
  beforeEach(() => {
    setZoomMock.mockReset();
    setZoomMock.mockResolvedValue(undefined);
  });

  it("Ctrl + roda para cima aumenta um degrau, salva e aplica no webview", async () => {
    const { result } = montar();
    const antes = result.current;

    let evento!: WheelEvent;
    act(() => {
      evento = rolar(-100);
    });

    expect(evento.defaultPrevented).toBe(true);
    expect(result.current).toBe(proximoNivelZoom(antes, 1));
    expect(localStorage.getItem("ui:zoom")).toBe(String(result.current));
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(result.current));
  });

  it("roda sem Ctrl não mexe no zoom nem cancela a rolagem da página", () => {
    const { result } = montar();
    const antes = result.current;

    let evento!: WheelEvent;
    act(() => {
      evento = rolar(-100, false);
    });

    expect(evento.defaultPrevented).toBe(false);
    expect(result.current).toBe(antes);
  });

  it("deltas pequenos de touchpad acumulam até valer um degrau", () => {
    const { result } = montar();
    const antes = result.current;

    act(() => {
      rolar(-20);
      rolar(-20);
    });
    expect(result.current).toBe(antes);

    act(() => {
      rolar(-20);
    });
    expect(result.current).toBe(proximoNivelZoom(antes, 1));
  });

  it("Ctrl+0 volta para 100%", () => {
    const { result } = montar();
    act(() => {
      rolar(-100);
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "0", ctrlKey: true, cancelable: true }));
    });

    expect(result.current).toBe(1);
  });

  it("B2-CASCA-10: Ctrl+0 durante composição IME (isComposing ou keyCode 229) não altera o zoom", () => {
    const { result } = montar();
    act(() => {
      rolar(-100);
    });
    const antes = result.current;
    expect(antes).not.toBe(1);

    const evComposing = new KeyboardEvent("keydown", {
      key: "0",
      ctrlKey: true,
      isComposing: true,
      cancelable: true,
    });
    const ev229 = new KeyboardEvent("keydown", {
      key: "0",
      ctrlKey: true,
      keyCode: 229,
      cancelable: true,
    });

    act(() => {
      window.dispatchEvent(evComposing);
      window.dispatchEvent(ev229);
    });

    expect(evComposing.defaultPrevented).toBe(false);
    expect(ev229.defaultPrevented).toBe(false);
    expect(result.current).toBe(antes);
  });
});
