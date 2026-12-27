import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdadeDoMilhao } from "./IdadeDoMilhao";
import { IndependenciaFinanceira } from "./IndependenciaFinanceira";
import type { GastoMedio12Meses } from "./useDadosReais";

const { patrimonioMock, gastoMock } = vi.hoisted(() => ({
  patrimonioMock: vi.fn<() => number | null>(),
  gastoMock: vi.fn<() => GastoMedio12Meses>(),
}));
vi.mock("./useDadosReais", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useDadosReais")>()),
  usePatrimonioAtualCentavos: patrimonioMock,
  useGastoMedio12Meses: gastoMock,
}));
vi.mock("@/lib/tauri", async () => ({ invokeCommand: (await import("./respostasDeTeste")).responderComando }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const SEM_GASTO: GastoMedio12Meses = { carregando: false, media: null };

const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const comQuery = (filho: ReactNode) => <QueryClientProvider client={cliente}>{filho}</QueryClientProvider>;

function campo(rotulo: RegExp): HTMLInputElement {
  return screen.getByRole("textbox", { name: rotulo }) as HTMLInputElement;
}

describe.each([
  ["IdadeDoMilhao", IdadeDoMilhao],
  ["IndependenciaFinanceira", IndependenciaFinanceira],
] as const)("%s — patrimônio pré-preenchido", (_nome, Calculadora) => {
  beforeEach(() => {
    patrimonioMock.mockReset();
    gastoMock.mockReset();
    gastoMock.mockReturnValue(SEM_GASTO);
  });

  it("começa em 0 sem o patrimônio real e pré-preenche em centavos exatos quando ele chega", () => {
    patrimonioMock.mockReturnValue(null);
    const { rerender } = render(comQuery(<Calculadora />));
    expect(campo(/Patrimônio atual/).value).toBe("0,00");
    expect(campo(/Patrimônio atual/)).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByText(/começa em 0 — o Patrimônio Consolidado ainda não chegou/)).toBeTruthy();

    patrimonioMock.mockReturnValue(2_000_050);
    rerender(comQuery(<Calculadora />));
    expect(campo(/Patrimônio atual/).value).toBe("20.000,50");
  });

  it("patrimônio negativo começa em 0 (não trava a conta) e a dica diz por quê", async () => {
    patrimonioMock.mockReturnValue(-1_234_500);
    const { rerender } = render(comQuery(<Calculadora />));
    expect(campo(/Patrimônio atual/).value).toBe("0,00");
    expect(campo(/Patrimônio atual/)).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByText(/está negativo \(-R\$\s12\.345,00\): as contas a pagar passam a carteira/)).toBeTruthy();
    expect(screen.queryByText(/Preencha os campos vazios/)).toBeNull();

    // Ficou positivo depois (pagou contas / cotação subiu): o valor real substitui o 0 não mexido.
    patrimonioMock.mockReturnValue(500_000);
    rerender(comQuery(<Calculadora />));
    expect(campo(/Patrimônio atual/).value).toBe("5.000,00");
  });

  it("valor digitado antes do patrimônio real chegar não é sobrescrito", () => {
    patrimonioMock.mockReturnValue(null);
    const { rerender } = render(comQuery(<Calculadora />));
    fireEvent.change(campo(/Patrimônio atual/), { target: { value: "5000" } });

    patrimonioMock.mockReturnValue(2_000_000);
    rerender(comQuery(<Calculadora />));
    expect(campo(/Patrimônio atual/).value).toBe("5000");
  });
});

describe("IndependenciaFinanceira — gasto médio dos últimos 12 meses", () => {
  beforeEach(() => {
    patrimonioMock.mockReturnValue(0);
    gastoMock.mockReturnValue(SEM_GASTO);
  });

  it("pré-preenche o gasto com a média dos 12 meses e diz quantos meses entraram", () => {
    gastoMock.mockReturnValue({ carregando: false, media: { centavos: 456_789, meses: 11 } });
    render(comQuery(<IndependenciaFinanceira />));
    expect(campo(/Seu gasto mensal/).value).toBe("4.567,89");
    expect(screen.getByText(/média dos últimos 12 meses \(11 meses com contas\)/)).toBeTruthy();
  });

  it("um mês só vem no singular", () => {
    gastoMock.mockReturnValue({ carregando: false, media: { centavos: 100_000, meses: 1 } });
    render(comQuery(<IndependenciaFinanceira />));
    expect(screen.getByText(/\(1 mês com contas\)/)).toBeTruthy();
  });

  it("enquanto carrega, o campo espera vazio com o aviso — nem exemplo, nem 0", () => {
    gastoMock.mockReturnValue({ carregando: true, media: null });
    const { rerender } = render(comQuery(<IndependenciaFinanceira />));
    expect(campo(/Seu gasto mensal/).value).toBe("");
    expect(screen.getByText(/média dos últimos 12 meses ainda não chegou/)).toBeTruthy();

    gastoMock.mockReturnValue({ carregando: false, media: { centavos: 264_215, meses: 12 } });
    rerender(comQuery(<IndependenciaFinanceira />));
    expect(campo(/Seu gasto mensal/).value).toBe("2.642,15");
  });

  it("sem contas nos 12 meses, começa num exemplo e não diz que é real", () => {
    render(comQuery(<IndependenciaFinanceira />));
    expect(campo(/Seu gasto mensal/).value).toBe("5.000,00");
    expect(screen.queryByText(/média dos últimos 12 meses/)).toBeNull();
  });
});
