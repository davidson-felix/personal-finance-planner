import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JurosCompostosEntrada, JurosCompostosResultado } from "@/types/calculadoras";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { CampoComAlavanca } from "./CampoComAlavanca";
import { JurosCompostos } from "./JurosCompostos";
import { TAXAS, responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

/**
 * Conta falsa e linear: cada mês de aporte vale o aporte, cada ponto-base de
 * taxa vale R$ 10 e cada ponto-base de inflação tira R$ 1.
 * Padrão da tela: 0 + 500 × 240 + 10 % − 4,5 % = R$ 129.550,00.
 */
function saldo(e: JurosCompostosEntrada): number {
  return e.inicialCentavos + e.aporteCentavos * e.meses + e.taxaAnualBp * 1_000 - e.inflacaoAnualBp * 100;
}

function juros(e: JurosCompostosEntrada): JurosCompostosResultado {
  const final = saldo(e);
  const aportado = e.inicialCentavos + e.aporteCentavos * e.meses;
  return {
    saldoFinalCentavos: final,
    totalAportadoCentavos: aportado,
    totalJurosCentavos: final - aportado,
    jurosSobreSaldoBp: 0,
    mesInflexao: null,
    saldoRealCentavos: Math.round(final / 2),
    perdaInflacaoCentavos: final - Math.round(final / 2),
    saldoFinalCdiCentavos: null,
    saldoFinalPoupancaCentavos: null,
    serie: [
      { mes: 0, aportadoCentavos: 0, saldoCentavos: 0, saldoRealCentavos: 0, cdiCentavos: null, poupancaCentavos: null },
      { mes: e.meses, aportadoCentavos: aportado, saldoCentavos: final, saldoRealCentavos: final, cdiCentavos: null, poupancaCentavos: null },
    ],
  };
}

function responder(comando: string, args?: { entrada?: JurosCompostosEntrada }) {
  if (comando === "taxas_referencia") return Promise.resolve(TAXAS);
  if (comando === "calculadora_juros_compostos") return Promise.resolve(juros(args!.entrada!));
  return responderComando(comando);
}

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(responder);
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
  act(() => definirOculto(false));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <JurosCompostos />
    </QueryClientProvider>,
  );
}

const ESPERA = { timeout: 5_000 };

const secaoNumeros = () => screen.getByRole("region", { name: "Seus números" });
const campo = (rotulo: RegExp) => screen.getByRole("textbox", { name: rotulo }) as HTMLInputElement;
const slider = (rotulo: RegExp) => screen.getByRole("slider", { name: rotulo }) as HTMLInputElement;

const respostaMostra = (texto: RegExp) =>
  waitFor(() => within(screen.getByRole("region", { name: "Saldo ao final" })).getByText(texto), ESPERA);

describe("Juros Compostos · Opção 3 (Sliders + Barra de Composição)", () => {
  it("a resposta vem com selo, destaque «Em dinheiro de hoje», barra de composição e sem coluna «ajuda»", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);
    const s = screen.getByText("Seu esforço ainda é a maior parte");
    expect(s.querySelector("svg")).not.toBeNull();
    expect(screen.getByText(/^Você coloca R\$\s120\.000,00\. Os juros fazem R\$\s9\.550,00\.$/)).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Saldo ao final" })).getByText("Em dinheiro de hoje")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Composição do saldo" })).toHaveTextContent(/Seu aporte:.*120\.000,00/);
    // Coluna «ajuda» removida: nenhuma frase «Cada + de» aparece.
    expect(screen.queryByText(/Cada \+ de/)).toBeNull();
  });

  it("Recentes e Cenários ficam no cabeçalho, antes dos seus números", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);
    const recentes = screen.getByRole("button", { name: "Recentes" });
    const cenarios = screen.getByRole("button", { name: "Cenários" });
    expect(recentes.compareDocumentPosition(secaoNumeros()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cenarios.compareDocumentPosition(secaoNumeros()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(secaoNumeros()).queryByRole("button", { name: "Recentes" })).toBeNull();
  });

  it("arrastar o slider de Aporte mensal atualiza o campo e recalcula no Rust", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);
    fireEvent.change(slider(/Ajustar Aporte mensal/), { target: { value: "55000" } });
    expect(campo(/Aporte mensal/)).toHaveValue("550,00");
    await waitFor(
      () =>
        expect(invokeMock).toHaveBeenCalledWith("calculadora_juros_compostos", {
          entrada: expect.objectContaining({ aporteCentavos: 55_000 }),
        }),
      ESPERA,
    );
    await respostaMostra(/141\.550,00/);
  });

  it("B-CALC-2: slider de Período nunca zera campo positivo obrigatório (min >= 12 meses)", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);
    const s = slider(/Ajustar Período/);
    expect(Number(s.min)).toBeGreaterThanOrEqual(1);
    fireEvent.change(s, { target: { value: "0" } });
    // Clamped no mínimo do contrato (>= 1 mês) ou piso do slider (12 meses): nunca "0".
    expect(campo(/Período/).value).not.toBe("0");
  });

  it("os campos ficam na ordem estável (Período, Rendimento, Aporte mensal, Aporte inicial) com Inflação em premissas", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);
    const ordem = within(secaoNumeros())
      .getAllByRole("textbox")
      .map((c) => c.id);
    expect(ordem).toEqual(["jc-anos", "jc-taxa", "jc-aporte", "jc-inicial"]);
    expect(screen.queryByRole("textbox", { name: /Inflação/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mais premissas" }));
    expect(screen.getByRole("textbox", { name: /Inflação/ })).toBeVisible();
  });

  it("B-CALC-13: slider de Período respeita o teto de 100 anos mesmo quando o usuário digita 105", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);
    fireEvent.change(campo(/Período/), { target: { value: "99" } });
    const s = slider(/Ajustar Período/);
    expect(Number(s.max)).toBe(1_200);
    fireEvent.change(campo(/Período/), { target: { value: "105" } });
    expect(Number(s.max)).toBe(1_200);
    expect(Number(s.value)).toBe(1_200);
    fireEvent.change(s, { target: { value: "1188" } });
    expect(campo(/Período/)).toHaveValue("99");
    fireEvent.change(s, { target: { value: "1300" } });
    expect(campo(/Período/)).toHaveValue("100");
  });

  it("Tab anda por campo editável e slider nativo com classe de foco visível", async () => {
    const user = userEvent.setup();
    renderizar();
    await respostaMostra(/129\.550,00/);
    const inputPeriodo = campo(/Período/);
    act(() => inputPeriodo.focus());
    await user.tab();
    const sliderPeriodo = slider(/Ajustar Período/);
    expect(sliderPeriodo).toHaveFocus();
    expect(sliderPeriodo.className).toContain("slider-oled");
    await user.tab();
    expect(campo(/Rendimento/)).toHaveFocus();
  });

  it("slider acompanha privacidade no aria-valuetext e mantém passo inteiro com prazo abaixo de 1 ano", async () => {
    renderizar();
    await respostaMostra(/129\.550,00/);

    const sliderAporte = slider(/Ajustar Aporte mensal/);
    expect(sliderAporte.getAttribute("aria-valuetext")).toContain("500,00");
    act(() => definirOculto(true));
    expect(sliderAporte.getAttribute("aria-valuetext")).toBe(MASCARA_OCULTA);
    act(() => definirOculto(false));
    expect(sliderAporte.getAttribute("aria-valuetext")).toContain("500,00");

    fireEvent.change(campo(/Período/), { target: { value: "0,5" } });
    const sliderPeriodo = slider(/Ajustar Período/);
    expect(Number(sliderPeriodo.min)).toBe(0);
    fireEvent.change(sliderPeriodo, { target: { value: "24" } });
    expect(campo(/Período/)).toHaveValue("2");
  });

  it("«Em dinheiro de hoje» não recebe destaque verde quando perde para a inflação", async () => {
    invokeMock.mockImplementation((comando: string, args?: { entrada?: JurosCompostosEntrada }) => {
      if (comando === "calculadora_juros_compostos") {
        const base = juros(args!.entrada!);
        return Promise.resolve({ ...base, saldoRealCentavos: base.totalAportadoCentavos - 5_000 });
      }
      return responder(comando, args);
    });
    renderizar();
    await respostaMostra(/129\.550,00/);
    const regiao = screen.getByRole("region", { name: "Saldo ao final" });
    const rotulo = within(regiao).getByText("Em dinheiro de hoje");
    expect(rotulo.nextElementSibling?.className).not.toContain("text-positive");
  });

  it("INT2-CALC-C5: slider preenche aria-valuetext quando valor é null e pluraliza '1 ano' no caso padrão", () => {
    const { rerender } = render(
      <CampoComAlavanca
        id="campo-vazio"
        rotulo="Meta"
        texto=""
        invalido={false}
        definir={() => {}}
        tipo="reais"
        valor={null}
        passo={100_000}
        minimo={100}
        pisoSlider={1_000_000}
        tetoSlider={10_000_000}
      />,
    );
    expect(slider(/Ajustar Meta/)).toHaveAttribute("aria-valuetext", "Não preenchido");

    rerender(
      <CampoComAlavanca
        id="campo-vazio"
        rotulo="Meta"
        texto="abc"
        invalido
        definir={() => {}}
        tipo="reais"
        valor={null}
        passo={100_000}
        minimo={100}
        pisoSlider={1_000_000}
        tetoSlider={10_000_000}
      />,
    );
    expect(slider(/Ajustar Meta/)).toHaveAttribute("aria-valuetext", "Valor inválido");

    rerender(
      <CampoComAlavanca
        id="campo-idade"
        rotulo="Sua idade hoje"
        texto="1"
        invalido={false}
        definir={() => {}}
        tipo="inteiro"
        valor={1}
        passo={1}
        minimo={0}
        tetoSlider={100}
      />,
    );
    expect(slider(/Ajustar Sua idade hoje/)).toHaveAttribute("aria-valuetext", "1 ano");
  });
});
