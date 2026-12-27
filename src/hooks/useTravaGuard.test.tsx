import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marcarDesbloqueado } from "@/lib/trava";

// Objeto estável: o efeito do hook depende da referência de `data`.
const estado = vi.hoisted(() => ({
  navigate: vi.fn(),
  seguranca: { ativo: true, minutosAutoTrava: 15 },
  leituraFalhou: false,
  inatividade: undefined as { ativo: boolean; travarNaBandeja: boolean } | undefined,
  ouvintes: new Map<string, () => void>(),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => estado.navigate }));
vi.mock("@/hooks/useSeguranca", () => ({
  useSegurancaRead: () =>
    estado.leituraFalhou
      ? { data: undefined, isPending: false, isError: true }
      : { data: estado.seguranca, isPending: false, isError: false },
}));
vi.mock("@/hooks/useProtecao", () => ({
  useProtecaoStatus: () => ({
    data: estado.inatividade ? { bloqueioInatividade: { ...estado.inatividade, minutos: 15 } } : undefined,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (evento: string, aoOuvir: () => void) => {
    estado.ouvintes.set(evento, aoOuvir);
    return Promise.resolve(() => estado.ouvintes.delete(evento));
  },
}));

import { useTravaGuard } from "./useTravaGuard";

const INICIO = new Date(2026, 9, 10, 9, 0, 0).getTime();
const UMA_HORA = 60 * 60_000;

describe("useTravaGuard", () => {
  beforeEach(() => {
    sessionStorage.clear();
    estado.navigate.mockReset();
    estado.seguranca = { ativo: true, minutosAutoTrava: 15 };
    estado.leituraFalhou = false;
    estado.inatividade = undefined;
    estado.ouvintes.clear();
    vi.useFakeTimers();
    vi.setSystemTime(INICIO);
  });

  it("H5: leitura da segurança que falha leva ao bloqueio, mesmo com a sessão marcada como desbloqueada", () => {
    marcarDesbloqueado();
    estado.leituraFalhou = true;
    renderHook(() => useTravaGuard());

    expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("B11: atividade depois do limite trava em vez de renovar a sessão", () => {
    marcarDesbloqueado();
    renderHook(() => useTravaGuard());

    vi.setSystemTime(INICIO + UMA_HORA);
    fireEvent.mouseMove(window);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
  });

  it("com o bloqueio desligado, mexer o mouse não grava atividade", () => {
    estado.seguranca = { ativo: false, minutosAutoTrava: 15 };
    renderHook(() => useTravaGuard());

    fireEvent.mouseMove(window);

    expect(sessionStorage.getItem("trava:ultima-atividade")).toBeNull();
    expect(estado.navigate).not.toHaveBeenCalled();
  });

  it("parado além do limite, a checagem seguinte leva para o bloqueio", () => {
    marcarDesbloqueado();
    renderHook(() => useTravaGuard());

    act(() => {
      vi.advanceTimersByTime(15 * 60_000);
    });
    expect(estado.navigate).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(estado.navigate).toHaveBeenCalledTimes(1);
    expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
  });

  it("depois de desmontado, mexer o mouse não grava atividade", () => {
    marcarDesbloqueado();
    const { unmount } = renderHook(() => useTravaGuard());
    unmount();

    vi.setSystemTime(INICIO + 60_000);
    fireEvent.mouseMove(window);

    expect(sessionStorage.getItem("trava:ultima-atividade")).toBe(String(INICIO));
  });

  describe("B2: atividade gravada no máximo uma vez por segundo", () => {
    function gravacoesDeAtividade(espiao: { mock: { calls: unknown[][] } }) {
      return espiao.mock.calls.filter(([chave]) => chave === "trava:ultima-atividade").length;
    }

    it("cem_movimentos_do_mouse_gravam_a_atividade_no_maximo_uma_vez_por_segundo", () => {
      marcarDesbloqueado();
      renderHook(() => useTravaGuard());
      const espiao = vi.spyOn(Storage.prototype, "setItem");

      vi.setSystemTime(INICIO + 1_000);
      for (let i = 0; i < 100; i++) fireEvent.mouseMove(window);
      vi.setSystemTime(INICIO + 1_999);
      for (let i = 0; i < 100; i++) fireEvent.mouseMove(window);

      expect(gravacoesDeAtividade(espiao)).toBe(1);
      expect(sessionStorage.getItem("trava:ultima-atividade")).toBe(String(INICIO + 1_000));
    });

    it("um_movimento_depois_do_segundo_seguinte_grava_de_novo_e_a_trava_continua_certa", () => {
      marcarDesbloqueado();
      renderHook(() => useTravaGuard());

      vi.setSystemTime(INICIO + 1_000);
      fireEvent.mouseMove(window);
      vi.setSystemTime(INICIO + 2_000);
      fireEvent.mouseMove(window);
      expect(sessionStorage.getItem("trava:ultima-atividade")).toBe(String(INICIO + 2_000));

      vi.setSystemTime(INICIO + 2_000 + 15 * 60_000);
      fireEvent.keyDown(window);
      expect(estado.navigate).not.toHaveBeenCalled();

      vi.setSystemTime(INICIO + 2_000 + 2 * 15 * 60_000 + 1);
      fireEvent.keyDown(window);
      expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
    });
  });

  describe("camada «Travar por inatividade» (T-D6)", () => {
    it("desligada, ficar parado uma hora não trava", () => {
      estado.inatividade = { ativo: false, travarNaBandeja: false };
      marcarDesbloqueado();
      renderHook(() => useTravaGuard());

      vi.setSystemTime(INICIO + UMA_HORA);
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      fireEvent.mouseMove(window);

      expect(estado.navigate).not.toHaveBeenCalled();
    });

    it("desligada, abrir o app sem desbloquear continua pedindo o PIN", () => {
      estado.inatividade = { ativo: false, travarNaBandeja: false };
      renderHook(() => useTravaGuard());

      expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
    });
  });

  describe("travar ao ir para a bandeja", () => {
    it("ligada, esconder a janela trava na hora", async () => {
      estado.inatividade = { ativo: true, travarNaBandeja: true };
      marcarDesbloqueado();
      renderHook(() => useTravaGuard());
      await act(async () => {});

      act(() => estado.ouvintes.get("janela:na-bandeja")?.());

      expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
      expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
    });

    it("é opção da camada: com a trava por inatividade desligada, não vale", async () => {
      estado.inatividade = { ativo: false, travarNaBandeja: true };
      marcarDesbloqueado();
      renderHook(() => useTravaGuard());
      await act(async () => {});

      act(() => estado.ouvintes.get("janela:na-bandeja")?.());

      expect(estado.navigate).not.toHaveBeenCalled();
    });

    it("desligada, esconder a janela não trava", async () => {
      estado.inatividade = { ativo: true, travarNaBandeja: false };
      marcarDesbloqueado();
      renderHook(() => useTravaGuard());
      await act(async () => {});

      act(() => estado.ouvintes.get("janela:na-bandeja")?.());

      expect(estado.navigate).not.toHaveBeenCalled();
    });

    it("sem PIN definido, nem ouve o evento", async () => {
      estado.seguranca = { ativo: false, minutosAutoTrava: 15 };
      estado.inatividade = { ativo: true, travarNaBandeja: true };
      renderHook(() => useTravaGuard());
      await act(async () => {});

      expect(estado.ouvintes.has("janela:na-bandeja")).toBe(false);
    });
  });

  it("INT-BLQ-6: ao voltar a ficar visível depois do limite, trava imediatamente sem esperar intervalo nem mouse", () => {
    marcarDesbloqueado();
    renderHook(() => useTravaGuard());

    vi.setSystemTime(INICIO + UMA_HORA);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
  });

  it("INT-BLQ-14: escuta eventos de atividade na fase de captura mesmo quando filho chama stopPropagation", () => {
    function FilhoComStop() {
      useTravaGuard();
      return (
        <button
          type="button"
          onKeyDown={(e) => {
            e.stopPropagation();
          }}
        >
          Ação
        </button>
      );
    }

    marcarDesbloqueado();
    const { getByRole } = render(<FilhoComStop />);
    const botao = getByRole("button", { name: "Ação" });

    vi.setSystemTime(INICIO + 5_000);
    fireEvent.keyDown(botao, { key: "a" });
    expect(sessionStorage.getItem("trava:ultima-atividade")).toBe(String(INICIO + 5_000));

    vi.setSystemTime(INICIO + 5_000 + UMA_HORA);
    fireEvent.keyDown(botao, { key: "b" });
    expect(estado.navigate).toHaveBeenCalledWith("/bloqueio", { replace: true });
    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
  });
});
