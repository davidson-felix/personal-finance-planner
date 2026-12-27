import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida } from "@/types/domain";
import type { VisaoGeralScan } from "./useScan";
import { useDataSave } from "./useContas";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const CHAVE = ["scan", "visao-geral", "2026", "SET"];

function preparar() {
  const queryClient = criarQueryClient();
  const conta = { id: "agua|2026-09", statusManual: null } as unknown as ContaSaida;
  queryClient.setQueryData<VisaoGeralScan>(CHAVE, { contasDoMes: [conta], totais: {} } as unknown as VisaoGeralScan);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDataSave(), { wrapper });
  const statusNaCache = () => queryClient.getQueryData<VisaoGeralScan>(CHAVE)?.contasDoMes[0].statusManual;
  return { queryClient, result, statusNaCache };
}

describe("useDataSave — otimismo na Visão Geral", () => {
  it("marca a conta como paga na cache da Visão Geral antes da resposta do backend", async () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {}));
    const { result, statusNaCache } = preparar();
    act(() => result.current.mutate({ id: "agua|2026-09", patch: { status: "pago" } }));
    await waitFor(() => expect(statusNaCache()).toBe("pago"));
  });

  it("devolve o status anterior quando a gravação falha", async () => {
    invokeCommandMock.mockRejectedValue(new Error("disco cheio"));
    const { result, statusNaCache } = preparar();
    act(() => result.current.mutate({ id: "agua|2026-09", patch: { status: "pago" } }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(statusNaCache()).toBeNull();
  });

  it("invalida o scan ao terminar mesmo com outra mutation (ex.: cotações) ainda em voo", async () => {
    invokeCommandMock.mockResolvedValue(undefined);
    const { queryClient, result } = preparar();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    void queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: () => new Promise(() => {}) })
      .execute(undefined);

    act(() => result.current.mutate({ id: "agua|2026-09", patch: { status: "pago" } }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidar).toHaveBeenCalled();
  });

  it("faz rollback de status na cache ['scan', 'month'] quando a gravação falha", async () => {
    let rejectPromise!: (err: Error) => void;
    invokeCommandMock.mockReturnValue(
      new Promise((_, rej) => {
        rejectPromise = rej;
      }),
    );
    const queryClient = criarQueryClient();
    const chaveMes = ["scan", "month", "2026", "SET"] as const;
    const conta = { id: "luz|2026-09", statusManual: null } as unknown as ContaSaida;
    queryClient.setQueryData<ContaSaida[]>(chaveMes, [conta]);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDataSave(), { wrapper });

    act(() => result.current.mutate({ id: "luz|2026-09", patch: { status: "pago" } }));
    await waitFor(() =>
      expect(queryClient.getQueryData<ContaSaida[]>(chaveMes)?.[0].statusManual).toBe("pago"),
    );

    act(() => rejectPromise(new Error("falha")));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(queryClient.getQueryData<ContaSaida[]>(chaveMes)?.[0].statusManual).toBeNull();
  });

  it("patch com mais de um campo não faz atualização otimista", async () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {}));
    const queryClient = criarQueryClient();
    const chaveMes = ["scan", "month", "2026", "SET"] as const;
    const conta = { id: "luz|2026-09", statusManual: null } as unknown as ContaSaida;
    queryClient.setQueryData<ContaSaida[]>(chaveMes, [conta]);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDataSave(), { wrapper });

    act(() =>
      result.current.mutate({
        id: "luz|2026-09",
        patch: { status: "pago", valorCentavos: 12300 },
      }),
    );

    expect(queryClient.getQueryData<ContaSaida[]>(chaveMes)?.[0].statusManual).toBeNull();
  });

  it("duas gravações em voo invalidam o scan uma vez só, na última", async () => {
    let resolverPrimeira!: () => void;
    let resolverSegunda!: () => void;
    const p1 = new Promise<void>((res) => {
      resolverPrimeira = res;
    });
    const p2 = new Promise<void>((res) => {
      resolverSegunda = res;
    });

    invokeCommandMock.mockImplementationOnce(() => p1).mockImplementationOnce(() => p2);

    const queryClient = criarQueryClient();
    const invalidarSpy = vi.spyOn(queryClient, "invalidateQueries");

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDataSave(), { wrapper });

    act(() => {
      result.current.mutate({ id: "conta-1", patch: { status: "pago" } });
      result.current.mutate({ id: "conta-2", patch: { status: "pago" } });
    });

    act(() => resolverPrimeira());
    await waitFor(() => expect(invalidarSpy).not.toHaveBeenCalled());

    act(() => resolverSegunda());
    await waitFor(() => expect(invalidarSpy).toHaveBeenCalledTimes(1));
  });
});
