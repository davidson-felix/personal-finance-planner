import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { slugCategoria } from "@/lib/orcamento";
import { Orcamentos } from "./Orcamentos";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn().mockResolvedValue(() => {}) }),
}));

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const mockUseNavegacaoMes = vi.fn();
vi.mock("@/hooks/useNavegacaoMes", () => ({
  useNavegacaoMes: () => mockUseNavegacaoMes(),
}));

const mockUseScanListYears = vi.fn();
const mockUseScanMonth = vi.fn();
vi.mock("@/hooks/useScan", () => ({
  opcoesScanMonth: (ano?: string, mes?: string) => ({ queryKey: ["scan", "month", ano, mes], queryFn: async () => [] }),
  useScanListYears: () => mockUseScanListYears(),
  useScanMonth: (ano?: string, mes?: string) => mockUseScanMonth(ano, mes),
}));

const mockUseOrcamentoRead = vi.fn();
vi.mock("@/hooks/useOrcamento", () => ({
  useOrcamentoRead: () => mockUseOrcamentoRead(),
  useOrcamentoSave: () => ({ mutate: vi.fn(), isPending: false }),
  useOrcamentoReceitaSave: () => ({ mutate: vi.fn(), isPending: false }),
}));

function renderizar(queryClient?: QueryClient) {
  const qc = queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (!queryClient) {
    qc.setQueryData(["renda", "ano", "2026"], []);
    qc.setQueryData(["renda-extra", "2026", "09"], { linhas: [], aConfirmar: [] });
  }
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Orcamentos />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return qc;
}

describe("Orcamentos", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") return Promise.resolve([]);
      if (cmd === "renda_extra_listar") return Promise.resolve({ linhas: [], aConfirmar: [] });
      return Promise.resolve(null);
    });
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "09",
      anos: ["2026"],
      meses: ["09"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanListYears.mockReturnValue({
      data: ["2026"],
      isLoading: false,
    });
    mockUseScanMonth.mockReturnValue({
      data: [],
      isLoading: false,
    });
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: 500_000 },
      isLoading: false,
    });
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("abrir a rota sem receita não move o foco (document.activeElement não é um input)", () => {
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: null },
      isLoading: false,
    });

    renderizar();

    // WCAG 2.4.3 e B1: o foco não deve ser roubado para campos de texto ao abrir
    expect(document.activeElement?.tagName).not.toBe("INPUT");
  });

  it("sem receita, a ação principal é 'Salvar receita' (sem botão duplicado no topo)", () => {
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: null },
      isLoading: false,
    });

    renderizar();

    expect(screen.getByRole("button", { name: "Salvar receita" })).toHaveClass("bg-cta");
    expect(screen.queryByRole("button", { name: "Definir receita" })).not.toBeInTheDocument();
  });

  it("com meta estourada, «pede você» é um botão (não âncora: o roteador é por hash) e não navega", () => {
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: { "Alimentação & Mercado": 100_00 }, receitaMensalPrevista: 500_000 },
      isLoading: false,
    });
    mockUseScanMonth.mockReturnValue({
      data: [
        {
          id: "1",
          nome: "Compra",
          categoria: "Alimentação & Mercado",
          valorCentavos: 150_00,
          valorFinal: 150_00,
          vencimento: "2026-09-10",
          origem: "manual",
        },
      ],
      isLoading: false,
    });

    renderizar();

    const botao = screen.getByRole("button", { name: "Uma coisa pede você: Alimentação & Mercado" });
    expect(botao).toHaveClass("text-cta");
    expect(screen.queryByRole("link", { name: /pede você/ })).not.toBeInTheDocument();
    // A linha-alvo existe com o id normalizado (sem acento, & e espaços)
    expect(document.getElementById(`orc-linha-${slugCategoria("Alimentação & Mercado")}`)).not.toBeNull();
  });

  it("com receita e nada pedindo ação, não há botão «pede você» e a tela diz que nada pede", () => {
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: { Mercado: 200_00 }, receitaMensalPrevista: 500_000 },
      isLoading: false,
    });
    mockUseScanMonth.mockReturnValue({
      data: [
        {
          id: "1",
          nome: "Compra",
          categoria: "Mercado",
          valorCentavos: 100_00,
          valorFinal: 100_00,
          vencimento: "2026-09-10",
          origem: "manual",
        },
      ],
      isLoading: false,
    });

    renderizar();

    expect(screen.queryByRole("button", { name: "Definir receita" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pede você|pedem você/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Nada pede você em/)).toBeInTheDocument();
  });

  it("enquanto a navegação descobre o mês, não pinta mês vazio (B3)", () => {
    mockUseNavegacaoMes.mockReturnValue({ ...mockUseNavegacaoMes(), ano: undefined, mes: undefined, carregando: true });

    renderizar();

    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    expect(screen.queryByText(/Sem contas neste mês/)).not.toBeInTheDocument();
  });

  it("durante o carregamento, mostra 'Carregando…' e não monta o topo nem a tabela (B3)", () => {
    mockUseScanListYears.mockReturnValue({
      data: undefined,
      isLoading: true,
    });

    renderizar();

    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Resumo do mês" })).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("sem contas em nenhum ano mostra AvisoSemContas", () => {
    mockUseScanListYears.mockReturnValue({
      data: [],
      isLoading: false,
    });

    renderizar();

    expect(screen.getByText(/Nenhuma conta encontrada/)).toBeInTheDocument();
  });

  it("mês sem contas explica e oferece 'Escolher PDFs' (vazio produtivo)", () => {
    mockUseScanMonth.mockReturnValue({
      data: [],
      isLoading: false,
    });

    renderizar();

    expect(screen.getByText(/Nenhuma conta em .* ainda/)).toBeInTheDocument();
    // Texto da §3.8: uma frase, uma ação; o ‹ › continua à vista no topo.
    expect(screen.getByText("Arraste o PDF para esta janela.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Escolher PDFs" })).toBeInTheDocument();
  });

  it("falha ao ler as contas do mês avisa e oferece tentar de novo, sem fingir mês vazio", () => {
    const refetch = vi.fn();
    mockUseScanMonth.mockReturnValue({ data: undefined, isLoading: false, isError: true, error: "disco", refetch });

    renderizar();

    expect(screen.queryByText(/Nenhuma conta em/)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Não foi possível ler as contas/);
    screen.getByRole("button", { name: "Tentar de novo" }).click();
    expect(refetch).toHaveBeenCalled();
  });

  it("falha ao ler metas e receita avisa em vez de pedir a receita de novo", () => {
    const refetch = vi.fn();
    mockUseOrcamentoRead.mockReturnValue({ data: undefined, isLoading: false, isError: true, error: "banco", refetch });

    renderizar();

    expect(screen.queryByText(/Informe sua receita/)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Não foi possível ler metas e receita/);
    screen.getByRole("button", { name: "Tentar de novo" }).click();
    expect(refetch).toHaveBeenCalled();
  });

  it("mês só com contas sem valor não diz que não há contas: manda preencher no Extrato", () => {
    const semValor = { nome: "Luz", categoria: "Casa", valorCentavos: null, valorFinal: null, vencimento: "2026-09-10", origem: "pdf" };
    mockUseScanMonth.mockReturnValue({
      data: [
        { ...semValor, id: "1" },
        { ...semValor, id: "2", nome: "Água" },
      ],
      isLoading: false,
    });

    renderizar();

    expect(screen.queryByText(/Nenhuma conta em/)).not.toBeInTheDocument();
    expect(screen.getByText(/2 contas de .* ainda sem valor/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir Extrato" })).toHaveAttribute("href", "/extrato");
  });

  it("Orçamentos usa o calendário único", () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "09",
      anos: ["2026"],
      meses: ["09"],
      carregando: false,
      vizinhoAnterior: { ano: "2026", mes: "08" },
      vizinhoSeguinte: { ano: "2026", mes: "10" },
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });

    renderizar();

    expect(screen.getByRole("button", { name: /set 2026/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mês anterior" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próximo mês" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Orçamentos de Setembro");
  });

  it("o valor sem destino soma a renda extra do mês", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanMonth.mockReturnValue({
      data: [],
      isLoading: false,
    });
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: null },
      isLoading: false,
    });
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") {
        return Promise.resolve(
          Array.from({ length: 12 }, (_, i) => {
            const m = String(i + 1).padStart(2, "0");
            if (m === "09") {
              return {
                ano: "2026",
                mes: "09",
                contrachequeCentavos: null,
                extrasCentavos: 0,
                previstaCentavos: 500000,
                base: "prevista",
                totalCentavos: 500000,
              };
            }
            return {
              ano: "2026",
              mes: m,
              contrachequeCentavos: null,
              extrasCentavos: 0,
              previstaCentavos: null,
              base: "nenhuma",
              totalCentavos: 0,
            };
          }),
        );
      }
      if (cmd === "renda_extra_listar") {
        return Promise.resolve({
          linhas: [
            {
              id: 1,
              ano: "2026",
              mes: "09",
              valorLiquidoCentavos: 100000,
              descricao: "Bico",
              origem: "manual",
              caminhoDocumento: null,
              hashSha256: null,
              confirmadoEm: "2026-09-01",
              desfeitoEm: null,
            },
          ],
          aConfirmar: [],
        });
      }
      return Promise.resolve(null);
    });

    renderizar();

    const semDestino = await screen.findByText("sem destino");
    expect(semDestino.closest("p")).toHaveTextContent("R$ 6.000,00");
  });

  it("erro ao ler a renda extra mantém a receita do topo e não pede receita", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanMonth.mockReturnValue({
      data: [],
      isLoading: false,
    });
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: null },
      isLoading: false,
    });
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") {
        return Promise.resolve(
          Array.from({ length: 12 }, (_, i) => {
            const m = String(i + 1).padStart(2, "0");
            if (m === "09") {
              return {
                ano: "2026",
                mes: "09",
                contrachequeCentavos: null,
                extrasCentavos: 0,
                previstaCentavos: 500000,
                base: "prevista",
                totalCentavos: 500000,
              };
            }
            return {
              ano: "2026",
              mes: m,
              contrachequeCentavos: null,
              extrasCentavos: 0,
              previstaCentavos: null,
              base: "nenhuma",
              totalCentavos: 0,
            };
          }),
        );
      }
      if (cmd === "renda_extra_listar") {
        return Promise.reject(new Error("banco ocupado"));
      }
      return Promise.resolve(null);
    });

    renderizar();

    const semDestino = await screen.findByText("sem destino");
    expect(semDestino.closest("p")).toHaveTextContent("R$ 5.000,00");
    expect(screen.queryByText("Informe sua receita mensal")).not.toBeInTheDocument();
  });

  it("«sem destino» não aparece com a renda extra pendente", () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") return Promise.resolve([]);
      if (cmd === "renda_extra_listar") return new Promise(() => {});
      return Promise.resolve(null);
    });
    renderizar(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    expect(screen.queryByText("sem destino")).not.toBeInTheDocument();
  });

  it("V-ORC-2/3: nada entre o resumo e a lista, e uma ação primária só", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanMonth.mockReturnValue({
      data: [
        {
          id: "1",
          nome: "Compra",
          categoria: "Mercado",
          valorCentavos: 100_00,
          valorFinal: 100_00,
          vencimento: "2026-09-10",
          origem: "manual",
        },
      ],
      isLoading: false,
    });
    renderizar();
    const resumo = await screen.findByRole("region", { name: "Resumo do mês" });
    const trecho = within(resumo).getByRole("button", { expanded: false });
    expect(resumo).toContainElement(trecho);
    expect(document.querySelector(".bg-primary, .bg-cta")).toBeNull();
    expect(screen.queryByRole("button", { name: "Adicionar renda extra" })).toBeNull();
  });

  it("formulário de renda extra fecha ao trocar de mês", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET", "OUT"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["renda-extra", "2026", "09"], { linhas: [], aConfirmar: [] });
    queryClient.setQueryData(["renda-extra", "2026", "10"], { linhas: [], aConfirmar: [] });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Orcamentos />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const resumo = await screen.findByRole("region", { name: "Resumo do mês" });
    const trecho = within(resumo).getByRole("button", { expanded: false });
    fireEvent.click(trecho);

    const botaoAdicionar = await screen.findByRole("button", { name: "Adicionar renda extra" });
    fireEvent.click(botaoAdicionar);
    expect(await screen.findByRole("textbox", { name: "Descrição" })).toBeInTheDocument();

    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "OUT",
      anos: ["2026"],
      meses: ["SET", "OUT"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Orcamentos />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("textbox", { name: "Descrição" })).not.toBeInTheDocument();
  });

  it("falha em scan_list_years mostra erro com tentar novamente, não AvisoSemContas", () => {
    const tentarDeNovo = vi.fn();
    const refetch = vi.fn();
    mockUseNavegacaoMes.mockReturnValue({
      ano: undefined,
      mes: undefined,
      anos: [],
      meses: [],
      carregando: false,
      erro: new Error("database is locked"),
      tentarDeNovo,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanListYears.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("database is locked"),
      refetch,
    });

    renderizar();

    expect(screen.queryByText(/Nenhuma conta encontrada/i)).not.toBeInTheDocument();
    const alerta = screen.getByRole("alert");
    expect(alerta).toHaveTextContent(/Não foi possível ler as pastas de contas/i);
    expect(alerta).toHaveTextContent(/database is locked/);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(tentarDeNovo.mock.calls.length + refetch.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("falha só em anosQuery.isError com anos vazio também mostra FalhaLeitura com retry, não AvisoSemContas", () => {
    const refetch = vi.fn();
    mockUseNavegacaoMes.mockReturnValue({
      ano: undefined,
      mes: undefined,
      anos: [],
      meses: [],
      carregando: false,
      erro: null,
      tentarDeNovo: vi.fn(),
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanListYears.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("permissão negada"),
      refetch,
    });

    renderizar();

    expect(screen.queryByText(/Nenhuma conta encontrada/i)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/permissão negada/);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("atalho Alt+Setas ignora quando há [role=\"alertdialog\"] aberto", () => {
    const irPara = vi.fn();
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "09",
      anos: ["2026"],
      meses: ["08", "09", "10"],
      carregando: false,
      vizinhoAnterior: { ano: "2026", mes: "08" },
      vizinhoSeguinte: { ano: "2026", mes: "10" },
      irPara,
      selecionarAno: vi.fn(),
    });

    renderizar();

    const alerta = document.createElement("div");
    alerta.setAttribute("role", "alertdialog");
    document.body.appendChild(alerta);

    const evEsquerda = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    const evDireita = new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evEsquerda);
      window.dispatchEvent(evDireita);
    });

    expect(irPara).not.toHaveBeenCalled();
    expect(evEsquerda.defaultPrevented).toBe(true);
    expect(evDireita.defaultPrevented).toBe(true);

    alerta.remove();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(irPara).toHaveBeenCalledWith({ ano: "2026", mes: "08" });
  });

  it("virada de meia-noite invalida [\"renda\", \"ano\"] no queryClient", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 27, 23, 59, 55));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidar = vi.spyOn(queryClient, "invalidateQueries");
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Orcamentos />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(invalidar).not.toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["renda", "ano"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["scan"] });
  });

  it("mes numerico consulta renda extra e compoe a receita (B-ORC-5)", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "11",
      anos: ["2026"],
      meses: ["11"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });

    renderizar();

    // Com mes: "11", renda_extra_listar deve ser chamado com ano "2026" e mes "11"
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_listar", { ano: "2026", mes: "11" });
  });

  it("B2-ORC-1: mes numerico resolve contracheque, porVencimento (Proxima), rotulos em portugues e prefetch de renda extra", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 10, 10));

    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          {
            ano: "2026",
            mes: "11",
            contrachequeCentavos: 920_000,
            extrasCentavos: 0,
            previstaCentavos: 500_000,
            base: "contracheque",
            totalCentavos: 920_000,
          },
        ]);
      }
      if (cmd === "renda_extra_listar") return Promise.resolve({ linhas: [], aConfirmar: [] });
      return Promise.resolve(null);
    });

    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "11",
      anos: ["2026"],
      meses: ["10", "11"],
      carregando: false,
      vizinhoAnterior: { ano: "2026", mes: "10" },
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanMonth.mockReturnValue({
      data: [
        {
          id: "1",
          entidadeNome: "Seguro",
          categoria: "Seguro",
          valorFinal: 100_00,
          vencimento: "2026-11-28",
          origem: "manual",
        },
      ],
      isLoading: false,
    });
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: { Seguro: 200_00 }, receitaMensalPrevista: 500_000 },
      isLoading: false,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["renda-extra", "2026", "11"], { linhas: [], aConfirmar: [] });
    renderizar(qc);

    expect(await screen.findByText(/receita do contracheque de pagamento/)).toBeInTheDocument();
    expect(screen.getByText(/9\.200,00/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar receita" })).not.toBeInTheDocument();
    expect(screen.getByText("Próxima: Seguro, dia 28 (em 18 dias)")).toBeInTheDocument();
    expect(screen.getByText("Nada pede você em novembro.")).toBeInTheDocument();
    expect(screen.getByText("hoje, 10 de novembro")).toBeInTheDocument();
    expect(screen.queryByText(/em 11|de 11|fim de 11/)).not.toBeInTheDocument();

    fireEvent.focus(screen.getByRole("button", { name: "Mês anterior" }));
    expect(invokeCommandMock).toHaveBeenCalledWith("renda_extra_listar", { ano: "2026", mes: "10" });
  });

  it("(B2-ORC-5) mês só com contas sem valor: clicar em «pede você» move o foco para Abrir Extrato", () => {
    const semValor = { nome: "Luz", categoria: "Casa", valorCentavos: null, valorFinal: null, vencimento: "2026-09-10", origem: "pdf" };
    mockUseScanMonth.mockReturnValue({
      data: [
        { ...semValor, id: "1" },
        { ...semValor, id: "2", nome: "Água" },
      ],
      isLoading: false,
    });

    renderizar();

    const botao = screen.getByRole("button", { name: "Uma coisa pede você: Casa" });
    fireEvent.click(botao);
    expect(screen.getByRole("link", { name: "Abrir Extrato" })).toHaveFocus();
  });

  it("(B2-ORC-10) «sem destino» não aparece enquanto renda_do_ano está pendente", () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") return new Promise(() => {});
      if (cmd === "renda_extra_listar") return Promise.resolve({ linhas: [], aConfirmar: [] });
      return Promise.resolve(null);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["renda-extra", "2026", "09"], { linhas: [], aConfirmar: [] });
    renderizar(qc);
    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    expect(screen.queryByText("sem destino")).not.toBeInTheDocument();
  });

  it("INT-ORC-P1: role=alert fica só no parágrafo de erro e Tentar de novo trava clique duplo com isFetching", () => {
    const refetch = vi.fn();
    mockUseScanMonth.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      isFetching: true,
      error: "disco",
      refetch,
    });

    renderizar();

    const alerta = screen.getByRole("alert");
    expect(alerta.tagName).toBe("P");
    const botao = screen.getByRole("button", { name: "Tentando…" });
    expect(alerta).not.toContainElement(botao);
    expect(botao).toHaveAttribute("aria-disabled", "true");
    expect(botao).toHaveAttribute("aria-busy", "true");
    fireEvent.click(botao);
    expect(refetch).not.toHaveBeenCalled();
  });

  it("INT-ORC-P3: Alt+Setas previne voltar do WebView mas não troca mês em campo de texto nem durante IME", () => {
    const irPara = vi.fn();
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "09",
      anos: ["2026"],
      meses: ["08", "09", "10"],
      carregando: false,
      vizinhoAnterior: { ano: "2026", mes: "08" },
      vizinhoSeguinte: { ano: "2026", mes: "10" },
      irPara,
      selecionarAno: vi.fn(),
    });

    renderizar();

    const campo = document.createElement("input");
    document.body.appendChild(campo);
    const evInput = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    act(() => {
      campo.dispatchEvent(evInput);
    });
    expect(evInput.defaultPrevented).toBe(true);
    expect(irPara).not.toHaveBeenCalled();
    campo.remove();

    const editavel = document.createElement("div");
    editavel.setAttribute("contenteditable", "true");
    document.body.appendChild(editavel);
    const evEditable = new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true });
    act(() => {
      editavel.dispatchEvent(evEditable);
    });
    expect(evEditable.defaultPrevented).toBe(true);
    expect(irPara).not.toHaveBeenCalled();
    editavel.remove();

    const evComposing = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    const evIme229 = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      altKey: true,
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(evComposing);
      window.dispatchEvent(evIme229);
    });
    expect(evComposing.defaultPrevented).toBe(true);
    expect(evIme229.defaultPrevented).toBe(true);
    expect(irPara).not.toHaveBeenCalled();
  });

  it("B-ORC-1: com extras em renda_do_ano, topo exibe prevista + extras e Editar receita abre com prevista pura", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanMonth.mockReturnValue({
      data: [],
      isLoading: false,
    });
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: 500_000 },
      isLoading: false,
    });
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          {
            ano: "2026",
            mes: "09",
            contrachequeCentavos: null,
            extrasCentavos: 80_000,
            previstaCentavos: 500_000,
            base: "prevista",
            totalCentavos: 580_000,
            rendaExtraCentavos: 0,
          },
        ]);
      }
      if (cmd === "renda_extra_listar") {
        return Promise.resolve({ linhas: [], aConfirmar: [] });
      }
      return Promise.resolve(null);
    });

    renderizar();

    const linhaReceita = await screen.findByText(/receita prevista/);
    expect(linhaReceita).toHaveTextContent("R$ 5.800,00");

    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toHaveValue("5000,00");
  });

  it("não trava o carregando inteiro em rendaExtraQuery quando renda_do_ano já trouxe receitaComRendaExtraCentavos", async () => {
    mockUseNavegacaoMes.mockReturnValue({
      ano: "2026",
      mes: "SET",
      anos: ["2026"],
      meses: ["SET"],
      carregando: false,
      vizinhoAnterior: undefined,
      vizinhoSeguinte: undefined,
      irPara: vi.fn(),
      selecionarAno: vi.fn(),
    });
    mockUseScanMonth.mockReturnValue({
      data: [],
      isLoading: false,
    });
    mockUseOrcamentoRead.mockReturnValue({
      data: { metas: {}, receitaMensalPrevista: 500_000 },
      isLoading: false,
    });
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "renda_do_ano") {
        return Promise.resolve([
          {
            ano: "2026",
            mes: "09",
            contrachequeCentavos: 500_000,
            extrasCentavos: 0,
            previstaCentavos: 500_000,
            base: "contracheque",
            totalCentavos: 500_000,
            rendaExtraCentavos: 75_000,
          },
        ]);
      }
      if (cmd === "renda_extra_listar") {
        return new Promise(() => {});
      }
      return Promise.resolve(null);
    });

    renderizar(new QueryClient({ defaultOptions: { queries: { retry: false } } }));

    const semDestino = await screen.findByText("sem destino");
    expect(semDestino.closest("p")).toHaveTextContent("R$ 5.750,00");
    expect(screen.queryByRole("heading", { name: "Resumo do mês" })).toBeInTheDocument();
  });
});
