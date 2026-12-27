import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTO_SNAP } from "@/lib/janelaSnap";
import { useSnapMaximizar } from "./useSnapMaximizar";

const { invokeCommandMock, listenMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

function BotaoTeste({ aoClicar = vi.fn() }: { aoClicar?: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const { sobre, pressionado } = useSnapMaximizar(ref, aoClicar);
  return (
    <button ref={ref} type="button" data-sobre={sobre} data-pressionado={pressionado}>
      Maximizar
    </button>
  );
}

describe("useSnapMaximizar", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue(undefined);
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn());
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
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
      const { unmount } = render(<BotaoTeste />);
      expect(listenMock).toHaveBeenCalledWith(EVENTO_SNAP, expect.any(Function));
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

  it("desliga o listener se desmontar antes de listen resolver", async () => {
    let resolver!: (fn: () => void) => void;
    listenMock.mockReturnValueOnce(
      new Promise<() => void>((r) => {
        resolver = r;
      }),
    );
    const parar = vi.fn();
    const { unmount } = render(<BotaoTeste />);
    unmount();
    await act(async () => {
      resolver(parar);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(parar).toHaveBeenCalledTimes(1);
  });
});
