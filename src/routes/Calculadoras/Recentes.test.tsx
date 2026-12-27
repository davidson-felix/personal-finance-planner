import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import type { GastoMedio12Meses } from "./useDadosReais";
import { IndependenciaFinanceira } from "./IndependenciaFinanceira";
import { JurosCompostos } from "./JurosCompostos";
import { Recentes } from "./Recentes";
import { descreverJuros } from "./descricoesSimulacao";
import { responderComando } from "./respostasDeTeste";
import { ESPERA_GRAVAR_MS } from "./useHistoricoSimulacoes";

const { invokeMock, patrimonioMock, gastoMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  patrimonioMock: vi.fn<() => number | null>(),
  gastoMock: vi.fn<() => GastoMedio12Meses>(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));
vi.mock("./useDadosReais", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useDadosReais")>()),
  usePatrimonioAtualCentavos: patrimonioMock,
  useGastoMedio12Meses: gastoMock,
}));

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(responderComando);
  patrimonioMock.mockReturnValue(2_000_050);
  gastoMock.mockReturnValue({ carregando: false, media: { centavos: 456_789, meses: 12 } });
  Element.prototype.scrollIntoView = () => {};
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderizar(filho: ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{filho}</QueryClientProvider>);
}

const gravacoes = () => invokeMock.mock.calls.filter(([comando]) => comando === "calculadora_historico_salvar");

const PASSO_MS = 50;

/**
 * Anda o relógio falso em passos curtos, cada um num `act`: o React só
 * roda os efeitos (que armam os timers) no fim de cada `act`, então um
 * `act` único de 2 s não veria o timer armado no meio dele.
 */
async function passar(ms: number) {
  for (let andado = 0; andado < ms || andado === 0; andado += PASSO_MS) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(PASSO_MS, ms - andado));
    });
  }
}

function campo(rotulo: RegExp): HTMLInputElement {
  return screen.getByRole("textbox", { name: rotulo }) as HTMLInputElement;
}

describe("histórico de simulações — quando grava", () => {
  it("só grava depois de 2 s com o resultado parado, e uma vez só", async () => {
    vi.useFakeTimers();
    renderizar(<JurosCompostos />);
    fireEvent.change(campo(/Aporte mensal/), { target: { value: "800" } });
    await passar(1_000);
    fireEvent.change(campo(/Aporte mensal/), { target: { value: "900" } });
    await passar(ESPERA_GRAVAR_MS); // 150 ms do cálculo + 1850 ms: ainda não
    expect(gravacoes()).toHaveLength(0);

    await passar(500);
    expect(gravacoes()).toEqual([
      [
        "calculadora_historico_salvar",
        {
          simulacao: {
            calculadora: "juros_compostos",
            entrada: { inicialCentavos: 0, aporteCentavos: 90_000, taxaAnualBp: 1_000, meses: 240, inflacaoAnualBp: 450 },
            resultadoCentavos: 35_912_961,
            resultadoMeses: null,
          },
        },
      ],
    ]);
    await passar(10_000);
    expect(gravacoes()).toHaveLength(1);
  });

  it("não grava os valores iniciais nem os pré-preenchidos que ninguém mexeu", async () => {
    vi.useFakeTimers();
    const { unmount } = renderizar(<IndependenciaFinanceira />);
    await passar(10_000);
    fireEvent.blur(campo(/Seu gasto mensal/));
    unmount();
    expect(gravacoes()).toHaveLength(0);
  });

  it("gravação que falhou é tentada de novo quando o foco sai, para a mesma entrada", async () => {
    vi.useFakeTimers();
    let falhar = true;
    invokeMock.mockImplementation((comando: string) =>
      comando === "calculadora_historico_salvar" && falhar ? Promise.reject("banco ocupado") : responderComando(comando),
    );
    renderizar(<IndependenciaFinanceira />);
    fireEvent.change(campo(/Aporte mensal/), { target: { value: "2.000" } });
    await passar(ESPERA_GRAVAR_MS + 500);
    expect(gravacoes()).toHaveLength(1);

    falhar = false;
    fireEvent.blur(campo(/Aporte mensal/), { relatedTarget: null });
    await passar(0);
    expect(gravacoes()).toHaveLength(2);
    expect(gravacoes()[1]).toEqual(gravacoes()[0]);
  });

  it("foco saindo da calculadora grava na hora, sem esperar os 2 s", async () => {
    vi.useFakeTimers();
    renderizar(<IndependenciaFinanceira />);
    fireEvent.change(campo(/Aporte mensal/), { target: { value: "2.000" } });
    await passar(300); // só o cálculo
    fireEvent.blur(campo(/Aporte mensal/), { relatedTarget: null });
    await passar(0);

    expect(gravacoes()).toHaveLength(1);
    const { simulacao } = gravacoes()[0][1] as { simulacao: { entrada: Record<string, number> } };
    expect(simulacao.entrada.patrimonioAtualCentavos).toBe(2_000_050); // pré-preenchido entra junto
    expect(simulacao.entrada.aporteMensalCentavos).toBe(200_000);
  });

  it("entrada inválida não grava", async () => {
    vi.useFakeTimers();
    renderizar(<JurosCompostos />);
    fireEvent.change(campo(/Aporte mensal/), { target: { value: "abc" } });
    await passar(5_000);
    fireEvent.blur(campo(/Aporte mensal/));
    expect(gravacoes()).toHaveLength(0);
  });
});

describe("histórico de simulações — Recentes", () => {
  const SALVA: SimulacaoSalva = {
    id: 7,
    calculadora: "juros_compostos",
    entrada: { inicialCentavos: 1_000_000, aporteCentavos: 90_000, taxaAnualBp: 1_250, meses: 30, inflacaoAnualBp: 400 },
    resultadoCentavos: 3_912_345,
    resultadoMeses: null,
    simuladoEm: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    fixadoEm: null,
    nome: null,
  };

  it("não pede a lista antes de abrir; clicar numa simulação restaura as entradas", async () => {
    invokeMock.mockImplementation((comando: string) =>
      comando === "calculadora_historico_listar" ? Promise.resolve([SALVA]) : responderComando(comando),
    );
    renderizar(<JurosCompostos />);
    expect(invokeMock.mock.calls.some(([c]) => c === "calculadora_historico_listar")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Recentes/ }));
    const item = await screen.findByRole("button", { name: /R\$\s?39\.123,45.*há 2 dias/ });
    expect(item.textContent?.replace(/\s/g, " ")).toContain("R$ 10.000,00 + R$ 900,00/mês · 12,5% a.a. · 2 anos e 6 meses");
    fireEvent.click(item);

    expect(campo(/Aporte inicial/).value).toBe("10.000,00");
    expect(campo(/Aporte mensal/).value).toBe("900,00");
    expect(campo(/Rendimento/).value).toBe("12,5");
    expect(campo(/Período/).value).toBe("2,5");
    fireEvent.click(screen.getByRole("button", { name: "Mais premissas" }));
    expect(campo(/Inflação/).value).toBe("4");
  });

  it("lista vazia explica em uma frase; apagar um item chama o Rust com o id", async () => {
    const listas = [[SALVA], []];
    invokeMock.mockImplementation((comando: string) =>
      comando === "calculadora_historico_listar" ? Promise.resolve(listas.shift() ?? []) : responderComando(comando),
    );
    renderizar(<JurosCompostos />);
    fireEvent.click(screen.getByRole("button", { name: /Recentes/ }));

    fireEvent.click(await screen.findByRole("button", { name: /Apagar a simulação de há 2 dias/ }));

    expect(await screen.findByText(/Nada por aqui ainda/)).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith("calculadora_historico_apagar", { id: 7 });
  });

  it("INT-CALC-R7: quando aoRestaurar retorna false, mantém o popover aberto e exibe role='alert'", async () => {
    invokeMock.mockImplementation((comando: string) =>
      comando === "calculadora_historico_listar" ? Promise.resolve([SALVA]) : responderComando(comando),
    );
    renderizar(<Recentes calculadora="juros_compostos" descrever={descreverJuros} aoRestaurar={() => false} />);
    fireEvent.click(screen.getByRole("button", { name: /Recentes/ }));

    const item = await screen.findByRole("button", { name: /R\$\s?39\.123,45.*há 2 dias/ });
    fireEvent.click(item);

    const alerta = screen.getByRole("alert");
    expect(alerta).toHaveTextContent(/Não foi possível carregar/);
    expect(screen.getByRole("list", { name: "Simulações recentes" })).toBeInTheDocument();
  });
});
