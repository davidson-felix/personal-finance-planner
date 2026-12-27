import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAplicarPrivacidadeInicial } from "@/hooks/usePrivacidadeInicial";
import { comecarOcultoAteLer, definirOculto, estaOculto } from "@/lib/privacidade";
import { ipc, reiniciarIpc } from "@/test/protecaoIpc";

const { invokeProtecaoMock } = vi.hoisted(() => ({ invokeProtecaoMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeProtecao: invokeProtecaoMock }));

function montar() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

afterEach(() => {
  definirOculto(false);
  invokeProtecaoMock.mockReset();
});

beforeEach(() => {
  reiniciarIpc();
  invokeProtecaoMock.mockImplementation(async (cmd: string) => {
    if (cmd === "protecao_status") {
      return structuredClone(ipc.status);
    }
    throw new Error(`Comando inesperado: ${cmd}`);
  });
});

describe("useAplicarPrivacidadeInicial", () => {
  it("leitura_pendente_mantem_oculto", () => {
    comecarOcultoAteLer();
    invokeProtecaoMock.mockReturnValue(new Promise(() => {}));
    const { wrapper } = montar();
    renderHook(() => useAplicarPrivacidadeInicial(), { wrapper });
    expect(estaOculto()).toBe(true);
  });

  it("leitura_com_opcao_ligada_mantem_oculto", async () => {
    comecarOcultoAteLer();
    reiniciarIpc((status) => {
      status.modoPrivacidade = { ativo: true, sempreAbrirOculto: true };
    });
    const { queryClient, wrapper } = montar();
    const { rerender } = renderHook(() => useAplicarPrivacidadeInicial(), { wrapper });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(estaOculto()).toBe(true);

    definirOculto(false);
    expect(estaOculto()).toBe(false);
    queryClient.setQueryData(["protecao", "status"], structuredClone(ipc.status));
    rerender();
    expect(estaOculto()).toBe(false);
  });

  it("leitura_sem_opcao_revela", async () => {
    comecarOcultoAteLer();
    reiniciarIpc((status) => {
      status.modoPrivacidade = { ativo: true, sempreAbrirOculto: false };
    });
    const { wrapper } = montar();
    renderHook(() => useAplicarPrivacidadeInicial(), { wrapper });
    await waitFor(() => expect(estaOculto()).toBe(false));
  });

  it("leitura_que_falha_mantem_oculto", async () => {
    comecarOcultoAteLer();
    invokeProtecaoMock.mockRejectedValue(new Error("Falha no IPC"));
    const { queryClient, wrapper } = montar();
    renderHook(() => useAplicarPrivacidadeInicial(), { wrapper });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(estaOculto()).toBe(true);
  });
});
