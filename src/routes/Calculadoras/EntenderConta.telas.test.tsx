import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { AmortizarOuInvestir } from "./AmortizarOuInvestir";
import { FinanciamentoSacPrice } from "./FinanciamentoSacPrice";
import { IdadeDoMilhao } from "./IdadeDoMilhao";
import { IndependenciaFinanceira } from "./IndependenciaFinanceira";
import { JurosCompostos } from "./JurosCompostos";
import { responderComando } from "./respostasDeTeste";
import type { GastoMedio12Meses } from "./useDadosReais";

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
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(responderComando);
  patrimonioMock.mockReturnValue(0);
  gastoMock.mockReturnValue({ carregando: false, media: null });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 640, height: 224 }));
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
  vi.restoreAllMocks();
});

function renderizar(filho: ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{filho}</QueryClientProvider>);
}

describe.each([
  ["Juros Compostos", () => <JurosCompostos ativa={false} />, "De onde vem o saldo", "Evolução do saldo"],
  ["SAC × Price", () => <FinanciamentoSacPrice />, "Quanto a escolha economiza", "Parcela mês a mês"],
  ["Amortizar ou Investir", () => <AmortizarOuInvestir />, "A vantagem de quem vence", "Quanto cada escolha rende até o mês"],
  ["Idade do Milhão", () => <IdadeDoMilhao />, "De onde vem o patrimônio", "Patrimônio por idade"],
  ["Independência", () => <IndependenciaFinanceira />, "Quanto falta juntar", "Patrimônio rumo ao número mágico"],
] as const)("%s", (_nome, montar, conta, grafico) => {
  it("o gráfico fica visível fora de «Ver memória de cálculo», que nasce recolhida e abre sob demanda", async () => {
    renderizar(montar());
    const tituloGrafico = await screen.findByText(grafico, undefined, { timeout: 5_000 });
    const resumo = screen.getByText("Ver memória de cálculo");
    const gaveta = resumo.closest("details")!;
    expect(gaveta).not.toHaveAttribute("open");
    // O gráfico fica acima e fora da gaveta de memória de cálculo (Opção 3).
    expect(gaveta.contains(tituloGrafico)).toBe(false);
    expect(tituloGrafico.compareDocumentPosition(gaveta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await userEvent.click(resumo);
    expect(gaveta).toHaveAttribute("open");
    await waitFor(() => expect(within(gaveta).getByRole("list", { name: conta })).toBeInTheDocument());
  });
});
