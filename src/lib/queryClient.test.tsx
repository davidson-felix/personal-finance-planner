import { describe, expect, it } from "vitest";
import { QUERY_KEY_GASTOS } from "@/hooks/useHistorico";
import { CHAVE_EVOLUCAO } from "@/hooks/usePortfolio";
import { criarQueryClient } from "./queryClient";

const MIN = 60 * 1000;
const HORA = 60 * MIN;

/** Opções que uma consulta desta chave de fato usa (defaults do cliente + do grupo). */
function politica(chave: readonly unknown[]) {
  const opcoes = criarQueryClient().defaultQueryOptions({ queryKey: chave });
  return { staleTime: opcoes.staleTime, gcTime: opcoes.gcTime };
}

describe("mutations", () => {
  it("gravam mesmo com navigator.onLine falso: o IPC do Tauri não depende de rede", () => {
    expect(criarQueryClient().defaultMutationOptions().networkMode).toBe("always");
  });
});

describe("política de cache", () => {
  it("scan, orcamento e portfolio: 5 min de frescor e 4 h de retenção", () => {
    for (const chave of [["scan", "visao-geral", "2026", "SET"], ["orcamento"], ["portfolio"]]) {
      expect(politica(chave)).toEqual({ staleTime: 5 * MIN, gcTime: 4 * HORA });
    }
  });

  it("evolução patrimonial: 30 min de frescor (sobrepõe o grupo portfolio)", () => {
    expect(politica(CHAVE_EVOLUCAO)).toEqual({ staleTime: 30 * MIN, gcTime: 4 * HORA });
  });

  it("chave irmã de evolução NÃO herda os 30 min", () => {
    expect(politica(["portfolio", "outra"])).toEqual({ staleTime: 5 * MIN, gcTime: 4 * HORA });
  });

  it("histórico de gastos: nunca fica obsoleto sozinho (só invalidação explícita)", () => {
    expect(politica(QUERY_KEY_GASTOS)).toEqual({ staleTime: Infinity, gcTime: 4 * HORA });
  });

  it("grupos fora da rota (ticker) mantêm os defaults do app", () => {
    expect(politica(["ticker", "dados"])).toEqual({ staleTime: 5 * MIN, gcTime: 30 * MIN });
  });

  it("defaults globais: sem refetch no foco, 1 retry", () => {
    const opcoes = criarQueryClient().getDefaultOptions().queries;
    expect(opcoes?.refetchOnWindowFocus).toBe(false);
    expect(opcoes?.retry).toBe(1);
  });

  it("configurações escritas só pelo app: nunca vencem nem saem da memória", () => {
    for (const chave of [
      ["backup", "status"],
      ["seguranca"],
      ["senhas-pdf"],
      ["notificacoes"],
      ["ticker", "preferencia"],
      ["frase", "preferencia"],
      ["sistema", "interface"],
      ["icon-theme"],
      ["extracao", "status"],
      ["area-transferencia"],
    ]) {
      expect(politica(chave)).toEqual({ staleTime: Infinity, gcTime: Infinity });
    }
  });

  it("configurações que mudam fora do app revalidam em 5 min, mas nunca saem da memória", () => {
    for (const chave of [["app-root"], ["sistema", "autostart"]]) {
      expect(politica(chave)).toEqual({ staleTime: 5 * MIN, gcTime: Infinity });
    }
  });
});
