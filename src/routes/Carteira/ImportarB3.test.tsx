import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ResumoImportacao } from "@/types/domain";
import { useImportarB3ComAtalho } from "./ImportarB3";

const { invokeCommandMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function montar() {
  return renderHook(() => useImportarB3ComAtalho(), { wrapper });
}

const RESUMO_BASE: ResumoImportacao = {
  arquivoNome: "movimentacao.xlsx",
  novas: 0,
  jaExistiam: 0,
  desconhecidas: 0,
  ativosAtualizados: 0,
  pendencias: 0,
  jaImportado: false,
  aviso: null,
};

describe("useImportarB3ComAtalho", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
    vi.mocked(toast.warning).mockReset();
  });

  it("Ctrl+I chama a importação e o hook entra em espera", async () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {})); // fica pendente
    const { result } = montar();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_importar_b3_escolher"));
    await waitFor(() => expect(result.current.ocupado).toBe(true));
  });

  it("cancelar o diálogo não mostra aviso", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const { result } = montar();
    act(() => result.current.disparar());
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_importar_b3_escolher"));
    await waitFor(() => expect(result.current.ocupado).toBe(false));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("erro do Rust exibe toast.error com duration Infinity e permite tentar de novo", async () => {
    invokeCommandMock.mockRejectedValueOnce("disco cheio").mockReturnValueOnce(new Promise(() => {}));
    const { result } = montar();
    act(() => result.current.disparar());
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Não foi possível importar o arquivo. Confira se é a Movimentação da B3 e tente de novo.",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      );
    });
    await waitFor(() => expect(result.current.ocupado).toBe(false));
    act(() => result.current.disparar());
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
  });

  it("disparar de novo com a importação em espera não chama o comando outra vez", async () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {}));
    const { result } = montar();
    act(() => result.current.disparar());
    await waitFor(() => expect(result.current.ocupado).toBe(true));
    act(() => result.current.disparar());
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("sucesso sem aviso exibe toast.success com duration 2000 vindo de avisarResumo", async () => {
    invokeCommandMock.mockResolvedValue({ ...RESUMO_BASE, novas: 2 });
    const { result } = montar();
    act(() => result.current.disparar());
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("2 novas", { duration: 2000 });
    });
  });

  it("sucesso com aviso exibe toast.warning com duration Infinity", async () => {
    invokeCommandMock.mockResolvedValue({ ...RESUMO_BASE, novas: 1, aviso: "arquivo antigo" });
    const { result } = montar();
    act(() => result.current.disparar());
    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith("1 nova. arquivo antigo.", { duration: Infinity });
    });
  });

  it("Ctrl+I duas vezes seguidas chama o comando uma vez só", async () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {}));
    montar();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true });
    fireEvent.keyDown(window, { key: "i", ctrlKey: true });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));
  });

  it.each([["dialog"], ["alertdialog"], ["menu"], ["listbox"]])("Ctrl+I com %s aberto não faz nada", async (papel) => {
    const aberto = document.createElement("div");
    aberto.setAttribute("role", papel);
    document.body.appendChild(aberto);
    try {
      montar();
      fireEvent.keyDown(window, { key: "i", ctrlKey: true });
      await new Promise((r) => setTimeout(r, 50));
      expect(invokeCommandMock).not.toHaveBeenCalled();
    } finally {
      document.body.removeChild(aberto);
    }
  });

  it("INT-CAR-P5 · ignora Ctrl+Shift+I, Ctrl+Alt+I, repeat, IME e evento já prevenido", async () => {
    montar();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, altKey: true });
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, repeat: true });
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, isComposing: true });
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, keyCode: 229 });

    const prevenido = new KeyboardEvent("keydown", { key: "i", ctrlKey: true, cancelable: true });
    prevenido.preventDefault();
    window.dispatchEvent(prevenido);

    await new Promise((r) => setTimeout(r, 50));
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });
});
