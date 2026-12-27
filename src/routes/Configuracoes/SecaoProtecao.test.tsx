import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limparDesfazerPendente, oferecerDesfazer, useCtrlZDaProtecao } from "@/lib/desfazerProtecao";
import { reiniciarIpc } from "@/test/protecaoIpc";
import { assentar } from "@/test/protecaoRender";
import { SecaoProtecao } from "./SecaoProtecao";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder: rustFalso } = await import("@/test/protecaoIpc");
  return {
    ...original,
    invokeCommand: rustFalso,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      rustFalso(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

function montar(parte: "basico" | "avancado") {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <SecaoProtecao parte={parte} />
    </QueryClientProvider>,
  );
}

describe("SecaoProtecao: performance e listeners condicionais", () => {
  beforeEach(() => {
    reiniciarIpc();
    limparDesfazerPendente();
  });

  afterEach(() => {
    limparDesfazerPendente();
    vi.restoreAllMocks();
  });

  it("parte='basico' e 'avancado' não registram setInterval nem listener de Ctrl+Z", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const addListenerSpy = vi.spyOn(window, "addEventListener");
    const desfazer = vi.fn();

    montar("basico");
    montar("avancado");
    await assentar();

    expect(setIntervalSpy.mock.calls.filter(([, ms]) => ms === 60_000)).toHaveLength(0);
    expect(addListenerSpy.mock.calls.filter(([tipo]) => tipo === "keydown")).toHaveLength(0);

    oferecerDesfazer("Mudança", desfazer);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("useCtrlZDaProtecao(false) não registra listener e reage à troca de ativo", () => {
    const addListenerSpy = vi.spyOn(window, "addEventListener");
    const desfazer = vi.fn();
    const { rerender } = renderHook(({ ativo }) => useCtrlZDaProtecao(ativo), {
      initialProps: { ativo: false },
    });

    expect(addListenerSpy.mock.calls.filter(([tipo]) => tipo === "keydown")).toHaveLength(0);
    oferecerDesfazer("Mudança", desfazer);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();

    rerender({ ativo: true });
    expect(addListenerSpy.mock.calls.filter(([tipo]) => tipo === "keydown")).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(desfazer).toHaveBeenCalledTimes(1);
  });
});
