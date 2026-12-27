/**
 * Tabela de medição antes (Evidências):
 *
 * | Interação                               | Componente | Commits           | Total (ms)          | Pior commit (ms) |
 * |---|---|---|---|---|
 * | A. abertura, leitura da segurança volta | `Bloqueio` | 2                 | 4,3                 | 6,2              |
 * | B. digitar 4 teclas no campo            | `Bloqueio` | 4 (1 por tecla)   | 4,5 (1,1 por tecla) | 4,6              |
 * | C. Enter, conferência começa            | `Bloqueio` | 1                 | 0,9                 | 1,7              |
 * | D. senha errada volta                   | `Bloqueio` | 1                 | 1,5                 | 3,2              |
 */

import { memo, Profiler, type ProfilerOnRenderCallback } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Bloqueio } from "./Bloqueio";
import { criarQueryClient } from "@/lib/queryClient";

const estado = vi.hoisted(() => ({
  responder: undefined as ((correta: boolean) => void) | undefined,
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: (cmd: string) => {
    if (cmd === "seguranca_read") {
      return Promise.resolve({ ativo: true, minutosAutoTrava: 15 });
    }
    if (cmd === "seguranca_verificar") {
      return new Promise<boolean>((resolve) => {
        estado.responder = resolve;
      });
    }
    return Promise.resolve(undefined);
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

if (typeof ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
}

let rendersTitlebar = 0;
vi.mock("@/components/layout/Titlebar", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/layout/Titlebar")>();
  const Wrapper = memo((props: any) => {
    rendersTitlebar++;
    return <mod.Titlebar {...props} />;
  });
  return {
    ...mod,
    Titlebar: Wrapper,
  };
});

describe("Bloqueio — régua de medição de renders", () => {
  it("mede commits e durações nas fases A, B, C e D", async () => {
    type FaseInfo = { commits: number; totalMs: number; piorCommitMs: number };
    let faseAtual: "A" | "B" | "C" | "D" = "A";
    const fases: Record<"A" | "B" | "C" | "D", FaseInfo> = {
      A: { commits: 0, totalMs: 0, piorCommitMs: 0 },
      B: { commits: 0, totalMs: 0, piorCommitMs: 0 },
      C: { commits: 0, totalMs: 0, piorCommitMs: 0 },
      D: { commits: 0, totalMs: 0, piorCommitMs: 0 },
    };

    const onRender: ProfilerOnRenderCallback = (
      _id,
      _phase,
      actualDuration
    ) => {
      const info = fases[faseAtual];
      info.commits++;
      info.totalMs += actualDuration;
      if (actualDuration > info.piorCommitMs) {
        info.piorCommitMs = actualDuration;
      }
    }

    const queryClient = criarQueryClient();
    queryClient.setQueryData(["seguranca"], { ativo: true, minutosAutoTrava: 15 });
    queryClient.setQueryData(["icon-theme"], "ouro");

    // Aquecimento: monta e desmonta uma vez antes de medir (descarta compilação/JIT inicial)
    const { unmount: unmountAquecimento } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Bloqueio />
        </MemoryRouter>
      </QueryClientProvider>
    );
    unmountAquecimento();
    rendersTitlebar = 0;

    // Fase A: abertura
    faseAtual = "A";
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Profiler id="Bloqueio" onRender={onRender}>
            <Bloqueio />
          </Profiler>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(fases.A.commits).toBeLessThanOrEqual(3);

    // Fase B: digitar 4 teclas
    faseAtual = "B";
    const campo = screen.getByLabelText("Senha");
    const titlebarAntesB = rendersTitlebar;

    fireEvent.change(campo, { target: { value: "1" } });
    fireEvent.change(campo, { target: { value: "12" } });
    fireEvent.change(campo, { target: { value: "123" } });
    fireEvent.change(campo, { target: { value: "1234" } });

    expect(fases.B.commits).toBe(4);
    expect(rendersTitlebar).toBe(titlebarAntesB);

    // Fase C: Enter / submit
    faseAtual = "C";
    const form = campo.closest("form")!;
    act(() => {
      fireEvent.submit(form);
    });

    expect(fases.C.commits).toBeLessThanOrEqual(2);

    // Fase D: retorno da senha errada
    faseAtual = "D";
    await waitFor(() => expect(estado.responder).toBeDefined());
    await act(async () => {
      estado.responder!(false);
    });

    expect(fases.D.commits).toBeLessThanOrEqual(2);

    const medicao = {
      A: {
        commits: fases.A.commits,
        totalMs: Number(fases.A.totalMs.toFixed(1)),
        piorCommitMs: Number(fases.A.piorCommitMs.toFixed(1)),
      },
      B: {
        commits: fases.B.commits,
        totalMs: Number(fases.B.totalMs.toFixed(1)),
        piorCommitMs: Number(fases.B.piorCommitMs.toFixed(1)),
      },
      C: {
        commits: fases.C.commits,
        totalMs: Number(fases.C.totalMs.toFixed(1)),
        piorCommitMs: Number(fases.C.piorCommitMs.toFixed(1)),
      },
      D: {
        commits: fases.D.commits,
        totalMs: Number(fases.D.totalMs.toFixed(1)),
        piorCommitMs: Number(fases.D.piorCommitMs.toFixed(1)),
      },
    };

    console.info("MEDICAO", JSON.stringify(medicao));
  });
});
