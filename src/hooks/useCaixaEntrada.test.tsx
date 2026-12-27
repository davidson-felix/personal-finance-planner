import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const { invokeCommandMock, listenMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  listenMock: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

import {
  useCaixaConfirmar,
  useCaixaDesfazer,
  useCaixaEvento,
  useCaixaLixeira,
  useCaixaOrganizar,
  useCaixaPendentes,
  useCaixaRegistrarReceita,
  useCaixaTirarContracheque,
  useCaixaVoltarContracheque,
} from "./useCaixaEntrada";

function criarWrapper() {
  const queryClient = criarQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useCaixaEntrada", () => {
  it("lista os pendentes pelo comando caixa_pendentes", async () => {
    invokeCommandMock.mockResolvedValueOnce([{ caminho: "C:/x/IMG-1.jpg", motivo: "Destinatário novo" }]);
    const { result } = renderHook(() => useCaixaPendentes(), { wrapper: criarWrapper().wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_pendentes");
  });

  it("confirmar manda a confirmação inteira e recarrega a caixa e as contas", async () => {
    invokeCommandMock.mockResolvedValueOnce({ id: 1, destinoRelativo: "2026/Contas/OUT/Alimentação/Pão pago.jpg" });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useCaixaConfirmar(), { wrapper });
    const confirmacao = {
      caminho: "C:/x/IMG-1.jpg",
      nome: "Pão",
      valorCentavos: 1990,
      dataPagamento: "2026-10-09",
      naoGasto: false,
      categoria: "Alimentação",
      lembrar: true,
      destinatario: "Padaria",
    };
    await result.current.mutateAsync(confirmacao);
    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_confirmar", { confirmacao });
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["scan"] });
    });
  });

  it("lixeira e desfazer usam os argumentos do contrato", async () => {
    invokeCommandMock.mockResolvedValueOnce(null).mockResolvedValueOnce("Caixa de entrada/IMG-1.jpg");
    const { wrapper } = criarWrapper();
    const lixeira = renderHook(() => useCaixaLixeira(), { wrapper });
    const desfazer = renderHook(() => useCaixaDesfazer(), { wrapper });
    await lixeira.result.current.mutateAsync("C:/x/IMG-1.jpg");
    await desfazer.result.current.mutateAsync(7);
    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_lixeira", { caminho: "C:/x/IMG-1.jpg" });
    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_desfazer", { id: 7 });
  });

  it("o evento caixa:atualizada recarrega a caixa e a assinatura é desfeita ao sair", async () => {
    const parar = vi.fn();
    let aoEmitir: () => void = () => {};
    listenMock.mockImplementation((_evento: string, cb: () => void) => {
      aoEmitir = cb;
      return Promise.resolve(parar);
    });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { unmount } = renderHook(() => useCaixaEvento(), { wrapper });
    expect(listenMock).toHaveBeenCalledWith("caixa:atualizada", expect.any(Function));
    aoEmitir();
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
    unmount();
    await waitFor(() => expect(parar).toHaveBeenCalledTimes(1));
  });

  it("rejeição de listen em useCaixaEvento não gera unhandledrejection ao montar nem ao desmontar", async () => {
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
      const { wrapper } = criarWrapper();
      const { unmount } = renderHook(() => useCaixaEvento(), { wrapper });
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

  it("registrar receita invalida caixa e renda", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      id: 1,
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
      criadoEm: "2026-10-15T12:00:00Z",
    });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useCaixaRegistrarReceita(), { wrapper });

    await result.current.mutateAsync({
      caminho: "C:/Docs/Caixa de entrada/pix.pdf",
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_registrar_receita", {
      caminho: "C:/Docs/Caixa de entrada/pix.pdf",
      dataRecebimento: "2026-10-15",
      valorCentavos: 12345,
      descricao: "Recebido de Fulano de Tal",
      tipo: "outro",
    });
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda"] });
    });
  });

  it("tirar e voltar contracheque chamam os comandos correspondentes e invalidam a caixa", async () => {
    invokeCommandMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");

    const tirar = renderHook(() => useCaixaTirarContracheque(), { wrapper });
    const voltar = renderHook(() => useCaixaVoltarContracheque(), { wrapper });

    await tirar.result.current.mutateAsync("C:/docs/2026/Contracheques/cc123-102026.pdf");
    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_tirar_contracheque", {
      caminho: "C:/docs/2026/Contracheques/cc123-102026.pdf",
    });

    await voltar.result.current.mutateAsync("C:/docs/2026/Contracheques/cc123-102026.pdf");
    expect(invokeCommandMock).toHaveBeenCalledWith("caixa_voltar_contracheque", {
      caminho: "C:/docs/2026/Contracheques/cc123-102026.pdf",
    });

    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
      expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });
    });
  });

  it("lixeira invalida apenas caixa e não scan", async () => {
    invokeCommandMock.mockResolvedValueOnce(null);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useCaixaLixeira(), { wrapper });

    await result.current.mutateAsync("C:/x/dup.jpg");

    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] }));
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });
  });

  it("organizar só invalida scan quando movidos > 0", async () => {
    invokeCommandMock
      .mockResolvedValueOnce({ movidos: 0, pendentes: 1, aRetomar: 0 })
      .mockResolvedValueOnce({ movidos: 2, pendentes: 0, aRetomar: 0 });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useCaixaOrganizar(), { wrapper });

    await result.current.mutateAsync();
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] }));
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });

    invalidar.mockClear();
    await result.current.mutateAsync();
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["scan"] });
    });
  });
});
