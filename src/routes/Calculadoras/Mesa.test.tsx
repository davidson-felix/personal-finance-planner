import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { Calculadoras } from "./Calculadoras";
import { CARTOES } from "./CartaoMesa";
import { responderComando } from "./respostasDeTeste";
import { SimulacoesProvider, useLojaSimulacoes } from "./SimulacoesContext";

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
  act(() => definirOculto(false));
});

let cliente: QueryClient;

function renderizar(rota = "/calculadoras") {
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={[rota]}>
        <Calculadoras />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const PERGUNTAS = [
  "Quanto meu dinheiro vira?",
  "Qual financiamento sai mais barato?",
  "Pago a dívida ou invisto?",
  "Com que idade chego na meta?",
  "Quando posso parar de trabalhar?",
  "Quanto vale em outra moeda?",
];

const cartao = (pergunta: string) => screen.getByRole("button", { name: new RegExp(pergunta.replace("?", "\\?")) });
const comandos = () => invokeMock.mock.calls.map(([comando]) => comando as string);

describe("Mesa — entrada da aba", () => {
  it("sem ?aba= abre a Mesa: seis cartões na ordem e nenhuma calculadora aberta", async () => {
    renderizar();
    const mesa = screen.getByRole("list", { name: "Mesa das calculadoras" });
    const botoes = within(mesa).getAllByRole("button");
    expect(botoes.map((b) => PERGUNTAS.find((p) => b.textContent?.includes(p)))).toEqual(PERGUNTAS);
    expect(screen.queryByText("Saldo ao final")).toBeNull();
    expect(await within(cartao(PERGUNTAS[0])).findByText("R$ 359.129,61")).toBeTruthy();
  });

  it("abrir a Mesa = 5 contas, uma de cada, sem câmbio nem taxas do dia", async () => {
    renderizar();
    await within(cartao(PERGUNTAS[4])).findByText(/^em /);
    await act(async () => new Promise((fim) => setTimeout(fim, 250)));
    const contas = comandos().filter((c) => c.startsWith("calculadora_"));
    expect(contas.sort()).toEqual([
      "calculadora_amortizar_ou_investir",
      "calculadora_financiamento",
      "calculadora_idade_do_milhao",
      "calculadora_independencia",
      "calculadora_juros_compostos",
    ]);
    expect(comandos().filter((c) => c.startsWith("conversor_") || c === "taxas_referencia")).toEqual([]);
  });

  it("cada cartão mostra a resposta e o selo com palavra", async () => {
    renderizar();
    const sac = cartao(PERGUNTAS[1]);
    expect(await within(sac).findByText("R$ 220.420,00")).toBeTruthy();
    expect(within(sac).getByText("SAC sai mais barato")).toBeTruthy();
    expect(await within(cartao(PERGUNTAS[2])).findByText("Amortizar vence")).toBeTruthy();
    expect(await within(cartao(PERGUNTAS[3])).findByText("aos 53 anos e 1 mês")).toBeTruthy();
    expect(await within(cartao(PERGUNTAS[4])).findByText("em 33 anos e 4 meses")).toBeTruthy();
  });

  it("(B-CALC-21) cartão do milhão exibe 'Meta já alcançada' quando meses é 0", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "calculadora_idade_do_milhao") {
        const resp = (await responderComando(cmd)) as Record<string, unknown>;
        return { ...resp, alcancou: true, meses: 0, idadeFinalMeses: 360 };
      }
      return responderComando(cmd);
    });
    renderizar();
    const milhao = cartao(PERGUNTAS[3]);
    const elementos = await within(milhao).findAllByText("Meta já alcançada");
    expect(elementos.some((el) => el.className.includes("font-mono"))).toBe(true);
  });

  it("Conversor sem cotação no cache não vai à rede e pede para abrir", async () => {
    renderizar();
    const conversor = cartao(PERGUNTAS[5]);
    expect(within(conversor).getByText("Abrir para ver a cotação")).toBeTruthy();
    expect(within(conversor).getByText("Sem cotação agora")).toBeTruthy();
  });

  it("Conversor com cotação já no cache mostra o dólar e a data, sem pedir de novo", async () => {
    cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    cliente.setQueryData(["conversor", "taxas"], {
      obtidoEm: "2026-09-30T10:00:00Z",
      taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
    });
    render(
      <QueryClientProvider client={cliente}>
        <MemoryRouter initialEntries={["/calculadoras"]}>
          <Calculadoras />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const conversor = cartao(PERGUNTAS[5]);
    expect(within(conversor).getByText("US$ 1 = R$ 5,20")).toBeTruthy();
    expect(within(conversor).getByText("Cotação de 30/09")).toBeTruthy();
    expect(comandos().filter((c) => c.startsWith("conversor_"))).toEqual([]);
  });

  // decisão B-CALC-14 de 18/11/2026: cache sem USD não anuncia «Cotação de DD/MM» no cartão da Mesa
  it("B-CALC-14: cache do Conversor só com ARS (sem USD) mantém CartaoConversor em 'Sem cotação agora'", () => {
    cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    cliente.setQueryData(["conversor", "taxas"], {
      obtidoEm: "2026-09-30T10:00:00Z",
      taxas: { ARS: { taxaBrlNanos: 5_000_000, fonteNome: "PTAX", fonteUrl: "https://www.bcb.gov.br" } },
    });
    render(
      <QueryClientProvider client={cliente}>
        <MemoryRouter initialEntries={["/calculadoras"]}>
          <Calculadoras />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const conversor = cartao(PERGUNTAS[5]);
    expect(within(conversor).getByText("Abrir para ver a cotação")).toBeTruthy();
    expect(within(conversor).getByText("Sem cotação agora")).toBeTruthy();
    expect(within(conversor).queryByText(/Cotação de/)).toBeNull();
  });

  it("com os valores escondidos os cartões mostram a máscara; «Mostrar valores» devolve o número", async () => {
    renderizar();
    const juros = cartao(PERGUNTAS[0]);
    await within(juros).findByText("R$ 359.129,61");
    act(() => definirOculto(true));
    expect(within(juros).queryByText("R$ 359.129,61")).toBeNull();
    expect(within(juros).getByText(new RegExp(MASCARA_OCULTA))).toBeTruthy();
    expect(within(cartao(PERGUNTAS[1])).queryByText(/R\$ \d/)).toBeNull();
    act(() => definirOculto(false));
    expect(within(juros).getByText("R$ 359.129,61")).toBeTruthy();
  });

  it("B-CALC-1: entrada inválida ou erro do Rust apaga valor, selo e minigráfico antigos do cartão da Mesa", async () => {
    function ControleLoja() {
      const loja = useLojaSimulacoes();
      return (
        <button type="button" onClick={() => loja?.escrever("juros-compostos", "aporte", "")}>
          Limpar aporte
        </button>
      );
    }
    const CartaoJuros = CARTOES["juros-compostos"];
    const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={q}>
        <SimulacoesProvider>
          <ControleLoja />
          <CartaoJuros tabIndex={0} aoAbrir={() => {}} />
        </SimulacoesProvider>
      </QueryClientProvider>,
    );

    const card = () => screen.getByRole("button", { name: /Quanto meu dinheiro vira\?/ });
    await within(card()).findByText("R$ 359.129,61");
    expect(within(card()).getByText("Os juros já fazem mais que você")).toBeInTheDocument();
    expect(within(card()).getByTestId("minigrafico")).toBeInTheDocument();

    // 1) Erro do Rust após resultado já carregado: não pode manter valor, selo nem minigráfico antigos.
    invokeMock.mockImplementation(() => Promise.reject(new Error("erro no calculo")));
    await act(async () => {
      await q.invalidateQueries({ queryKey: ["calculadora", "calculadora_juros_compostos"] });
    });
    await within(card()).findByText("Não deu para calcular");
    expect(within(card()).queryByText("R$ 359.129,61")).toBeNull();
    expect(within(card()).queryByText("Os juros já fazem mais que você")).toBeNull();
    expect(within(card()).queryByTestId("minigrafico")).toBeNull();

    // 2) Entrada fica inválida com dado anterior no keepPreviousData: mostra "Abra para preencher" e limpa selo/minigráfico.
    fireEvent.click(screen.getByRole("button", { name: "Limpar aporte" }));
    await within(card()).findByText("Abra para preencher");
    expect(within(card()).queryByText("R$ 359.129,61")).toBeNull();
    expect(within(card()).queryByText("Os juros já fazem mais que você")).toBeNull();
    expect(within(card()).queryByTestId("minigrafico")).toBeNull();
  });

  it("INT2-CALC-C4: CartaoIndependencia exibe 'Calculando…' enquanto scan_list_years está pendente", async () => {
    invokeMock.mockImplementation((comando: string) =>
      comando === "scan_list_years" ? new Promise(() => {}) : responderComando(comando),
    );
    renderizar();
    await within(cartao(PERGUNTAS[0])).findByText("R$ 359.129,61");
    const independencia = cartao(PERGUNTAS[4]);
    expect(within(independencia).getByText("Calculando…")).toBeInTheDocument();
    expect(within(independencia).queryByText("Abra para preencher")).toBeNull();
  });
});

describe("Mesa — teclado", () => {
  it("foco começa no 1º cartão e só ele entra no Tab", async () => {
    renderizar();
    await waitFor(() => expect(cartao(PERGUNTAS[0])).toHaveFocus());
    const noTab = PERGUNTAS.map(cartao).filter((b) => b.tabIndex === 0);
    expect(noTab).toEqual([cartao(PERGUNTAS[0])]);
  });

  it("setas, Home e End andam entre os cartões; Enter abre a calculadora", async () => {
    const usuario = userEvent.setup();
    renderizar();
    await waitFor(() => expect(cartao(PERGUNTAS[0])).toHaveFocus());
    await usuario.keyboard("{ArrowRight}");
    expect(cartao(PERGUNTAS[1])).toHaveFocus();
    await usuario.keyboard("{ArrowRight}{ArrowLeft}");
    expect(cartao(PERGUNTAS[1])).toHaveFocus();
    await usuario.keyboard("{End}");
    expect(cartao(PERGUNTAS[5])).toHaveFocus();
    await usuario.keyboard("{Home}{ArrowDown}");
    expect(cartao(PERGUNTAS[0])).not.toHaveFocus();
    await usuario.keyboard("{Home}{ArrowRight}{Enter}");
    expect(await screen.findByText("SAC — parcela que cai")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();
  });

  it("Esc volta à Mesa e o foco cai no cartão de onde veio", async () => {
    const usuario = userEvent.setup();
    renderizar();
    await waitFor(() => expect(cartao(PERGUNTAS[0])).toHaveFocus());
    await usuario.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{Enter}");
    expect(await screen.findByRole("heading", { level: 2, name: PERGUNTAS[3] })).toHaveFocus();
    await usuario.keyboard("{Escape}");
    await waitFor(() => expect(cartao(PERGUNTAS[3])).toHaveFocus());
  });

  it("«Voltar à Mesa» devolve o foco ao cartão da calculadora aberta pela URL", async () => {
    const usuario = userEvent.setup();
    renderizar("/calculadoras?aba=sac-price");
    await screen.findByText("SAC — parcela que cai");
    await usuario.click(screen.getByRole("button", { name: "Voltar à Mesa" }));
    await waitFor(() => expect(cartao(PERGUNTAS[1])).toHaveFocus());
  });

  it("Esc com a lista de Recentes aberta fecha só a lista, sem sair da calculadora", async () => {
    const usuario = userEvent.setup();
    renderizar("/calculadoras?aba=juros-compostos");
    await screen.findByText("Saldo ao final");
    await usuario.click(screen.getByRole("button", { name: "Recentes" }));
    await screen.findByRole("dialog");
    await usuario.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Saldo ao final")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();
  });

  // decisão D-CALC-9 e D-CALC-12 de 18/11/2026: grade 3x2 usa lg:grid-cols-3 (sem colisão CSS com sm:grid-cols-2) e rolagem interna usa fade-rolagem
  it("D-CALC-9/D-CALC-12: Mesa usa lg:grid-cols-3 e contêineres roláveis usam fade-rolagem", async () => {
    renderizar();
    const mesa = screen.getByRole("list", { name: "Mesa das calculadoras" });
    expect(mesa.className).toContain("lg:grid-cols-3");
    expect(mesa.className).not.toContain("min-[1000px]:grid-cols-3");
    expect(mesa.parentElement?.className).toContain("fade-rolagem");
  });

  it("INT-CALC-C2: modificadores, IME e evento com defaultPrevented não movem o foco na Mesa", async () => {
    const usuario = userEvent.setup();
    renderizar();
    await waitFor(() => expect(cartao(PERGUNTAS[0])).toHaveFocus());
    await usuario.keyboard("{ArrowRight}");
    expect(cartao(PERGUNTAS[1])).toHaveFocus();

    const mesa = screen.getByRole("list", { name: "Mesa das calculadoras" });
    fireEvent.keyDown(mesa, { key: "ArrowLeft", altKey: true });
    expect(cartao(PERGUNTAS[1])).toHaveFocus();

    fireEvent.keyDown(mesa, { key: "ArrowLeft", ctrlKey: true });
    expect(cartao(PERGUNTAS[1])).toHaveFocus();

    fireEvent.keyDown(mesa, { key: "ArrowLeft", isComposing: true });
    expect(cartao(PERGUNTAS[1])).toHaveFocus();

    fireEvent.keyDown(mesa, { key: "ArrowLeft", keyCode: 229 });
    expect(cartao(PERGUNTAS[1])).toHaveFocus();

    const evPrevented = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    evPrevented.preventDefault();
    act(() => {
      mesa.dispatchEvent(evPrevented);
    });
    expect(cartao(PERGUNTAS[1])).toHaveFocus();
  });
});
