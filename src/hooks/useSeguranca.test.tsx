import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { useOpcoesSeguranca, useRecuperacaoDesativar, useRecuperacaoGerar, useRecuperarPin, useSegurancaDefinir, useSegurancaDesativar, useSegurancaVerificar } from "./useSeguranca";

afterEach(() => {
  invokeCommandMock.mockReset();
});

function montar() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useSeguranca - gcTime: 0 para mutações com senha", () => {
  it("useSegurancaVerificar: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeCommandMock.mockResolvedValueOnce(true);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useSegurancaVerificar(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("1234");
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useSegurancaDefinir: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useSegurancaDefinir(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ senhaNova: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useRecuperacaoGerar: chama seguranca_recuperacao_gerar, invalida leitura e gcTime: 0", async () => {
    invokeCommandMock.mockResolvedValueOnce("CHAVE-12345");
    const { queryClient, wrapper } = montar();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const { result, unmount } = renderHook(() => useRecuperacaoGerar(), { wrapper });

    let resposta = "";
    await act(async () => {
      resposta = await result.current.mutateAsync("1234");
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("seguranca_recuperacao_gerar", { senhaAtual: "1234" });
    expect(resposta).toBe("CHAVE-12345");
    expect(spy).toHaveBeenCalledWith({ queryKey: ["seguranca"] });
    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useRecuperarPin: chama seguranca_recuperar, invalida leitura e gcTime: 0", async () => {
    invokeCommandMock.mockResolvedValueOnce("NOVA-CHAVE-67890");
    const { queryClient, wrapper } = montar();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const { result, unmount } = renderHook(() => useRecuperarPin(), { wrapper });

    let resposta = "";
    await act(async () => {
      resposta = await result.current.mutateAsync({ codigo: "CHAVE-12345", senhaNova: "5678" });
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("seguranca_recuperar", {
      dados: { codigo: "CHAVE-12345", senhaNova: "5678" },
    });
    expect(resposta).toBe("NOVA-CHAVE-67890");
    expect(spy).toHaveBeenCalledWith({ queryKey: ["seguranca"] });
    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useRecuperacaoDesativar: chama seguranca_recuperacao_desativar, invalida leitura e gcTime: 0", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = montar();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const { result, unmount } = renderHook(() => useRecuperacaoDesativar(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("1234");
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("seguranca_recuperacao_desativar", { senhaAtual: "1234" });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["seguranca"] });
    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useOpcoesSeguranca: chama seguranca_opcoes_definir, invalida leitura e gcTime: 0", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = montar();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const { result, unmount } = renderHook(() => useOpcoesSeguranca(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ limiteAtivo: false, senhaAtual: "1234" });
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("seguranca_opcoes_definir", {
      dados: { limiteAtivo: false, senhaAtual: "1234" },
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["seguranca"] });
    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useSegurancaDesativar: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useSegurancaDesativar(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("1234");
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });
});
