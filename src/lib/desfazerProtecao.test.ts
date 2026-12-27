import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  desfazerUltima,
  limparDesfazerPendente,
  oferecerDesfazer,
} from "./desfazerProtecao";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
}));

describe("desfazerProtecao", () => {
  beforeEach(() => {
    limparDesfazerPendente();
    vi.clearAllMocks();
  });

  afterEach(() => {
    limparDesfazerPendente();
  });

  it("Desfazer do toast não roda de novo depois do Ctrl+Z", () => {
    let acaoToast: (() => void) | undefined;
    vi.mocked(toast.success).mockImplementation((_msg, opts) => {
      const act = opts?.action as { onClick?: () => void } | undefined;
      acaoToast = act?.onClick;
      return "toast-1";
    });

    const fn = vi.fn();
    oferecerDesfazer("Ação feita", fn);

    expect(acaoToast).toBeDefined();

    // Primeiro desfaz por Ctrl+Z (desfazerUltima)
    const desfez = desfazerUltima();
    expect(desfez).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);

    // Depois clica no botão Desfazer do toast que ainda estava na tela
    acaoToast?.();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("ao vencer o prazo o toast do Desfazer é dispensado", () => {
    vi.useFakeTimers();
    try {
      vi.mocked(toast.success).mockReturnValue("toast-expirar");
      const fn = vi.fn();
      oferecerDesfazer("Ação feita", fn);

      expect(toast.dismiss).not.toHaveBeenCalled();

      vi.advanceTimersByTime(5000);

      expect(toast.dismiss).toHaveBeenCalledWith("toast-expirar");
      const desfez = desfazerUltima();
      expect(desfez).toBe(false);
      expect(fn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("empilhar mantem o Desfazer de A depois de B e desfaz na ordem inversa", () => {
    const fnA = vi.fn();
    const fnB = vi.fn();

    oferecerDesfazer("Ação A", fnA, undefined, { empilhar: true });
    oferecerDesfazer("Ação B", fnB, undefined, { empilhar: true });

    // Desfaz o último (B)
    expect(desfazerUltima()).toBe(true);
    expect(fnB).toHaveBeenCalledTimes(1);
    expect(fnA).not.toHaveBeenCalled();

    // Desfaz o anterior (A)
    expect(desfazerUltima()).toBe(true);
    expect(fnA).toHaveBeenCalledTimes(1);

    // Pilha vazia
    expect(desfazerUltima()).toBe(false);
  });

  it("a quarta acao empilhada descarta a mais antiga", () => {
    const fn1 = vi.fn();
    const fn2 = vi.fn();
    const fn3 = vi.fn();
    const fn4 = vi.fn();

    oferecerDesfazer("1", fn1, undefined, { empilhar: true });
    oferecerDesfazer("2", fn2, undefined, { empilhar: true });
    oferecerDesfazer("3", fn3, undefined, { empilhar: true });
    oferecerDesfazer("4", fn4, undefined, { empilhar: true });

    expect(desfazerUltima()).toBe(true);
    expect(fn4).toHaveBeenCalledTimes(1);

    expect(desfazerUltima()).toBe(true);
    expect(fn3).toHaveBeenCalledTimes(1);

    expect(desfazerUltima()).toBe(true);
    expect(fn2).toHaveBeenCalledTimes(1);

    expect(desfazerUltima()).toBe(false);
    expect(fn1).not.toHaveBeenCalled();
  });

  it("acao sem empilhar limpa a pilha", () => {
    const fnA = vi.fn();
    const fnB = vi.fn();
    const fnC = vi.fn();

    oferecerDesfazer("A", fnA, undefined, { empilhar: true });
    oferecerDesfazer("B", fnB, undefined, { empilhar: true });
    oferecerDesfazer("C", fnC);

    expect(desfazerUltima()).toBe(true);
    expect(fnC).toHaveBeenCalledTimes(1);

    expect(desfazerUltima()).toBe(false);
    expect(fnA).not.toHaveBeenCalled();
    expect(fnB).not.toHaveBeenCalled();
  });

  it("acao da pilha expira em 5 s e as outras seguem", () => {
    vi.useFakeTimers();
    try {
      const fnA = vi.fn();
      const fnB = vi.fn();

      oferecerDesfazer("A", fnA, undefined, { empilhar: true });
      vi.advanceTimersByTime(2000);
      oferecerDesfazer("B", fnB, undefined, { empilhar: true });

      vi.advanceTimersByTime(3500);

      expect(desfazerUltima()).toBe(true);
      expect(fnB).toHaveBeenCalledTimes(1);

      expect(desfazerUltima()).toBe(false);
      expect(fnA).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("INT-CSC-P7: desfazerUltima expurga item vencido (> 5 s) mesmo sem o timer ter disparado", () => {
    const agoraSpy = vi.spyOn(Date, "now");
    try {
      agoraSpy.mockReturnValue(10_000);
      vi.mocked(toast.success).mockReturnValue("toast-vencido");
      const fn = vi.fn();
      oferecerDesfazer("Ação vencida", fn);

      agoraSpy.mockReturnValue(15_001);
      expect(desfazerUltima()).toBe(false);
      expect(fn).not.toHaveBeenCalled();
      expect(toast.dismiss).toHaveBeenCalledWith("toast-vencido");
    } finally {
      agoraSpy.mockRestore();
    }
  });

  it("INT-CSC-P7: rejeição assíncrona no callback de desfazer exibe toast.error sem unhandled rejection", async () => {
    const fn = vi.fn(() => Promise.reject(new Error("falha no banco ao desfazer")));
    oferecerDesfazer("Ação assíncrona", fn);

    expect(desfazerUltima()).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "falha no banco ao desfazer",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      );
    });
  });

  it("INT-CSC-P7: exceção síncrona no callback de desfazer exibe toast.error e atualiza o topo da pilha", () => {
    const fnA = vi.fn();
    const fnB = vi.fn(() => {
      throw new Error("erro síncrono");
    });

    oferecerDesfazer("Ação A", fnA, undefined, { empilhar: true });
    oferecerDesfazer("Ação B", fnB, undefined, { empilhar: true });
    vi.mocked(toast.success).mockClear();

    expect(desfazerUltima()).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(
      "erro síncrono",
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
    expect(toast.success).toHaveBeenCalledWith("Ação A", expect.any(Object));
  });

  it("REV-TS: rejeição com objeto de erro estruturado do Tauri usa mensagemDeErro", async () => {
    const fn = vi.fn(() => Promise.reject({ mensagem: "erro estruturado do cofre" }));
    oferecerDesfazer("Ação estruturada", fn);

    expect(desfazerUltima()).toBe(true);
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "erro estruturado do cofre",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      );
    });
  });
});
