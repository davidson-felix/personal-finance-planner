import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import { useOrcamentoReceitaSave, useOrcamentoSave } from "./useOrcamento";
import {
  mensagemDoErroRenda,
  rotuloDaBase,
  useReceitaDoMes,
  useDesfazerReceitaExtra,
  useRendaDoAno,
} from "./useRenda";

function criarWrapper() {
  const queryClient = criarQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("useRenda", () => {
  it("renda do ano chama renda_do_ano e fica parada sem ano", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce([{ ano: "2026", mes: "01" }]);
    const { wrapper } = criarWrapper();
    const { result } = renderHook(() => useRendaDoAno("2026"), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_do_ano", { ano: "2026" });

    invokeCommandMock.mockClear();
    renderHook(() => useRendaDoAno(undefined), { wrapper });
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("desfazer manda o id e recarrega a renda", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce(undefined);
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useDesfazerReceitaExtra(), { wrapper });
    await result.current.mutateAsync(7);
    expect(invokeCommandMock).toHaveBeenCalledWith("receitas_extras_desfazer", { id: 7 });
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda"] }));
  });

  it("mensagem do erro usa o texto pronto do Rust e nunca mostra texto técnico", () => {
    expect(mensagemDoErroRenda({ codigo: "receita_extra_invalida", mensagem: "Confira a data." })).toBe("Confira a data.");
    expect(mensagemDoErroRenda("os error 5: acesso negado")).toBe("Não foi possível salvar. Tente de novo.");
    expect(mensagemDoErroRenda(null)).toBe("Não foi possível salvar. Tente de novo.");
  });

  it("receita do mês: pega o mês da renda do ano pelo nome do mês do scan", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce([
      { ano: "2026", mes: "08", contrachequeCentavos: 1, extrasCentavos: 0, previstaCentavos: null, base: "contracheque", totalCentavos: 1 },
      { ano: "2026", mes: "09", contrachequeCentavos: 500_000, extrasCentavos: 20_000, previstaCentavos: 400_000, base: "contracheque", totalCentavos: 520_000 },
    ]);
    const { result } = renderHook(() => useReceitaDoMes("2026", "SET", 400_000), { wrapper: criarWrapper().wrapper });
    await waitFor(() => expect(result.current.base).toBe("contracheque"));
    expect(result.current.receitaCentavos).toBe(520_000);
  });

  it("receita do mês sem contracheque nem prevista no mês passado fica vazia, sem inventar a prevista", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce([
      { ano: "2026", mes: "01", contrachequeCentavos: null, extrasCentavos: 0, previstaCentavos: null, base: "nenhuma", totalCentavos: null },
    ]);
    const { result } = renderHook(() => useReceitaDoMes("2026", "JAN", 400_000), { wrapper: criarWrapper().wrapper });
    await waitFor(() => expect(result.current.base).toBe("nenhuma"));
    expect(result.current.receitaCentavos).toBeNull();
  });

  it("mês estimado pelo último contracheque diz de onde o valor veio", () => {
    expect(rotuloDaBase("ultimo_contracheque")).toBe("estimada pelo último contracheque de pagamento");
    expect(rotuloDaBase("contracheque")).toBe("do contracheque de pagamento");
    expect(rotuloDaBase("prevista")).toBe("prevista");
  });

  it("receita do mês cai na prevista do Orçamento quando a renda não está disponível", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockRejectedValue({ codigo: "banco", mensagem: "x" });
    const { result } = renderHook(() => useReceitaDoMes("2026", "SET", 400_000), { wrapper: criarWrapper().wrapper });
    await waitFor(() => expect(result.current.carregando).toBe(false), { timeout: 5000 });
    expect(result.current.receitaCentavos).toBe(400_000);
    expect(result.current.base).toBeNull();
  });

  it("salvar a receita prevista recarrega a renda; salvar uma meta não", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue({ ok: true, orcamento: { metas: {}, receitaMensalPrevista: 1 } });
    const { queryClient, wrapper } = criarWrapper();
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");

    const meta = renderHook(() => useOrcamentoSave(), { wrapper });
    await meta.result.current.mutateAsync({ categoria: "Moradia", valorCentavos: 100 });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["renda"] });

    const receita = renderHook(() => useOrcamentoReceitaSave(), { wrapper });
    await receita.result.current.mutateAsync(400_000);
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["renda"] });
  });

  it("B2-ORC-1: useReceitaDoMes resolve mês numérico (01–12) contra renda_do_ano sem cair na prevista", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValue([
      {
        ano: "2026",
        mes: "03",
        contrachequeCentavos: null,
        extrasCentavos: 0,
        previstaCentavos: null,
        base: "nenhuma",
        totalCentavos: null,
      },
      {
        ano: "2026",
        mes: "11",
        contrachequeCentavos: 920_000,
        extrasCentavos: 0,
        previstaCentavos: 500_000,
        base: "contracheque",
        totalCentavos: 920_000,
      },
    ]);

    const nov = renderHook(() => useReceitaDoMes("2026", "11", 500_000), { wrapper: criarWrapper().wrapper });
    await waitFor(() => expect(nov.result.current.base).toBe("contracheque"));
    expect(nov.result.current.receitaCentavos).toBe(920_000);
    expect(nov.result.current.receitaComRendaExtraCentavos).toBe(920_000);

    const mar = renderHook(() => useReceitaDoMes("2026", "03", 500_000), { wrapper: criarWrapper().wrapper });
    await waitFor(() => expect(mar.result.current.base).toBe("nenhuma"));
    expect(mar.result.current.receitaCentavos).toBeNull();
  });
});
