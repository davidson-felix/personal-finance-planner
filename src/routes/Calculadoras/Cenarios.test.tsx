import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IdadeDoMilhaoEntrada, Resposta } from "@/types/calculadoras";
import { loteCenarios } from "./tabelaCenarios";
import { Cenarios } from "./Cenarios";
import { IdadeDoMilhao } from "./IdadeDoMilhao";
import { responderComando } from "./respostasDeTeste";
import type { EstadoCampo } from "./useCampo";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));
vi.mock("./useDadosReais", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useDadosReais")>()),
  usePatrimonioAtualCentavos: () => 0,
}));

const MILHAO: IdadeDoMilhaoEntrada = {
  idadeAtualAnos: 30,
  patrimonioAtualCentavos: 0,
  aporteMensalCentavos: 100_000,
  taxaAnualBp: 1_000,
  metaCentavos: 100_000_000,
  inflacaoAnualBp: 450,
};

/** Mais aporte, menos meses: R$ 1.000 → 300 meses, R$ 500 → 350, R$ 2.000 → 200. */
function responder(comando: string, args?: { entradas?: IdadeDoMilhaoEntrada[] }) {
  if (comando === "calculadora_respostas") {
    return Promise.resolve(
      args!.entradas!.map<Resposta>((e) => ({ estado: "ok", valor: 400 - Math.trunc(e.aporteMensalCentavos / 1_000) })),
    );
  }
  return responderComando(comando);
}

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(responder);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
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

function comCliente(filho: React.ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{filho}</QueryClientProvider>);
}

function campoFalso(): EstadoCampo {
  return { tipo: "reais", texto: "1.000,00", definir: vi.fn(), valor: 100_000, invalido: false, tocado: false };
}

const chamadasDeCenario = () =>
  invokeMock.mock.calls.filter(
    ([comando, args]) => comando === "calculadora_respostas" && (args as { entradas: unknown[] }).entradas.length === 3,
  );

const ESPERA = { timeout: 5_000 };

describe("Cenarios (Popover da Opção 3)", () => {
  it("nasce fechado e não chama o Rust até ser aberto", async () => {
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campoFalso()} />);
    const botao = screen.getByRole("button", { name: "Cenários" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    await new Promise((r) => setTimeout(r, 300));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("aberto, uma ida ao Rust com as três variações e três colunas com a resposta", async () => {
    const usuario = userEvent.setup();
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campoFalso()} />);
    await usuario.click(screen.getByRole("button", { name: "Cenários" }));

    const menos = await screen.findByRole("region", { name: "Menos" }, ESPERA);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("calculadora_respostas", {
      calculadora: "idade_do_milhao",
      entradas: loteCenarios("idade-do-milhao", MILHAO),
    });
    expect(within(menos).getByText(/^R\$\s500,00$/)).toBeInTheDocument();
    expect(within(menos).getByText("aos 59 anos e 2 meses")).toBeInTheDocument();
    // A cor nunca fala sozinha: ícone + palavra ao lado da frase.
    const efeito = within(menos).getByText("atrapalha");
    expect(efeito.querySelector("svg")).not.toBeNull();
    expect(within(menos).getByText("Chega 4 anos e 2 meses depois")).toBeInTheDocument();

    const atual = screen.getByRole("region", { name: "Seu número" });
    expect(within(atual).getByText("aos 55 anos")).toBeInTheDocument();
    expect(within(atual).queryByRole("button", { name: /Usar/ })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Mais" })).getByText("Chega 8 anos e 4 meses antes")).toBeInTheDocument();
  });

  it("«Usar este» escreve o valor do cenário no campo, fecha o popover e devolve o foco ao gatilho", async () => {
    const usuario = userEvent.setup();
    const campo = campoFalso();
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campo} />);
    const botao = screen.getByRole("button", { name: "Cenários" });
    await usuario.click(botao);
    const mais = await screen.findByRole("region", { name: "Mais" }, ESPERA);
    await usuario.click(within(mais).getByRole("button", { name: /^Usar este: aporte mensal de R\$\s2\.000,00$/ }));
    expect(campo.definir).toHaveBeenCalledWith("2.000,00");
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));
    await waitFor(() => expect(botao).toHaveFocus());
  });

  it("sem entrada válida pede os campos, não chama o Rust e mantém botão de fechar focável", async () => {
    const usuario = userEvent.setup();
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={null} campo={campoFalso()} />);
    const botao = screen.getByRole("button", { name: "Cenários" });
    await usuario.click(botao);
    expect(screen.getByText("Preencha seus números para comparar.")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
    const fechar = screen.getByRole("button", { name: "Fechar cenários" });
    expect(fechar).toBeVisible();
    await usuario.click(fechar);
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));
  });

  it("não exibe colunas obsoletas enquanto o novo lote não estiver emDia (B-CALC-20)", async () => {
    let liberarSegundoLote: (v: unknown) => void = () => {};
    const promessaSegundoLote = new Promise((resolve) => {
      liberarSegundoLote = resolve;
    });

    invokeMock.mockImplementation((comando: string, args?: { entradas?: IdadeDoMilhaoEntrada[] }) => {
      if (comando === "calculadora_respostas") {
        if (args?.entradas?.[1]?.aporteMensalCentavos === 200_000) {
          return promessaSegundoLote;
        }
        return Promise.resolve(
          args!.entradas!.map<Resposta>((e) => ({ estado: "ok", valor: 400 - Math.trunc(e.aporteMensalCentavos / 1_000) })),
        );
      }
      return responderComando(comando);
    });

    const usuario = userEvent.setup();
    const campo = campoFalso();
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={cliente}>
        <Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campo} />
      </QueryClientProvider>,
    );

    // Abre popover para calcular primeiro lote
    const botao = screen.getByRole("button", { name: "Cenários" });
    await usuario.click(botao);
    await screen.findByRole("region", { name: "Menos" }, ESPERA);

    // Fecha o popover
    await usuario.click(screen.getByRole("button", { name: "Fechar cenários" }));
    await waitFor(() => expect(botao).toHaveAttribute("aria-expanded", "false"));

    // Altera a entrada com novo aporte de R$ 2.000,00
    const entradaNova = { ...MILHAO, aporteMensalCentavos: 200_000 };
    rerender(
      <QueryClientProvider client={cliente}>
        <Cenarios calculadora="idade-do-milhao" entrada={entradaNova} campo={campo} />
      </QueryClientProvider>,
    );

    // Reabre o popover enquanto o segundo lote ainda está pendente no IPC
    await usuario.click(botao);

    // Deve exibir "Calculando…" e NÃO as regiões velhas
    expect(screen.getByText("Calculando…")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Menos" })).not.toBeInTheDocument();

    // Quando o segundo lote resolve, as novas regiões aparecem
    liberarSegundoLote(
      loteCenarios("idade-do-milhao", entradaNova).map<Resposta>((e: any) => ({
        estado: "ok",
        valor: 400 - Math.trunc(e.aporteMensalCentavos / 1_000),
      })),
    );
    await screen.findByRole("region", { name: "Menos" }, ESPERA);
  });

  it("INT-CALC-R1/R9: «Usar este» tem min-h-7, «Fechar cenários» usa size-7 e títulos das colunas são h3", async () => {
    const usuario = userEvent.setup();
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campoFalso()} />);
    await usuario.click(screen.getByRole("button", { name: "Cenários" }));

    const menos = await screen.findByRole("region", { name: "Menos" }, ESPERA);
    expect(screen.getByRole("heading", { level: 3, name: "Menos" })).toBeInTheDocument();
    const usarEste = within(menos).getByRole("button", { name: /^Usar este:/ });
    expect(usarEste.className).toContain("min-h-7");

    const fechar = screen.getByRole("button", { name: "Fechar cenários" });
    expect(fechar.className).toContain("size-7");
    expect(fechar.className).not.toContain("size-6");
  });

  it("INT-CALC-R5: exibe role='status' e aria-busy='true' enquanto calcula e role='alert' com text-warning quando falha", async () => {
    let rejeitar!: (erro: Error) => void;
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_respostas") {
        return new Promise((_, reject) => {
          rejeitar = reject;
        });
      }
      return responderComando(comando);
    });

    const usuario = userEvent.setup();
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campoFalso()} />);
    await usuario.click(screen.getByRole("button", { name: "Cenários" }));

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Calculando…");
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");

    rejeitar(new Error("falha IPC"));
    const alerta = await screen.findByRole("alert", undefined, ESPERA);
    expect(alerta).toHaveTextContent("Não deu para calcular os cenários");
    expect(alerta.className).toContain("text-warning");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-busy", "true");
  });

  it("INT2-CALC-S5: resposta vazia em calculadora_respostas sai de aria-busy e exibe role='alert'", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_respostas") return Promise.resolve([]);
      return responderComando(comando);
    });

    const usuario = userEvent.setup();
    comCliente(<Cenarios calculadora="idade-do-milhao" entrada={MILHAO} campo={campoFalso()} />);
    await usuario.click(screen.getByRole("button", { name: "Cenários" }));

    const alerta = await screen.findByRole("alert", undefined, ESPERA);
    expect(alerta).toHaveTextContent("Não deu para calcular os cenários");
    expect(alerta.className).toContain("text-warning");
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).not.toHaveTextContent("Calculando…");
  });
});

describe("Cenários dentro da Idade do Milhão", () => {
  it("fica no topo antes de «Seus números», e «Usar este» muda o aporte da calculadora", async () => {
    const usuario = userEvent.setup();
    comCliente(<IdadeDoMilhao />);
    const botao = await screen.findByRole("button", { name: "Cenários" });
    const numeros = screen.getByRole("region", { name: "Seus números" });
    expect(botao.compareDocumentPosition(numeros) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chamadasDeCenario()).toHaveLength(0);

    await usuario.click(botao);
    const menos = await screen.findByRole("region", { name: "Menos" }, ESPERA);
    await usuario.click(within(menos).getByRole("button", { name: /^Usar este: aporte mensal de/ }));
    await waitFor(() => expect(within(numeros).getByRole("textbox", { name: /Aporte mensal/ })).toHaveValue("500,00"));
    expect(chamadasDeCenario().length).toBeGreaterThanOrEqual(1);
  });
});
