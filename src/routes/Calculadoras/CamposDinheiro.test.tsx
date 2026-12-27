import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Calculadoras } from "./Calculadoras";
import { responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(responderComando);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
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
  vi.unstubAllGlobals();
});

/** Toda subaba e quantos campos de dinheiro ela tem — a soma (12) é o inventário completo da aba. */
const SUBABAS = [
  { aba: "juros-compostos", campos: 2 },
  { aba: "sac-price", campos: 1 },
  { aba: "amortizar-investir", campos: 2 },
  { aba: "idade-do-milhao", campos: 3 },
  { aba: "independencia-financeira", campos: 3 },
  { aba: "conversor", campos: 1 },
] as const;

/** "1.500,00", "0,00", "1.000.000,00" — milhar com ponto, sempre 2 casas. */
const FORMATO_CONFIRMADO = /^\d{1,3}(\.\d{3})*,\d{2}$/;

function abrir(aba: string) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={[`/calculadoras?aba=${aba}`]}>
        <Calculadoras />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** O painel da calculadora aberta: a seção visível que a pergunta (o título) nomeia. */
function painelAberto(): HTMLElement {
  const painel = document.querySelector<HTMLElement>('section[aria-labelledby^="titulo-"]:not([hidden])');
  if (!painel) throw new Error("calculadora aberta sem painel");
  return painel;
}

/** Campos de dinheiro do painel aberto: rótulo com "(R$)" ou o valor do Conversor (moeda escolhida). */
function camposDeDinheiro(): HTMLInputElement[] {
  const painel = painelAberto();
  return Array.from(painel.querySelectorAll<HTMLInputElement>("input")).filter((campo) => {
    const rotulo = campo.labels?.[0]?.textContent ?? "";
    return rotulo.includes("(R$)") || rotulo.startsWith("Valor em");
  });
}

const nome = (campo: HTMLInputElement) => campo.labels?.[0]?.textContent ?? campo.id;

describe("campos de dinheiro — todas as subabas da Calculadora", () => {
  it.each(SUBABAS)("$aba: padrão já no formato; Enter e saída do campo põem milhar e centavos", async ({ aba, campos }) => {
    abrir(aba);
    // Espera os pré-preenchidos (patrimônio, gasto médio) chegarem antes de olhar o padrão.
    await act(async () => {});
    await screen.findByRole("button", { name: "Voltar à Mesa" });
    const encontrados = camposDeDinheiro();
    expect(encontrados.map(nome)).toHaveLength(campos);

    for (const campo of encontrados) {
      if (campo.value !== "") expect(campo.value, nome(campo)).toMatch(FORMATO_CONFIRMADO);

      fireEvent.change(campo, { target: { value: "1500" } });
      expect(campo.value, "enquanto digita, nada muda").toBe("1500");
      fireEvent.keyDown(campo, { key: "Enter" });
      expect(campo.value, nome(campo)).toBe("1.500,00");

      fireEvent.change(campo, { target: { value: "2500000,5" } });
      fireEvent.blur(campo);
      expect(campo.value, nome(campo)).toBe("2.500.000,50");

      fireEvent.change(campo, { target: { value: "1.234.567,891" } });
      fireEvent.keyDown(campo, { key: "Enter" });
      expect(campo.value, "3ª casa arredonda").toBe("1.234.567,89");

      // Texto inválido não é reescrito: o aviso do campo explica o que corrigir.
      fireEvent.change(campo, { target: { value: "12a" } });
      fireEvent.keyDown(campo, { key: "Enter" });
      expect(campo.value).toBe("12a");
      expect(campo).toHaveAttribute("aria-invalid", "true");
    }
  });

  it("percentual, anos e idade não são reescritos ao confirmar", async () => {
    abrir("idade-do-milhao");
    await screen.findByRole("button", { name: "Voltar à Mesa" });
    fireEvent.click(screen.getByRole("button", { name: "Mais premissas" }));
    for (const [rotulo, texto] of [
      [/Rendimento/, "10.5"],
      [/Inflação/, "4"],
      [/Sua idade hoje/, "30"],
    ] as const) {
      const campo = screen.getByRole("textbox", { name: rotulo }) as HTMLInputElement;
      fireEvent.change(campo, { target: { value: texto } });
      fireEvent.keyDown(campo, { key: "Enter" });
      fireEvent.blur(campo);
      expect(campo.value).toBe(texto);
    }
  });
});

describe("área de entrada sem texto embaixo dos campos — todas as subabas", () => {
  it.each(SUBABAS)("$aba: nenhum texto visível embaixo dos campos, nem com campo inválido", async ({ aba }) => {
    abrir(aba);
    await screen.findByRole("button", { name: "Voltar à Mesa" });
    const entradas = screen.getByRole("region", { name: "Seus números" });
    const textosVisiveis = () =>
      Array.from(entradas.querySelectorAll("p")).filter((p) => !p.classList.contains("sr-only")).map((p) => p.textContent);

    const antes = textosVisiveis();
    const campo = entradas.querySelector('input[type="text"]') as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "12a" } });
    expect(campo).toHaveAttribute("aria-invalid", "true");
    // Campo inválido não acrescenta texto visível: o erro fica no ícone e no leitor de tela.
    expect(textosVisiveis()).toEqual(antes);
    // O erro continua dito: ícone dentro do campo e texto para o leitor de tela.
    expect(campo.parentElement?.querySelector("svg")).not.toBeNull();
    expect(document.getElementById(campo.getAttribute("aria-describedby") ?? "")).toHaveTextContent(/Use só números/);
  });

  it("idade com vírgula: o erro pede número inteiro, sem sugerir \"2,5\"", async () => {
    abrir("idade-do-milhao");
    await screen.findByRole("button", { name: "Voltar à Mesa" });
    const idade = screen.getByRole("textbox", { name: /Sua idade hoje/ }) as HTMLInputElement;
    fireEvent.change(idade, { target: { value: "30,5" } });
    expect(idade).toHaveAttribute("aria-invalid", "true");
    const erro = document.getElementById(idade.getAttribute("aria-describedby") ?? "");
    expect(erro).toHaveTextContent("Use só números inteiros (ex.: 30).");
  });

  it("taxas dizem 'ao ano' no rótulo, não embaixo", async () => {
    abrir("juros-compostos");
    await screen.findByRole("button", { name: "Voltar à Mesa" });
    fireEvent.click(screen.getByRole("button", { name: "Mais premissas" }));
    expect(screen.getByLabelText("Rendimento(% a.a.)")).toBeInTheDocument();
    expect(screen.getByLabelText("Inflação(% a.a.)")).toBeInTheDocument();
  });
});
