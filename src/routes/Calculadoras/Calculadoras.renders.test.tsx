import { memo, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TAXAS, responderComando } from "./respostasDeTeste";
import type { JurosCompostosResultado } from "@/types/calculadoras";

/*
 * Orçamento de renders da rota Calculadoras, seção 9).
 * Baseline em 3fb25ad: 5 teclas no Juros = 5 renders do resultado e 5 do Recentes; 5 teclas no
 * SAC = 40 renders de `Dado`; trocar de aba com as 6 montadas re-renderiza as 6; 5 teclas no
 * Conversor = 5 renders da tendência do câmbio; a tabela de 100 anos monta 1.201 linhas.
 */

const renders: Record<string, number> = {};
const contar = (nome: string) => {
  renders[nome] = (renders[nome] ?? 0) + 1;
};
const zerar = () => {
  for (const nome of Object.keys(renders)) delete renders[nome];
};
const quantos = (nome: string) => renders[nome] ?? 0;

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

/** Conta cada render do componente embrulhado sem mudar o que ele desenha. */
function contado<P extends object>(nome: string, Componente: (props: P) => ReactNode) {
  return function Contado(props: P) {
    contar(nome);
    return <Componente {...props} />;
  };
}

/**
 * Mesmo que `contado`, preservando o `memo` só de quem JÁ é memoizado — o harness nunca pode
 * memoizar por conta própria um componente que no app não é (esconderia o defeito).
 */
function contadoMemo<P extends object>(nome: string, componente: unknown) {
  const interno = (componente as { type?: (props: P) => ReactNode }).type;
  return interno ? memo(contado(nome, interno)) : contado(nome, componente as (props: P) => ReactNode);
}

vi.mock("./JurosCompostos", async (original) => {
  const m = await original<typeof import("./JurosCompostos")>();
  return { JurosCompostos: contado("JurosCompostos", m.JurosCompostos) };
});
vi.mock("./FinanciamentoSacPrice", async (original) => {
  const m = await original<typeof import("./FinanciamentoSacPrice")>();
  return { FinanciamentoSacPrice: contado("SacPrice", m.FinanciamentoSacPrice) };
});
vi.mock("./AmortizarOuInvestir", async (original) => {
  const m = await original<typeof import("./AmortizarOuInvestir")>();
  return { AmortizarOuInvestir: contado("Amortizar", m.AmortizarOuInvestir) };
});
vi.mock("./IdadeDoMilhao", async (original) => {
  const m = await original<typeof import("./IdadeDoMilhao")>();
  return { IdadeDoMilhao: contado("Milhao", m.IdadeDoMilhao) };
});
vi.mock("./IndependenciaFinanceira", async (original) => {
  const m = await original<typeof import("./IndependenciaFinanceira")>();
  return { IndependenciaFinanceira: contado("Independencia", m.IndependenciaFinanceira) };
});
vi.mock("./Conversor", async (original) => {
  const m = await original<typeof import("./Conversor")>();
  return { Conversor: contado("Conversor", m.Conversor) };
});
vi.mock("./ConversorTendencia", async (original) => {
  const m = await original<typeof import("./ConversorTendencia")>();
  return { ...m, TendenciaDoPar: contadoMemo("Tendencia", m.TendenciaDoPar) };
});
vi.mock("./Recentes", async (original) => {
  const m = await original<typeof import("./Recentes")>();
  return { ...m, Recentes: contadoMemo("Recentes", m.Recentes) };
});
vi.mock("./Resultado", async (original) => {
  const m = await original<typeof import("./Resultado")>();
  return {
    ...m,
    ResultadoPrincipal: contado("ResultadoPrincipal", m.ResultadoPrincipal),
    Dado: contado("Dado", m.Dado),
  };
});
vi.mock("@/components/charts/GraficoSimulacao", async (original) => {
  const m = await original<typeof import("@/components/charts/GraficoSimulacao")>();
  return { ...m, GraficoSimulacao: contadoMemo("Grafico", m.GraficoSimulacao) };
});

const { Calculadoras } = await import("./Calculadoras");
const { GraficoSimulacao } = await import("@/components/charts/GraficoSimulacao");
const { VALIDADE_TAXAS_MS } = await import("@/hooks/useTaxasReferencia");

const PTAX = { fonteNome: "Banco Central do Brasil (PTAX)", fonteUrl: "https://www.bcb.gov.br" };
const UMA_HORA_MS = 60 * 60 * 1000;

function responder(comando: string): Promise<unknown> {
  if (comando === "conversor_taxas") {
    return Promise.resolve({ obtidoEm: "2026-09-30T10:00:00Z", taxas: { USD: { taxaBrlNanos: 5_200_000_000, ...PTAX } } });
  }
  if (comando === "conversor_historico") {
    const pontos = [
      { data: "2026-08-26", taxaBrlNanos: 5_300_000_000 },
      { data: "2026-09-25", taxaBrlNanos: 5_200_000_000 },
    ];
    return Promise.resolve({ moeda: "USD", pontos, historicoDesde: null, ...PTAX });
  }
  return responderComando(comando);
}

let cliente: QueryClient;

beforeEach(() => {
  zerar();
  invokeMock.mockReset();
  invokeMock.mockImplementation(responder);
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

/** Sem `?aba=` a rota abre a Mesa; os testes de Juros abrem a calculadora direto. */
const JUROS = "/calculadoras?aba=juros-compostos";

/** O «Voltar à Mesa» da calculadora visível (as visitadas ficam montadas com `hidden`). */
const voltarAMesa = () => screen.getAllByRole("button", { name: "Voltar à Mesa" }).find((b) => !b.closest("[hidden]"))!;

/** Deixa as consultas e o debounce de 150 ms assentarem. */
const assentar = (ms = 250) => act(async () => new Promise((fim) => setTimeout(fim, ms)));

function digitar(rotulo: RegExp, textos: string[]) {
  const campo = screen.getByRole("textbox", { name: rotulo }) as HTMLInputElement;
  for (const texto of textos) fireEvent.change(campo, { target: { value: texto } });
  return campo;
}

describe("orçamento de renders das Calculadoras", () => {
  it("R1 abertura: a Mesa pede as 5 contas, uma vez cada, sem câmbio nem taxas do dia; nenhuma calculadora monta", async () => {
    renderizar("/calculadoras");
    await screen.findByText("em 33 anos e 4 meses");
    await assentar();
    const comandos = invokeMock.mock.calls.map(([comando]) => comando as string);
    expect(comandos.filter((c) => c.startsWith("calculadora_")).sort()).toEqual([
      "calculadora_amortizar_ou_investir",
      "calculadora_financiamento",
      "calculadora_idade_do_milhao",
      "calculadora_independencia",
      "calculadora_juros_compostos",
    ]);
    expect(comandos.filter((c) => c.startsWith("conversor_") || c === "taxas_referencia")).toEqual([]);
    expect({ ...renders }).toEqual({});
  });

  it("R1b Juros aberto pela URL: só a conta e as taxas do dia são pedidas; o gráfico desenha uma vez", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    await assentar();
    const comandos = new Set(invokeMock.mock.calls.map(([comando]) => comando));
    expect([...comandos].sort()).toEqual(["calculadora_juros_compostos", "taxas_referencia"]);
    expect(quantos("Grafico")).toBe(1);
  });

  it("R2 5 teclas no Juros: 0 renders do resultado, do Recentes e do gráfico", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    await assentar();
    zerar();
    const campo = digitar(/Aporte mensal/, ["6", "60", "600", "6000", "60000"]);
    expect(campo.value).toBe("60000");
    expect({ resultado: quantos("ResultadoPrincipal"), recentes: quantos("Recentes"), grafico: quantos("Grafico") }).toEqual({
      resultado: 0,
      recentes: 0,
      grafico: 0,
    });
  });

  it("R3 5 teclas no SAC × Price: 0 renders de Dado, do resultado e do Recentes", async () => {
    renderizar("/calculadoras?aba=sac-price");
    await screen.findByText("SAC — parcela que cai");
    await assentar();
    zerar();
    const campo = digitar(/Valor financiado/, ["3", "30", "300", "3000", "30000"]);
    expect(campo.value).toBe("30000");
    expect({ dado: quantos("Dado"), resultado: quantos("ResultadoPrincipal"), recentes: quantos("Recentes") }).toEqual({
      dado: 0,
      resultado: 0,
      recentes: 0,
    });
  });

  it("R4 trocar de calculadora pela Mesa com as 6 montadas: só a que sai e a que entra renderizam", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    for (const pergunta of [/financiamento/, /dívida/, /idade/, /parar de trabalhar/, /outra moeda/, /dinheiro vira/]) {
      fireEvent.click(voltarAMesa());
      fireEvent.click(screen.getByRole("button", { name: pergunta }));
      await assentar();
    }
    zerar();
    fireEvent.click(voltarAMesa());
    fireEvent.click(screen.getByRole("button", { name: /financiamento/ }));
    expect({ ...renders }).toEqual({ JurosCompostos: 1, SacPrice: 1 });
  });

  it("R5 5 teclas no Conversor: o valor convertido acompanha, a tendência do câmbio não re-renderiza", async () => {
    renderizar("/calculadoras?aba=conversor");
    await screen.findByText("Valor em BRL");
    await assentar();
    zerar();
    const campo = digitar(/Valor em USD/, ["1", "12", "123", "1234", "12345"]);
    expect(campo.value).toBe("12345");
    expect(quantos("ResultadoPrincipal")).toBe(5);
    expect(quantos("Tendencia")).toBe(0);
  });

  it("R6 resposta idêntica à anterior (mesmo JSON): o gráfico não re-renderiza", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    await assentar();
    zerar();
    digitar(/Aporte mensal/, ["700"]);
    await assentar();
    expect(quantos("Grafico")).toBe(0);
  });
});

describe("tabela do gráfico", () => {
  const series = ["a", "b", "c", "d", "e"].map((chave, i) => ({ id: chave, chave, rotulo: chave.toUpperCase(), cor: (i + 1) as 1 | 2 | 3 | 4 | 5 }));
  const pontos = (quantidade: number) =>
    Array.from({ length: quantidade }, (_, mes) => ({ mes, a: mes * 100, b: mes * 90, c: mes * 80, d: mes * 70, e: mes * 60 }));

  function abrirTabela(quantidade: number) {
    render(<GraficoSimulacao titulo="Evolução" dados={pontos(quantidade)} chaveX="mes" formatarEixoX={String} formatarX={(m) => `mês ${m}`} series={series} />);
    fireEvent.click(screen.getByRole("button", { name: "Ver tabela" }));
    return screen.getByRole("table");
  }

  it("R7 100 anos (1.201 pontos): monta só a janela visível e anuncia o total de linhas", () => {
    const tabela = abrirTabela(1201);
    expect(tabela.querySelectorAll("tbody tr").length).toBeLessThanOrEqual(60);
    expect(tabela.getAttribute("aria-rowcount")).toBe("1202");
    expect(screen.getByText("mês 0")).toBeInTheDocument();
  });

  it("R8 até 120 pontos: todas as linhas, sem virtualizar", () => {
    const tabela = abrirTabela(120);
    expect(tabela.querySelectorAll("tbody tr").length).toBe(120);
    expect(screen.getByText("mês 119")).toBeInTheDocument();
  });

  /** jsdom não tem layout: injeta a posição da rolagem e avisa o virtualizador pelo evento `scroll`. */
  function rolarPara(tabela: HTMLElement, topo: number) {
    const caixa = tabela.parentElement as HTMLElement;
    Object.defineProperty(caixa, "scrollTop", { value: topo, configurable: true });
    fireEvent.scroll(caixa);
  }

  const indicesMontados = (tabela: HTMLElement) =>
    Array.from(tabela.querySelectorAll("tbody tr[aria-rowindex]")).map((tr) => Number(tr.getAttribute("aria-rowindex")));

  it("R9 rolando: a janela acompanha até o fim, a última linha aparece e a primeira sai", () => {
    const tabela = abrirTabela(1201);
    rolarPara(tabela, 600 * 25);
    expect(screen.getByText("mês 600")).toBeInTheDocument();
    expect(screen.queryByText("mês 0")).toBeNull();
    rolarPara(tabela, 1201 * 25);
    expect(screen.getByText("mês 1200")).toBeInTheDocument();
    expect(screen.queryByText("mês 600")).toBeNull();
    const indices = indicesMontados(tabela);
    expect(indices.length).toBeLessThanOrEqual(60);
    expect(Math.max(...indices)).toBe(1202);
  });

  it("R10 limiar: com 121 pontos (um acima de 120) já virtualiza e anuncia 122 linhas", () => {
    const tabela = abrirTabela(121);
    expect(indicesMontados(tabela).length).toBeLessThan(121);
    expect(tabela.getAttribute("aria-rowcount")).toBe("122");
  });

  it("R11 a tabela virtual segue a legenda: desligar uma série tira a coluna e mantém a janela", () => {
    const tabela = abrirTabela(1201);
    expect(within(tabela).getAllByRole("columnheader")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: /^E/ }));
    expect(within(tabela).getAllByRole("columnheader")).toHaveLength(5);
    expect(indicesMontados(tabela).length).toBeLessThanOrEqual(60);
  });
});

describe("ciclo de vida das consultas", () => {
  it("Q1 as taxas do dia ficam no cache enquanto valem (gcTime = validade de 6 h)", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    await waitFor(() => expect(cliente.getQueryCache().find({ queryKey: ["taxas_referencia"] })?.state.data).toBeDefined());
    expect(cliente.getQueryCache().find({ queryKey: ["taxas_referencia"] })?.gcTime).toBe(VALIDADE_TAXAS_MS);
  });

  it("Q2 as cotações do câmbio ficam no cache enquanto valem (gcTime = validade de 1 h)", async () => {
    renderizar("/calculadoras?aba=conversor");
    await screen.findByText("Valor em BRL");
    await waitFor(() => expect(cliente.getQueryCache().find({ queryKey: ["conversor", "taxas"] })?.state.data).toBeDefined());
    expect(cliente.getQueryCache().find({ queryKey: ["conversor", "taxas"] })?.gcTime).toBe(UMA_HORA_MS);
    expect(cliente.getQueryCache().find({ queryKey: ["conversor", "historico", "USD", "30d"] })?.gcTime).toBe(UMA_HORA_MS);
  });
});

describe("demais calculadoras: digitar não re-renderiza o resultado", () => {
  interface CasoRender {
    id: string;
    aba: string;
    titulo: string;
    /** Campos que nascem vazios sem o dado real (o harness não responde a `scan_month`): o usuário os preenche. */
    preencher: [RegExp, string][];
    campo: RegExp;
    teclas: string[];
  }
  const casos: CasoRender[] = [
    { id: "R12", aba: "amortizar-investir", titulo: "Vale mais amortizar", preencher: [], campo: /Dinheiro disponível/, teclas: ["1", "15", "150", "1500", "15000"] },
    { id: "R13", aba: "idade-do-milhao", titulo: "Você chega lá aos", preencher: [[/Patrimônio atual/, "10000"]], campo: /Aporte mensal/, teclas: ["6", "60", "600", "6000", "60000"] },
    {
      id: "R14",
      aba: "independencia-financeira",
      titulo: "Seu número mágico",
      preencher: [
        [/Seu gasto mensal/, "5000"],
        [/Patrimônio atual/, "10000"],
      ],
      campo: /Aporte mensal/,
      teclas: ["6", "60", "600", "6000", "60000"],
    },
  ];

  it.each(casos)("$id $aba: 5 teclas = 0 renders de resultado, Dado, Recentes e gráfico", async ({ aba, titulo, preencher, campo, teclas }) => {
    renderizar(`/calculadoras?aba=${aba}`);
    for (const [rotulo, texto] of preencher) digitar(rotulo, [texto]);
    await screen.findByText(titulo, undefined, { timeout: 3_000 });
    await assentar();
    zerar();
    const entrada = digitar(campo, teclas);
    expect(entrada.value).toBe(teclas[teclas.length - 1]);
    expect({
      resultado: quantos("ResultadoPrincipal"),
      dado: quantos("Dado"),
      recentes: quantos("Recentes"),
      grafico: quantos("Grafico"),
    }).toEqual({ resultado: 0, dado: 0, recentes: 0, grafico: 0 });
  });
});

describe("taxas do dia no Juros Compostos", () => {
  it("R15 enquanto as taxas não chegam a legenda diz 'buscando taxa'; ao chegarem vira o valor do BC", async () => {
    let liberar!: () => void;
    const taxasPendentes = new Promise((resolver) => {
      liberar = () => resolver(TAXAS);
    });
    // A resposta padrão do Juros não traz poupança: com a taxa na entrada, devolve a série calculada.
    invokeMock.mockImplementation(async (comando: string, args?: { entrada?: { poupancaMensalMicroPct?: number } }) => {
      if (comando === "taxas_referencia") return taxasPendentes;
      const base = await responder(comando);
      if (comando !== "calculadora_juros_compostos" || args?.entrada?.poupancaMensalMicroPct === undefined) return base;
      const r = base as JurosCompostosResultado;
      return { ...r, saldoFinalPoupancaCentavos: 30_000_000, serie: r.serie.map((p) => ({ ...p, poupancaCentavos: p.saldoCentavos })) };
    });
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    const poupanca = () => screen.getByRole("button", { name: /Na poupança/ });
    expect(poupanca()).toHaveTextContent(/buscando taxa/);
    expect(poupanca()).toBeDisabled();
    await act(async () => {
      liberar();
    });
    await waitFor(() => expect(poupanca()).toBeEnabled(), { timeout: 5_000 });
    expect(poupanca()).toHaveTextContent(/0,6654% a\.m\./);
  });
});
