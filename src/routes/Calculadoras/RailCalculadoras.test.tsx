import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { ABAS, type IdAba } from "./abas";
import { RailCalculadoras } from "./RailCalculadoras";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

beforeEach(() => {
  invokeMock.mockReset();
  definirOculto(false);
});

afterEach(() => {
  cleanup();
  definirOculto(false);
});

function criarCliente() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderizarRail({
  ativa = "juros-compostos",
  aoAbrir = vi.fn(),
  aoVoltar = vi.fn(),
  cliente = criarCliente(),
}: {
  ativa?: IdAba;
  aoAbrir?: (id: IdAba) => void;
  aoVoltar?: () => void;
  cliente?: QueryClient;
} = {}) {
  const resultado = render(
    <QueryClientProvider client={cliente}>
      <RailCalculadoras ativa={ativa} aoAbrir={aoAbrir} aoVoltar={aoVoltar} />
    </QueryClientProvider>,
  );
  return { ...resultado, cliente, aoAbrir, aoVoltar };
}

describe("RailCalculadoras", () => {
  it("renderiza «Voltar à Mesa» único antes dos 6 botões da nav e marca aria-current='page' no ativo sem disparar IPC", () => {
    renderizarRail({ ativa: "sac-price" });

    const voltar = screen.getByRole("button", { name: "Voltar à Mesa" });
    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    expect(voltar.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

    const botoes = within(nav).getAllByRole("button");
    expect(botoes).toHaveLength(ABAS.length);

    for (const [i, aba] of ABAS.entries()) {
      const botao = botoes[i];
      expect(botao).toHaveTextContent(aba.rotuloCurto);
      if (aba.id === "sac-price") {
        expect(botao).toHaveAttribute("aria-current", "page");
        expect(botao.className).toContain("border-cta/55");
        expect(botao.className).toContain("bg-surface-hover");
        expect(botao.className).toContain("text-fg");
      } else {
        expect(botao).not.toHaveAttribute("aria-current");
        expect(botao.className).toContain("border-transparent");
        expect(botao.className).toContain("text-fg-muted");
      }
    }

    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("clicar em um item chama aoAbrir com o id correspondente e clicar em «Voltar à Mesa» chama aoVoltar", () => {
    const aoAbrir = vi.fn();
    const aoVoltar = vi.fn();
    renderizarRail({ ativa: "juros-compostos", aoAbrir, aoVoltar });

    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    fireEvent.click(within(nav).getByRole("button", { name: /Conversor/ }));
    expect(aoAbrir).toHaveBeenCalledWith("conversor");

    fireEvent.click(screen.getByRole("button", { name: "Voltar à Mesa" }));
    expect(aoVoltar).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("setas (Down/Up/Right/Left), Home e End movem o foco entre os 6 botões e ignoram modificadores ou composição", () => {
    renderizarRail({ ativa: "juros-compostos" });
    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    const botoes = within(nav).getAllByRole("button");

    act(() => botoes[0].focus());
    expect(botoes[0]).toHaveFocus();

    fireEvent.keyDown(nav, { key: "ArrowDown" });
    expect(botoes[1]).toHaveFocus();

    fireEvent.keyDown(nav, { key: "ArrowRight" });
    expect(botoes[2]).toHaveFocus();

    fireEvent.keyDown(nav, { key: "End" });
    expect(botoes[5]).toHaveFocus();

    // Envolve no final e no início
    fireEvent.keyDown(nav, { key: "ArrowDown" });
    expect(botoes[0]).toHaveFocus();

    fireEvent.keyDown(nav, { key: "ArrowUp" });
    expect(botoes[5]).toHaveFocus();

    fireEvent.keyDown(nav, { key: "ArrowLeft" });
    expect(botoes[4]).toHaveFocus();

    fireEvent.keyDown(nav, { key: "Home" });
    expect(botoes[0]).toHaveFocus();

    // Modificadores e composição IME não movem foco
    fireEvent.keyDown(nav, { key: "ArrowDown", ctrlKey: true });
    fireEvent.keyDown(nav, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(nav, { key: "ArrowDown", metaKey: true });
    fireEvent.keyDown(nav, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(nav, { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(nav, { key: "ArrowDown", keyCode: 229 });
    expect(botoes[0]).toHaveFocus();
  });

  it("exibe mini-resposta passiva do cache para cada calculadora e reage a novas entradas sem disparar IPC", () => {
    const cliente = criarCliente();
    cliente.setQueryData(["calculadora", "calculadora_juros_compostos", '{"a":1}'], { saldoFinalCentavos: 35_912_961 });
    cliente.setQueryData(["calculadora", "calculadora_financiamento", '{"a":1}'], { economiaJurosCentavos: 22_042_000 });
    cliente.setQueryData(["calculadora", "calculadora_amortizar_ou_investir", '{"a":1}'], { diferencaCentavos: -200_000 });
    cliente.setQueryData(["calculadora", "calculadora_idade_do_milhao", '{"a":1}'], {
      alcancou: true,
      meses: 277,
      idadeFinalMeses: 637,
    });
    cliente.setQueryData(["conversor", "taxas"], {
      obtidoEm: "2026-09-27T11:21:57-03:00",
      taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://bcb.gov.br" } },
    });

    renderizarRail({ ativa: "juros-compostos", cliente });
    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    const botoes = within(nav).getAllByRole("button");

    expect(botoes[0]).toHaveTextContent("R$ 359.129,61");
    expect(botoes[0].querySelector(".text-cta")).toHaveTextContent("R$ 359.129,61");
    expect(botoes[1]).toHaveTextContent("R$ 220.420,00");
    expect(botoes[1].querySelector(".text-fg-subtle")).toHaveTextContent("R$ 220.420,00");
    expect(botoes[2]).toHaveTextContent("R$ 2.000,00");
    expect(botoes[3]).toHaveTextContent("aos 53 anos e 1 mês");
    // Independência sem cache: nome acessível continua limpo ("Independência"), com travessão aria-hidden.
    expect(within(nav).getByRole("button", { name: "Independência" })).toBeInTheDocument();
    expect(botoes[4].querySelector('span[aria-hidden="true"]')).toHaveTextContent("—");
    expect(botoes[5]).toHaveTextContent("US$ 1 = R$ 5,20");

    // Atualização passiva do cache reflete na hora sem invokeCommand
    act(() => {
      cliente.setQueryData(["calculadora", "calculadora_independencia", '{"b":2}'], { alcancou: true, meses: 400 });
    });
    expect(botoes[4]).toHaveTextContent("em 33 anos e 4 meses");
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("respeita o modo de privacidade nas mini-respostas monetárias", () => {
    const cliente = criarCliente();
    cliente.setQueryData(["calculadora", "calculadora_juros_compostos", '{"a":1}'], { saldoFinalCentavos: 35_912_961 });
    cliente.setQueryData(["conversor", "taxas"], {
      obtidoEm: "2026-09-27T11:21:57-03:00",
      taxas: { USD: { taxaBrlNanos: 5_200_000_000, fonteNome: "PTAX", fonteUrl: "https://bcb.gov.br" } },
    });

    renderizarRail({ ativa: "juros-compostos", cliente });
    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    const botoes = within(nav).getAllByRole("button");

    act(() => definirOculto(true));
    expect(botoes[0]).toHaveTextContent(MASCARA_OCULTA);
    expect(botoes[0].textContent).not.toContain("359.129,61");
    expect(botoes[5]).toHaveTextContent(MASCARA_OCULTA);
    expect(botoes[5].textContent).not.toContain("5,20");
  });

  it("ignora dados de cache inválidos ou incompletos sem lançar erro nem exibir NaN ou R$ 0,00", () => {
    const cliente = criarCliente();
    cliente.setQueryData(["calculadora", "calculadora_juros_compostos", '{"bad":1}'], null);
    cliente.setQueryData(["calculadora", "calculadora_financiamento", '{"bad":1}'], { economiaJurosCentavos: Number.NaN });
    cliente.setQueryData(["calculadora", "calculadora_amortizar_ou_investir", '{"bad":1}'], { diferencaCentavos: "100" });
    cliente.setQueryData(["calculadora", "calculadora_idade_do_milhao", '{"bad":1}'], { alcancou: true, meses: "10" });
    cliente.setQueryData(["calculadora", "calculadora_independencia", '{"bad":1}'], { alcancou: true });
    cliente.setQueryData(["conversor", "taxas"], { taxas: { USD: { taxaBrlNanos: Number.NaN } } });

    renderizarRail({ ativa: "juros-compostos", cliente });
    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    const botoes = within(nav).getAllByRole("button");

    for (const botao of botoes) {
      expect(botao.textContent).not.toContain("NaN");
      expect(botao.textContent).not.toContain("R$ 0,00");
      expect(botao.querySelector('span[aria-hidden="true"]')).toHaveTextContent("—");
    }

    // Caso específico de taxaBrlNanos: null no conversor
    act(() => {
      cliente.setQueryData(["conversor", "taxas"], { taxas: { USD: { taxaBrlNanos: null } } });
    });
    expect(botoes[5].textContent).not.toContain("R$ 0,00");
    expect(botoes[5].querySelector('span[aria-hidden="true"]')).toHaveTextContent("—");
  });

  it("trata estados alcancou: false e meses: 0 em Idade do Milhão e Independência", () => {
    const cliente = criarCliente();
    cliente.setQueryData(["calculadora", "calculadora_idade_do_milhao", '{"m":0}'], {
      alcancou: true,
      meses: 0,
      idadeFinalMeses: 360,
    });
    cliente.setQueryData(["calculadora", "calculadora_independencia", '{"m":0}'], {
      alcancou: true,
      meses: 0,
    });

    renderizarRail({ ativa: "idade-do-milhao", cliente });
    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    const botoes = within(nav).getAllByRole("button");

    expect(botoes[3]).toHaveTextContent("Já alcançada");
    expect(botoes[4]).toHaveTextContent("Hoje");

    act(() => {
      cliente.setQueryData(["calculadora", "calculadora_idade_do_milhao", '{"m":1}'], {
        alcancou: false,
        meses: null,
        idadeFinalMeses: null,
      });
      cliente.setQueryData(["calculadora", "calculadora_independencia", '{"m":1}'], {
        alcancou: false,
        meses: null,
      });
    });

    expect(botoes[3].querySelector('span[aria-hidden="true"]')).toHaveTextContent("—");
    expect(botoes[4].querySelector('span[aria-hidden="true"]')).toHaveTextContent("—");
  });

  it("prefere a query em cache com observer ativo ao retornar para simulação anterior (A -> B -> A)", () => {
    const cliente = criarCliente();
    cliente.setQueryData(["calculadora", "calculadora_juros_compostos", '{"v":"A"}'], {
      saldoFinalCentavos: 11_111_100,
    });
    cliente.setQueryData(
      ["calculadora", "calculadora_juros_compostos", '{"v":"B"}'],
      { saldoFinalCentavos: 22_222_200 },
      { updatedAt: Date.now() + 10_000 },
    );

    const observerA = new QueryObserver(cliente, {
      queryKey: ["calculadora", "calculadora_juros_compostos", '{"v":"A"}'],
      enabled: false,
    });
    const cancelar = observerA.subscribe(() => {});

    try {
      renderizarRail({ ativa: "juros-compostos", cliente });
      const nav = screen.getByRole("navigation", { name: "Calculadoras" });
      const botaoJuros = within(nav).getAllByRole("button")[0];
      expect(botaoJuros).toHaveTextContent("R$ 111.111,00");
    } finally {
      cancelar();
    }
  });

  it("(B-CALC-2) mantém a última resposta válida observada ao limpar/invalidar campo ou iniciar novo cálculo (Base -> Otimista -> Base -> sem data)", () => {
    const cliente = criarCliente();
    const agora = Date.now();
    // Base (t1) e Otimista (t2 > t1)
    cliente.setQueryData(
      ["calculadora", "calculadora_juros_compostos", '{"v":"Base"}'],
      { saldoFinalCentavos: 11_111_100 },
      { updatedAt: agora },
    );
    cliente.setQueryData(
      ["calculadora", "calculadora_juros_compostos", '{"v":"Otimista"}'],
      { saldoFinalCentavos: 22_222_200 },
      { updatedAt: agora + 10_000 },
    );

    const observer = new QueryObserver<unknown, Error, unknown, unknown, readonly (string | null)[]>(cliente, {
      queryKey: ["calculadora", "calculadora_juros_compostos", '{"v":"Base"}'],
      enabled: false,
    });
    const cancelar = observer.subscribe(() => {});

    try {
      renderizarRail({ ativa: "juros-compostos", cliente });
      const nav = screen.getByRole("navigation", { name: "Calculadoras" });
      const botaoJuros = within(nav).getAllByRole("button")[0];
      expect(botaoJuros).toHaveTextContent("R$ 111.111,00");

      // Usuário limpa/invalida campo ou inicia novo cálculo (observer sai de Base para query sem state.data)
      act(() => {
        observer.setOptions({
          queryKey: ["calculadora", "calculadora_juros_compostos", null],
          enabled: false,
        });
      });

      expect(botaoJuros).toHaveTextContent("R$ 111.111,00");
      expect(botaoJuros).not.toHaveTextContent("R$ 222.222,00");

      // Quando o novo cálculo resolve com resultado válido, o Rail atualiza normalmente
      act(() => {
        observer.setOptions({
          queryKey: ["calculadora", "calculadora_juros_compostos", '{"v":"Novo"}'],
          enabled: false,
        });
        cliente.setQueryData(
          ["calculadora", "calculadora_juros_compostos", '{"v":"Novo"}'],
          { saldoFinalCentavos: 33_333_300 },
          { updatedAt: agora + 20_000 },
        );
      });

      expect(botaoJuros).toHaveTextContent("R$ 333.333,00");
    } finally {
      cancelar();
    }
  });
});
