import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import type { ContaArmada } from "./contaArmada";
import { EntenderConta } from "./EntenderConta";

const CONTA: ContaArmada = {
  titulo: "De onde vem o saldo",
  linhas: [
    { rotulo: "Você coloca", centavos: 12_000_000 },
    { operador: "mais", rotulo: "Os juros fazem", centavos: 23_912_961 },
    { operador: "igual", rotulo: "Saldo ao final", centavos: 35_912_961 },
    { operador: "menos", rotulo: "A inflação come", centavos: 21_042_961 },
    { operador: "igual", rotulo: "Em dinheiro de hoje", centavos: 14_870_000 },
  ],
};

const gaveta = () => screen.getByText("Ver memória de cálculo").closest("details")!;

afterEach(() => {
  act(() => definirOculto(false));
});

describe("EntenderConta (memória de cálculo sob demanda)", () => {
  it("nasce sempre recolhida e abre sob demanda ao clicar no resumo", async () => {
    render(<EntenderConta contas={[CONTA]} />);
    expect(gaveta()).not.toHaveAttribute("open");
    const resumo = screen.getByText("Ver memória de cálculo");
    await userEvent.tab();
    expect(resumo).toHaveFocus();
    await userEvent.click(resumo);
    expect(gaveta()).toHaveAttribute("open");
    const conta = within(gaveta()).getByRole("list", { name: "De onde vem o saldo" });
    expect(within(conta).getAllByRole("listitem")).toHaveLength(5);
  });

  it("o leitor de tela ouve o operador por extenso; o símbolo fica só para a vista", async () => {
    render(<EntenderConta contas={[CONTA]} />);
    await userEvent.click(screen.getByText("Ver memória de cálculo"));
    const falado = (el: HTMLElement) => {
      const copia = el.cloneNode(true) as HTMLElement;
      copia.querySelectorAll("[aria-hidden='true']").forEach((n) => n.remove());
      return copia.textContent?.replace(/\s+/g, " ").trim();
    };
    const [primeira, mais, igual, menos] = screen.getAllByRole("listitem").map(falado);
    expect(primeira).toMatch(/^Você coloca/);
    expect(mais).toMatch(/^mais Os juros fazem/);
    expect(igual).toMatch(/^igual a Saldo ao final/);
    expect(menos).toMatch(/^menos A inflação come/);
    for (const simbolo of ["+", "−", "="]) {
      for (const el of screen.getAllByText(simbolo)) expect(el).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("com «Mostrar valores» desligado, nenhum valor em dinheiro aparece", async () => {
    render(<EntenderConta contas={[CONTA]} />);
    await userEvent.click(screen.getByText("Ver memória de cálculo"));
    expect(screen.getByText("R$ 359.129,61")).toBeInTheDocument();
    act(() => definirOculto(true));
    expect(screen.queryByText(/R\$/)).toBeNull();
    expect(screen.getAllByText(MASCARA_OCULTA)).toHaveLength(5);
  });

  it("sem conta (ex.: Independência já alcançada), não renderiza gaveta vazia", () => {
    const { container } = render(<EntenderConta contas={[]} />);
    expect(container.firstChild).toBeNull();
  });
});
