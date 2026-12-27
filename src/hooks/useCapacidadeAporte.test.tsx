import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { idDeTeste } from "@/test/ids";
import { useVisaoGeral } from "@/routes/VisaoGeral/useVisaoGeral";
import { useCapacidadeAporteMesAtual } from "./useCapacidadeAporte";

const { invokeCommandMock, relogio } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  relogio: { hoje: new Date(2026, 1, 15, 12) },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("./useHoje", () => ({ useHoje: () => relogio.hoje }));

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function conta(categoria: string, valorFinal: number | null, paga = false): ContaSaida {
  return {
    id: idDeTeste(categoria),
    entidadeChave: null,
    entidadeNome: categoria,
    categoria,
    competenciaAno: "2026",
    competenciaMes: "FEV",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal,
    previstoCentavos: null,
    vencimento: null,
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: paga ? "pago" : null,
    naoClassificado: false,
    avulso: false,
  };
}

function mockarComandos(receitaMensalPrevista: number | null, contasMes: ContaSaida[], aportadoCentavos = 0) {
  invokeCommandMock.mockImplementation((comando: string) => {
    switch (comando) {
      case "scan_list_years":
        return Promise.resolve(["2025", "2026"]);
      case "scan_list_months":
        return Promise.resolve(["JAN", "FEV"]);
      case "scan_month":
        return Promise.resolve(contasMes);
      case "scan_visao_geral":
        return Promise.resolve({ contasDoMes: contasMes, totais: {} });
      case "orcamento_read":
        return Promise.resolve({ metas: {}, receitaMensalPrevista });
      case "portfolio_aportado_no_mes":
        return Promise.resolve({ totalCentavos: aportadoCentavos, ativosSemCambio: 0 });
      default:
        return Promise.reject(new Error(`comando inesperado: ${comando}`));
    }
  });
}

describe("useCapacidadeAporteMesAtual", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    relogio.hoje = new Date(2026, 1, 15, 12);
  });

  it("seleciona automaticamente o ano/mês mais recente disponível", async () => {
    mockarComandos(500_00, []);
    renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("scan_month", { ano: "2026", mes: "FEV" }));
  });

  // Regressão (10/11/2026): a renda extra do mês só era somada na aba Orçamentos; aqui ficava de fora.
  it("soma a renda extra do mês à receita, como a aba Orçamentos", async () => {
    mockarComandos(500_00, [conta("Mercado", 100_00)]);
    const base = invokeCommandMock.getMockImplementation() as (comando: string, args?: unknown) => Promise<unknown>;
    invokeCommandMock.mockImplementation((comando: string, args?: unknown) => {
      if (comando === "renda_do_ano") {
        return Promise.resolve([
          { ano: "2026", mes: "02", contrachequeCentavos: null, extrasCentavos: 0, previstaCentavos: null, base: "ultimo_contracheque", totalCentavos: 1000_00, rendaExtraCentavos: 300_00 },
        ]);
      }
      return base(comando, args);
    });
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(1000_00 + 300_00 - 100_00));
  });

  it("sem receita configurada devolve capacidadeAporteCentavos null, nunca 0 fabricado", async () => {
    mockarComandos(null, [conta("Mercado", 100_00)]);
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.capacidadeAporteCentavos).toBeNull();
  });

  it("com receita configurada, devolve receita menos o total realizado do mês", async () => {
    mockarComandos(1_000_00, [conta("Mercado", 300_00)]);
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(700_00));
  });

  // Regressão (S-CAR-1, 14/11/2026): a sobra ignorava o que já tinha sido aportado no mês.
  it("desconta da sobra o que já foi aportado no mês e expõe as três parcelas", async () => {
    mockarComandos(6_200_00, [conta("Mercado", 4_350_00)], 500_00);
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(1_350_00));
    expect(result.current).toMatchObject({
      receitaCentavos: 6_200_00,
      contasCentavos: 4_350_00,
      aportadoCentavos: 500_00,
      ano: "2026",
      mes: "FEV",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_aportado_no_mes", { ano: "2026", mes: "02" });
  });

  // Decisão de produto (16/11/2026): dinheiro na conta agora = receita − contas pagas − já aportado.
  it("calcula saldo na conta agora (saldoNaContaCentavos) usando só contas pagas", async () => {
    mockarComandos(6_200_00, [conta("Mercado", 2_000_00, true), conta("Luz", 500_00, false)], 500_00);
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(3_200_00));
    expect(result.current.contasCentavos).toBe(2_500_00);
    expect(result.current.contasPagasCentavos).toBe(2_000_00);
    expect(result.current.saldoNaContaCentavos).toBe(3_700_00);
  });

  // Achado da revisão final (15/11/2026): aporte em dólar sem câmbio saía do total sem aviso.
  it("expõe quantos ativos em dólar ficaram fora do aportado por falta de câmbio", async () => {
    mockarComandos(6_200_00, [conta("Mercado", 4_350_00)]);
    const base = invokeCommandMock.getMockImplementation() as (comando: string, args?: unknown) => Promise<unknown>;
    invokeCommandMock.mockImplementation((comando: string, args?: unknown) =>
      comando === "portfolio_aportado_no_mes"
        ? Promise.resolve({ totalCentavos: 0, ativosSemCambio: 2 })
        : base(comando, args),
    );
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(1_850_00));
    expect(result.current.aportesSemCambio).toBe(2);
  });

  it("se a leitura do aportado falhar, não mostra uma sobra que ignora o aporte", async () => {
    mockarComandos(6_200_00, [conta("Mercado", 4_350_00)]);
    const base = invokeCommandMock.getMockImplementation() as (comando: string, args?: unknown) => Promise<unknown>;
    invokeCommandMock.mockImplementation((comando: string, args?: unknown) =>
      comando === "portfolio_aportado_no_mes" ? Promise.reject(new Error("banco fora")) : base(comando, args),
    );
    const { result } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper });
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_aportado_no_mes", expect.anything()));
    await waitFor(() => expect(result.current.carregando).toBe(false));
    expect(result.current.capacidadeAporteCentavos).toBeNull();
    expect(result.current.aportadoCentavos).toBeNull();
    expect(result.current.erroAportado).toBe(true);
  });

  // Decisão de produto de 14/11/2026: Carteira e Visão Geral nunca divergem. A Carteira usa o
  // mesmo mês e as mesmas parcelas da «sobra» da Visão Geral; só acrescenta «− já aportado».
  it("usa o mesmo mês e as mesmas parcelas da sobra da Visão Geral", async () => {
    mockarComandos(6_200_00, [conta("Mercado", 4_350_00), conta("Luz", 210_00)], 0);
    const base = invokeCommandMock.getMockImplementation() as (comando: string, args?: unknown) => Promise<unknown>;
    // Com renda real do mês (contracheque + renda extra), para comparar esse caminho e não só a receita prevista.
    invokeCommandMock.mockImplementation((comando: string, args?: unknown) =>
      comando === "renda_do_ano"
        ? Promise.resolve([
            { ano: "2026", mes: "02", contrachequeCentavos: 7_000_00, extrasCentavos: 0, previstaCentavos: null, base: "contracheque", totalCentavos: 7_000_00, rendaExtraCentavos: 300_00 },
          ])
        : base(comando, args),
    );
    const { result } = renderHook(() => ({ carteira: useCapacidadeAporteMesAtual(), visao: useVisaoGeral() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.visao.sobraCentavos).not.toBeNull());
    await waitFor(() => expect(result.current.carteira.capacidadeAporteCentavos).not.toBeNull());

    const { carteira, visao } = result.current;
    expect({ ano: carteira.ano, mes: carteira.mes }).toEqual({ ano: visao.ano, mes: visao.mes });
    expect((carteira.receitaCentavos ?? 0) - carteira.contasCentavos).toBe(visao.sobraCentavos);
    expect(carteira.capacidadeAporteCentavos).toBe(visao.sobraCentavos);
    expect(visao.sobraCentavos).toBe(7_000_00 + 300_00 - 4_350_00 - 210_00);
  });

  // Regressão (S-CAR-4, 14/11/2026): com o app aberto de um dia para o outro, a sobra ficava com os dados da véspera.
  it("na virada do dia relê receita, contas e aportado; sem virada, não", async () => {
    mockarComandos(6_200_00, [conta("Mercado", 4_350_00)], 500_00);
    const base = invokeCommandMock.getMockImplementation() as (comando: string, args?: unknown) => Promise<unknown>;
    invokeCommandMock.mockImplementation((comando: string, args?: unknown) =>
      comando === "renda_do_ano" ? Promise.resolve([]) : base(comando, args),
    );
    const vezes = (comando: string) => invokeCommandMock.mock.calls.filter(([nome]) => nome === comando).length;
    // Um cliente só para o teste inteiro: o `wrapper` comum cria outro a cada render, e a
    // invalidação da virada iria para um cache vazio.
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const comClienteFixo = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper: comClienteFixo });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(1_350_00));
    const antes = ["renda_do_ano", "scan_month", "portfolio_aportado_no_mes"].map(vezes);

    rerender();
    expect(["renda_do_ano", "scan_month", "portfolio_aportado_no_mes"].map(vezes)).toEqual(antes);

    relogio.hoje = new Date(2026, 1, 16, 0, 0, 2);
    rerender();
    await waitFor(() =>
      expect(["renda_do_ano", "scan_month", "portfolio_aportado_no_mes"].map(vezes)).toEqual(antes.map((n) => n + 1)),
    );
  });

  // Regressão (B2-CAR-3): na virada de mês/ano, precisa invalidar também scan_list_years e scan_list_months.
  it("na virada do mês invalida scan_list_years e scan_list_months e adota o novo período", async () => {
    relogio.hoje = new Date(2026, 1, 28, 23, 59, 0);
    let mesesDisponiveis = ["JAN", "FEV"];
    invokeCommandMock.mockImplementation((comando: string) => {
      switch (comando) {
        case "scan_list_years":
          return Promise.resolve(["2025", "2026"]);
        case "scan_list_months":
          return Promise.resolve(mesesDisponiveis);
        case "scan_month":
          return Promise.resolve([conta("Mercado", 1_000_00)]);
        case "orcamento_read":
          return Promise.resolve({ metas: {}, receitaMensalPrevista: 6_200_00 });
        case "renda_do_ano":
          return Promise.resolve([]);
        case "portfolio_aportado_no_mes":
          return Promise.resolve({ totalCentavos: 0, ativosSemCambio: 0 });
        default:
          return Promise.reject(new Error(`comando inesperado: ${comando}`));
      }
    });
    const vezes = (comando: string) => invokeCommandMock.mock.calls.filter(([nome]) => nome === comando).length;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const comClienteFixo = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result, rerender } = renderHook(() => useCapacidadeAporteMesAtual(), { wrapper: comClienteFixo });
    await waitFor(() => expect(result.current.capacidadeAporteCentavos).toBe(5_200_00));
    expect(result.current.mes).toBe("FEV");
    const antes = ["scan_list_years", "scan_list_months", "renda_do_ano", "scan_month", "portfolio_aportado_no_mes"].map(vezes);

    mesesDisponiveis = ["JAN", "FEV", "MAR"];
    relogio.hoje = new Date(2026, 2, 1, 0, 0, 2);
    rerender();

    await waitFor(() => {
      expect(vezes("scan_list_years")).toBeGreaterThan(antes[0]);
      expect(vezes("scan_list_months")).toBeGreaterThan(antes[1]);
      expect(vezes("renda_do_ano")).toBeGreaterThan(antes[2]);
      expect(vezes("scan_month")).toBeGreaterThan(antes[3]);
      expect(vezes("portfolio_aportado_no_mes")).toBeGreaterThan(antes[4]);
      expect(result.current.mes).toBe("MAR");
    });
  });
});
