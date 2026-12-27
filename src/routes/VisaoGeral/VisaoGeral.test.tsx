import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppShellContext } from "@/components/layout/AppShell";
import { PeriodoVisaoGeralProvider } from "@/lib/periodoVisaoGeral";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida, TotalMes } from "@/types/domain";
import { useVisaoGeral } from "./useVisaoGeral";
import { VisaoGeral } from "./VisaoGeral";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

function contaBase(id: string, extra: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id,
    entidadeChave: id,
    entidadeNome: id,
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 100_00,
    previstoCentavos: null,
    vencimento: "2026-09-10",
    descontoValor: null,
    descontoAte: null,
    origem: "documento",
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
    ...extra,
  };
}

function mockBackend(contas: ContaSaida[], receitaMensalPrevista: number | null = 5000_00) {
  const totais: Record<string, TotalMes> = {
    SET: { total: 100_00, pendentes: 100_00, contas: contas.length, porCategoria: {} },
  };
  invokeCommandMock.mockImplementation(async (cmd: string, args?: { id?: string; patch?: { status?: string } }) => {
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["SET"];
      case "scan_visao_geral":
        return { contasDoMes: contas, totais };
      case "orcamento_read":
        return { receitaMensalPrevista, metas: { Moradia: 50_00 } };
      case "caixa_pendentes":
      case "caixa_organizados":
      case "portfolio_listar":
      case "portfolio_evolucao_patrimonial":
      case "migracao_historico_gastos_mensais":
        return [];
      case "data_save":
        if (args?.id) {
          const alvo = contas.find((c) => c.id === args.id);
          if (alvo) alvo.statusManual = args.patch?.status || null;
        }
        return null;
      default:
        return null;
    }
  });
}

function montarRota(provider = false) {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Outlet context={{ openCommandBar: () => {} } satisfies AppShellContext} />,
        children: [{ index: true, element: <VisaoGeral /> }],
      },
    ],
    { initialEntries: ["/"] },
  );
  const conteudo = <RouterProvider router={router} />;
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      {provider ? <PeriodoVisaoGeralProvider>{conteudo}</PeriodoVisaoGeralProvider> : conteudo}
    </QueryClientProvider>,
  );
}

describe("VisaoGeral — núcleo OLED, Dock 5 e B-VG-1", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("não inclui conta anulada na fila, não infla total e desabilita Pular quando só há 1 ativa", async () => {
    const ativa = contaBase("luz", { entidadeNome: "Luz", vencimento: "2026-09-10" });
    const anulada = contaBase("claro", {
      entidadeNome: "Claro Cancelada",
      vencimento: "2026-09-15",
      origem: "anulada",
      valorFinal: 0,
    });
    mockBackend([ativa, anulada]);

    montarRota();

    const regiao = await screen.findByRole("region", { name: "Conta da vez" });
    expect(within(regiao).getByRole("heading", { name: "Luz" })).toBeInTheDocument();
    expect(screen.queryByText("Claro Cancelada")).not.toBeInTheDocument();
    expect(within(regiao).queryByRole("button", { name: /Pular/i })).not.toBeInTheDocument();

    const btnProximas = screen.getByRole("button", { name: "Próximas (0)" });
    fireEvent.click(btnProximas);
    expect(screen.getByText("Nenhuma outra conta na fila deste mês.")).toBeInTheDocument();

    const btnSobra = await screen.findByRole("button", { name: /^Sobra / });
    fireEvent.click(btnSobra);
    expect(screen.getByText("0 de 1 pagas")).toBeInTheDocument();
  });

  it("todosJaPulados ignora conta anulada ao pular todas as contas ativas", async () => {
    const c1 = contaBase("luz", { entidadeNome: "Luz", vencimento: "2026-09-10" });
    const c2 = contaBase("agua", { entidadeNome: "Água", vencimento: "2026-09-12" });
    const anulada = contaBase("claro", {
      entidadeNome: "Claro Cancelada",
      vencimento: "2026-09-15",
      origem: "anulada",
      valorFinal: 0,
    });
    mockBackend([c1, c2, anulada]);

    const qc = criarQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useVisaoGeral(), { wrapper });
    await waitFor(() => expect(result.current.fila.foco?.id).toBe("luz"));

    act(() => result.current.pular("luz"));
    expect(result.current.fila.foco?.id).toBe("agua");

    act(() => result.current.pular("agua"));
    expect(result.current.fila.foco?.id).toBe("luz");

    act(() => result.current.pular("luz"));
    expect(result.current.fila.foco?.id).toBe("agua");
  });

  it("Dock 5: gavetas são exclusivas entre si e clicar numa linha de Próximas prioriza a conta para Conta da vez", async () => {
    const user = userEvent.setup();
    const c1 = contaBase("luz", { entidadeNome: "Luz", vencimento: "2026-09-10", valorFinal: 200_00 });
    const c2 = contaBase("agua", { entidadeNome: "Água", vencimento: "2026-09-12", valorFinal: 150_00 });
    const c3 = contaBase("net", { entidadeNome: "Internet", vencimento: "2026-09-15", valorFinal: 120_00 });
    mockBackend([c1, c2, c3]);

    montarRota();

    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Luz" })).toBeInTheDocument());

    const btnSobra = await screen.findByRole("button", { name: /^Sobra / });
    const btnProximas = screen.getByRole("button", { name: "Próximas (2)" });
    const btnAnalise = await screen.findByRole("button", { name: /^Análise · / });

    await user.click(btnSobra);
    expect(btnSobra).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Sobra prevista")).toBeInTheDocument();

    await user.click(btnProximas);
    expect(btnSobra).toHaveAttribute("aria-expanded", "false");
    expect(btnProximas).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("Sobra prevista")).toBeNull();

    const btnAgua = screen.getByRole("button", { name: /Água/ });
    await user.click(btnAgua);
    expect(within(regiao()).getByRole("heading", { name: "Água" })).toBeInTheDocument();

    await user.click(btnAnalise);
    expect(btnProximas).toHaveAttribute("aria-expanded", "false");
    expect(btnAnalise).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tab", { name: /^Gasto/ })).toBeInTheDocument();
  });

  it("exibe faixa undo-strip após pagar conta e Desfazer na faixa reverte o pagamento", async () => {
    const user = userEvent.setup();
    const c1 = contaBase("luz", { entidadeNome: "Luz", vencimento: "2026-09-10", valorFinal: 200_00 });
    const c2 = contaBase("agua", { entidadeNome: "Água", vencimento: "2026-09-12", valorFinal: 150_00 });
    mockBackend([c1, c2]);

    montarRota();
    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Luz" })).toBeInTheDocument());
    await user.click(within(regiao()).getByRole("button", { name: /^Pagar / }));

    const faixa = await screen.findByText(/Marcada como paga:/);
    expect(faixa.closest("div")).toHaveTextContent(/Marcada como paga:\s*Luz.*200,00/);

    const btnDesfazer = within(faixa.closest("div")!).getByRole("button", { name: "Desfazer" });
    await user.click(btnDesfazer);

    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Luz" })).toBeInTheDocument());
    expect(screen.queryByText(/Marcada como paga:/)).toBeNull();
  });

  it("Dock 5 mostra «Faltam» quando sobra é negativa e omite botão Sobra sem receita configurada", async () => {
    const c1 = contaBase("aluguel", { entidadeNome: "Aluguel", valorFinal: 3000_00 });
    mockBackend([c1], 2000_00);

    const { unmount } = montarRota();
    expect(await screen.findByRole("button", { name: /^Faltam / })).toHaveTextContent(/Faltam\s*R\$\s?1\.000,00/);
    unmount();

    mockBackend([c1], null);
    montarRota();
    await screen.findByRole("region", { name: "Conta da vez" });
    expect(screen.queryByRole("button", { name: /^(Sobra|Faltam) / })).toBeNull();
  });

  it("lê o período do PeriodoVisaoGeralProvider quando presente", async () => {
    const c1 = contaBase("luz", { entidadeNome: "Luz Setembro" });
    mockBackend([c1]);
    montarRota(true);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Setembro de 2026"));
  });
});
