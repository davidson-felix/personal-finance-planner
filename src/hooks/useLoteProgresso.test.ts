// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLoteProgresso } from "./useLoteProgresso";

// Primeiro mock de `@tauri-apps/api/event` no projeto — os hooks anteriores
// (`useVigiaDocumentos`/`useAnotacoesLer`) nunca tiveram teste próprio.
// `vi.hoisted` porque `vi.mock` roda antes das declarações do módulo.
const { listenMock } = vi.hoisted(() => ({ listenMock: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

type Callback = (evento: { payload: unknown }) => void;

describe("useLoteProgresso", () => {
  beforeEach(() => {
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn());
  });

  it("não assina o evento quando inativo", () => {
    renderHook(() => useLoteProgresso(false));
    expect(listenMock).not.toHaveBeenCalled();
  });

  it("assina lote:progresso quando ativo e atualiza a cada payload recebido", async () => {
    let callback: Callback | undefined;
    listenMock.mockImplementation((_evento: string, cb: Callback) => {
      callback = cb;
      return Promise.resolve(vi.fn());
    });

    const { result } = renderHook(() => useLoteProgresso(true));
    expect(listenMock).toHaveBeenCalledWith("lote:progresso", expect.any(Function));
    expect(result.current).toBeNull();

    act(() => {
      callback?.({ payload: { atual: 1, total: 3, arquivo: "fatura.pdf" } });
    });

    await waitFor(() => expect(result.current).toEqual({ atual: 1, total: 3, arquivo: "fatura.pdf" }));
  });

  it("zera o progresso quando desativado", () => {
    const { result, rerender } = renderHook(({ ativo }) => useLoteProgresso(ativo), {
      initialProps: { ativo: true },
    });

    rerender({ ativo: false });

    expect(result.current).toBeNull();
  });

  it("rejeição de listen não gera unhandledrejection ao montar nem ao desmontar", async () => {
    const nodeProcess = (
      globalThis as unknown as {
        process?: {
          on(e: "unhandledRejection", fn: (r: unknown) => void): void;
          off(e: "unhandledRejection", fn: (r: unknown) => void): void;
        };
      }
    ).process;
    expect(nodeProcess).toBeDefined();
    const rejeicoes: unknown[] = [];
    const aoRejeitar = (motivo: unknown) => {
      rejeicoes.push(motivo);
    };
    nodeProcess?.on("unhandledRejection", aoRejeitar);
    listenMock.mockRejectedValueOnce(new Error("sem bridge Tauri"));
    try {
      const { unmount } = renderHook(() => useLoteProgresso(true));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      unmount();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(rejeicoes).toEqual([]);
    } finally {
      nodeProcess?.off("unhandledRejection", aoRejeitar);
    }
  });
});
