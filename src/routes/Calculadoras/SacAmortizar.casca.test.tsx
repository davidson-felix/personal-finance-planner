import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AmortizarOuInvestirResultado, FinanciamentoResultado } from "@/types/calculadoras";
import { AmortizarOuInvestir } from "./AmortizarOuInvestir";
import { FinanciamentoSacPrice } from "./FinanciamentoSacPrice";
import { responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

/** Troca o vencedor das respostas de teste: o empate tem de ficar neutro nas duas. */
let empate = false;

function responder(comando: string) {
  if (empate && comando === "calculadora_financiamento") {
    return (responderComando(comando) as Promise<FinanciamentoResultado>).then((r) => ({
      ...r,
      maisVantajoso: "empate",
      economiaJurosCentavos: 0,
    }));
  }
  if (empate && comando === "calculadora_amortizar_ou_investir") {
    return (responderComando(comando) as Promise<AmortizarOuInvestirResultado>).then((r) => ({
      ...r,
      vencedor: "empate",
      diferencaCentavos: 0,
    }));
  }
  // As Alavancas não importam aqui: o lote volta vazio de efeito.
  if (comando === "calculadora_respostas") return Promise.resolve([]);
  return responderComando(comando);
}

beforeEach(() => {
  localStorage.clear();
  empate = false;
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderizar(filho: ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{filho}</QueryClientProvider>);
}

const ESPERA = { timeout: 5_000 };
const secaoNumeros = () => screen.getByRole("region", { name: "Seus números" });

/** O selo é o `span` com ícone + palavra (o título pode repetir o texto); o tom se lê pela classe. */
async function tomDoSelo(texto: string) {
  const achados = await screen.findAllByText(texto, undefined, ESPERA);
  const selo = achados.find((el) => el.tagName === "SPAN" && el.querySelector("svg"));
  expect(selo, `selo «${texto}» com ícone`).toBeDefined();
  return selo!.className;
}

describe.each([
  ["FinanciamentoSacPrice", () => <FinanciamentoSacPrice />, /Valor financiado/],
  ["AmortizarOuInvestir", () => <AmortizarOuInvestir />, /Saldo devedor/],
] as const)("%s na casca nova", (_nome, montar, campo) => {
  it("os campos viram «Seus números» com sliders ao vivo, abaixo do Recentes; a coluna «Entradas» saiu", async () => {
    renderizar(montar());
    await waitFor(() => expect(within(secaoNumeros()).getByRole("textbox", { name: campo })).toBeInTheDocument(), ESPERA);
    expect(screen.queryByRole("region", { name: "Entradas" })).toBeNull();
    expect(screen.getByRole("slider", { name: new RegExp(`^Ajustar ${campo.source}`) })).toBeInTheDocument();
    const recentes = screen.getByRole("button", { name: "Recentes" });
    expect(recentes.compareDocumentPosition(secaoNumeros()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("FinanciamentoSacPrice — resposta", () => {
  it("selo verde e o vencedor dito em texto no lado dele", async () => {
    renderizar(<FinanciamentoSacPrice />);
    expect(await tomDoSelo("SAC sai mais barato")).toMatch(/text-positive/);
    expect(screen.getByRole("region", { name: "SAC — parcela que cai — mais vantajoso" })).toHaveTextContent("Mais vantajoso");
    expect(screen.getByRole("region", { name: "Price — parcela fixa" })).not.toHaveTextContent("Mais vantajoso");
  });

  it("empate: selo neutro e nenhum lado vence", async () => {
    empate = true;
    renderizar(<FinanciamentoSacPrice />);
    expect(await tomDoSelo("Empate: custam o mesmo")).toMatch(/fg-muted/);
    expect(screen.queryByText("Mais vantajoso")).toBeNull();
  });

  it("(B-CALC-23) empate: barra de composição usa rótulo neutro 'Juros' em vez de 'Juros (SAC)'", async () => {
    empate = true;
    renderizar(<FinanciamentoSacPrice />);
    const composicao = await screen.findByRole("region", { name: "Composição do total pago" }, ESPERA);
    expect(within(composicao).getByText("Juros:")).toBeInTheDocument();
    expect(within(composicao).queryByText(/Juros \(SAC\)/)).toBeNull();
  });

  it("(B2-CALC-2) empate com juros positivos: não exibe mensagem falsa de 'Sem juros'", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_financiamento") {
        return (responderComando(comando) as Promise<FinanciamentoResultado>).then((r) => ({
          ...r,
          maisVantajoso: "empate",
          economiaJurosCentavos: 0,
          diferencaPrimeiraParcelaCentavos: 0,
          sac: {
            ...r.sac,
            totalJurosCentavos: 262_038,
            totalPagoCentavos: 30_262_038,
          },
          price: {
            ...r.price,
            totalJurosCentavos: 262_038,
            totalPagoCentavos: 30_262_038,
          },
        }));
      }
      if (comando === "calculadora_respostas") return Promise.resolve([]);
      return responderComando(comando);
    });
    renderizar(<FinanciamentoSacPrice />);
    const resposta = await screen.findByRole("region", { name: "Os dois custam o mesmo" }, ESPERA);
    expect(within(resposta).queryByText(/Sem juros, SAC e Price pagam exatamente o valor financiado/)).toBeNull();
    expect(resposta).toHaveTextContent(/mesmos.*juros|juros.*iguais/i);
  });
});

describe("AmortizarOuInvestir — resposta", () => {
  it("selo verde, a vantagem como resposta e o vencedor dito em texto no lado dele", async () => {
    renderizar(<AmortizarOuInvestir />);
    expect(await tomDoSelo("Amortizar vence")).toMatch(/text-positive/);
    // Na região da resposta: a vantagem também fecha a conta de «Entender a conta».
    const resposta = screen.getByRole("region", { name: "Vale mais amortizar" });
    expect(within(resposta).getByText("R$ 2.000,00", { normalizer: (t) => t.replace(/\s/g, " ") })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Amortizar — mais vantajoso" })).toHaveTextContent("Mais vantajoso");
  });

  it("empate: selo neutro e nenhum lado vence", async () => {
    empate = true;
    renderizar(<AmortizarOuInvestir />);
    expect(await tomDoSelo("Empate")).toMatch(/fg-muted/);
    expect(screen.queryByText("Mais vantajoso")).toBeNull();
  });

  it("(B2-CALC-4) legenda de Amortizar acompanha o modo do resultado durante recálculo e não mente com extra zero", async () => {
    let resolverSegunda: ((v: AmortizarOuInvestirResultado) => void) | null = null;
    let chamadas = 0;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_amortizar_ou_investir") {
        chamadas += 1;
        if (chamadas === 1) {
          return responderComando(comando);
        }
        if (chamadas === 2) {
          return new Promise<AmortizarOuInvestirResultado>((resolve) => {
            resolverSegunda = resolve;
          });
        }
        return (responderComando(comando) as Promise<AmortizarOuInvestirResultado>).then((r) => ({
          ...r,
          economiaJurosCentavos: 0,
          diferencaCentavos: r.ganhoInvestindoCentavos,
          vencedor: "investir",
          mesesEconomizados: 0,
          novaParcelaCentavos: r.parcelaAtualCentavos,
        }));
      }
      if (comando === "calculadora_respostas") return Promise.resolve([]);
      return responderComando(comando);
    });

    const usuario = userEvent.setup();
    renderizar(<AmortizarOuInvestir />);
    const ladoAmortizar = await screen.findByRole("region", { name: "Amortizar — mais vantajoso" }, ESPERA);
    expect(ladoAmortizar).toHaveTextContent("2 anos e 6 meses a menos de dívida");

    await usuario.click(screen.getByRole("button", { name: "Mais premissas" }));
    await usuario.click(screen.getByRole("radio", { name: "Reduzir a parcela" }));
    await waitFor(() => expect(resolverSegunda).not.toBeNull(), ESPERA);

    const duranteRecalculo = screen.getByRole("region", { name: "Amortizar — mais vantajoso" });
    expect(duranteRecalculo).toHaveTextContent("2 anos e 6 meses a menos de dívida");
    expect(duranteRecalculo).not.toHaveTextContent("parcela menor");

    const base = (await responderComando("calculadora_amortizar_ou_investir")) as AmortizarOuInvestirResultado;
    resolverSegunda!({
      ...base,
      mesesEconomizados: 0,
      novaParcelaCentavos: 112_000,
    });
    await waitFor(
      () => expect(screen.getByRole("region", { name: "Amortizar — mais vantajoso" })).toHaveTextContent("parcela menor"),
      ESPERA,
    );

    fireEvent.change(screen.getByRole("textbox", { name: /Dinheiro disponível/ }), { target: { value: "0" } });
    await waitFor(() => {
      const regiao = screen.getByRole("region", { name: "Amortizar" });
      expect(regiao).not.toHaveTextContent("parcela menor");
      expect(regiao).not.toHaveTextContent("0 meses a menos de dívida");
    }, ESPERA);

    await usuario.click(screen.getByRole("radio", { name: "Reduzir o prazo" }));
    await waitFor(() => expect(chamadas).toBeGreaterThanOrEqual(4), ESPERA);
    const regiaoPrazoZero = screen.getByRole("region", { name: "Amortizar" });
    expect(regiaoPrazoZero).not.toHaveTextContent("0 meses a menos de dívida");
    expect(regiaoPrazoZero).not.toHaveTextContent("parcela menor");
  });
});

describe("AmortizarOuInvestir — «Mais premissas»", () => {
  it("rendimento, IR e modo ficam fechados em «Mais premissas», que abre pelo teclado", async () => {
    const usuario = userEvent.setup();
    renderizar(<AmortizarOuInvestir />);
    await waitFor(() => expect(within(secaoNumeros()).getByRole("textbox", { name: /Saldo devedor/ })).toBeInTheDocument(), ESPERA);

    for (const rotulo of [/Saldo devedor/, /Juros da dívida/, /Prazo restante/, /Dinheiro disponível/]) {
      expect(screen.getByRole("textbox", { name: rotulo })).toBeVisible();
    }
    const botao = screen.getByRole("button", { name: "Mais premissas" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("textbox", { name: /Rendimento bruto/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /IR sobre o rendimento/ })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Ao amortizar" })).toBeNull();

    botao.focus();
    await usuario.keyboard("{Enter}");
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: /Rendimento bruto/ })).toBeVisible();
    expect(screen.getByRole("textbox", { name: /IR sobre o rendimento/ })).toBeVisible();
    expect(screen.getByRole("radiogroup", { name: "Ao amortizar" })).toBeVisible();

    await usuario.keyboard(" ");
    expect(botao).toHaveAttribute("aria-expanded", "false");
  });

  it("premissa inválida abre «Mais premissas» sozinha: o erro nunca fica escondido", async () => {
    localStorage.clear();
    renderizar(<AmortizarOuInvestir />);
    const botao = await screen.findByRole("button", { name: "Mais premissas" }, ESPERA);
    // Restaurar do histórico pode trazer premissa inválida; aqui, digitando com a gaveta aberta e fechando.
    const usuario = userEvent.setup();
    await usuario.click(botao);
    const rendimento = screen.getByRole("textbox", { name: /Rendimento bruto/ });
    await usuario.clear(rendimento);
    await usuario.type(rendimento, "12a");
    await usuario.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: /Rendimento bruto/ })).toHaveAttribute("aria-invalid", "true");
  });

  it("INT-CALC-C5: premissa vazia mantém «Mais premissas» aberta e «Ir ao campo» foca a premissa vazia", async () => {
    localStorage.clear();
    renderizar(<AmortizarOuInvestir />);
    const botao = await screen.findByRole("button", { name: "Mais premissas" }, ESPERA);
    const usuario = userEvent.setup();
    await usuario.click(botao);
    const ir = screen.getByRole("textbox", { name: /IR sobre o rendimento/ });
    await usuario.clear(ir);
    await usuario.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");
    await usuario.click(await screen.findByRole("button", { name: "Ir ao campo" }, ESPERA));
    expect(screen.getByRole("textbox", { name: /IR sobre o rendimento/ })).toHaveFocus();
  });

  it("INT2-CALC-C2: tentar fechar «Mais premissas» com premissa pendente e depois digitar valor válido não desmonta o campo nem perde o foco", async () => {
    localStorage.clear();
    renderizar(<AmortizarOuInvestir />);
    const botao = await screen.findByRole("button", { name: "Mais premissas" }, ESPERA);
    const usuario = userEvent.setup();
    await usuario.click(botao);

    const rendimento = screen.getByRole("textbox", { name: /Rendimento bruto/ });
    await usuario.clear(rendimento);
    await usuario.type(rendimento, "12a");

    // Tenta fechar a gaveta enquanto a premissa ainda está inválida e depois volta a digitar um número válido.
    await usuario.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");

    await usuario.clear(rendimento);
    await usuario.type(rendimento, "12");
    const rendimentoApos = screen.getByRole("textbox", { name: /Rendimento bruto/ });
    expect(rendimentoApos).toBeVisible();
    expect(rendimentoApos).toHaveFocus();
    expect(botao).toHaveAttribute("aria-expanded", "true");
  });

  // decisão B-CALC-16 de 18/11/2026: em AmortizarOuInvestir, slider de Dinheiro disponível trava no Saldo devedor
  it("B-CALC-16: slider de Dinheiro disponível trava dinamicamente no Saldo devedor", async () => {
    renderizar(<AmortizarOuInvestir />);
    const campoExtra = await screen.findByRole("textbox", { name: /Dinheiro disponível/ }, ESPERA);
    const sliderExtra = screen.getByRole("slider", { name: "Ajustar Dinheiro disponível" }) as HTMLInputElement;

    // Saldo devedor padrão = R$ 100.000,00 (10_000_000 centavos): teto do slider não ultrapassa o saldo.
    expect(Number(sliderExtra.max)).toBe(10_000_000);
    fireEvent.change(sliderExtra, { target: { value: "12000000" } });
    expect(campoExtra).toHaveValue("100.000,00");

    // Se o saldo cair para R$ 40.000,00, o teto do slider acompanha imediatamente.
    fireEvent.change(screen.getByRole("textbox", { name: /Saldo devedor/ }), { target: { value: "40.000" } });
    expect(Number(sliderExtra.max)).toBe(4_000_000);

    // Saldo abaixo de R$ 1.000 (passo padrão): slider continua arrastável com passo reduzido, e extra > saldo não empurra slider do saldo.
    fireEvent.change(screen.getByRole("textbox", { name: /Saldo devedor/ }), { target: { value: "500" } });
    expect(sliderExtra).not.toBeDisabled();
    expect(Number(sliderExtra.step)).toBeLessThanOrEqual(Number(sliderExtra.max));
    fireEvent.change(campoExtra, { target: { value: "800" } });
    const sliderSaldo = screen.getByRole("slider", { name: "Ajustar Saldo devedor" }) as HTMLInputElement;
    expect(sliderSaldo).not.toBeDisabled();
    expect(Number(sliderSaldo.value)).toBe(50_000);
  });
});
