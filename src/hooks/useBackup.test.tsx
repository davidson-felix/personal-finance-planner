import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import type { BackupItem, BackupStatus } from "@/types/configuracoes";
import {
  QUERY_KEY_BACKUPS,
  QUERY_KEY_BACKUP_STATUS,
  useBackupDesatualizado,
  useBackupEmAndamento,
  useBackupEscolherDestino,
  useBackupExecutar,
  useBackups,
  useBackupStatus,
  useRestaurarBackup,
  useRestaurarEmAndamento,
} from "./useBackup";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

afterEach(() => {
  invokeCommandMock.mockReset();
});

function criarWrapper() {
  const queryClient = criarQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useBackupStatus", () => {
  it("carrega status incluindo os campos novos extra, extraErro e backupErro", async () => {
    const statusEsperado: BackupStatus = {
      configurado: true,
      destino: "C:/Backups",
      ultimoBackup: "2026-10-09T10:00:00Z",
      extra: "E:/Pendrive",
      extraErro: null,
      backupErro: "falha ao criar snapshot",
    };
    invokeCommandMock.mockResolvedValueOnce(statusEsperado);

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useBackupStatus(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("backup_status");
    expect(result.current.data).toEqual(statusEsperado);
    expect(result.current.data?.extra).toBe("E:/Pendrive");
    expect(result.current.data?.extraErro).toBeNull();
    expect(result.current.data?.backupErro).toBe("falha ao criar snapshot");
  });

  it("não faz refetch fora de invalidação quando os dados estão em cache", async () => {
    const statusEsperado: BackupStatus = {
      configurado: true,
      destino: "C:/Backups",
      ultimoBackup: "2026-10-09T10:00:00Z",
      extra: null,
      extraErro: null,
      backupErro: null,
    };
    invokeCommandMock.mockResolvedValueOnce(statusEsperado);

    const { queryClient, wrapper } = criarWrapper();
    const { result, rerender } = renderHook(() => useBackupStatus(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    // Re-render não deve refazer chamada ao IPC
    rerender();
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(QUERY_KEY_BACKUP_STATUS)).toEqual(statusEsperado);
  });
});

describe("useBackups", () => {
  it("lista backups ordenados e tipados do backend", async () => {
    const itensEsperados: BackupItem[] = [
      {
        nome: "planejador_backup_20261009_1200.db",
        data: "2026-10-09T12:00:00",
        tamanho: 2048,
        tipo: "diario",
        valido: true,
      },
      {
        nome: "pre-migracao/planejador_v1_para_v2_20261008_1000.db",
        data: "2026-10-08T10:00:00",
        tamanho: 1024,
        tipo: "pre-migracao",
        valido: false,
      },
    ];
    invokeCommandMock.mockResolvedValueOnce(itensEsperados);

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useBackups(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("backup_listar");
    expect(result.current.data).toEqual(itensEsperados);
    expect(result.current.data?.[0].tipo).toBe("diario");
    expect(result.current.data?.[1].valido).toBe(false);
  });

  it("sem refetch fora de invalidação para a lista", async () => {
    invokeCommandMock.mockResolvedValueOnce([]);

    const { wrapper } = criarWrapper();
    const { result, rerender } = renderHook(() => useBackups(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    rerender();
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("não dispara backup_listar quando ativo=false e dispara ao ativar", async () => {
    invokeCommandMock.mockResolvedValueOnce([]);

    const { wrapper } = criarWrapper();
    const { rerender } = renderHook(({ ativo }: { ativo: boolean }) => useBackups(ativo), {
      wrapper,
      initialProps: { ativo: false },
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(invokeCommandMock).not.toHaveBeenCalled();

    rerender({ ativo: true });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("backup_listar"));
  });
});

describe("useRestaurarBackup", () => {
  it("chama backup_restaurar com o nome do arquivo e invalida as queries", async () => {
    invokeCommandMock.mockResolvedValue(undefined);

    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useRestaurarBackup(), { wrapper });

    act(() => {
      result.current.mutate({ nome: "planejador_backup_20261009_1200.db" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", {
      nome: "planejador_backup_20261009_1200.db",
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: QUERY_KEY_BACKUPS });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: QUERY_KEY_BACKUP_STATUS });
  });

  it("chama backup_restaurar com nome e pin quando o pin é informado", async () => {
    invokeCommandMock.mockResolvedValue(undefined);

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useRestaurarBackup(), { wrapper });

    act(() => {
      result.current.mutate({ nome: "planejador_backup_20261009_1200.db", pin: "1234" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("backup_restaurar", {
      nome: "planejador_backup_20261009_1200.db",
      pin: "1234",
    });
  });

  it("sinaliza erro quando a restauração falha no backend", async () => {
    invokeCommandMock.mockRejectedValueOnce("backup inválido ou corrompido");

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useRestaurarBackup(), { wrapper });

    act(() => {
      result.current.mutate({ nome: "planejador_corrompido.db" });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBe("backup inválido ou corrompido");
  });

  it("(B2-CFG-2) gcTime: 0 remove a mutação com PIN do MutationCache após desmontar", async () => {
    invokeCommandMock.mockResolvedValueOnce(undefined);

    const { queryClient, wrapper } = criarWrapper();
    const { result, unmount } = renderHook(() => useRestaurarBackup(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ nome: "planejador_backup_20261009_1200.db", pin: "1234" });
    });

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });
});

describe("useBackupExecutar", () => {
  it("grava novo status diretamente no cache sem refetch e invalida a lista", async () => {
    const statusAtualizado: BackupStatus = {
      configurado: true,
      destino: "C:/Backups",
      ultimoBackup: "2026-10-09T12:00:00Z",
      extra: null,
      extraErro: null,
      backupErro: null,
    };
    invokeCommandMock.mockResolvedValueOnce(statusAtualizado);

    const { queryClient, wrapper } = criarWrapper();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useBackupExecutar(), { wrapper });

    act(() => {
      result.current.mutate();
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("backup_executar");
    // Status foi colocado direto no cache
    expect(queryClient.getQueryData(QUERY_KEY_BACKUP_STATUS)).toEqual(statusAtualizado);
    // A lista foi invalidada para exibir o novo backup gerado
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: QUERY_KEY_BACKUPS });
  });
});

describe("useBackupEscolherDestino", () => {
  it("atualiza status no cache com sucesso", async () => {
    const novoStatus: BackupStatus = {
      configurado: true,
      destino: "D:/NovoDestino",
      ultimoBackup: null,
      extra: null,
      extraErro: null,
      backupErro: null,
    };
    invokeCommandMock.mockResolvedValueOnce(novoStatus);

    const { queryClient, wrapper } = criarWrapper();
    const { result } = renderHook(() => useBackupEscolherDestino(), { wrapper });

    act(() => {
      result.current.mutate();
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("backup_escolher_destino");
    expect(queryClient.getQueryData(QUERY_KEY_BACKUP_STATUS)).toEqual(novoStatus);
  });
});

describe("helpers de estado (em andamento e desatualizado)", () => {
  it("useBackupEmAndamento reflete o estado da mutation", async () => {
    let resolver: (val: unknown) => void = () => {};
    invokeCommandMock.mockReturnValue(new Promise((r) => { resolver = r; }));

    const { wrapper } = criarWrapper();
    const { result: execResult } = renderHook(() => useBackupExecutar(), { wrapper });
    const { result: emAndamentoResult } = renderHook(() => useBackupEmAndamento(), { wrapper });

    expect(emAndamentoResult.current).toBe(false);

    act(() => {
      execResult.current.mutate();
    });

    await waitFor(() => expect(emAndamentoResult.current).toBe(true));

    act(() => {
      resolver({
        configurado: true,
        destino: "C:/Backups",
        ultimoBackup: null,
        extra: null,
        extraErro: null,
        backupErro: null,
      });
    });

    await waitFor(() => expect(emAndamentoResult.current).toBe(false));
  });

  it("useRestaurarEmAndamento reflete o estado da mutation de restauração", async () => {
    let resolver: (val: unknown) => void = () => {};
    invokeCommandMock.mockReturnValue(new Promise((r) => { resolver = r; }));

    const { wrapper } = criarWrapper();
    const { result: restResult } = renderHook(() => useRestaurarBackup(), { wrapper });
    const { result: emAndamentoResult } = renderHook(() => useRestaurarEmAndamento(), { wrapper });

    expect(emAndamentoResult.current).toBe(false);

    act(() => {
      restResult.current.mutate({ nome: "backup.db" });
    });

    await waitFor(() => expect(emAndamentoResult.current).toBe(true));

    act(() => {
      resolver(undefined);
    });

    await waitFor(() => expect(emAndamentoResult.current).toBe(false));
  });

  it("useBackupDesatualizado calcula com base no status", async () => {
    const status: BackupStatus = {
      configurado: true,
      destino: "C:/Backups",
      ultimoBackup: new Date().toISOString(),
      extra: null,
      extraErro: null,
      backupErro: null,
    };
    invokeCommandMock.mockResolvedValueOnce(status);

    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useBackupDesatualizado(), { wrapper });

    await waitFor(() => expect(result.current).toBe(false));
  });
});
