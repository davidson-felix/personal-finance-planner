import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoricoMoeda, PeriodoCambio } from "@/hooks/useConversor";
import { TendenciaDoPar } from "./ConversorTendencia";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

const PTAX = { fonteNome: "Banco Central do Brasil (PTAX)", fonteUrl: "https://www.bcb.gov.br" };

/** USD com 30 dias no cache, mas o banco só começa em 10/03/2026: 1 ano fica curto. */
function historicoUsd(periodo: PeriodoCambio): HistoricoMoeda {
  const trintaDias = [
    { data: "2026-08-26", taxaBrlNanos: 5_300_000_000 },
    { data: "2026-09-25", taxaBrlNanos: 5_200_000_000 },
  ];
  if (periodo === "30d") return { moeda: "USD", pontos: trintaDias, historicoDesde: null, ...PTAX };
  return {
    moeda: "USD",
    pontos: [{ data: "2026-03-10", taxaBrlNanos: 5_600_000_000 }, ...trintaDias],
    historicoDesde: periodo === "tudo" ? null : "2026-03-10",
    ...PTAX,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation((comando: string, args: { moeda: string; periodo: PeriodoCambio }) =>
    comando === "conversor_historico"
      ? Promise.resolve(historicoUsd(args.periodo))
      : Promise.reject(new Error(`comando inesperado: ${comando}`)),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <TendenciaDoPar de="USD" para="BRL" />
    </QueryClientProvider>,
  );
}

describe("TendenciaDoPar", () => {
  it("abre em 30 dias, pede só a moeda estrangeira e não fala de histórico curto", async () => {
    renderizar();
    expect(await screen.findByText(/Em 30 dias, 1 USD foi de 5,3 para 5,2 BRL/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "30 dias" })).toHaveAttribute("aria-checked", "true");
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("conversor_historico", { moeda: "USD", periodo: "30d" });
    expect(screen.queryByText(/Histórico desde/)).not.toBeInTheDocument();
  });

  it("período mais longo que o histórico diz desde quando há dado, sem inventar ponto", async () => {
    renderizar();
    await screen.findByText(/Em 30 dias/);

    fireEvent.click(screen.getByRole("radio", { name: "1 ano" }));

    expect(await screen.findByText("Histórico desde 10/03/2026")).toBeInTheDocument();
    expect(screen.getByText(/Em 1 ano, 1 USD foi de 5,6 para 5,2 BRL/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenLastCalledWith("conversor_historico", { moeda: "USD", periodo: "1a" });
  });

  it("setas do seletor trocam o período (padrão ARIA do Segmentado)", async () => {
    renderizar();
    await screen.findByText(/Em 30 dias/);

    fireEvent.keyDown(screen.getByRole("radiogroup", { name: "Período do gráfico" }), { key: "ArrowLeft" });

    expect(screen.getByRole("radio", { name: "Tudo" })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByText(/Em todo o histórico/)).toBeInTheDocument();
    expect(screen.queryByText(/Histórico desde/)).not.toBeInTheDocument();
  });

  it("com o mock rejeitando, mostra alerta e não diz 'Sem histórico'", async () => {
    invokeMock.mockRejectedValue(new Error("falha de rede"));
    renderizar();
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar o histórico deste par.");
    expect(screen.queryByText(/Sem histórico neste período/)).not.toBeInTheDocument();
  });

  it("'Tentar de novo' busca o histórico outra vez e tira o alerta", async () => {
    invokeMock.mockRejectedValueOnce(new Error("falha de rede"));
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("INT-CALC-T3: trava síncrona em 'Tentar de novo' evita IPC duplicado no mesmo tick e expõe aria-busy/aria-disabled", async () => {
    let tentativas = 0;
    let liberar!: (v: unknown) => void;
    invokeMock.mockImplementation(() => {
      tentativas += 1;
      if (tentativas === 1) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });

    renderizar();
    const grupo = screen.getByRole("group", { name: "Tendência de USD em BRL" });
    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    expect(grupo).not.toHaveAttribute("aria-busy", "true");
    expect(tentativas).toBe(1);

    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(tentativas).toBe(2);

    await waitFor(() => expect(grupo).toHaveAttribute("aria-busy", "true"));
    await act(async () => liberar(historicoUsd("30d")));
    expect(await screen.findByText(/Em 30 dias/)).toBeInTheDocument();
    expect(grupo).not.toHaveAttribute("aria-busy", "true");
  });

  it("INT-CALC-T3b: em erro com dado prévio em cache, 'Tentar de novo' expõe aria-disabled e raiz expõe aria-busy", async () => {
    let tentativas = 0;
    let liberar!: (v: unknown) => void;
    invokeMock.mockImplementation(() => {
      tentativas += 1;
      if (tentativas === 1) return Promise.resolve(historicoUsd("30d"));
      if (tentativas === 2) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <TendenciaDoPar de="USD" para="BRL" />
      </QueryClientProvider>,
    );
    await screen.findByText(/Em 30 dias/);

    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["conversor", "historico", "USD", "30d"] });
    });

    const grupo = screen.getByRole("group", { name: "Tendência de USD em BRL" });
    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    fireEvent.click(botao);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Tentar de novo" })).toHaveAttribute("aria-disabled", "true");
      expect(grupo).toHaveAttribute("aria-busy", "true");
    });

    await act(async () => liberar(historicoUsd("30d")));
  });

  it("INT-CALC-T6: único role=status permanece montado e anuncia carregamento e estado vazio ao trocar o período", async () => {
    let liberarUmAno!: (v: unknown) => void;
    invokeMock.mockImplementation((_comando: string, args: { periodo: PeriodoCambio }) => {
      if (args.periodo === "30d") return Promise.resolve(historicoUsd("30d"));
      return new Promise((r) => {
        liberarUmAno = r;
      });
    });

    renderizar();
    await screen.findByText(/Em 30 dias/);

    const noStatus = screen.getByRole("status");
    expect(noStatus).toHaveTextContent("");
    expect(noStatus.className).toContain("sr-only");

    fireEvent.click(screen.getByRole("radio", { name: "1 ano" }));
    await waitFor(() => expect(noStatus).toHaveTextContent("Carregando o histórico…"));
    expect(screen.getByRole("status")).toBe(noStatus);

    await act(async () => liberarUmAno({ moeda: "USD", pontos: [], historicoDesde: null, ...PTAX }));
    await waitFor(() => expect(noStatus).toHaveTextContent("Sem histórico neste período para este par."));
    expect(screen.getByRole("status")).toBe(noStatus);
  });

  it("INT2-CALC-T4: com dado prévio em cache, 'Tentar de novo' mantém foco no botão após nova falha e só move para a raiz após sucesso", async () => {
    let tentativas = 0;
    invokeMock.mockImplementation(() => {
      tentativas += 1;
      if (tentativas === 1 || tentativas === 4) return Promise.resolve(historicoUsd("30d"));
      return Promise.reject(new Error("falha de rede"));
    });

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <TendenciaDoPar de="USD" para="BRL" />
      </QueryClientProvider>,
    );
    await screen.findByText(/Em 30 dias/);

    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["conversor", "historico", "USD", "30d"] });
    });

    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    act(() => botao.focus());
    fireEvent.click(botao);

    await waitFor(() => expect(tentativas).toBe(3));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tentar de novo" })).not.toHaveAttribute("aria-disabled"));
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("group", { name: "Tendência de USD em BRL" })).toHaveFocus();
  });

  it("INT2-CALC-T4b: mover foco para o seletor de período durante refetch com cache prévio impede que o sucesso roube o foco", async () => {
    let tentativas = 0;
    let liberar!: (v: unknown) => void;
    invokeMock.mockImplementation(() => {
      tentativas += 1;
      if (tentativas === 1) return Promise.resolve(historicoUsd("30d"));
      if (tentativas === 2) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <TendenciaDoPar de="USD" para="BRL" />
      </QueryClientProvider>,
    );
    await screen.findByText(/Em 30 dias/);

    await act(async () => {
      await cliente.invalidateQueries({ queryKey: ["conversor", "historico", "USD", "30d"] });
    });

    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    act(() => botao.focus());
    fireEvent.click(botao);
    await waitFor(() => expect(tentativas).toBe(3));

    const radio30d = screen.getByRole("radio", { name: "30 dias" });
    act(() => radio30d.focus());
    expect(radio30d).toHaveFocus();

    await act(async () => liberar(historicoUsd("30d")));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(radio30d).toHaveFocus();
  });

  it("INT2-CALC-T5: Segmentado de período fica em wrapper flex para não esticar a borda na coluna", async () => {
    renderizar();
    await screen.findByText(/Em 30 dias/);

    const radiogroup = screen.getByRole("radiogroup", { name: "Período do gráfico" });
    expect(radiogroup.parentElement?.className).toContain("flex");
    expect(radiogroup.parentElement).not.toBe(screen.getByRole("group", { name: "Tendência de USD em BRL" }));
  });
});
