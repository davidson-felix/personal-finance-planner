import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JurosCompostos } from "./JurosCompostos";
import { responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(responderComando);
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

function renderizarJuros() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <JurosCompostos />
    </QueryClientProvider>,
  );
}

describe("SeusNumeros — presets no DOM (JurosCompostos)", () => {
  it("inicia com Base ativo (aria-pressed=true e border-cta/55), aplica Conservador e Otimista sem tocar aporte pessoal e desmarca ao digitar valor customizado", async () => {
    renderizarJuros();

    const regiao = await screen.findByRole("region", { name: "Seus números" });
    const grupo = within(regiao).getByRole("group", { name: "Perfis de simulação" });
    const btnConservador = within(grupo).getByRole("button", { name: "Conservador" });
    const btnBase = within(grupo).getByRole("button", { name: "Base" });
    const btnOtimista = within(grupo).getByRole("button", { name: "Otimista" });

    // Estado inicial padrão de Juros Compostos coincide com "Base".
    expect(btnConservador).toHaveAttribute("aria-pressed", "false");
    expect(btnBase).toHaveAttribute("aria-pressed", "true");
    expect(btnOtimista).toHaveAttribute("aria-pressed", "false");
    expect(btnBase.className).toContain("border-cta/55");

    const campoRendimento = within(regiao).getByRole("textbox", { name: /Rendimento/ });
    const campoAporteMensal = within(regiao).getByRole("textbox", { name: /Aporte mensal/ });
    const campoAporteInicial = within(regiao).getByRole("textbox", { name: /Aporte inicial/ });
    const botaoPremissas = within(regiao).getByRole("button", { name: "Mais premissas" });

    // Personaliza aportes pessoais antes de alternar presets.
    fireEvent.change(campoAporteMensal, { target: { value: "1.250,00" } });
    fireEvent.change(campoAporteInicial, { target: { value: "5.000,00" } });
    expect(campoRendimento).toHaveValue("10");
    expect(regiao).toHaveTextContent("Inflação 4,5%");

    // Clica em Conservador: muda Rendimento para 8 e Inflação para 5; aportes pessoais intactos.
    fireEvent.click(btnConservador);
    expect(btnConservador).toHaveAttribute("aria-pressed", "true");
    expect(btnBase).toHaveAttribute("aria-pressed", "false");
    expect(btnOtimista).toHaveAttribute("aria-pressed", "false");
    expect(btnConservador.className).toContain("border-cta/55");
    expect(campoRendimento).toHaveValue("8");
    expect(regiao).toHaveTextContent("Inflação 5%");
    expect(campoAporteMensal).toHaveValue("1.250,00");
    expect(campoAporteInicial).toHaveValue("5.000,00");

    // Abre Mais premissas e clica em Otimista: verifica o input de Inflação direto no DOM.
    fireEvent.click(botaoPremissas);
    expect(botaoPremissas).toHaveAttribute("aria-expanded", "true");
    const campoInflacao = within(regiao).getByRole("textbox", { name: /Inflação/ });

    fireEvent.click(btnOtimista);
    expect(btnOtimista).toHaveAttribute("aria-pressed", "true");
    expect(btnConservador).toHaveAttribute("aria-pressed", "false");
    expect(btnBase).toHaveAttribute("aria-pressed", "false");
    expect(campoRendimento).toHaveValue("12,5");
    expect(campoInflacao).toHaveValue("4");
    expect(campoAporteMensal).toHaveValue("1.250,00");
    expect(campoAporteInicial).toHaveValue("5.000,00");

    // Digitar valor customizado limpa aria-pressed="true" de todos os presets.
    fireEvent.change(campoRendimento, { target: { value: "11,2" } });
    expect(btnConservador).toHaveAttribute("aria-pressed", "false");
    expect(btnBase).toHaveAttribute("aria-pressed", "false");
    expect(btnOtimista).toHaveAttribute("aria-pressed", "false");
  });
});
