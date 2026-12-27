import { memo, Profiler } from "react";
import { act, configure, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ContaSaida, TotalMes, ItemAnotacao } from "@/types/domain";
import { Extrato } from "./Extrato";
import { EditarContaDialog } from "./EditarContaDialog";
import { criarQueryClient } from "@/lib/queryClient";

// Sob carga (suíte inteira em paralelo) o `waitFor` padrão de 1 s é curto demais.
configure({ asyncUtilTimeout: 5_000 });

/**
 * Baseline medido na auditoria (origem: seção 3:
 *
 * | Cenário                                                | Commits | TabelaContas | Células | IPC                                        |
 * |--------------------------------------------------------|---------|--------------|---------|--------------------------------------------|
 * | A. abertura a frio                                     | 8       | 1            | 24      | years, extracao_status, months, month (4)  |
 * | A′. "Nenhuma conta neste mês" apareceu em algum commit? | sim (F1)|              |         |                                            |
 * | B. abrir diálogo Avulso                                | 9       | 1            | 24      | 0                                          |
 * | C. alternar pagamento de 1 conta                       | 3       | 1            | 72      | data_save + years + months + month (4)     |
 * | D. invalidar ["scan"], payload igual                   | 0       | 0            | 0       | 3                                          |
 * | E. abrir Editar conta                                  | 6       | 0            | 24      | 0                                          |
 * | F. Extrato → Visão do Ano                              | 5       | 1            | 25      | year_total (1)                             |
 * | G. Visão do Ano → Extrato                              | 4       | 1 (remonta)   | 25      | 0                                          |
 * | H. abrir Anotações                                     | 6       | 1            | 44      | anotacoes_ler, lembrete (2)                |
 * | I. 5 teclas em "Nova conta"                            | 6       | 0            | 100     | 0                                          |
 * | J. ciclar status de 1 item                             | 1       | 0            | 20      | 1                                          |
 * | K. 300 contas: abrir Avulso                            | 9       | 1            | 300     | 0                                          |
 * | L. 300 contas: alternar pagamento                      | 3       | 1            | 900     | 4                                          |
 */

// Contadores de renderização dos componentes
let commits = 0;
let rendersContasPorCategoria = 0;
let rendersVisaoDoAno = 0;
let rendersAnotacoes = 0;
let rendersCurrencyCell = 0;
let f1Detectado = false;
let carregandoContasDetectado = false;
let relogiosMontados = 0;
const HOJE_FIXO = new Date();

vi.mock("@/hooks/useHoje", async () => {
  const { useEffect } = await import("react");
  return {
    useHoje: () => {
      useEffect(() => {
        relogiosMontados++;
        return () => {
          relogiosMontados--;
        };
      }, []);
      return HOJE_FIXO;
    },
  };
});

// Spies nos módulos dos filhos
vi.mock("./ContasPorCategoria", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./ContasPorCategoria")>();
  const Wrapper = memo((props: any) => {
    rendersContasPorCategoria++;
    return <mod.ContasPorCategoria {...props} />;
  });
  return {
    ...mod,
    ContasPorCategoria: Wrapper,
  };
});

vi.mock("./VisaoDoAno", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./VisaoDoAno")>();
  const Wrapper = memo((props: any) => {
    rendersVisaoDoAno++;
    return <mod.VisaoDoAno {...props} />;
  });
  return {
    ...mod,
    VisaoDoAno: Wrapper,
  };
});

vi.mock("./Anotacoes/Anotacoes", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./Anotacoes/Anotacoes")>();
  const Wrapper = memo((props: any) => {
    rendersAnotacoes++;
    return <mod.Anotacoes {...props} />;
  });
  return {
    ...mod,
    Anotacoes: Wrapper,
  };
});

vi.mock("@/components/currency-cell/CurrencyCell", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/currency-cell/CurrencyCell")>();
  const Wrapper = (props: any) => {
    rendersCurrencyCell++;
    return <mod.CurrencyCell {...props} />;
  };
  return {
    ...mod,
    CurrencyCell: Wrapper,
  };
});

// Mock do Tauri IPC
let chamadasIpc = 0;
let ipcChamadasPorComando: Record<string, number> = {};
let ipcHistoricoChamadas: { cmd: string; args?: any }[] = [];
let contasMock: ContaSaida[] = [];
let anosMock = ["2026"];
let mesesPorAnoMock: Record<string, string[]> = { "2026": ["AGO", "SET"] };
let itensAnotacaoMock: ItemAnotacao[] = [];

let delayScanListMonthsMs = 0;
let delayScanMonthMs = 0;
let delayDataSavePadraoMs = 0;
let atrasoDataSavePorId: Record<string, number> = {};
let portaDataSavePorId: Record<string, Promise<void>> = {};
let falharDataSaveIds: Set<string> = new Set();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: any) => {
    chamadasIpc++;
    ipcChamadasPorComando[cmd] = (ipcChamadasPorComando[cmd] || 0) + 1;
    ipcHistoricoChamadas.push({ cmd, args });

    switch (cmd) {
      case "scan_list_years":
        return JSON.parse(JSON.stringify(anosMock));
      case "scan_list_months": {
        if (delayScanListMonthsMs > 0) {
          await new Promise((r) => setTimeout(r, delayScanListMonthsMs));
        }
        const ano = args?.ano ?? "2026";
        const meses = mesesPorAnoMock[ano] ?? [];
        return JSON.parse(JSON.stringify(meses));
      }
      case "scan_month": {
        if (delayScanMonthMs > 0) {
          await new Promise((r) => setTimeout(r, delayScanMonthMs));
        }
        return JSON.parse(JSON.stringify(contasMock));
      }
      case "scan_year_total": {
        const totais: Record<string, TotalMes> = {};
        const meses = (args?.ano && mesesPorAnoMock[args.ano]) ?? [];
        for (const m of meses) {
          totais[m] = {
            total: 1000_00,
            pendentes: 500_00,
            contas: contasMock.length,
            porCategoria: {},
          };
        }
        return JSON.parse(JSON.stringify(totais));
      }
      case "extracao_status":
        return JSON.parse(JSON.stringify({ ok: true }));
      case "data_save": {
        const { id, patch } = args ?? {};
        const porta = portaDataSavePorId[id];
        if (porta) await porta;
        const atraso = atrasoDataSavePorId[id] ?? delayDataSavePadraoMs;
        if (atraso > 0) {
          await new Promise((r) => setTimeout(r, atraso));
        }
        if (falharDataSaveIds.has(id)) {
          throw new Error("Erro intencional em data_save");
        }
        const c = contasMock.find((x) => x.id === id);
        if (c && patch) {
          if (patch.status !== undefined) {
            c.statusManual = patch.status === "" ? null : patch.status;
          }
        }
        return null;
      }
      case "anotacoes_ler":
        return JSON.parse(
          JSON.stringify({
            ok: true,
            semArquivo: false,
            caminho: "2026-SET.md",
            outros: [],
            doc: {
              competencia: { ano: "2026", mes: "SET" },
              pendentes: itensAnotacaoMock.filter((x) => x.status !== "ok").length,
              itens: itensAnotacaoMock,
              ordemLeitura: itensAnotacaoMock.map((_, i) => i),
              livre: "",
            },
          }),
        );
      case "anotacoes_definir_status": {
        const { linha, status } = args ?? {};
        const item = itensAnotacaoMock.find((x) => x.linha === linha);
        if (item) {
          item.status = status;
        }
        return JSON.parse(
          JSON.stringify({
            ok: true,
            doc: {
              competencia: { ano: "2026", mes: "SET" },
              pendentes: itensAnotacaoMock.filter((x) => x.status !== "ok").length,
              itens: itensAnotacaoMock,
              ordemLeitura: itensAnotacaoMock.map((_, i) => i),
              livre: "",
            },
          }),
        );
      }
      case "anotacoes_adicionar_item": {
        const { nome, dia, valorCentavos } = args ?? {};
        const novoItem: ItemAnotacao = {
          linha: itensAnotacaoMock.length + 1,
          numero: itensAnotacaoMock.length + 1,
          destaque: false,
          nome,
          dia: dia ?? null,
          valorCentavos: valorCentavos ?? null,
          status: null,
          ambiguo: false,
          atrasado: false,
        };
        itensAnotacaoMock.push(novoItem);
        return JSON.parse(
          JSON.stringify({
            ok: true,
            doc: {
              competencia: { ano: "2026", mes: "SET" },
              pendentes: itensAnotacaoMock.filter((x) => x.status !== "ok").length,
              itens: itensAnotacaoMock,
              ordemLeitura: itensAnotacaoMock.map((_, i) => i),
              livre: "",
            },
          }),
        );
      }
      case "anotacoes_remover_item": {
        const { linha } = args ?? {};
        itensAnotacaoMock = itensAnotacaoMock.filter((x) => x.linha !== linha);
        return JSON.parse(
          JSON.stringify({
            ok: true,
            doc: {
              competencia: { ano: "2026", mes: "SET" },
              pendentes: itensAnotacaoMock.filter((x) => x.status !== "ok").length,
              itens: itensAnotacaoMock,
              ordemLeitura: itensAnotacaoMock.map((_, i) => i),
              livre: "",
            },
          }),
        );
      }
      default:
        return null;
    }
  }),
}));

function criarContas(qtd = 24): ContaSaida[] {
  return Array.from({ length: qtd }, (_, i) => ({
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
    vencimento: `2026-09-${String(10 + (i % 20)).padStart(2, "0")}`,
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

function criarItensAnotacao(qtd = 20): ItemAnotacao[] {
  return Array.from({ length: qtd }, (_, i) => ({
    linha: i + 1,
    numero: i + 1,
    destaque: false,
    nome: `Item ${i}`,
    dia: 10 + (i % 20),
    valorCentavos: 50_00,
    status: null,
    ambiguo: false,
    atrasado: false,
  }));
}

describe("Extrato — harness de renderização e baseline", { timeout: 20_000 }, () => {
  function zerarContadores() {
    commits = 0;
    rendersContasPorCategoria = 0;
    rendersVisaoDoAno = 0;
    rendersAnotacoes = 0;
    rendersCurrencyCell = 0;
    chamadasIpc = 0;
    ipcChamadasPorComando = {};
    ipcHistoricoChamadas = [];
    f1Detectado = false;
    carregandoContasDetectado = false;
    delayScanListMonthsMs = 0;
    delayScanMonthMs = 0;
    delayDataSavePadraoMs = 0;
    atrasoDataSavePorId = {};
    portaDataSavePorId = {};
    falharDataSaveIds = new Set();
  }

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

  function renderizar(queryClient: QueryClient) {
    const router = createMemoryRouter([{ path: "/", element: <Extrato /> }], {
      initialEntries: ["/"],
    });

    return render(
      <QueryClientProvider client={queryClient}>
        <Profiler
          id="root-extrato"
          onRender={() => {
            commits++;
            if (document.body.textContent?.includes("Nenhuma conta neste mês")) {
              f1Detectado = true;
            }
            if (document.body.textContent?.includes("Carregando contas do mês…")) {
              carregandoContasDetectado = true;
            }
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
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
    contasMock = criarContas(24);
    anosMock = ["2026"];
    mesesPorAnoMock = { "2026": ["AGO", "SET"] };
    itensAnotacaoMock = criarItensAnotacao(20);
    delayDataSavePadraoMs = 0;
    atrasoDataSavePorId = {};
    portaDataSavePorId = {};
    falharDataSaveIds = new Set();
    delayScanListMonthsMs = 0;
    delayScanMonthMs = 0;
    zerarContadores();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("I1: abertura a frio (months com 40 ms): 'Nenhuma conta neste mês' nunca aparece", async () => {
    delayScanListMonthsMs = 40;
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    expect(f1Detectado).toBe(false);
  });

  it("I2: escolher o ano (com meses) ⇒ mostra as contas do último mês, nunca 'Nenhuma conta neste mês'", async () => {
    anosMock = ["2025", "2026"];
    mesesPorAnoMock = { "2025": ["JAN", "MAR"], "2026": ["AGO", "SET"] };
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // Abre o seletor do período e escolhe o ano 2025
    fireEvent.click(screen.getByRole("button", { name: /set 2026|setembro 2026/i }));
    fireEvent.click(screen.getByRole("button", { name: "Ano anterior" }));
    const botaoMar = await screen.findByRole("button", { name: "mar" });
    fireEvent.click(botaoMar);
    await assentar();

    expect(ipcHistoricoChamadas).toContainEqual({ cmd: "scan_month", args: { ano: "2025", mes: "MAR" } });
    expect(screen.queryByText(/Nenhuma conta neste mês/i)).toBeNull();
    expect(rendersContasPorCategoria).toBeGreaterThan(0);
  });

  it("I3: alternar 1 conta (24) ⇒ células ≤ 3", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const celulasAntes = rendersCurrencyCell;
    const btnToggle = screen.getByRole("button", { name: /Conta 1: / });
    fireEvent.click(btnToggle);
    await assentar();

    expect(rendersCurrencyCell - celulasAntes).toBeGreaterThanOrEqual(1);
    expect(rendersCurrencyCell - celulasAntes).toBeLessThanOrEqual(3);
    expect(screen.getByRole("button", { name: /Conta 1:.*marcar como pendente/ })).toBeInTheDocument();
  });

  it("I3b: mudar só o valor de 1 conta ⇒ só essa linha re-renderiza e mostra o valor novo", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    contasMock = [{ ...contasMock[0], valorFinal: 123_45 }, ...contasMock.slice(1)];

    const celulasAntes = rendersCurrencyCell;
    act(() => {
      queryClient.invalidateQueries({ queryKey: ["scan"] });
    });
    await assentar();

    expect(rendersCurrencyCell - celulasAntes).toBeGreaterThanOrEqual(1);
    expect(rendersCurrencyCell - celulasAntes).toBeLessThanOrEqual(3);
    expect(screen.getByText(/R\$\s*123,45/)).toBeInTheDocument();
  });

  it("I4: abrir Editar conta ⇒ células 0", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // Editar mora no detalhe da conta, aberto sob demanda.
    fireEvent.click(screen.getByRole("button", { name: /^Conta 1 — .*\. Detalhes$/ }));
    await assentar();

    const celulasAntes = rendersCurrencyCell;
    const btnEditar = screen.getByRole("button", { name: "Editar Conta 1" });
    fireEvent.click(btnEditar);
    await assentar();

    expect(rendersCurrencyCell - celulasAntes).toBe(0);

    // Fecha o diálogo com Escape
    fireEvent.keyDown(window, { key: "Escape" });
    await assentar();
  });

  it("I5: 300 contas: alternar 1 ⇒ células ≤ 3", async () => {
    contasMock = criarContas(300);
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const celulasAntes = rendersCurrencyCell;
    const btnToggle = screen.getByRole("button", { name: /Conta 1: / });
    fireEvent.click(btnToggle);
    await assentar();

    expect(rendersCurrencyCell - celulasAntes).toBeGreaterThanOrEqual(1);
    expect(rendersCurrencyCell - celulasAntes).toBeLessThanOrEqual(3);
    expect(screen.getByRole("button", { name: /Conta 1:.*marcar como pendente/ })).toBeInTheDocument();
  });

  it("I6: abrir Avulso e Imprimir ⇒ ContasPorCategoria 0, células 0", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const tabelaAntes = rendersContasPorCategoria;
    const celulasAntes = rendersCurrencyCell;

    // Abre "Adicionar" → "Lançar conta à mão"
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    const itemAvulso = await screen.findByRole("menuitem", { name: "Lançar conta à mão" });
    fireEvent.pointerDown(itemAvulso, { button: 0 });
    fireEvent.pointerUp(itemAvulso, { button: 0 });
    fireEvent.click(itemAvulso);
    await assentar();

    expect(rendersContasPorCategoria - tabelaAntes).toBe(0);
    expect(rendersCurrencyCell - celulasAntes).toBe(0);

    // Fecha o diálogo Avulso
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await assentar();

    // Abre "Mais ações" → "Imprimir relatório"
    const btnMais = screen.getByRole("button", { name: "Mais ações" });
    fireEvent.click(btnMais);
    const itemImprimir = await screen.findByRole("menuitem", { name: "Imprimir relatório" });
    fireEvent.pointerDown(itemImprimir, { button: 0 });
    fireEvent.pointerUp(itemImprimir, { button: 0 });
    fireEvent.click(itemImprimir);
    await assentar();

    expect(rendersContasPorCategoria - tabelaAntes).toBe(0);
    expect(rendersCurrencyCell - celulasAntes).toBe(0);

    // Fecha o diálogo Imprimir
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await assentar();
  });

  it("I7: Extrato → Visão do Ano ⇒ ContasPorCategoria 0", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const tabelaAntes = rendersContasPorCategoria;
    const celulasAntes = rendersCurrencyCell;
    const tabVisaoAno = screen.getByRole("tab", { name: "Ano" });
    fireEvent.click(tabVisaoAno);
    await assentar();

    expect(rendersContasPorCategoria - tabelaAntes).toBe(0);
    // Teto da tabela mês a mês aberta: 2 do Total + 24 de Receita e Saldo (12 × 2, J2 item 5).
    // Desde a F4 ela nasce recolhida e só os cartões por categoria montam CurrencyCell.
    expect(rendersCurrencyCell - celulasAntes).toBeLessThanOrEqual(26);
  });

  it("I8: com Anotações já visitada, trocar de mês no Extrato ⇒ Anotacoes 0", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // Visita Anotações
    const tabAnotacoes = screen.getByRole("tab", { name: "Anotações" });
    fireEvent.click(tabAnotacoes);
    await assentar();

    // Volta para Extrato
    const tabExtrato = screen.getByRole("tab", { name: "Contas" });
    fireEvent.click(tabExtrato);
    await assentar();

    const anotacoesAntes = rendersAnotacoes;

    // Troca de mês (clica em Período anterior)
    const btnAnterior = screen.getByRole("button", { name: /Mês anterior|Período anterior/i });
    fireEvent.click(btnAnterior);
    await assentar();

    expect(rendersAnotacoes - anotacoesAntes).toBe(0);
  });

  it("I9: Editar conta: o 1º render já tem o valor da conta no campo", () => {
    let valorNoPrimeiroRender: string | null = null;
    const qc = criarQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <Profiler
          id="dialog-i9"
          onRender={() => {
            if (valorNoPrimeiroRender === null) {
              const input = document.getElementById("editar-valor") as HTMLInputElement | null;
              valorNoPrimeiroRender = input?.value ?? null;
            }
          }}
        >
          <EditarContaDialog conta={contasMock[0]} open={true} onOpenChange={() => {}} />
        </Profiler>
      </QueryClientProvider>,
    );

    expect(valorNoPrimeiroRender).not.toBe("");
    expect(valorNoPrimeiroRender).not.toBeNull();
  });

  it("I10: 5 teclas em 'Nova conta' ⇒ células de anotação 0", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const tabAnotacoes = screen.getByRole("tab", { name: "Anotações" });
    fireEvent.click(tabAnotacoes);
    await assentar();

    const celulasAntes = rendersCurrencyCell;
    const inputNovaConta = screen.getByPlaceholderText(/\+ conta|Nova conta/i);

    fireEvent.change(inputNovaConta, { target: { value: "T" } });
    fireEvent.change(inputNovaConta, { target: { value: "Te" } });
    fireEvent.change(inputNovaConta, { target: { value: "Tes" } });
    fireEvent.change(inputNovaConta, { target: { value: "Test" } });
    fireEvent.change(inputNovaConta, { target: { value: "Teste" } });
    await assentar();

    expect(rendersCurrencyCell - celulasAntes).toBe(0);
  });

  it("I11: mover 1 item de coluna ⇒ células de anotação ≤ 3; dois cliques seguidos em itens diferentes aplicam os dois", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const tabAnotacoes = screen.getByRole("tab", { name: "Anotações" });
    fireEvent.click(tabAnotacoes);
    await assentar();

    const celulasAntes = rendersCurrencyCell;
    const btnItem0 = screen.getByRole("button", { name: "Item 0: mover para Pagar" });
    fireEvent.click(btnItem0);
    await assentar();

    expect(rendersCurrencyCell - celulasAntes).toBeLessThanOrEqual(3);

    const btnItem1 = screen.getByRole("button", { name: "Item 1: mover para Pagar" });
    const btnItem2 = screen.getByRole("button", { name: "Item 2: mover para Pagar" });
    fireEvent.click(btnItem1);
    fireEvent.click(btnItem2);
    await assentar();

    expect(screen.getByRole("button", { name: "Item 1: marcar como pago" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Item 2: marcar como pago" })).toBeInTheDocument();
  });

  it("I12: data_save com porta controlada: a pílula diz 'Pago' antes de resolver; erro ⇒ volta a 'Pendente'", async () => {
    let liberarSucesso!: () => void;
    const portaSucesso = new Promise<void>((r) => {
      liberarSucesso = r;
    });
    portaDataSavePorId["conta-1"] = portaSucesso;

    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // 1. Clica no botão da Conta 1
    const btnToggle = screen.getByRole("button", { name: /Conta 1:.*marcar como paga/ });
    fireEvent.click(btnToggle);

    // Otimista: enquanto a porta está fechada, o botão já deve refletir pago (marcar como pendente)
    const btnOtimista = await screen.findByRole("button", {
      name: /Conta 1:.*marcar como pendente/,
    });
    expect(btnOtimista).toBeInTheDocument();

    // Aguarda a resolução ao liberar a porta
    liberarSucesso();
    await assentar();
    expect(screen.getByRole("button", { name: /Conta 1:.*marcar como pendente/ })).toBeInTheDocument();

    // 2. Agora testa erro com rollback
    falharDataSaveIds = new Set(["conta-1"]);
    let liberarErro!: () => void;
    const portaErro = new Promise<void>((r) => {
      liberarErro = r;
    });
    portaDataSavePorId["conta-1"] = portaErro;

    const btnTogglePago = screen.getByRole("button", { name: /Conta 1:.*marcar como pendente/ });
    fireEvent.click(btnTogglePago);

    // Otimista ao desmarcar: antes do erro resolver, diz 'marcar como paga'
    const btnOtimistaDesmarcar = await screen.findByRole("button", {
      name: /Conta 1:.*marcar como paga/,
    });
    expect(btnOtimistaDesmarcar).toBeInTheDocument();

    // Após erro, o rollback restaura para pago (marcar como pendente)
    liberarErro();
    await assentar();
    expect(screen.getByRole("button", { name: /Conta 1:.*marcar como pendente/ })).toBeInTheDocument();
  });

  it("I12b: falha em uma conta não desfaz o otimista da outra em andamento", async () => {
    falharDataSaveIds = new Set(["conta-1"]);
    atrasoDataSavePorId = { "conta-1": 300, "conta-3": 600 };
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // 1. Clica na Conta 1 (vai falhar em 300 ms)
    const btnConta1 = screen.getByRole("button", { name: /Conta 1:.*marcar como paga/ });
    fireEvent.click(btnConta1);

    // 2. Clica na Conta 3 (vai ter sucesso em 600 ms)
    const btnConta3 = screen.getByRole("button", { name: /Conta 3:.*marcar como paga/ });
    fireEvent.click(btnConta3);

    // Espera ~350 ms: Conta 1 já falhou (300 ms), Conta 3 ainda salvando (600 ms)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });

    // Conta 1 sofreu rollback e voltou a "marcar como paga"
    expect(screen.getByRole("button", { name: /Conta 1:.*marcar como paga/ })).toBeInTheDocument();
    // Conta 3 continua otimista com "marcar como pendente"
    expect(screen.getByRole("button", { name: /Conta 3:.*marcar como pendente/ })).toBeInTheDocument();

    // Aguarda resolução final
    await assentar();

    // Estado final: Conta 1 pendente ("marcar como paga"), Conta 3 paga ("marcar como pendente")
    expect(screen.getByRole("button", { name: /Conta 1:.*marcar como paga/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Conta 3:.*marcar como pendente/ })).toBeInTheDocument();
  });

  it("I13: alternar 1 conta ⇒ IPC = data_save + scan_month (sem years/months)", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const ipcAntes = chamadasIpc;
    const ipcPorComandoAntes = { ...ipcChamadasPorComando };

    const btnToggle = screen.getByRole("button", { name: /Conta 1: / });
    fireEvent.click(btnToggle);
    await assentar();

    const diferencaIpc = chamadasIpc - ipcAntes;
    expect(diferencaIpc).toBe(2);
    expect((ipcChamadasPorComando["data_save"] || 0) - (ipcPorComandoAntes["data_save"] || 0)).toBe(1);
    expect((ipcChamadasPorComando["scan_month"] || 0) - (ipcPorComandoAntes["scan_month"] || 0)).toBe(1);
    expect((ipcChamadasPorComando["scan_list_years"] || 0) - (ipcPorComandoAntes["scan_list_years"] || 0)).toBe(0);
    expect((ipcChamadasPorComando["scan_list_months"] || 0) - (ipcPorComandoAntes["scan_list_months"] || 0)).toBe(0);
  });

  it("I14: pointerEnter em › e clique ⇒ 'Carregando contas do mês…' nunca aparece", async () => {
    delayScanMonthMs = 60;
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    carregandoContasDetectado = false;
    const btnAnterior = screen.getByRole("button", { name: /Mês anterior|Período anterior/i });

    // 1. Dispara pointerEnter (dispara prefetch)
    fireEvent.pointerEnter(btnAnterior);

    // Aguarda o prefetch completar (delayScanMonthMs = 60 ms)
    await new Promise((r) => setTimeout(r, 80));

    // 2. Agora clica para navegar
    fireEvent.click(btnAnterior);
    await assentar();

    expect(carregandoContasDetectado).toBe(false);
  });

  it("I15: invalidar ['scan'] com payload igual ⇒ 0 commits", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    const commitsAntes = commits;
    act(() => {
      queryClient.invalidateQueries({ queryKey: ["scan"] });
    });
    await assentar();

    expect(commits - commitsAntes).toBe(0);
    // Checa f1Detectado para garantir que a variável tem uso no escopo
    expect(typeof f1Detectado).toBe("boolean");
  });

  it("I16: Visão do Ano → Extrato ⇒ 0 IPC", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // Troca para Visão do Ano
    const tabVisaoAno = screen.getByRole("tab", { name: "Ano" });
    fireEvent.click(tabVisaoAno);
    await assentar();

    // Troca de volta para Extrato
    const ipcAntes = chamadasIpc;
    const tabExtrato = screen.getByRole("tab", { name: "Contas" });
    fireEvent.click(tabExtrato);
    await assentar();

    expect(chamadasIpc - ipcAntes).toBe(0);
  });

  it("I17: um relógio só de hoje montado na árvore inteira", async () => {
    const queryClient = criarQueryClient();
    renderizar(queryClient);
    await assentar();

    // Vai para Visão do Ano
    const tabVisaoAno = screen.getByRole("tab", { name: "Ano" });
    fireEvent.click(tabVisaoAno);
    await assentar();

    // Volta para Extrato
    const tabExtrato = screen.getByRole("tab", { name: "Contas" });
    fireEvent.click(tabExtrato);
    await assentar();

    // Abre "Mais ações" → "Imprimir relatório"
    const btnMais = screen.getByRole("button", { name: "Mais ações" });
    fireEvent.click(btnMais);
    const itemImprimir = await screen.findByRole("menuitem", { name: "Imprimir relatório" });
    fireEvent.pointerDown(itemImprimir, { button: 0 });
    fireEvent.pointerUp(itemImprimir, { button: 0 });
    fireEvent.click(itemImprimir);
    await assentar();

    expect(relogiosMontados).toBe(1);
  });
});

