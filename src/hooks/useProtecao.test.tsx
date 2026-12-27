import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { invokeProtecaoMock } = vi.hoisted(() => ({ invokeProtecaoMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeProtecao: invokeProtecaoMock }));

import {
  useAlternarCamada,
  useApagarCopiasClaras,
  useCifrarBanco,
  useDecifrarBanco,
  useDefinirPrivacidade,
  useExportarBackupCifrado,
  useProtecaoStatus,
  useTestarBackupCifrado,
} from "./useProtecao";

afterEach(() => {
  invokeProtecaoMock.mockReset();
});

function montar() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useProtecao - gcTime: 0 para mutações com PIN ou frase", () => {
  it("useAlternarCamada: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useAlternarCamada(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ camada: "bloqueioInatividade", ativar: false, pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useExportarBackupCifrado: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useExportarBackupCifrado(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ fraseSenha: "frase-secreta" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useTestarBackupCifrado: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useTestarBackupCifrado(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ nome: "backup.planbak", fraseSenha: "frase-secreta" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useCifrarBanco: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useCifrarBanco(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useDecifrarBanco: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useDecifrarBanco(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it("useApagarCopiasClaras: após terminar e desmontar, MutationCache fica vazio", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const { result, unmount } = renderHook(() => useApagarCopiasClaras(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });
});

describe("useProtecao - rollback e invalidação contra snapshot obsoleto", () => {
  it("duas mutações que falham não deixam estado obsoleto no cache e invalidam a query", async () => {
    let rejectMut1!: (err: unknown) => void;
    let rejectMut2!: (err: unknown) => void;

    const statusDoRust = {
      bloqueioInatividade: { ativo: false, minutos: 15, travarNaBandeja: false },
      modoPrivacidade: { ativo: false, sempreAbrirOculto: false },
    };

    invokeProtecaoMock.mockImplementation((cmd: string) => {
      if (cmd === "protecao_status") {
        return Promise.resolve(statusDoRust);
      }
      if (cmd === "protecao_camada_alternar") {
        return new Promise((_, reject) => {
          rejectMut1 = reject;
        });
      }
      if (cmd === "protecao_privacidade_definir") {
        return new Promise((_, reject) => {
          rejectMut2 = reject;
        });
      }
      return Promise.resolve({} as any);
    });

    const { queryClient, wrapper } = montar();
    const statusHook = renderHook(() => useProtecaoStatus(), { wrapper });
    await waitFor(() => expect(statusHook.result.current.data?.bloqueioInatividade.ativo).toBe(false));

    const invalidarSpy = vi.spyOn(queryClient, "invalidateQueries");

    const hook1 = renderHook(() => useAlternarCamada(), { wrapper });
    const hook2 = renderHook(() => useDefinirPrivacidade(), { wrapper });

    let p1!: Promise<unknown>;
    act(() => {
      p1 = hook1.result.current.mutateAsync({ camada: "bloqueioInatividade", ativar: true }).catch(() => {});
    });

    await waitFor(() => {
      expect(queryClient.getQueryData<any>(["protecao", "status"])?.bloqueioInatividade.ativo).toBe(true);
    });

    let p2!: Promise<unknown>;
    act(() => {
      p2 = hook2.result.current.mutateAsync({ sempreAbrirOculto: true }).catch(() => {});
    });

    await act(async () => {
      rejectMut1(new Error("falha na camada"));
      await p1;
    });

    await act(async () => {
      rejectMut2(new Error("falha na privacidade"));
      await p2;
    });

    expect(queryClient.getQueryData<any>(["protecao", "status"])?.bloqueioInatividade.ativo).toBe(false);
    expect(invalidarSpy).toHaveBeenCalledWith({ queryKey: ["protecao", "status"] });
  });

  it("ao desligar camada também cancela queries em voo", async () => {
    invokeProtecaoMock.mockResolvedValueOnce({} as any);
    const { queryClient, wrapper } = montar();
    const cancelarSpy = vi.spyOn(queryClient, "cancelQueries");

    const hook = renderHook(() => useAlternarCamada(), { wrapper });
    await act(async () => {
      await hook.result.current.mutateAsync({ camada: "bloqueioInatividade", ativar: false, pin: "1234" });
    });

    expect(cancelarSpy).toHaveBeenCalledWith({ queryKey: ["protecao", "status"] });
  });
});
