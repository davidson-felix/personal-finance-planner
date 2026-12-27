import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import type { OrcamentoLeitura } from "@/types/domain";
import { useOrcamentoReceitaSave, useOrcamentoSave } from "./useOrcamento";

/*
 * Item 8 do plano-redesenho-orcamentos.md (§3.7): gravar ou limpar a meta oferece «Desfazer»
 * por 5 s e Ctrl+Z. Antes de desfazer, confere no cache se a meta ainda é a gravada
 * (Armadilha da Carteira: voltar ao valor antigo apagava uma mudança feita dentro dos 5 s).
 */

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

const CHAVE = ["orcamento"];
let metas: Record<string, number> = {};

function responderComoODisco() {
  invokeCommandMock.mockImplementation(async (_cmd: string, args: { categoria: string; valorCentavos: number | null }) => {
    const resto = { ...metas };
    if (args.valorCentavos == null) delete resto[args.categoria];
    else resto[args.categoria] = args.valorCentavos;
    metas = resto;
    return { ok: true, erro: null, orcamento: { metas: { ...metas }, receitaMensalPrevista: null } };
  });
}

function montar() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  queryClient.setQueryData<OrcamentoLeitura>(CHAVE, { metas: { ...metas }, receitaMensalPrevista: null });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      useCtrlZDesfazer();
      return useOrcamentoSave();
    },
    { wrapper },
  );
  return { result, queryClient };
}

const metaNoCache = (qc: QueryClient, categoria: string) => qc.getQueryData<OrcamentoLeitura>(CHAVE)?.metas[categoria];
const saves = () => invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "orcamento_save").map(([, args]) => args);
const ctrlZ = () => fireEvent.keyDown(window, { key: "z", ctrlKey: true });

/** O último `toast.success` com o botão «Desfazer». */
function acaoDesfazer(): () => void {
  const chamada = [...vi.mocked(toast.success).mock.calls]
    .reverse()
    .find(([, opcoes]) => (opcoes as { action?: { label: string } } | undefined)?.action?.label === "Desfazer");
  if (!chamada) throw new Error("nenhum toast com Desfazer");
  return (chamada[1] as unknown as { action: { onClick: () => void } }).action.onClick;
}

beforeEach(() => {
  invokeCommandMock.mockReset();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  metas = { Mercado: 120_00 };
  responderComoODisco();
});

describe("useOrcamentoSave: desfazer a última meta (item 8)", () => {
  it("o toast do Desfazer sai com o tema verde da aba, não o preto do app (R6, escolha (d) de 29/10)", async () => {
    const { result } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ className: "toast-orcamento", action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
  });

  it("grava 120 → 80 e avisa com «Desfazer» por 5 s", async () => {
    const { result } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/^Meta de Mercado: R\$\s80,00\.$/),
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
  });

  it("Ctrl+Z volta a meta a 120, avisa sem oferecer outro Desfazer", async () => {
    const { result, queryClient } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));
    await waitFor(() => expect(metaNoCache(queryClient, "Mercado")).toBe(80_00));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    ctrlZ();

    await waitFor(() => expect(metaNoCache(queryClient, "Mercado")).toBe(120_00));
    expect(saves()).toEqual([
      { categoria: "Mercado", valorCentavos: 80_00 },
      { categoria: "Mercado", valorCentavos: 120_00 },
    ]);
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith(expect.stringMatching(/^Meta de Mercado voltou a R\$\s120,00\.$/), {
        duration: 2000,
      }),
    );
    // Um Ctrl+Z desfaz uma vez: o segundo não grava de novo.
    ctrlZ();
    await new Promise((r) => setTimeout(r, 20));
    expect(saves()).toHaveLength(2);
  });

  it("botão «Desfazer» de meta criada remove a meta", async () => {
    metas = {};
    const { result, queryClient } = montar();
    act(() => result.current.mutate({ categoria: "Lazer", valorCentavos: 50_00 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    act(() => acaoDesfazer()());

    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]).toEqual({ categoria: "Lazer", valorCentavos: null });
    await waitFor(() => expect(metaNoCache(queryClient, "Lazer")).toBeUndefined());
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith("Meta de Lazer removida de novo.", { duration: 2000 }),
    );
  });

  it("limpar a meta oferece Desfazer, que a recria com o valor de antes", async () => {
    const { result, queryClient } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: null }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Meta de Mercado removida.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );

    ctrlZ();

    await waitFor(() => expect(metaNoCache(queryClient, "Mercado")).toBe(120_00));
  });

  it("meta que mudou de novo dentro dos 5 s: avisa e não apaga a mudança", async () => {
    const { result, queryClient } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    // Outra leitura trouxe 95 (gravado por outro caminho) antes do Desfazer.
    queryClient.setQueryData<OrcamentoLeitura>(CHAVE, { metas: { Mercado: 95_00 }, receitaMensalPrevista: null });

    ctrlZ();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("A meta mudou de novo; nada foi desfeito.", expect.anything()),
    );
    expect(saves()).toHaveLength(1);
    expect(metaNoCache(queryClient, "Mercado")).toBe(95_00);
  });

  it("Desfazer recusado pelo Rust avisa o motivo, em vez de sumir calado", async () => {
    const { result } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "Categoria inválida.",
      orcamento: { metas: { Mercado: 80_00 }, receitaMensalPrevista: null },
    });

    ctrlZ();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Não foi possível desfazer: Categoria inválida.", expect.anything()),
    );
  });

  it("Desfazer da meta rejeitado com erro de banco avisa em linguagem simples sem database", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    invokeCommandMock.mockRejectedValueOnce(new Error("erro: database is locked"));

    ctrlZ();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Não foi possível desfazer. Tente de novo.", expect.anything());
      const mensagem = vi.mocked(toast.error).mock.calls[0]?.[0] as string;
      expect(mensagem).not.toContain("database");
    });
  });

  it("Desfazer da receita rejeitado com erro de banco avisa em linguagem simples sem database", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    queryClient.setQueryData<OrcamentoLeitura>(CHAVE, { metas: {}, receitaMensalPrevista: 4000_00 });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => {
        useCtrlZDesfazer();
        return useOrcamentoReceitaSave();
      },
      { wrapper },
    );

    invokeCommandMock.mockResolvedValueOnce({
      ok: true,
      erro: null,
      orcamento: { metas: {}, receitaMensalPrevista: 5000_00 },
    });
    act(() => result.current.mutate(5000_00));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    invokeCommandMock.mockRejectedValueOnce(new Error("erro: database is locked"));

    ctrlZ();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Não foi possível desfazer. Tente de novo.", expect.anything());
      const mensagem = vi.mocked(toast.error).mock.calls[0]?.[0] as string;
      expect(mensagem).not.toContain("database");
    });
  });

  it("gravação recusada não oferece Desfazer", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "Categoria inválida.",
      orcamento: { metas: { Mercado: 120_00 }, receitaMensalPrevista: null },
    });
    const { result } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    ctrlZ();
    await new Promise((r) => setTimeout(r, 20));
    expect(toast.success).not.toHaveBeenCalled();
    expect(saves()).toHaveLength(1);
  });

  it("Ctrl+Z na receita envia desfazendo: true para o backend não promover prevista antiga sobre último contracheque", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    queryClient.setQueryData<OrcamentoLeitura>(CHAVE, { metas: {}, receitaMensalPrevista: 5000_00 });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => {
        useCtrlZDesfazer();
        return useOrcamentoReceitaSave();
      },
      { wrapper },
    );

    invokeCommandMock
      .mockResolvedValueOnce({
        ok: true,
        erro: null,
        orcamento: { metas: {}, receitaMensalPrevista: 12000_00 },
      })
      .mockResolvedValueOnce({
        ok: true,
        erro: null,
        orcamento: { metas: {}, receitaMensalPrevista: 5000_00 },
      });

    act(() => result.current.mutate(12000_00));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    ctrlZ();

    await waitFor(() => {
      const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "orcamento_receita_save");
      expect(chamadas).toHaveLength(2);
      expect(chamadas[0]?.[1]).toEqual({ valorCentavos: 12000_00 });
      expect(chamadas[1]?.[1]).toEqual({ valorCentavos: 5000_00, desfazendo: true });
    });
  });

  it("(B2-ORC-12) Desfazer recusado traduz código do Rust via mensagemErroOrcamento e trata erro vazio", async () => {
    const { result } = montar();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 80_00 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "valor acima do limite",
      orcamento: { metas: { Mercado: 80_00 }, receitaMensalPrevista: null },
    });

    ctrlZ();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Não foi possível desfazer: Valor acima do limite permitido. Confira os dígitos.",
        expect.anything(),
      );
      const mensagem = vi.mocked(toast.error).mock.calls[0]?.[0] as string;
      expect(mensagem).not.toContain("valor acima do limite");
    });

    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
    act(() => result.current.mutate({ categoria: "Mercado", valorCentavos: 90_00 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "",
      orcamento: { metas: { Mercado: 90_00 }, receitaMensalPrevista: null },
    });

    ctrlZ();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Não foi possível desfazer. Tente de novo.", expect.anything());
      const mensagem = vi.mocked(toast.error).mock.calls[0]?.[0] as string;
      expect(mensagem).not.toContain(": .");
    });
  });

  it("useOrcamentoReceitaSave invalida ['renda', 'ano'] em vez de ['renda'] inteiro", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    queryClient.setQueryData<OrcamentoLeitura>(CHAVE, { metas: {}, receitaMensalPrevista: 4000_00 });
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useOrcamentoReceitaSave(), { wrapper });

    invokeCommandMock.mockResolvedValueOnce({
      ok: true,
      erro: null,
      orcamento: { metas: {}, receitaMensalPrevista: 5000_00 },
    });
    act(() => result.current.mutate(5000_00));

    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] }));
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["renda"] });
  });
});
