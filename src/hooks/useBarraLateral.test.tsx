// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBarraLateral } from "./useBarraLateral";

describe("useBarraLateral", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("dentro de StrictMode, alternar chama setItem exatamente 1 vez com barraLateralTravada", () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() => useBarraLateral(), {
      wrapper: StrictMode,
    });

    setItemSpy.mockClear();

    act(() => {
      result.current.alternar();
    });

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(setItemSpy).toHaveBeenCalledWith("barraLateralTravada", "1");
  });

  it("Ctrl+B alterna a barra lateral quando não há diálogo aberto", () => {
    const { result } = renderHook(() => useBarraLateral());
    expect(result.current.travada).toBe(false);

    const evento = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evento);
    });

    expect(result.current.travada).toBe(true);
    expect(evento.defaultPrevented).toBe(true);
  });

  it("Ctrl+B é ignorado com [role=\"dialog\"] ou [role=\"alertdialog\"] aberto", () => {
    const { result } = renderHook(() => useBarraLateral());

    const dialogo = document.createElement("div");
    dialogo.setAttribute("role", "dialog");
    document.body.appendChild(dialogo);
    const evDialogo = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evDialogo);
    });
    expect(result.current.travada).toBe(false);
    expect(evDialogo.defaultPrevented).toBe(false);

    dialogo.remove();
    const alerta = document.createElement("div");
    alerta.setAttribute("role", "alertdialog");
    document.body.appendChild(alerta);
    const evAlerta = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evAlerta);
    });
    expect(result.current.travada).toBe(false);
    expect(evAlerta.defaultPrevented).toBe(false);
  });
});
