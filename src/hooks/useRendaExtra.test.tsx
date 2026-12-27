import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import {
  useAdicionarRendaExtra,
  useCandidatosRendaExtra,
  useDecidirCandidato,
  useDesfazerRendaExtra,
  useLerRendaExtra,
  somarRendaExtra,
  useRendaExtraDoMes,
} from "./useRendaExtra";

function criarWrapper() {
  const queryClient = criarQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("hooks da renda extra", () => {
  it("lista as rendas do mês com ano e mês exatos", async () => {
    invokeCommandMock.mockResolvedValueOnce({ linhas: [], aConfirmar: [] });
    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useRendaExtraDoMes("2026", "10"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_listar", { ano: "2026", mes: "10" });
  });

  it("não consulta sem ano ou mês", () => {
    invokeCommandMock.mockClear();
    const { wrapper } = criarWrapper();
    renderHook(() => useRendaExtraDoMes(undefined, "10"), { wrapper });
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("adicionar, desfazer e ler pastas chamam os comandos e invalidam renda/ano e renda-extra; caixa só ao ler pastas e nunca scan", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");

    const adicionar = renderHook(() => useAdicionarRendaExtra(), { wrapper });
    const desfazer = renderHook(() => useDesfazerRendaExtra(), { wrapper });
    const ler = renderHook(() => useLerRendaExtra(), { wrapper });

    await adicionar.result.current.mutateAsync({ ano: "2026", mes: "10", valorCentavos: 15000, descricao: "Venda" });
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_adicionar_manual", {
      ano: "2026",
      mes: "10",
      valorCentavos: 15000,
      descricao: "Venda",
    });
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda-extra"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
    });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["caixa"] });

    invalidar.mockClear();
    await desfazer.result.current.mutateAsync(7);
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_desfazer", { id: 7 });
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda-extra"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
    });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["caixa"] });

    invalidar.mockClear();
    await ler.result.current.mutateAsync();
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_ler_pastas");
    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda-extra"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
    });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });
  });

  it("linhas e candidatos do mês saem de uma única chamada renda_extra_listar", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue({ linhas: [], aConfirmar: [] });
    const { wrapper } = criarWrapper();
    const { result: rLinhas } = renderHook(() => useRendaExtraDoMes("2026", "10"), { wrapper });
    const { result: rCandidatos } = renderHook(() => useCandidatosRendaExtra("2026", "10"), { wrapper });
    await waitFor(() => {
      expect(rLinhas.current.isSuccess).toBe(true);
      expect(rCandidatos.current.isSuccess).toBe(true);
    });
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_listar", { ano: "2026", mes: "10" });
  });

  it("decidir candidato chama o comando com id, decisão e valor e recarrega a renda", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");

    const decidir = renderHook(() => useDecidirCandidato(), { wrapper });

    await decidir.result.current.mutateAsync({
      id: 42,
      decisao: "somar",
      valorCentavos: 15000,
    });

    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_candidato_decidir", {
      id: 42,
      decisao: "somar",
      valorCentavos: 15000,
    });

    await waitFor(() => {
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda-extra"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
      expect(invalidar).toHaveBeenCalledWith({ queryKey: ["caixa"] });
    });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["scan"] });
  });

  it("decidir um candidato tira ele do cache dos outros meses na hora", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const { queryClient, wrapper } = criarWrapper();

    const candidato1 = {
      id: 42,
      ano: "2026",
      mes: "10",
      valorCentavos: 15000,
      descricao: "Venda",
      motivo: "nome" as const,
      arquivo: "venda.pdf",
    };
    const candidato2 = {
      id: 99,
      ano: "2026",
      mes: "11",
      valorCentavos: 20000,
      descricao: "Outro",
      motivo: "nome" as const,
      arquivo: "outro.pdf",
    };

    queryClient.setQueryData(["renda-extra", "2026", "10"], {
      linhas: [],
      aConfirmar: [candidato1],
    });
    queryClient.setQueryData(["renda-extra", "2026", "11"], {
      linhas: [],
      aConfirmar: [candidato1, candidato2],
    });

    const decidir = renderHook(() => useDecidirCandidato(), { wrapper });

    await decidir.result.current.mutateAsync({
      id: 42,
      decisao: "somar",
      valorCentavos: 15000,
    });

    const mes10 = queryClient.getQueryData<{ aConfirmar: { id: number }[] }>(["renda-extra", "2026", "10"]);
    const mes11 = queryClient.getQueryData<{ aConfirmar: { id: number }[] }>(["renda-extra", "2026", "11"]);

    expect(mes10?.aConfirmar).toEqual([]);
    expect(mes11?.aConfirmar).toEqual([candidato2]);
  });

  it("decidir com reabrir não expurga o candidato do cache otimista (B-ORC-6)", async () => {
    invokeCommandMock.mockResolvedValue(null);
    const { queryClient, wrapper } = criarWrapper();

    const candidato = {
      id: 42,
      ano: "2026",
      mes: "10",
      valorCentavos: 15000,
      descricao: "Venda",
      motivo: "nome" as const,
      arquivo: "venda.pdf",
    };

    queryClient.setQueryData(["renda-extra", "2026", "10"], {
      linhas: [],
      aConfirmar: [candidato],
    });

    const decidir = renderHook(() => useDecidirCandidato(), { wrapper });

    await decidir.result.current.mutateAsync({
      id: 42,
      decisao: "reabrir",
    });

    const mes10 = queryClient.getQueryData<{ aConfirmar: { id: number }[] }>(["renda-extra", "2026", "10"]);
    expect(mes10?.aConfirmar).toEqual([candidato]);
  });
});

describe("somarRendaExtra", () => {
  const linha = (valor: number) => ({ valorLiquidoCentavos: valor }) as never;

  it("sem renda extra a receita fica como está, inclusive vazia", () => {
    expect(somarRendaExtra(null, [])).toBeNull();
    expect(somarRendaExtra(520_000, [])).toBe(520_000);
  });

  it("soma as rendas extras à receita do mês", () => {
    expect(somarRendaExtra(520_000, [linha(15_000), linha(5_000)])).toBe(540_000);
  });

  it("sem base, a renda extra não vira receita (decisão de produto, 08/11)", () => {
    expect(somarRendaExtra(null, [linha(15_000)])).toBeNull();
  });
});
