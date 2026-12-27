import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VisorZoom } from "@/components/layout/VisorZoom";
import { GraficoSimulacao } from "@/components/charts/GraficoSimulacao";
import { aumentarZoom, definirZoom } from "@/hooks/useZoom";
import { atalhoPorId } from "@/lib/atalhos";
import { limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { ABAS } from "./abas";
import { Calculadoras } from "./Calculadoras";
import { Conversor } from "./Conversor";
import { descreverJuros } from "./descricoesSimulacao";
import type { SimulacaoSalva } from "./historicoSimulacoes";
import { JurosCompostos } from "./JurosCompostos";
import { CascaCalculadora } from "./LayoutCalculadora";
import { Recentes } from "./Recentes";
import { responderComando } from "./respostasDeTeste";
import { EstadoCalculo, ResultadoPrincipal } from "./Resultado";

const { invokeMock, avisarMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), avisarMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: vi.fn().mockResolvedValue(undefined) }) }));
vi.mock("@/lib/feedback", () => ({ avisarGravado: avisarMock, DURACAO_TOAST_GRAVADO: 2000 }));
vi.mock("@/lib/desfazerProtecao", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/desfazerProtecao")>();
  return {
    ...real,
    oferecerDesfazer: (
      msg: string,
      fn: () => void | Promise<void>,
      classe?: string,
      opcoes?: { empilhar?: boolean },
    ) => {
      avisarMock(msg);
      real.oferecerDesfazer(msg, fn, classe, opcoes);
    },
  };
});

beforeEach(() => {
  invokeMock.mockReset();
  avisarMock.mockReset();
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
  limparDesfazerPendente();
  vi.unstubAllGlobals();
});

function comCliente(ui: React.ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cliente}>{ui}</QueryClientProvider>);
}

/** O que o Tab do navegador visita, em ordem de DOM (inclui as sentinelas de foco do Base UI). */
function tabbaveis(): HTMLElement[] {
  const seletor = 'a[href], button, input, select, textarea, summary, [tabindex]';
  return Array.from(document.body.querySelectorAll<HTMLElement>(seletor)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1" && !el.closest("[inert]"),
  );
}

/** Tab / Shift+Tab nativos: o jsdom não move o foco sozinho, então o teste move como o navegador moveria. */
function tab(voltar = false) {
  const lista = tabbaveis();
  const atual = lista.indexOf(document.activeElement as HTMLElement);
  const proximo = lista[(atual + (voltar ? -1 : 1) + lista.length) % lista.length];
  act(() => proximo.focus());
}

function simulacao(id: number, aporte: number): SimulacaoSalva {
  return {
    id,
    calculadora: "juros_compostos",
    entrada: { inicialCentavos: 0, aporteCentavos: aporte, taxaAnualBp: 1_000, meses: 240, inflacaoAnualBp: 450 },
    resultadoCentavos: 35_912_961,
    resultadoMeses: null,
    simuladoEm: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    fixadoEm: null,
    nome: null,
  };
}

/** Rust de mentira do histórico: apagar e limpar mexem na lista de verdade. */
function historico(inicial: SimulacaoSalva[]) {
  let linhas = [...inicial];
  invokeMock.mockImplementation(async (comando: string, args: { id?: number }) => {
    if (comando === "calculadora_historico_listar") return linhas;
    if (comando === "calculadora_historico_apagar") {
      linhas = linhas.filter((s) => s.id !== args.id);
      return true;
    }
    if (comando === "calculadora_historico_limpar") {
      const antes = linhas.length;
      linhas = [];
      return antes;
    }
    throw new Error(`comando inesperado: ${comando}`);
  });
}

function abrirRecentes() {
  comCliente(
    <CascaCalculadora
      recentes={<Recentes calculadora="juros_compostos" descrever={descreverJuros} aoRestaurar={() => true} />}
      resposta={<p>resultado</p>}
      numeros={<input aria-label="Primeiro campo" defaultValue="10" />}
    />,
  );
  const gatilho = screen.getByRole("button", { name: "Recentes" });
  act(() => gatilho.focus());
  fireEvent.click(gatilho);
  return gatilho;
}

describe("teclado — calculadora aberta", () => {
  it("o 1º Tab da calculadora aberta é «Voltar à Mesa», depois os 6 itens do Rail, Cenários, Recentes e cada campo com seu slider, sem tabindex positivo", async () => {
    invokeMock.mockImplementation(responderComando);
    comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=juros-compostos"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    await screen.findByText("Saldo ao final");
    const ordem = tabbaveis().map((el) => {
      if (el.id.startsWith("jc-")) return el.id;
      const rotuloRail = el.getAttribute("data-aba");
      if (rotuloRail) return el.querySelector("[data-rail-rotulo]")?.textContent?.trim() ?? rotuloRail;
      return el.getAttribute("aria-label") ?? el.textContent?.trim();
    });
    expect(ordem[0]).toBe("Voltar à Mesa");
    const rotulosRail = ABAS.map((a) => a.rotuloCurto);
    expect(ordem.slice(1, 1 + rotulosRail.length)).toEqual(rotulosRail);
    const cenarios = ordem.indexOf("Cenários");
    const recentes = ordem.indexOf("Recentes");
    expect(cenarios).toBe(1 + rotulosRail.length);
    expect(recentes).toBe(cenarios + 1);
    // Cada parâmetro principal é um par (input editável + slider nativo); os 3 presets ficam antes dos pares e Inflação fica recolhida em «Mais premissas».
    expect(ordem.slice(recentes + 1, recentes + 4)).toEqual(["Conservador", "Base", "Otimista"]);
    const pares = ordem.slice(recentes + 4, recentes + 12);
    expect(pares).toEqual([
      "jc-anos",
      "Ajustar Período",
      "jc-taxa",
      "Ajustar Rendimento",
      "jc-aporte",
      "Ajustar Aporte mensal",
      "jc-inicial",
      "Ajustar Aporte inicial",
    ]);
    expect(ordem[recentes + 12]).toBe("Mais premissas");
    expect(document.querySelectorAll('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toHaveLength(0);
  });

  it("INT-CALC-C1: Esc com isComposing, keyCode 229, repeat ou camada dentro de painel [hidden] não sai indevidamente da calculadora", async () => {
    invokeMock.mockImplementation(responderComando);
    comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=juros-compostos"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    await screen.findByText("Saldo ao final");

    // 1. Esc durante composição IME (isComposing / keyCode 229) ou repeat não volta à Mesa.
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
    expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape", repeat: true });
    expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();

    // 2. Camada dentro de um painel [hidden] não bloqueia Esc na calculadora visível.
    const oculto = document.createElement("section");
    oculto.setAttribute("hidden", "");
    const listaOculta = document.createElement("div");
    listaOculta.setAttribute("role", "listbox");
    oculto.appendChild(listaOculta);
    document.body.appendChild(oculto);
    try {
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.getByRole("list", { name: "Mesa das calculadoras" })).toBeInTheDocument());
    } finally {
      oculto.remove();
    }
  });

  it("INT2-CALC-C1: Esc com VisorZoom aberto fecha só o visor e mantém a calculadora; Esc com modificador ou camada em [inert]/[aria-hidden] respeita a camada visível", async () => {
    invokeMock.mockImplementation(responderComando);
    act(() => definirZoom(1));
    comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=juros-compostos"]}>
        <Calculadoras />
        <VisorZoom />
      </MemoryRouter>,
    );
    await screen.findByText("Saldo ao final");

    try {
      // 1. Abrir VisorZoom depois que Calculadoras montou: Esc deve fechar só o VisorZoom, sem voltar à Mesa.
      act(() => aumentarZoom());
      const visor = screen.getByRole("group", { name: "Zoom da interface" });
      await waitFor(() => expect(visor).toHaveAttribute("data-visivel", "true"));
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(visor).toHaveAttribute("data-visivel", "false"));
      expect(screen.getByText("Saldo ao final")).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();

      // 2. Esc com Alt/Ctrl/Meta não sai da calculadora.
      fireEvent.keyDown(window, { key: "Escape", altKey: true });
      fireEvent.keyDown(window, { key: "Escape", ctrlKey: true });
      fireEvent.keyDown(window, { key: "Escape", metaKey: true });
      expect(screen.queryByRole("list", { name: "Mesa das calculadoras" })).toBeNull();

      // 3. Camada em [inert] ou [aria-hidden="true"] não bloqueia Esc na calculadora visível.
      const inerte = document.createElement("div");
      inerte.setAttribute("inert", "");
      const listaInerte = document.createElement("div");
      listaInerte.setAttribute("role", "listbox");
      inerte.appendChild(listaInerte);
      document.body.appendChild(inerte);
      try {
        fireEvent.keyDown(window, { key: "Escape" });
        await waitFor(() => expect(screen.getByRole("list", { name: "Mesa das calculadoras" })).toBeInTheDocument());
      } finally {
        inerte.remove();
      }
    } finally {
      act(() => definirZoom(1));
    }
  });
});

describe("teclado — Recentes", () => {
  it("Esc fecha a lista e devolve o foco ao botão Recentes", async () => {
    historico([simulacao(1, 50_000)]);
    const gatilho = abrirRecentes();
    const dialogo = await screen.findByRole("dialog");
    await within(dialogo).findByRole("list", { name: "Simulações recentes" });
    fireEvent.keyDown(document.activeElement ?? dialogo, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(gatilho).toHaveFocus());
  });

  it("Tab e Shift+Tab ficam presos na lista aberta", async () => {
    historico([simulacao(1, 50_000)]);
    abrirRecentes();
    const dialogo = await screen.findByRole("dialog");
    await within(dialogo).findByRole("list", { name: "Simulações recentes" });
    act(() => within(dialogo).getByRole("button", { name: "Fechar" }).focus());
    tab();
    await waitFor(() => expect(dialogo.contains(document.activeElement)).toBe(true));
    for (let i = 0; i < 6; i += 1) tab(true);
    await waitFor(() => expect(dialogo.contains(document.activeElement)).toBe(true));
  });

  it("apagar uma simulação leva o foco à vizinha; apagar a última leva ao título — nunca ao body", async () => {
    historico([simulacao(1, 50_000), simulacao(2, 60_000)]);
    abrirRecentes();
    const lista = await screen.findByRole("list", { name: "Simulações recentes" });
    const [primeira, segunda] = within(lista).getAllByRole("listitem");
    const restaurarSegunda = within(segunda).getAllByRole("button")[0];
    fireEvent.click(within(primeira).getByRole("button", { name: /^Apagar a simulação/ }));
    await waitFor(() => expect(restaurarSegunda).toHaveFocus());
    await waitFor(() => expect(avisarMock).toHaveBeenCalledWith("Simulação apagada."));
    await waitFor(() => expect(within(lista).getAllByRole("listitem")).toHaveLength(1));

    fireEvent.click(within(lista).getByRole("button", { name: /^Apagar a simulação/ }));
    const titulo = await screen.findByRole("heading", { name: "Recentes" });
    await waitFor(() => expect(titulo).toHaveFocus());
  });

  it("Limpar recentes: o foco começa no Cancelar, Esc volta ao botão sem fechar a lista, Apagar avisa e leva ao título", async () => {
    historico([simulacao(1, 50_000), simulacao(2, 60_000)]);
    abrirRecentes();
    await screen.findByRole("list", { name: "Simulações recentes" });
    const limpar = screen.getByRole("button", { name: "Limpar recentes" });
    fireEvent.click(limpar);
    const confirmar = screen.getByRole("group", { name: "Confirmar limpeza" });
    expect(within(confirmar).getByRole("button", { name: "Cancelar" })).toHaveFocus();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Limpar recentes" })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "Limpar recentes" }));
    const apagar = within(screen.getByRole("group", { name: "Confirmar limpeza" })).getByRole("button", { name: "Apagar" });
    fireEvent.click(apagar);
    fireEvent.click(apagar);
    await waitFor(() => expect(avisarMock).toHaveBeenCalledWith("2 simulações apagadas."));
    expect(invokeMock.mock.calls.filter(([c]) => c === "calculadora_historico_limpar")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Recentes" })).toHaveFocus());
  });

  it("apagar que falha devolve o foco ao item, e o X volta a funcionar", async () => {
    let tentativas = 0;
    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_listar") return [simulacao(1, 50_000), simulacao(2, 60_000)];
      if (comando === "calculadora_historico_apagar") {
        tentativas += 1;
        throw new Error("disco cheio");
      }
      throw new Error(`comando inesperado: ${comando}`);
    });
    abrirRecentes();
    const lista = await screen.findByRole("list", { name: "Simulações recentes" });
    const primeira = within(lista).getAllByRole("listitem")[0];
    fireEvent.click(within(primeira).getByRole("button", { name: /^Apagar a simulação/ }));
    await waitFor(() => expect(within(primeira).getAllByRole("button")[0]).toHaveFocus());
    expect(await screen.findByRole("alert")).toHaveTextContent("disco cheio");
    fireEvent.click(within(primeira).getByRole("button", { name: /^Apagar a simulação/ }));
    await waitFor(() => expect(tentativas).toBe(2));
    expect(avisarMock).not.toHaveBeenCalled();
  });

  it("Esc no nome enquanto fixa não trava o Salvar seguinte", async () => {
    const pendentes: Array<() => void> = [];
    invokeMock.mockImplementation(async (comando: string) => {
      if (comando === "calculadora_historico_listar") return [simulacao(1, 50_000)];
      if (comando === "calculadora_historico_fixar") return new Promise<void>((r) => pendentes.push(() => r()));
      throw new Error(`comando inesperado: ${comando}`);
    });
    abrirRecentes();
    const lista = await screen.findByRole("list", { name: "Simulações recentes" });
    const estrela = within(lista).getByRole("button", { name: /^Fixar a simulação/ });
    fireEvent.click(estrela);
    fireEvent.keyDown(screen.getByLabelText("Nome do cenário"), { key: "Enter" });
    fireEvent.keyDown(screen.getByLabelText("Nome do cenário"), { key: "Escape" });
    await waitFor(() => expect(estrela).toHaveFocus());
    await act(async () => pendentes.shift()?.());
    fireEvent.click(estrela);
    const fixar = () => invokeMock.mock.calls.filter(([c]) => c === "calculadora_historico_fixar");
    // Repete o Enter até a trava soltar (a 1ª gravação termina após a invalidação); trava presa = timeout.
    await waitFor(() => {
      fireEvent.keyDown(screen.getByLabelText("Nome do cenário"), { key: "Enter" });
      expect(fixar()).toHaveLength(2);
    });
  });

  it("lista vazia: 'Ir para os campos' fecha e leva o foco ao primeiro campo", async () => {
    historico([]);
    abrirRecentes();
    const ir = await screen.findByRole("button", { name: "Ir para os campos" });
    fireEvent.click(ir);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText("Primeiro campo")).toHaveFocus());
  });

  it("INT2-CALC-C3: 'Ir para os campos' em calculadora com todos os campos válidos mantém 'Mais premissas' recolhida e foca o 1º campo sincronamente", async () => {
    invokeMock.mockImplementation(responderComando);
    comCliente(<JurosCompostos ativa />);
    await screen.findByText("Saldo ao final");

    const premissas = screen.getByRole("button", { name: "Mais premissas" });
    expect(premissas).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByRole("button", { name: "Recentes" }));
    const ir = await screen.findByRole("button", { name: "Ir para os campos" });
    fireEvent.click(ir);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(premissas).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("jc-anos")).toHaveFocus();
  });
});

describe("teclado — estados vazios das calculadoras", () => {
  it("campo inválido: 'Ir ao campo' foca o campo marcado", () => {
    render(
      <CascaCalculadora
        resposta={
          <EstadoCalculo temResultado={false} erro={null} entradaInvalida atualizando={false}>
            <p>resultado</p>
          </EstadoCalculo>
        }
        numeros={
          <>
            <input aria-label="Aporte" defaultValue="500" />
            <input aria-label="Taxa" aria-invalid="true" defaultValue="abc" />
          </>
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByLabelText("Taxa")).toHaveFocus();
  });

  // decisão I-CALC-5 de 16/11/2026: erro de validação do Rust em EstadoCalculo também oferece «Ir ao campo»
  it("I-CALC-5: erro de faixa do Rust em EstadoCalculo também exibe 'Ir ao campo' e foca o campo", () => {
    render(
      <CascaCalculadora
        resposta={
          <EstadoCalculo
            temResultado={false}
            erro={new Error("O período deve estar entre 1 mês e 100 anos.")}
            entradaInvalida={false}
            atualizando={false}
          >
            <p>resultado</p>
          </EstadoCalculo>
        }
        numeros={<input aria-label="Período" defaultValue="150" />}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByLabelText("Período")).toHaveFocus();
  });

  // decisão B-CALC-10 de 18/11/2026: «Ir ao campo» foca o campo indicado no erro do Rust (não sempre o 1º) e expande premissas se recolhido
  it("B-CALC-10: 'Ir ao campo' foca o campo específico apontado pelo erro do Rust e expande premissas se recolhido", async () => {
    const { unmount } = render(
      <CascaCalculadora
        resposta={
          <EstadoCalculo
            temResultado={false}
            erro={new Error("Período: informe entre 1 mês e 100 anos.")}
            entradaInvalida={false}
            atualizando={false}
          >
            <p>resultado</p>
          </EstadoCalculo>
        }
        numeros={
          <>
            <label htmlFor="campo-inicial">Aporte inicial</label>
            <input id="campo-inicial" defaultValue="1000" />
            <label htmlFor="campo-periodo">Período</label>
            <input id="campo-periodo" defaultValue="150" />
          </>
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByLabelText("Período")).toHaveFocus();
    unmount();

    // Caso 2: campo dentro de premissas recolhidas
    function TesteComPremissas() {
      const [aberto, setAberto] = useState(false);
      return (
        <CascaCalculadora
          resposta={
            <EstadoCalculo
              temResultado={false}
              erro={new Error("Rendimento bruto: informe entre 0% e 100% ao ano.")}
              entradaInvalida={false}
              atualizando={false}
            >
              <p>resultado</p>
            </EstadoCalculo>
          }
          numeros={
            <div>
              <label htmlFor="p-inicial">Aporte inicial</label>
              <input id="p-inicial" defaultValue="1000" />
              <button
                type="button"
                aria-expanded={aberto}
                onClick={() => setAberto(true)}
              >
                Mais premissas
              </button>
              {aberto && (
                <div id="area-premissas">
                  <label htmlFor="p-rendimento">Rendimento bruto</label>
                  <input id="p-rendimento" defaultValue="200" />
                </div>
              )}
            </div>
          }
        />
      );
    }
    render(<TesteComPremissas />);
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("button", { name: "Mais premissas" })).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByLabelText("Rendimento bruto")).toHaveFocus());
  });

  // decisão B-CALC-15 de 18/11/2026: «Ir ao campo» mapeia os 7 prefixos divergentes do Rust nas calculadoras reais sem abrir premissas para erro principal
  it("B-CALC-15: 'Ir ao campo' foca o campo real para prefixos divergentes do Rust e só abre premissas para erro de premissa", async () => {
    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_amortizar_ou_investir") {
        return Promise.reject(new Error("Valor disponível: passa do saldo devedor — com ele você quita a dívida inteira."));
      }
      return responderComando(comando);
    });
    const r1 = comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=amortizar-investir"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("textbox", { name: /Dinheiro disponível/ })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Mais premissas" })).toHaveAttribute("aria-expanded", "false");
    r1.unmount();

    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_amortizar_ou_investir") {
        return Promise.reject(new Error("Alíquota de IR: informe entre 0% e 100% ao ano."));
      }
      return responderComando(comando);
    });
    const r2 = comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=amortizar-investir"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("button", { name: "Mais premissas" })).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByRole("textbox", { name: /IR sobre o rendimento/ })).toHaveFocus());
    r2.unmount();

    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_juros_compostos") {
        return Promise.reject(new Error("Taxa: informe entre 0% e 100% ao ano."));
      }
      return responderComando(comando);
    });
    const r3 = comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=juros-compostos"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("textbox", { name: /Rendimento/ })).toHaveFocus();
    r3.unmount();

    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_idade_do_milhao") {
        return Promise.reject(new Error("Idade atual: informe entre 0 e 120 anos."));
      }
      return responderComando(comando);
    });
    const r4 = comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=idade-do-milhao"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("textbox", { name: /Sua idade hoje/ })).toHaveFocus();
    r4.unmount();

    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_independencia") {
        return Promise.reject(new Error("Rentabilidade: informe entre 0% e 100% ao ano."));
      }
      return responderComando(comando);
    });
    const r5 = comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=independencia-financeira"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: /Seu gasto mensal/ }), { target: { value: "5000" } });
    await screen.findByText(/Rentabilidade:/);
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("textbox", { name: /Rendimento real/ })).toHaveFocus();
    r5.unmount();

    invokeMock.mockImplementation((comando: string) => {
      if (comando === "calculadora_amortizar_ou_investir") {
        return Promise.reject(new Error("Erro desconhecido: tente de novo."));
      }
      return responderComando(comando);
    });
    const r6 = comCliente(
      <MemoryRouter initialEntries={["/calculadoras?aba=amortizar-investir"]}>
        <Calculadoras />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("button", { name: "Mais premissas" })).toHaveAttribute("aria-expanded", "false");
    r6.unmount();
  });

  it("(B-CALC-18) 'Ir ao campo' com premissas recolhidas garante foco e scroll no campo da premissa", async () => {
    const scrollMock = vi.fn();
    Element.prototype.scrollIntoView = scrollMock;

    function TestePremissasAssincronas() {
      const [aberto, setAberto] = useState(false);
      return (
        <CascaCalculadora
          resposta={
            <EstadoCalculo
              temResultado={false}
              erro={new Error("Alíquota de IR: informe entre 0% e 100% ao ano.")}
              entradaInvalida={false}
              atualizando={false}
            >
              <p>resultado</p>
            </EstadoCalculo>
          }
          numeros={
            <div>
              <label htmlFor="p-inicial">Saldo devedor</label>
              <input id="p-inicial" defaultValue="100000" />
              <button
                type="button"
                aria-expanded={aberto}
                data-premissas="ir sobre o rendimento"
                onClick={() => setAberto(true)}
              >
                Mais premissas
              </button>
              {aberto && (
                <div id="area-premissas">
                  <label htmlFor="p-ir">IR sobre o rendimento</label>
                  <input id="p-ir" defaultValue="15" />
                </div>
              )}
            </div>
          }
        />
      );
    }
    render(<TestePremissasAssincronas />);
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(screen.getByRole("button", { name: "Mais premissas" })).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => {
      expect(screen.getByLabelText("IR sobre o rendimento")).toHaveFocus();
      expect(scrollMock).toHaveBeenCalled();
    });
  });

  it("(B2-CALC-3) 'Ir ao campo' ao expandir premissas foca/rola uma única vez, não sequestra foco e cancela timer ao desmontar", async () => {
    vi.useFakeTimers();
    try {
      const scrollMock = vi.fn();
      Element.prototype.scrollIntoView = scrollMock;

      function TestePremissasSemSequestro({ renderizarCampo = true }: { renderizarCampo?: boolean }) {
        const [aberto, setAberto] = useState(false);
        return (
          <CascaCalculadora
            resposta={
              <EstadoCalculo
                temResultado={false}
                erro={new Error("Alíquota de IR: informe entre 0% e 100% ao ano.")}
                entradaInvalida={false}
                atualizando={false}
              >
                <p>resultado</p>
              </EstadoCalculo>
            }
            numeros={
              <div>
                <label htmlFor="p2-inicial">Saldo devedor</label>
                <input id="p2-inicial" defaultValue="100000" />
                <button
                  type="button"
                  aria-expanded={aberto}
                  data-premissas="ir sobre o rendimento"
                  onClick={() => setAberto(true)}
                >
                  Mais premissas
                </button>
                {aberto && renderizarCampo && (
                  <div id="area-premissas-2">
                    <label htmlFor="p2-ir">IR sobre o rendimento</label>
                    <input id="p2-ir" defaultValue="15" />
                  </div>
                )}
              </div>
            }
          />
        );
      }

      const { unmount } = render(<TestePremissasSemSequestro />);
      fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
      await act(async () => {});
      expect(screen.getByLabelText("IR sobre o rendimento")).toHaveFocus();
      expect(scrollMock).toHaveBeenCalledTimes(1);

      act(() => {
        screen.getByLabelText("Saldo devedor").focus();
      });
      await act(async () => {
        vi.advanceTimersByTime(60);
      });
      expect(screen.getByLabelText("Saldo devedor")).toHaveFocus();
      expect(scrollMock).toHaveBeenCalledTimes(1);
      unmount();

      // Desmontagem antes de o timer de 50 ms vencer também deve cancelar o timer pendente
      const r2 = render(<TestePremissasSemSequestro renderizarCampo={false} />);
      fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
      r2.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Conversor: 'Tentar de novo' leva o foco ao valor convertido antes do aviso sumir", async () => {
    let tentativas = 0;
    let liberar: (v: unknown) => void = () => {};
    invokeMock.mockImplementation((comando: string) => {
      if (comando !== "conversor_taxas") return Promise.reject(new Error("sem histórico"));
      tentativas += 1;
      if (tentativas === 1) return Promise.reject(new Error("falha de rede"));
      return new Promise((r) => {
        liberar = r;
      });
    });
    comCliente(<Conversor />);
    const botao = await screen.findByRole("button", { name: "Tentar de novo" });
    act(() => botao.focus());
    fireEvent.click(botao);
    // A busca volta a "buscando" e o aviso some no mesmo clique: o foco já está no valor convertido.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument());
    expect(screen.getByRole("status")).toHaveTextContent("Buscando as cotações do dia…");
    expect(document.activeElement).toHaveTextContent(/Valor em BRL/);
    expect(tentativas).toBe(2);
    await act(async () => liberar({ taxas: {}, obtidoEm: "2026-09-28T12:00:00Z" }));
    expect(document.activeElement).toHaveTextContent(/Valor em BRL/);
  });

  it("INT-CALC-C6: ResultadoPrincipal mantém live region aria-live=polite montada antes de o selo chegar (sem role=status)", () => {
    const { container, rerender } = render(
      <ResultadoPrincipal titulo="Saldo ao final" valor="R$ 0,00" selo={undefined} />,
    );
    const live = container.querySelector('section [aria-live="polite"].sr-only');
    expect(live).toBeInTheDocument();
    expect(live).not.toHaveAttribute("role", "status");
    expect(live).toHaveTextContent("");

    rerender(
      <ResultadoPrincipal
        titulo="Saldo ao final"
        valor="R$ 359.129,61"
        selo={{ tom: "bom", texto: "Os juros já fazem mais que você" }}
      />,
    );
    expect(container.querySelector('section [aria-live="polite"].sr-only')).toBe(live);
    expect(live).toHaveTextContent("Os juros já fazem mais que você");
  });

  it("INT-CALC-C7: EstadoCalculo mantém role=status aria-live=polite sempre montado para anunciar Calculando…", () => {
    const { rerender } = render(
      <EstadoCalculo temResultado={false} erro={null} entradaInvalida={false} atualizando={false}>
        <p>resultado</p>
      </EstadoCalculo>,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("Calculando…");

    rerender(
      <EstadoCalculo temResultado erro={null} entradaInvalida={false} atualizando={false}>
        <p>resultado</p>
      </EstadoCalculo>,
    );
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveClass("sr-only");
    expect(status).toHaveTextContent("");
  });

  it("INT-CALC-C8: 'Ir ao campo' escapa IDs com ':' (ex.: useId) sem lançar DOMException", () => {
    render(
      <CascaCalculadora
        resposta={
          <EstadoCalculo
            temResultado={false}
            erro={new Error("Período: informe entre 1 mês e 100 anos.")}
            entradaInvalida={false}
            atualizando={false}
          >
            <p>resultado</p>
          </EstadoCalculo>
        }
        numeros={
          <>
            <label htmlFor=":r1:">Período</label>
            <input id=":r1:" defaultValue="150" />
          </>
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ir ao campo" }));
    expect(document.getElementById(":r1:")).toHaveFocus();
  });
});

describe("teclado — gráfico de simulação", () => {
  it("'Ver tabela' mantém o foco, não usa aria-pressed e a tabela rolável entra no Tab com nome", () => {
    render(
      <GraficoSimulacao
        titulo="Evolução do saldo"
        dados={[
          { mes: 0, saldo: 100 },
          { mes: 1, saldo: 200 },
        ]}
        chaveX="mes"
        formatarEixoX={String}
        formatarX={String}
        series={[{ chave: "saldo", rotulo: "Saldo", cor: 1 }]}
      />,
    );
    const botao = screen.getByRole("button", { name: "Ver tabela" });
    expect(botao).not.toHaveAttribute("aria-pressed");
    act(() => botao.focus());
    fireEvent.click(botao);
    expect(screen.getByRole("button", { name: "Ver gráfico" })).toHaveFocus();
    const regiao = screen.getByRole("region", { name: "Tabela: Evolução do saldo" });
    expect(regiao).toHaveAttribute("tabindex", "0");
    tab();
    expect(regiao).toHaveFocus();
  });

  // decisão I-CALC-8 de 16/11/2026: escopo Calculadoras no diálogo «?» ensina Home/End na Mesa e setas nas opções
  it("I-CALC-8: atalho das setas em Calculadoras descreve Home / End na Mesa e troca de opção", () => {
    const mover = atalhoPorId("mesa-mover");
    expect(mover.descricao).toContain("Home / End");
    expect(mover.descricao).toContain("opção");
  });
});
