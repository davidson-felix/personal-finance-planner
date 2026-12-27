import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { useApagarCopiasClaras, useCopiasClaras } from "./useProtecao";

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const envolver = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
  );
  return { cliente, envolver };
}

beforeEach(() => {
  reiniciarIpc((status) => {
    status.bancoCifrado = { ativo: true, ativadoEm: "2026-01-12T12:00:00.000Z", backupRecenteDisponivel: true, migracaoPendente: false };
  });
});

describe("useCopiasClaras", () => {
  it("lê a contagem do Rust só quando está ativo", async () => {
    const { envolver } = montar();
    const { result, rerender } = renderHook(({ ativo }) => useCopiasClaras(ativo), {
      wrapper: envolver,
      initialProps: { ativo: false },
    });
    await act(async () => {});
    expect(chamadasDe("protecao_copias_claras_listar")).toHaveLength(0);

    rerender({ ativo: true });
    await waitFor(() => expect(result.current.data?.totalArquivos).toBe(ipc.copiasClaras.totalArquivos));
    expect(chamadasDe("protecao_copias_claras_listar")).toHaveLength(1);
  });

  it("relê a contagem sempre que o diálogo reabre, sem cache velho", async () => {
    const { envolver } = montar();
    const primeira = renderHook(() => useCopiasClaras(true), { wrapper: envolver });
    await waitFor(() => expect(primeira.result.current.data).toBeDefined());
    primeira.unmount();

    renderHook(() => useCopiasClaras(true), { wrapper: envolver });
    await waitFor(() => expect(chamadasDe("protecao_copias_claras_listar")).toHaveLength(2));
  });
});

describe("useApagarCopiasClaras", () => {
  it("manda só o PIN e, apagando, relê o status e a lista", async () => {
    const { cliente, envolver } = montar();
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    const { result } = renderHook(() => useApagarCopiasClaras(), { wrapper: envolver });

    await act(async () => {
      await result.current.mutateAsync({ pin: PIN_DE_TESTE });
    });

    expect(chamadasDe("protecao_copias_claras_apagar")[0]?.args).toEqual({ dados: { pin: PIN_DE_TESTE } });
    await waitFor(() => expect(result.current.data).toEqual({ apagados: 6, falhas: 0, bytesLiberados: 24_576 }));
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["protecao", "status"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["protecao", "copias-claras"] });
    expect(ipc.copiasClaras.totalArquivos).toBe(0);
  });

  it("PIN errado volta como erro de proteção e não apaga nada", async () => {
    const { envolver } = montar();
    const { result } = renderHook(() => useApagarCopiasClaras(), { wrapper: envolver });

    await act(async () => {
      await result.current.mutateAsync({ pin: "0000" }).catch(() => null);
    });

    await waitFor(() => expect(result.current.error?.codigo).toBe("PIN_INCORRETO"));
    expect(ipc.copiasClaras.totalArquivos).toBe(6);
  });

  it("sem backup cifrado recente o Rust recusa, mesmo com o PIN certo", async () => {
    reiniciarIpc((status) => {
      status.bancoCifrado = { ativo: true, ativadoEm: "2026-01-12T12:00:00.000Z", backupRecenteDisponivel: false, migracaoPendente: false };
    });
    const { envolver } = montar();
    const { result } = renderHook(() => useApagarCopiasClaras(), { wrapper: envolver });

    await act(async () => {
      await result.current.mutateAsync({ pin: PIN_DE_TESTE }).catch(() => null);
    });

    await waitFor(() => expect(result.current.error?.codigo).toBe("SEM_BACKUP_RECENTE"));
    expect(ipc.copiasClaras.totalArquivos).toBe(6);
  });

  it("banco ainda aberto: pedido inválido, como no Rust", async () => {
    reiniciarIpc();
    const { envolver } = montar();
    const { result } = renderHook(() => useApagarCopiasClaras(), { wrapper: envolver });

    await act(async () => {
      await result.current.mutateAsync({ pin: PIN_DE_TESTE }).catch(() => null);
    });

    await waitFor(() => expect(result.current.error?.codigo).toBe("ARGUMENTO_INVALIDO"));
  });
});
