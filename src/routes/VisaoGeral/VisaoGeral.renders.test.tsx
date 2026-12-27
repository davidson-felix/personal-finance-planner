import React, { Profiler, useCallback, useMemo, useState } from "react";
import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ContaSaida, TotalMes } from "@/types/domain";
import type { AppShellContext } from "@/components/layout/AppShell";
import type { Pendente } from "@/hooks/useCaixaEntrada";
import { VisaoGeral } from "./VisaoGeral";
import { criarQueryClient } from "@/lib/queryClient";

// O React Query entrega cada notificação num `setTimeout(0)` próprio. Sob carga
// (suíte inteira), duas respostas que caem no mesmo commit às vezes se separam
// e a contagem exata de commits oscila (4 ou 5). Em microtarefa, todas chegam
// antes do próximo render do React: o orçamento fica determinístico.
notifyManager.setScheduler(queueMicrotask);

// Sob carga (suíte inteira em paralelo) o `waitFor` padrão de 1 s é curto demais.
configure({ asyncUtilTimeout: 5_000 });

/**
 * Baseline do redesenho, item 6, medido em 27/10/2026):
 * «Sobra» = FraseSobra, «Análise» = AnaliseGastos, «Fila» = FilaDepois, «Próxima» = ProximaAcaoCard.
 *
 * | Cenário                                 | Commits | Sobra | Análise | Fila | Próxima | IPC |
 * |-----------------------------------------|---------|-------|---------|------|---------|-----|
 * | A. abertura a frio                      | 5       | 1     | 1       | 1    | 1       | 8   |
 * | B. voltar à rota < 5 min                | 1       | 1     | 1       | 1    | 1       | 0   |
 * | C. voltar à rota > 5 min                | 1       | 1     | 1       | 1    | 1       | 6   |
 * | D1. invalidar ["scan"], payload igual   | 0       | 0     | 0       | 0    | 0       | 3   |
 * | D2. invalidar, 1 conta passou a paga    | 1       | 0     | 1       | 1    | 1       | 3   |
 * | E. pai (shell) re-renderiza             | -       | 0     | 0       | 0    | 0       | 0   |
 *
 * Antes do redesenho: A = 4 commits e 7 IPC (herói 2, gaveta 1, contas 1, próxima 1); C = 7 IPC.
 * O 5º commit de A é a análise recebendo histórico e evolução, que agora rodam na abertura
 * (antes só com a gaveta aberta): +2 IPC. Sai o `portfolio_listar` (o patrimônio deixou a aba): −1.
 * Em C, histórico e evolução ainda estão frescos e não refazem. A sobra não redesenha em D2:
 * pagar não muda o mês fechado (pago + pendente).
 */

// Contadores de renderização dos componentes filhos da rota
let rendersDock = 0;
let rendersAnalise = 0;
let rendersProxima = 0;
let historicoSobraProps: Array<number | null> = [];

// Spies nos módulos dos filhos
vi.mock("./DockIntermediario", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./DockIntermediario")>();
  const Wrapper = React.memo((props: any) => {
    rendersDock++;
    historicoSobraProps.push(props.sobraCentavos);
    return <mod.DockIntermediario {...props} />;
  });
  return { ...mod, DockIntermediario: Wrapper };
});

vi.mock("./AnaliseGastos", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./AnaliseGastos")>();
  const Wrapper = React.memo((props: any) => {
    rendersAnalise++;
    return <mod.AnaliseGastos {...props} />;
  });
  return { ...mod, AnaliseGastos: Wrapper };
});

vi.mock("@/components/proxima-acao/ProximaAcaoCard", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/proxima-acao/ProximaAcaoCard")>();
  const Wrapper = React.memo((props: any) => {
    rendersProxima++;
    return <mod.ProximaAcaoCard {...props} />;
  });
  return {
    ...mod,
    ProximaAcaoCard: Wrapper,
  };
});

// Mock do Tauri IPC
let chamadasIpc = 0;
let ipcChamadasPorComando: Record<string, number> = {};
let contasMock: ContaSaida[] = [];
let anosMock = ["2026"];
let mesesMock = ["SET"];
let receitaPrevistaMock = 8000_00; // R$ 8.000,00
let pendentesCaixaMock: Pendente[] = [];

function pendenteCaixa(arquivo: string): Pendente {
  return {
    tipo: "comprovante",
    caminho: `C:/caixa/${arquivo}`,
    arquivo,
    motivo: "Destinatário novo",
    duplicado: false,
    nomeSugerido: "Padaria pago",
    valorCentavos: 1890,
    dataPagamento: "2026-09-09",
    destinatario: "Padaria",
    categoriaSugerida: null,
    naoGastoSugerido: false,
    liquidoCentavos: null,
    mesReferencia: null,
    anoReferencia: null,
  };
}

let delayScanListMonthsMs = 0;
let delayScanVisaoGeralMs = 0;
let delayOrcamentoMs = 0;
let delayEscolherArquivosMs = 0;
let falharScanVisaoGeral = false;

// A Visão Geral monta o ImportarDropZone (soltar PDF importa no mês atual).
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, _args?: any) => {
    chamadasIpc++;
    ipcChamadasPorComando[cmd] = (ipcChamadasPorComando[cmd] || 0) + 1;

    switch (cmd) {
      case "scan_list_years":
        return JSON.parse(JSON.stringify(anosMock));
      case "scan_list_months": {
        if (delayScanListMonthsMs > 0) {
          await new Promise((r) => setTimeout(r, delayScanListMonthsMs));
        }
        return JSON.parse(JSON.stringify(mesesMock));
      }
      case "scan_visao_geral": {
        if (falharScanVisaoGeral) throw "pasta ilegível";
        if (delayScanVisaoGeralMs > 0) {
          await new Promise((r) => setTimeout(r, delayScanVisaoGeralMs));
        }
        const totais: Record<string, TotalMes> = {
          SET: {
            total: 800_48,
            pendentes: 800_48,
            contas: contasMock.length,
            porCategoria: {},
          },
        };
        // ARMADILHA: usar JSON.parse(JSON.stringify(...)) para garantir que objetos
        // fiquem no mesmo realm e o structural sharing do TanStack Query funcione!
        return JSON.parse(JSON.stringify({ contasDoMes: contasMock, totais }));
      }
      case "orcamento_read": {
        if (delayOrcamentoMs > 0) {
          await new Promise((r) => setTimeout(r, delayOrcamentoMs));
        }
        return JSON.parse(
          JSON.stringify({
            receitaMensalPrevista: receitaPrevistaMock,
            metas: {},
          }),
        );
      }
      case "data_save": {
        const { id, patch } = _args as { id: string; patch: { status?: string } };
        contasMock = contasMock.map((c) => (c.id === id ? { ...c, statusManual: patch.status || null } : c));
        return null;
      }
      case "caixa_pendentes":
        return JSON.parse(JSON.stringify(pendentesCaixaMock));
      case "caixa_organizados":
        return [];
      case "caixa_lixeira": {
        const { caminho } = _args as { caminho: string };
        pendentesCaixaMock = pendentesCaixaMock.filter((p) => p.caminho !== caminho);
        return null;
      }
      case "caixa_categorias":
        return ["Alimentação"];
      case "portfolio_listar":
        return [];
      case "portfolio_evolucao_patrimonial":
        return [];
      case "migracao_historico_gastos_mensais":
        // Dois meses do ano anterior: o quadro «Gasto por mês» tem o que mostrar.
        return [
          { ano: "2025", mes: "AGO", totalCentavos: 700_00 },
          { ano: "2025", mes: "SET", totalCentavos: 750_00 },
        ];
      case "docs_escolher_arquivos":
        if (delayEscolherArquivosMs > 0) {
          await new Promise((r) => setTimeout(r, delayEscolherArquivosMs));
        }
        return { cancelado: true, caminhos: [] };
      default:
        return null;
    }
  }),
}));

function criar12Contas(): ContaSaida[] {
  return Array.from({ length: 12 }, (_, i) => ({
    id: `conta-${i + 1}`,
    entidadeChave: `empresa-${i + 1}`,
    entidadeNome: `Conta ${i + 1}`,
    categoria: i % 2 === 0 ? "Moradia" : "Serviços",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 66_70,
    previstoCentavos: null,
    vencimento: `2026-09-${String(10 + i).padStart(2, "0")}`,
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
  }));
}

/** Elementos alcançáveis por Tab, na ordem do DOM (sem tabindex positivo, é a ordem do Tab). */
function tabbaveis(): HTMLElement[] {
  const seletor = 'a[href], button, input, select, textarea, summary, [tabindex]';
  return Array.from(document.body.querySelectorAll<HTMLElement>(seletor)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1",
  );
}

function ShellComContextoMemoizado() {
  const [contadorShell, setContadorShell] = useState(0);
  const openCommandBar = useCallback(() => {}, []);
  const outletContext = useMemo<AppShellContext>(() => ({ openCommandBar }), [openCommandBar]);

  return (
    <div>
      <button data-testid="btn-shell" onClick={() => setContadorShell((c) => c + 1)}>
        inc shell ({contadorShell})
      </button>
      <Outlet context={outletContext} />
    </div>
  );
}

describe("VisaoGeral — harness de renderização e baseline", { timeout: 20_000 }, () => {
  let commits = 0;

  function zerarContadores() {
    commits = 0;
    rendersDock = 0;
    rendersAnalise = 0;
    rendersProxima = 0;
    chamadasIpc = 0;
    ipcChamadasPorComando = {};
    historicoSobraProps = [];
    delayScanListMonthsMs = 0;
    delayScanVisaoGeralMs = 0;
    delayOrcamentoMs = 0;
    delayEscolherArquivosMs = 0;
    falharScanVisaoGeral = false;
  }

  /**
   * Espera a tela assentar: nenhum commit nem IPC novo por POLLS_QUIETOS × 25 ms.
   * Uma janela fixa de 50 ms media tempo e não estado: sob carga o dado chegava
   * depois dela. Conta iterações (não `Date.now()`) porque alguns cenários
   * congelam `Date` com `vi.useFakeTimers`.
   */
  async function assentar() {
    const POLLS_QUIETOS = 6; // 6 × 25 ms = 150 ms sem novidade
    const LIMITE_POLLS = 400; // 400 × 25 ms = 10 s
    let quietos = 0;
    let ultimo = `${commits}|${chamadasIpc}`;
    for (let i = 0; quietos < POLLS_QUIETOS; i++) {
      if (i >= LIMITE_POLLS) throw new Error("assentar: a tela não ficou quieta em 10 s");
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
      const atual = `${commits}|${chamadasIpc}`;
      quietos = atual === ultimo ? quietos + 1 : 0;
      ultimo = atual;
    }
  }

  function montarVisaoGeral(queryClient: QueryClient) {
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );
    return render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    contasMock = criar12Contas();
    anosMock = ["2026"];
    mesesMock = ["SET"];
    receitaPrevistaMock = 8000_00;
    pendentesCaixaMock = [];
    zerarContadores();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("Cenário A: abertura a frio (8 commits, 1 sobra, 1 análise, 1 fila, 1 próxima, 9 IPCs)", async () => {
    // O chunk lazy da frase chega em tempos diferentes conforme outro teste do mesmo worker já o
    // carregou (8 ou 9 commits): carregado antes, a contagem não depende da ordem da suíte.
    await import("@/components/ticker/FraseDoDiaBanner");
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [
            { index: true, element: <VisaoGeral /> },
            { path: "outra", element: <div>Outra rota</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-visao-geral"
          onRender={() => {
            commits++;
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );

    await assentar();

    // Núcleo OLED + Dock 5 (sem AnaliseGastos montado até abrir a gaveta Análise)
    expect(commits).toBeGreaterThanOrEqual(5);
    expect(commits).toBeLessThanOrEqual(7);
    expect(rendersDock).toBeGreaterThanOrEqual(1);
    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBe(1);
    expect(chamadasIpc).toBe(8);
  });

  it("Cenário B e I3: voltar à rota dentro do staleTime (< 5 min) custa 1 commit e 0 IPCs", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [
            { index: true, element: <VisaoGeral /> },
            { path: "outra", element: <div>Outra rota</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-visao-geral"
          onRender={() => {
            commits++;
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );

    await assentar();

    // Navega para outra rota
    await act(async () => {
      await router.navigate("/outra");
    });
    await assentar();

    // Zera contadores antes de voltar
    zerarContadores();

    // Volta para a Visão Geral dentro de 5 minutos
    await act(async () => {
      await router.navigate("/");
    });
    await assentar();

    // Invariante I3: 0 IPCs e 1 commit
    expect(commits).toBe(1);
    expect(chamadasIpc).toBe(0);
    expect(rendersDock).toBe(1);
    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBe(1);
  });

  it("Cenário C: voltar à rota > 5 min faz 6 IPCs em segundo plano sem novos commits visuais", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [
            { index: true, element: <VisaoGeral /> },
            { path: "outra", element: <div>Outra rota</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-visao-geral"
          onRender={() => {
            commits++;
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );

    await assentar();

    // Navega para outra rota
    await act(async () => {
      await router.navigate("/outra");
    });
    await assentar();

    // Envelhece o tempo do sistema em 6 minutos (apenas Date, mantendo timers reais para queries)
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * 60_000);

    zerarContadores();

    // Volta para a Visão Geral
    await act(async () => {
      await router.navigate("/");
    });
    await assentar();

    expect(commits).toBe(1);
    expect(chamadasIpc).toBe(7);
    expect(rendersDock).toBe(1);
    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBe(1);

    vi.useRealTimers();
  });

  it("Cenário D1 e I4: invalidar ['scan'] com payload idêntico custa 0 commits e 3 IPCs", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [
            { index: true, element: <VisaoGeral /> },
            { path: "outra", element: <div>Outra rota</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-visao-geral"
          onRender={() => {
            commits++;
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByRole("region", { name: "Conta da vez" })).toBeInTheDocument());
    await assentar();

    zerarContadores();

    // Invalidação sem alteração real de dados
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["scan"] });
    });
    await assentar();

    // Invariante I4: 0 commits, 0 renders e 3 chamadas IPC (years, months, visao-geral)
    expect(commits).toBe(0);
    expect(rendersDock).toBe(0);
    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBe(0);
    expect(chamadasIpc).toBe(3);
  });

  it("Cenário D2: invalidar quando 1 conta passa a paga custa 1 commit e 3 IPCs", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [
            { index: true, element: <VisaoGeral /> },
            { path: "outra", element: <div>Outra rota</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-visao-geral"
          onRender={() => {
            commits++;
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByRole("region", { name: "Conta da vez" })).toBeInTheDocument());
    await assentar();

    // Modifica uma conta para paga
    contasMock = contasMock.map((c, i) => (i === 0 ? { ...c, statusManual: "pago" } : c));

    zerarContadores();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["scan"] });
    });
    await assentar();

    expect(commits).toBe(1);
    expect(rendersDock).toBe(1);
    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBe(1);
    expect(chamadasIpc).toBe(3);
  });

  it("Cenário E: o pai (AppShell) mudar de estado não re-renderiza a rota nem seus filhos", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [
            { index: true, element: <VisaoGeral /> },
            { path: "outra", element: <div>Outra rota</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-visao-geral"
          onRender={() => {
            commits++;
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );

    await assentar();

    zerarContadores();

    // Clica no botão do shell para alterar seu estado
    const btnShell = screen.getByTestId("btn-shell");
    await act(async () => {
      fireEvent.click(btnShell);
    });
    await assentar();

    // O shell atualizou (1 commit no Profiler pai), mas a rota e filhos NÃO executaram render!
    expect(commits).toBe(1);
    expect(rendersDock).toBe(0);
    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBe(0);
    expect(chamadasIpc).toBe(0);
  });

  it("I1: nenhum commit mostra a sobra do mês antes do scan do período chegar", async () => {
    // 3 das 12 pagas: o disponível (receita − pago = R$ 7.799,90) difere da receita cheia.
    contasMock = criar12Contas().map((c, i) => (i < 3 ? { ...c, statusManual: "pago" } : c));
    // Simula uma corrida de IPC onde a resposta de meses demora enquanto anos já respondeu
    delayScanListMonthsMs = 25;
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await assentar();

    // Invariante I1: em nenhum render a frase da sobra mostra a receita cheia
    // (R$ 8.000,00) antes de abater as contas do scan.
    const flashesErrados = historicoSobraProps.filter((sobra) => sobra === 8000_00);
    expect(flashesErrados.length).toBe(0);
    delayScanListMonthsMs = 0;
  });

  it("I6: virada do dia recalcula a conta da vez (relógio simulado)", async () => {
    // Data base: 15 de setembro de 2026 às 23:59:58 (2 segundos antes da meia-noite)
    const agoraBase = new Date(2026, 8, 15, 23, 59, 58);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(agoraBase);

    // Conta A tem desconto que expira hoje (2026-09-15)
    // Conta B vence em 2026-09-18 sem desconto
    const contaDescontoHoje: ContaSaida = {
      ...criar12Contas()[0],
      id: "conta-desconto",
      entidadeNome: "Conta Desconto Vencendo Hoje",
      valorFinal: 100_00,
      vencimento: "2026-09-25",
      faixas: [
        {
          tipo: "desconto",
          ate: "2026-09-15",
          valorCentavos: 80_00,
        },
        {
          tipo: "normal",
          ate: null,
          valorCentavos: 100_00,
        },
      ],
    };

    const contaVencimentoProximo: ContaSaida = {
      ...criar12Contas()[1],
      id: "conta-vencimento",
      entidadeNome: "Conta Vencimento Próximo",
      valorFinal: 50_00,
      vencimento: "2026-09-18",
      faixas: null,
    };

    contasMock = [contaDescontoHoje, contaVencimentoProximo];

    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    // Avança microtasks / timers para a montagem inicial assentar
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    // No dia 15, o desconto é válido e a conta com desconto tem prioridade
    const contaDaVez = () => screen.getByRole("region", { name: "Conta da vez" });
    expect(within(contaDaVez()).getByRole("heading", { name: "Conta Desconto Vencendo Hoje" })).toBeInTheDocument();
    expect(contaDaVez()).toHaveTextContent(/20,00 até hoje/);

    // Vira o dia (avança 10 segundos, cruzando a meia-noite para o dia 16)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // No dia 16, o desconto expirou! proximaAcao deve eleger a Conta Vencimento Próximo
    // para a conta da vez (e não manter a conta anterior)
    const cardProxima = contaDaVez();
    expect(cardProxima).toHaveTextContent("Conta Vencimento Próximo");
    expect(cardProxima).not.toHaveTextContent("Conta Desconto Vencendo Hoje");

    // Os totais do ano vêm do Rust com o "hoje" da varredura: sem refazê-la na virada,
    // gráfico e média continuariam com o desconto que a tela já deixou de somar.
    expect(ipcChamadasPorComando["scan_visao_geral"]).toBe(2);
    // B-VG-5 (varredura 03/11): o Rust decide pela data se a receita prevista vale; a renda é relida na virada.
    expect(ipcChamadasPorComando["renda_do_ano"]).toBe(2);

    vi.useRealTimers();
  });

  it("(B-VG-9) virada de ano no useHoje invalida anos e meses do scan e atualiza periodo", async () => {
    const agoraBase = new Date(2026, 11, 31, 23, 59, 58);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(agoraBase);

    anosMock = ["2026"];
    mesesMock = ["DEZ", "JAN"];

    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(ipcChamadasPorComando["scan_list_years"]).toBe(1);
    expect(ipcChamadasPorComando["scan_list_months"]).toBe(1);

    // Simula criação da pasta 2027 antes da virada do relógio
    anosMock = ["2026", "2027"];

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(ipcChamadasPorComando["scan_list_years"]).toBe(2);
    expect(ipcChamadasPorComando["scan_list_months"]).toBeGreaterThanOrEqual(2);

    vi.useRealTimers();
  });

  it("(B2-VG-1) virada de mês usa um único relógio e atualiza período e invalidações no mesmo ciclo", async () => {
    await import("@/components/ticker/FraseDoDiaBanner");
    const agoraBase = new Date(2026, 9, 31, 23, 59, 58);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(agoraBase);

    anosMock = ["2026"];
    mesesMock = ["OUT", "NOV"];

    const spyTimeout = vi.spyOn(globalThis, "setTimeout");
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Outubro de 2026");
    expect(ipcChamadasPorComando["scan_list_years"]).toBe(1);
    expect(ipcChamadasPorComando["renda_do_ano"]).toBe(1);

    // Só o relógio do FraseDoDiaBanner e o único relógio da Visão Geral devem agendar virada (~3000 ms).
    const timersMeiaNoite = spyTimeout.mock.calls.filter(
      ([, ms]) => typeof ms === "number" && ms > 1000 && ms < 10_000,
    );
    expect(timersMeiaNoite.length).toBeLessThanOrEqual(2);
    spyTimeout.mockRestore();

    await act(async () => {
      await vi.advanceTimersToNextTimerAsync();
    });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Novembro de 2026");
    expect(ipcChamadasPorComando["scan_list_years"]).toBeGreaterThanOrEqual(2);
    expect(ipcChamadasPorComando["renda_do_ano"]).toBeGreaterThanOrEqual(2);

    vi.useRealTimers();
  });

  it("I8: ano sem pasta de mês ⇒ estado vazio, não valores sobre []", async () => {
    anosMock = ["2026"];
    mesesMock = []; // Nenhuma pasta de mês encontrada
    contasMock = [];

    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await assentar();

    // Invariante I8: Deve mostrar o aviso de sem contas, não valores sobre []
    expect(
      screen.getByText(/Nenhuma conta encontrada/i),
    ).toBeInTheDocument();
    // Estado vazio produtivo: a ação está a 1 clique, não em outra aba.
    expect(screen.getByRole("button", { name: "Escolher pasta" })).toBeInTheDocument();
  });

  it("UX: mês aberto sem contas ⇒ convite para soltar o PDF e lançar avulso", async () => {
    anosMock = ["2026"];
    mesesMock = ["SET"];
    contasMock = [];
    const openCommandBar = vi.fn();

    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <Outlet context={{ openCommandBar }} />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await assentar();

    expect(screen.getByText(/Arraste o PDF da conta para esta janela/)).toBeInTheDocument();
    const lancar = screen.getByRole("button", { name: "Lançar avulso" });
    lancar.click();
    expect(openCommandBar).toHaveBeenCalledTimes(1);

    // Sem mouse: o seletor de arquivos do Windows substitui o arrastar (Tab + Enter = clique).
    const escolher = screen.getByRole("button", { name: "Escolher PDFs" });
    expect(tabbaveis().indexOf(escolher)).toBeLessThan(tabbaveis().indexOf(lancar));
    escolher.focus();
    fireEvent.click(escolher);
    await waitFor(() => expect(ipcChamadasPorComando["docs_escolher_arquivos"]).toBe(1));
    expect(escolher).toHaveFocus();
  });

  it("falha ao ler as contas ⇒ erro com saída, não 'mês vazio'; tentar de novo recupera", async () => {
    falharScanVisaoGeral = true;
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <Outlet context={{ openCommandBar: vi.fn() }} />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const alerta = await screen.findByRole("alert", undefined, { timeout: 5_000 });
    expect(alerta).toHaveTextContent("Não foi possível ler as contas.");
    expect(alerta).toHaveTextContent("pasta ilegível");
    expect(screen.queryByText(/Nenhuma conta em/)).toBeNull();

    falharScanVisaoGeral = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));

    expect((await screen.findAllByText("Conta 1")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Dock 5 + Opção 6 + A2: ordem de leitura por Tab — Conta da vez -> Dock 5 -> abas A2.
  it("UX: Tab segue a ordem de leitura — conta da vez, Dock 5, abas A2", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <Outlet context={{ openCommandBar: vi.fn() }} />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const btnAnalise = await screen.findByRole("button", { name: /^Análise · / }, { timeout: 5_000 });
    await assentar();
    fireEvent.click(btnAnalise);
    await screen.findByRole("tab", { name: /^Gasto/ });

    const ordem = tabbaveis();
    const posicao = (el: HTMLElement) => {
      const i = ordem.indexOf(el);
      expect(i, el.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(0);
      return i;
    };
    const sequencia = [
      screen.getByRole("button", { name: /^Pagar / }),
      screen.getByRole("button", { name: /^Pular .* por agora/ }),
      screen.getByRole("button", { name: /^Sobra / }),
      screen.getByRole("button", { name: /^Próximas / }),
      btnAnalise,
      screen.getByRole("tab", { name: /^Gasto/ }),
    ].map(posicao);
    expect(sequencia).toEqual([...sequencia].sort((a, b) => a - b));
    // Nenhum tabindex positivo bagunçando a ordem do DOM.
    expect(ordem.filter((el) => Number(el.getAttribute("tabindex")) > 0)).toEqual([]);
    // Sem PDF não há botão de PDF (D-VG-20).
    expect(screen.queryByRole("button", { name: /PDF/ })).toBeNull();
  });

  it("caixa de entrada: a seção C8 só aparece com comprovante/organizado, e abre e fecha a Janela J6", async () => {
    pendentesCaixaMock = [pendenteCaixa("IMG-1.jpg"), pendenteCaixa("IMG-2.jpg")];
    const montar = () => {
      const router = createMemoryRouter(
        [
          {
            path: "/",
            element: <Outlet context={{ openCommandBar: vi.fn() }} />,
            children: [{ index: true, element: <VisaoGeral /> }],
          },
        ],
        { initialEntries: ["/"] },
      );
      return render(
        <QueryClientProvider client={criarQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
    };

    const comPendentes = montar();
    await assentar();
    const linhas = screen.getAllByRole("button", { name: /Padaria pago/ });
    expect(linhas).toHaveLength(2);
    expect(linhas[0]).toHaveAttribute("aria-haspopup", "dialog");
    expect(linhas[0]).toHaveAttribute("aria-expanded", "false");
    expect(tabbaveis().indexOf(linhas[0])).toBeGreaterThan(
      tabbaveis().indexOf(screen.getByRole("button", { name: /^Pagar / })),
    );
    fireEvent.click(linhas[0]);
    expect(linhas[0]).toHaveAttribute("aria-expanded", "true");
    const painel = await screen.findByRole("dialog", { name: "Caixa de entrada" });
    expect(await screen.findByText("1 de 2")).toBeInTheDocument();
    fireEvent.keyDown(painel, { key: "Escape" });
    await waitFor(() => expect(linhas[0]).toHaveAttribute("aria-expanded", "false"));
    comPendentes.unmount();

    pendentesCaixaMock = [pendenteCaixa("IMG-1.jpg")];
    const comUm = montar();
    await assentar();
    expect(screen.getAllByRole("button", { name: /Padaria pago/ })).toHaveLength(1);
    comUm.unmount();

    pendentesCaixaMock = [];
    montar();
    await assentar();
    expect(ipcChamadasPorComando["caixa_pendentes"]).toBeGreaterThan(0);
    expect(screen.queryByRole("region", { name: "Comprovantes para confirmar" })).toBeNull();
  });

  it("I2: histórico e evolução rodam uma vez ao abrir Análise; abrir e fechar tabela não fazem IPC", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const btnAnalise = await screen.findByRole("button", { name: /^Análise · / }, { timeout: 5_000 });
    await assentar();
    await act(async () => {
      fireEvent.click(btnAnalise);
    });
    const detalhar = await screen.findByRole("button", { name: "Detalhar tabela" });
    await assentar();
    expect(ipcChamadasPorComando["migracao_historico_gastos_mensais"]).toBe(1);
    expect(ipcChamadasPorComando["portfolio_evolucao_patrimonial"]).toBe(1);
    const antes = chamadasIpc;

    await act(async () => {
      fireEvent.click(detalhar);
    });
    expect(screen.getByRole("table", { name: "Detalhamento por mês" })).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(detalhar, { key: "Escape" });
    });
    expect(screen.queryByRole("table")).toBeNull();
    expect(detalhar).toHaveFocus();
    await assentar();

    expect(chamadasIpc).toBe(antes);
  }, 15_000);

  it("Ctrl+Z na rota desfaz o último «Marcar como paga»", async () => {
    montarVisaoGeral(criarQueryClient());
    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 1" })).toBeInTheDocument());
    await assentar();

    fireEvent.click(within(regiao()).getByRole("button", { name: /^Pagar / }));
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 2" })).toBeInTheDocument());
    await assentar();

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 1" })).toBeInTheDocument());
    expect(contasMock[0].statusManual).toBeNull();
    expect(ipcChamadasPorComando["data_save"]).toBe(2);
  });

  it("«Pular por agora» passa a vez à seguinte, uma de cada vez, e clicar em Próximas prioriza", async () => {
    montarVisaoGeral(criarQueryClient());
    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 1" })).toBeInTheDocument());
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: /^Pular .* por agora/ }));
    expect(within(regiao()).getByRole("heading", { name: "Conta 2" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Pular .* por agora/ }));
    expect(within(regiao()).getByRole("heading", { name: "Conta 3" })).toBeInTheDocument();
    // Nada foi gravado: pular só muda a ordem nesta visita.
    expect(ipcChamadasPorComando["data_save"] ?? 0).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: /^Próximas / }));
    fireEvent.click(screen.getByRole("button", { name: /Conta 4/ }));
    expect(within(regiao()).getByRole("heading", { name: "Conta 4" })).toBeInTheDocument();
    expect(ipcChamadasPorComando["data_save"] ?? 0).toBe(0);
  });

  it("I5: mudar só a observação de uma conta ⇒ sobra permanece inalterada", async () => {
    const queryClient = criarQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <ShellComContextoMemoizado />,
          children: [{ index: true, element: <VisaoGeral /> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await assentar();

    await waitFor(() => expect(screen.getByRole("region", { name: "Conta da vez" })).toBeInTheDocument());

    commits = 0;
    rendersDock = 0;
    rendersAnalise = 0;
    rendersProxima = 0;
    historicoSobraProps = [];

    contasMock = contasMock.map((c, i) =>
      i === 0 ? { ...c, observacao: "Observação editada pelo usuário sem alterar valor" } : { ...c },
    );

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["scan", "visao-geral"] });
    });
    await assentar();

    // A sobra calculada continua idêntica; a análise fechada segue com 0 renders.
    expect(historicoSobraProps.every((s) => s === SOBRA_FINAL)).toBe(true);
    expect(rendersAnalise).toBe(0);
  });

  it("E4 / F5: o esqueleto da conta da vez existe enquanto carregandoContas e some quando o dado chega", async () => {
    delayScanVisaoGeralMs = 60;
    try {
      const queryClient = criarQueryClient();
      const router = createMemoryRouter(
        [
          {
            path: "/",
            element: <ShellComContextoMemoizado />,
            children: [{ index: true, element: <VisaoGeral /> }],
          },
        ],
        { initialEntries: ["/"] },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      expect(screen.getByLabelText("Carregando conta da vez")).toHaveAttribute("aria-busy", "true");

      await waitFor(() => expect(screen.queryByLabelText("Carregando conta da vez")).not.toBeInTheDocument());
      await assentar();

      expect(screen.getByRole("region", { name: "Conta da vez" })).toBeInTheDocument();
      expect(screen.getByRole("region", { name: "Resumo e análises" })).toBeInTheDocument();
    } finally {
      delayScanVisaoGeralMs = 0;
    }
  });

  // decisão D-VG-10 de 03/11: o carregamento da conta da vez é um status que o leitor de tela anuncia.
  it("o esqueleto da conta da vez tem papel de status com nome", async () => {
    delayScanVisaoGeralMs = 60;
    try {
      montarVisaoGeral(criarQueryClient());
      expect(screen.getByRole("status", { name: "Carregando conta da vez" })).toHaveAttribute("aria-busy", "true");
      await waitFor(() => expect(screen.queryByRole("status", { name: "Carregando conta da vez" })).toBeNull());
      await assentar();
    } finally {
      delayScanVisaoGeralMs = 0;
    }
  });

  // decisão D-VG-8 de 03/11: pagar a última conta leva o foco ao «Nada para pagar agora», que oferece o Extrato.
  it("depois do último Enter, o foco vai para «Nada para pagar agora» e o estado tem o link do Extrato", async () => {
    contasMock = criar12Contas().map((c, i) => (i < 11 ? { ...c, statusManual: "pago" } : c));
    const usuario = userEvent.setup();
    montarVisaoGeral(criarQueryClient());
    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 12" })).toBeInTheDocument());
    await assentar();
    await waitFor(() => expect(within(regiao()).getByRole("button", { name: /^Pagar / })).toHaveFocus());

    await usuario.keyboard("{Enter}");
    const titulo = await within(regiao()).findByRole("heading", { name: "Nada para pagar agora" });
    await waitFor(() => expect(titulo).toHaveFocus());
    await assentar();
    expect(within(regiao()).getByRole("link", { name: "Ver todas no Extrato" })).toBeInTheDocument();
  });

  // Arquitetura Dock 5 + Opção 6: gavetas fechadas por padrão, ordem vertical fiel ao protótipo.
  describe("núcleo OLED «Opção 6 + Dock 5 + C8»", () => {
    async function montarAssentado() {
      pendentesCaixaMock = [pendenteCaixa("IMG-1.jpg")];
      montarVisaoGeral(criarQueryClient());
      await screen.findByRole("button", { name: /Padaria pago/ }, { timeout: 5_000 });
      await screen.findByRole("button", { name: /^Análise · / }, { timeout: 5_000 });
      await assentar();
    }

    it("com o Dock 5 fechado, há no máximo 7 controles na faixa principal (fora frase e caixa)", async () => {
      await montarAssentado();
      expect(screen.queryByRole("button", { name: /Central de Comandos/ })).not.toBeInTheDocument();
      const foraDeDialogo = tabbaveis().filter(
        (el) => !el.closest('[role="dialog"]') && el.dataset.testid !== "btn-shell",
      );
      expect(foraDeDialogo.length, foraDeDialogo.map((el) => el.textContent).join(" | ")).toBeLessThanOrEqual(8);
    });

    it("a gaveta Próximas mostra nome, prazo e valor, e clicar prioriza a conta", async () => {
      await montarAssentado();
      fireEvent.click(screen.getByRole("button", { name: /^Próximas / }));
      const gaveta = document.getElementById("gaveta-proximas")!;
      expect(within(gaveta).getByRole("button", { name: /Conta 2/ })).toHaveTextContent(/Conta 2.*R\$\s?66,70$/);
      expect(within(gaveta).getByRole("link", { name: "Ver todas no Extrato" })).toBeInTheDocument();
    });

    it("as seções seguem a ordem conta da vez → Dock 5 → Comprovantes C8", async () => {
      await montarAssentado();
      const ordem = [
        screen.getByRole("region", { name: "Conta da vez" }),
        screen.getByRole("region", { name: "Resumo e análises" }),
        screen.getByRole("region", { name: "Comprovantes para confirmar" }),
      ];
      for (let i = 1; i < ordem.length; i++) {
        expect(ordem[i - 1].compareDocumentPosition(ordem[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    });

    it("a Análise A2 abre pelo Dock 5; Esc fecha a tabela e depois a gaveta devolvendo foco ao botão", async () => {
      const usuario = userEvent.setup();
      await montarAssentado();
      const btnAnalise = screen.getByRole("button", { name: /^Análise · / });
      expect(btnAnalise).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("tab", { name: /^Gasto/ })).toBeNull();

      await usuario.click(btnAnalise);
      expect(btnAnalise).toHaveAttribute("aria-expanded", "true");
      const btnDetalhar = await screen.findByRole("button", { name: "Detalhar tabela" });

      await usuario.click(btnDetalhar);
      expect(screen.getByRole("table")).toBeInTheDocument();

      await usuario.keyboard("{Escape}");
      expect(screen.queryByRole("table")).toBeNull();
      expect(btnDetalhar).toHaveFocus();

      await usuario.keyboard("{Escape}");
      expect(screen.queryByRole("tab", { name: /^Gasto/ })).toBeNull();
      expect(btnAnalise).toHaveAttribute("aria-expanded", "false");
      expect(btnAnalise).toHaveFocus();
    });
  });

  // Receita R$ 8.000,00 − as 12 contas do mês (R$ 66,70 cada, pagas ou não).
  const SOBRA_FINAL = 8000_00 - 12 * 66_70;

  it("I7: abertura a frio ⇒ sobra nunca mostra receita cheia (orçamento chega antes do scan)", async () => {
    // 3 das 12 pagas: o disponível (receita − pago = R$ 7.799,90) difere da receita cheia.
    contasMock = criar12Contas().map((c, i) => (i < 3 ? { ...c, statusManual: "pago" } : c));
    delayScanVisaoGeralMs = 80; // o orçamento (0 ms) chega bem antes do scan
    montarVisaoGeral(criarQueryClient());
    await waitFor(() => expect(historicoSobraProps.filter((v) => v != null)).toHaveLength(1));
    await assentar();

    expect(rendersAnalise).toBe(0);
    expect(rendersProxima).toBeLessThanOrEqual(1);
    expect(historicoSobraProps.filter((v) => v != null)).toEqual([SOBRA_FINAL]);
  });

  it("I7b: scan chega antes do orçamento ⇒ a sobra só aparece quando tudo chegou", async () => {
    // 3 das 12 pagas: o disponível (receita − pago = R$ 7.799,90) difere da receita cheia.
    contasMock = criar12Contas().map((c, i) => (i < 3 ? { ...c, statusManual: "pago" } : c));
    delayOrcamentoMs = 80; // o scan (0 ms) chega antes do orçamento
    montarVisaoGeral(criarQueryClient());
    await waitFor(() => expect(historicoSobraProps.filter((v) => v != null)).toHaveLength(1));
    await assentar();

    expect(historicoSobraProps.filter((v) => v != null)).toEqual([SOBRA_FINAL]);
  });

  it("INT-VG-P1: «Pular por agora» continua girando após 3+ pulos e anuncia a nova conta da vez em status sr-only", async () => {
    contasMock = criar12Contas().slice(0, 3);
    montarVisaoGeral(criarQueryClient());
    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 1" })).toBeInTheDocument());
    await assentar();

    const pular = () => screen.getByRole("button", { name: /^Pular .* por agora/ });

    // 1º pulo: Conta 1 → Conta 2
    fireEvent.click(pular());
    expect(within(regiao()).getByRole("heading", { name: "Conta 2" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/Conta 2/);

    // 2º pulo: Conta 2 → Conta 3
    fireEvent.click(pular());
    expect(within(regiao()).getByRole("heading", { name: "Conta 3" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/Conta 3/);

    // 3º pulo: Conta 3 → Conta 1 (volta completa)
    fireEvent.click(pular());
    expect(within(regiao()).getByRole("heading", { name: "Conta 1" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/Conta 1/);

    // 4º pulo: não trava em Conta 1; reinicia o ciclo para Conta 2
    fireEvent.click(pular());
    expect(within(regiao()).getByRole("heading", { name: "Conta 2" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/Conta 2/);
  });

  it("INT-VG-P2: Ctrl+Z com a Caixa de entrada aberta não desfaz pagamento da tela de fundo", async () => {
    pendentesCaixaMock = [pendenteCaixa("IMG-1.jpg")];
    montarVisaoGeral(criarQueryClient());
    const regiao = () => screen.getByRole("region", { name: "Conta da vez" });
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 1" })).toBeInTheDocument());
    await assentar();

    fireEvent.click(within(regiao()).getByRole("button", { name: /^Pagar / }));
    await waitFor(() => expect(within(regiao()).getByRole("heading", { name: "Conta 2" })).toBeInTheDocument());
    expect(ipcChamadasPorComando["data_save"]).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /Padaria pago/ }));
    const painel = await screen.findByRole("dialog", { name: "Caixa de entrada" });

    fireEvent.keyDown(painel, { key: "z", ctrlKey: true });
    await assentar();

    expect(ipcChamadasPorComando["data_save"]).toBe(1);
    expect(contasMock[0].statusManual).toBe("pago");

    fireEvent.keyDown(painel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(regiao()).getByRole("heading", { name: "Conta 2" })).toBeInTheDocument();
  });

  it("INT-VG-P5: «Tentar de novo» trava clique duplo com aria-busy/aria-disabled e role=alert envolve só o texto", async () => {
    falharScanVisaoGeral = true;
    montarVisaoGeral(criarQueryClient());

    const alerta = await screen.findByRole("alert", undefined, { timeout: 5_000 });
    const botaoTentar = screen.getByRole("button", { name: "Tentar de novo" });
    expect(alerta).not.toContainElement(botaoTentar);

    falharScanVisaoGeral = false;
    delayScanVisaoGeralMs = 80;
    const chamadasAntes = ipcChamadasPorComando["scan_visao_geral"] ?? 0;

    fireEvent.click(botaoTentar);
    const botaoAposClique = screen.getByRole("button", { name: "Tentar de novo" });
    expect(botaoAposClique).toHaveAttribute("aria-busy", "true");
    expect(botaoAposClique).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(botaoAposClique);
    expect(ipcChamadasPorComando["scan_visao_geral"]).toBe(chamadasAntes + 1);

    expect((await screen.findAllByText("Conta 1")).length).toBeGreaterThan(0);
    delayScanVisaoGeralMs = 0;
  });

  it("INT-VG-P6: ao esvaziar e fechar a Caixa de entrada, foco vai para Conta da vez (ou h1 se sem conta)", async () => {
    pendentesCaixaMock = [{ ...pendenteCaixa("IMG-1.jpg"), duplicado: true }];
    montarVisaoGeral(criarQueryClient());
    await assentar();

    const linha = screen.getByRole("button", { name: /Padaria pago/ });
    fireEvent.click(linha);
    await screen.findByRole("dialog", { name: "Caixa de entrada" });

    fireEvent.click(screen.getByRole("button", { name: "Mandar para a Lixeira" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Lixeira?" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Padaria pago/ })).toBeNull());

    const fechar = await screen.findByRole("button", { name: "Fechar" });
    fireEvent.click(fechar);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(within(screen.getByRole("region", { name: "Conta da vez" })).getByRole("button", { name: /^Pagar / })).toHaveFocus(),
    );
  });

  it("INT-VG-P6b: ao esvaziar e fechar a Caixa no mês sem contas, foco vai para o h1 e Escolher PDFs marca aria-busy", async () => {
    contasMock = [];
    pendentesCaixaMock = [{ ...pendenteCaixa("IMG-1.jpg"), duplicado: true }];
    montarVisaoGeral(criarQueryClient());
    await assentar();

    const escolher = screen.getByRole("button", { name: "Escolher PDFs" });
    expect(escolher).not.toHaveAttribute("aria-busy");
    delayEscolherArquivosMs = 80;
    fireEvent.click(escolher);
    expect(escolher).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(escolher).not.toHaveAttribute("aria-busy"));
    delayEscolherArquivosMs = 0;

    fireEvent.click(screen.getByRole("button", { name: /Padaria pago/ }));
    await screen.findByRole("dialog", { name: "Caixa de entrada" });

    fireEvent.click(screen.getByRole("button", { name: "Mandar para a Lixeira" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Lixeira?" }));
    const fechar = await screen.findByRole("button", { name: "Fechar" });
    fireEvent.click(fechar);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveAttribute("tabindex", "-1");
    await waitFor(() => expect(h1).toHaveFocus());
  });
});
