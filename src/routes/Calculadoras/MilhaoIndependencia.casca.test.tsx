import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import type { IdadeDoMilhaoResultado, IndependenciaResultado } from "@/types/calculadoras";
import { IdadeDoMilhao } from "./IdadeDoMilhao";
import { IndependenciaFinanceira } from "./IndependenciaFinanceira";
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

/** Respostas de teste com o prazo trocado: o selo muda de tom na borda de 300 meses (25 anos). */
let mesesMilhao = 277;
let mesesIndependencia = 400;

function responder(comando: string) {
  if (comando === "calculadora_idade_do_milhao") {
    return (responderComando(comando) as Promise<IdadeDoMilhaoResultado>).then((r) => ({
      ...r,
      meses: mesesMilhao,
      idadeFinalMeses: 360 + mesesMilhao,
    }));
  }
  if (comando === "calculadora_independencia") {
    return (responderComando(comando) as Promise<IndependenciaResultado>).then((r) => ({ ...r, meses: mesesIndependencia }));
  }
  return responderComando(comando);
}

beforeEach(() => {
  localStorage.clear();
  definirOculto(false);
  mesesMilhao = 277;
  mesesIndependencia = 400;
  invokeMock.mockReset();
  invokeMock.mockImplementation(responder);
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
  definirOculto(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderizar(filho: ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{filho}</QueryClientProvider>);
}

const ESPERA = { timeout: 5_000 };
const secaoNumeros = () => screen.getByRole("region", { name: "Seus números" });

/** O selo é o `span` com ícone + palavra; o tom se lê pela classe do semáforo. */
function tomDoSelo(texto: string) {
  const selo = screen.getByText(texto);
  expect(selo.querySelector("svg")).not.toBeNull();
  return selo.className;
}

describe.each([
  ["IdadeDoMilhao", () => <IdadeDoMilhao />, /Aporte mensal/],
  ["IndependenciaFinanceira", () => <IndependenciaFinanceira />, /Aporte mensal/],
] as const)("%s na casca nova", (_nome, montar, aporte) => {
  it("os campos viram «Seus números» com sliders ao vivo, abaixo do Recentes; a coluna «Entradas» saiu", async () => {
    renderizar(montar());
    await waitFor(() => expect(within(secaoNumeros()).getByRole("textbox", { name: aporte })).toBeInTheDocument(), ESPERA);
    expect(screen.queryByRole("region", { name: "Entradas" })).toBeNull();
    expect(screen.getByRole("slider", { name: /^Ajustar Aporte mensal/ })).toBeInTheDocument();
    const recentes = screen.getByRole("button", { name: "Recentes" });
    expect(recentes.compareDocumentPosition(secaoNumeros()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a dica de origem do patrimônio continua no campo", async () => {
    patrimonioMock.mockReturnValue(null);
    renderizar(montar());
    expect(await screen.findByText(/o Patrimônio Consolidado ainda não chegou/, undefined, ESPERA)).toBeInTheDocument();
  });
});

describe("IdadeDoMilhao — resposta", () => {
  it("selo + idade, e a frase com o prazo, o aporte e a meta em dinheiro de hoje", async () => {
    renderizar(<IdadeDoMilhao />);
    expect(await screen.findByText("53 anos e 1 mês", undefined, ESPERA)).toBeInTheDocument();
    expect(tomDoSelo("Faltam 23 anos e 1 mês")).toMatch(/text-positive/);
    expect(
      screen.getByText(/^Faltam 23 anos e 1 mês guardando R\$\s1\.000,00 por mês\. Em dinheiro de hoje, a meta vale R\$\s360\.000,00\.$/),
    ).toBeInTheDocument();
  });

  it.each([
    [300, "Faltam 25 anos", /text-positive/],
    [301, "Faltam 25 anos e 1 mês", /text-warning/],
  ])("na borda: %i meses é «%s» com o tom certo", async (meses, texto, tom) => {
    mesesMilhao = meses;
    renderizar(<IdadeDoMilhao />);
    await screen.findByText(texto, undefined, ESPERA);
    expect(tomDoSelo(texto)).toMatch(tom);
  });

  it("(B-CALC-21) quando patrimônio inicial atinge a meta (meses === 0), exibe 'Meta já alcançada'", async () => {
    mesesMilhao = 0;
    renderizar(<IdadeDoMilhao />);
    const elementos = await screen.findAllByText("Meta já alcançada", undefined, ESPERA);
    expect(elementos.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Seu patrimônio de hoje já passa da meta.")).toBeInTheDocument();
  });

  it("(B-CALC-1) referência do gráfico alterna entre valor compacto e máscara ao mudar privacidade", async () => {
    renderizar(<IdadeDoMilhao />);
    const grafico = await screen.findByRole("figure", { name: "Patrimônio por idade" }, ESPERA);
    await waitFor(() => expect(grafico.querySelector("text.recharts-label")).not.toBeNull(), ESPERA);

    const rotuloReferencia = () => grafico.querySelector("text.recharts-label")?.textContent ?? "";
    expect(rotuloReferencia()).toMatch(/R\$\s*1(?:,0)?\s*mi/);

    act(() => definirOculto(true));
    expect(rotuloReferencia()).toBe(MASCARA_OCULTA);

    act(() => definirOculto(false));
    expect(rotuloReferencia()).toMatch(/R\$\s*1(?:,0)?\s*mi/);
  });
});

describe("IndependenciaFinanceira — resposta", () => {
  it("selo + número mágico, e a frase com o gasto, a retirada e o prazo", async () => {
    renderizar(<IndependenciaFinanceira />);
    // Na região da resposta: o número mágico também abre a conta de «Entender a conta».
    const resposta = await screen.findByRole("region", { name: "Seu número mágico" }, ESPERA);
    expect(within(resposta).getByText("R$ 1.500.000,00", { normalizer: (t) => t.replace(/\s/g, " ") })).toBeInTheDocument();
    expect(tomDoSelo("Chega em 33 anos e 4 meses")).toMatch(/text-warning/);
    expect(
      screen.getByText(
        /^É o patrimônio que paga R\$\s5\.000,00 por mês para sempre, retirando 4(,0+)?% ao ano\. Você chega lá em 33 anos e 4 meses\.$/,
      ),
    ).toBeInTheDocument();
  });

  it.each([
    [300, "Chega em 25 anos", /text-positive/],
    [301, "Chega em 25 anos e 1 mês", /text-warning/],
  ])("na borda: %i meses é «%s» com o tom certo", async (meses, texto, tom) => {
    mesesIndependencia = meses;
    renderizar(<IndependenciaFinanceira />);
    await screen.findByText(texto, undefined, ESPERA);
    expect(tomDoSelo(texto)).toMatch(tom);
  });

  it("slider no aporte muda o campo pelo passo de R$ 100", async () => {
    renderizar(<IndependenciaFinanceira />);
    await screen.findByText(/Chega em/, undefined, ESPERA);
    fireEvent.change(screen.getByRole("slider", { name: /^Ajustar Aporte mensal/ }), { target: { value: "110000" } });
    expect(within(secaoNumeros()).getByRole("textbox", { name: /Aporte mensal/ })).toHaveValue("1.100,00");
  });

  it("INT-CALC-T7: enquanto gasto médio está carregando (sem edição), mostra 'Calculando…' sem falso alerta; ao editar para inválido mostra alerta", async () => {
    gastoMock.mockReturnValue({ carregando: true, media: null });
    const { rerender } = renderizar(<IndependenciaFinanceira />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ir ao campo" })).toBeNull();
    expect(screen.getByText("Calculando…")).toBeInTheDocument();

    fireEvent.change(within(secaoNumeros()).getByRole("textbox", { name: /Seu gasto mensal/ }), {
      target: { value: "abc" },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Preencha os campos vazios/);
    expect(screen.getByRole("button", { name: "Ir ao campo" })).toBeInTheDocument();

    fireEvent.change(within(secaoNumeros()).getByRole("textbox", { name: /Seu gasto mensal/ }), {
      target: { value: "4000" },
    });
    gastoMock.mockReturnValue({ carregando: false, media: null });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={cliente}>
        <IndependenciaFinanceira />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
