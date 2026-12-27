import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { Extrato } from "./Extrato";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: () => Promise.resolve(() => {}),
  }),
}));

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
  invokeCommandMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const CONTAS_TESTE: ContaSaida[] = [
  {
    id: "conta-1",
    entidadeChave: null,
    entidadeNome: "Aluguel",
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "OUT",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 167027,
    previstoCentavos: null,
    vencimento: "2026-10-15",
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
  },
  {
    id: "conta-2",
    entidadeChave: null,
    entidadeNome: "Luz",
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "OUT",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 12978,
    previstoCentavos: null,
    vencimento: "2026-10-10",
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
  },
];

function cenarioPadrao() {
  invokeCommandMock.mockImplementation((cmd: string) => {
    if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
    if (cmd === "scan_list_months") return Promise.resolve(["OUT"]);
    if (cmd === "scan_month") return Promise.resolve(CONTAS_TESTE);
    if (cmd === "extracao_status") return Promise.resolve({ emAndamento: false, fila: 0 });
    return Promise.resolve(null);
  });
}

function renderizarExtrato() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Extrato />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Extrato integração de filtros", () => {
  it("renderiza o ícone de filtros à direita do herói da sub-aba Contas", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    const botaoFunil = screen.getByRole("button", { name: "Filtrar contas" });
    expect(botaoFunil).toBeInTheDocument();
    const heroi = botaoFunil.closest("[data-heroi-contas]");
    expect(heroi).not.toBeNull();
    expect(heroi?.textContent).toContain("Falta pagar em outubro");
    expect(botaoFunil.parentElement?.className).toContain("ml-auto");
  });

  it("abre o painel de filtros ao pressionar Ctrl+F na aba Extrato", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });

    await waitFor(() => {
      expect(screen.getByLabelText("Buscar conta")).toBeInTheDocument();
    });
  });

  it("não abre o painel de filtros com Ctrl+F quando há um diálogo aberto", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    const dialogo = document.createElement("div");
    dialogo.setAttribute("role", "dialog");
    document.body.appendChild(dialogo);
    try {
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      expect(screen.queryByLabelText("Buscar conta")).not.toBeInTheDocument();
    } finally {
      dialogo.remove();
    }
  });

  it("não abre o painel de filtros com Ctrl+F quando há um alertdialog aberto", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    const alerta = document.createElement("div");
    alerta.setAttribute("role", "alertdialog");
    document.body.appendChild(alerta);
    try {
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      expect(screen.queryByLabelText("Buscar conta")).not.toBeInTheDocument();
    } finally {
      alerta.remove();
    }
  });

  it("mantém o painel aberto e o foco na busca quando a digitação zera a lista", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const busca = screen.getByLabelText("Buscar conta");
    fireEvent.change(busca, { target: { value: "inexistente" } });
    await screen.findByText("Nenhuma conta com esses filtros. Use «Limpar tudo»");

    // O painel mora no cabeçalho da tabela: se ela desmonta, o campo some no meio da digitação.
    expect(screen.getByLabelText("Buscar conta")).toBe(busca);
    expect(busca).toBeInTheDocument();
    expect(busca).toHaveValue("inexistente");
    expect(screen.getByRole("button", { name: "Filtrar contas" })).toBeInTheDocument();
  });

  it("exibe o novo estado vazio e faixa de chips quando o filtro não encontra contas", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));

    const busca = screen.getByLabelText("Buscar conta");
    fireEvent.change(busca, { target: { value: "inexistente" } });

    expect(
      await screen.findByText("Nenhuma conta com esses filtros. Use «Limpar tudo»"),
    ).toBeInTheDocument();
    expect(screen.getByText('Busca: "inexistente"')).toBeInTheDocument();

    // Limpar tudo restaura a listagem
    const botoesLimpar = screen.getAllByRole("button", { name: "Limpar tudo" });
    fireEvent.click(botoesLimpar[0]);

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    expect(screen.getByText("Luz")).toBeInTheDocument();
  });

  it("falha ao listar os anos mostra erro, não o convite a escolher a pasta", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "extracao_status") return Promise.resolve({ ok: true, emAndamento: false, fila: 0 });
      if (cmd === "scan_list_years") return Promise.reject(new Error("database is locked"));
      return Promise.resolve(null);
    });

    renderizarExtrato();

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível ler as pastas de contas.");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(screen.queryByText(/Nenhuma conta encontrada/i)).toBeNull();
  });

  it("falha ao listar os meses mostra erro, não o mês vazio", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "extracao_status") return Promise.resolve({ ok: true, emAndamento: false, fila: 0 });
      if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
      if (cmd === "scan_list_months") return Promise.reject(new Error("database is locked"));
      return Promise.resolve(null);
    });

    renderizarExtrato();

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível ler as pastas de contas.");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(screen.queryByText(/Nenhuma conta encontrada/i)).toBeNull();
    expect(screen.queryByText(/Nenhuma conta neste mês/i)).toBeNull();
  });

  it("falha do scan_month mostra frase simples, sem texto do sqlx", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "extracao_status") return Promise.resolve({ ok: true, emAndamento: false, fila: 0 });
      if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
      if (cmd === "scan_list_months") return Promise.resolve(["OUT"]);
      if (cmd === "scan_month") return Promise.reject(new Error("error returned from database: (code: 5) database is locked"));
      return Promise.resolve(null);
    });

    renderizarExtrato();

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).not.toContain("database");
    expect(alerta.textContent).not.toContain("error returned");
    expect(alerta.textContent).toContain("O banco está ocupado. Tente de novo em alguns segundos.");
  });

  it("Ctrl+F sem contas na tela não deixa o painel armado para o mês seguinte", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 10, 15, 12, 0, 0));
    try {
      invokeCommandMock.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
        if (cmd === "scan_list_months") return Promise.resolve(["NOV", "DEZ"]);
        if (cmd === "scan_month") {
          const payload = args as { mes?: string } | undefined;
          if (payload?.mes === "NOV") return Promise.resolve([]);
          return Promise.resolve(CONTAS_TESTE);
        }
        if (cmd === "extracao_status") return Promise.resolve({ emAndamento: false, fila: 0 });
        return Promise.resolve(null);
      });

      renderizarExtrato();

      expect(await screen.findByText(/Nenhuma conta neste mês/i)).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });

      const botaoProximo = screen.getByRole("button", { name: "Próximo mês" });
      fireEvent.click(botaoProximo);

      expect(await screen.findByText("Aluguel")).toBeInTheDocument();
      expect(screen.queryByLabelText("Buscar conta")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("alvos pequenos do Extrato têm tamanho mínimo de 24 px", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
      if (cmd === "scan_list_months") return Promise.resolve(["OUT"]);
      if (cmd === "scan_month") return Promise.resolve(CONTAS_TESTE);
      if (cmd === "extracao_status") return Promise.resolve({ emAndamento: false, fila: 0 });
      if (cmd === "caixa_pendentes") {
        return Promise.resolve([
          {
            caminho: "doc.pdf",
            arquivo: "doc.pdf",
            motivo: "novo",
            duplicado: false,
            nomeSugerido: "doc",
            valorCentavos: 1000,
            dataPagamento: null,
            destinatario: null,
            categoriaSugerida: null,
            naoGastoSugerido: false,
            tipo: "desconhecido",
            liquidoCentavos: null,
            mesReferencia: null,
            anoReferencia: null,
          },
        ]);
      }
      return Promise.resolve(null);
    });

    renderizarExtrato();

    expect(await screen.findByText("Aluguel")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));
    const radioPendentes = screen.getByRole("radio", { name: "Pendentes" });
    fireEvent.click(radioPendentes);

    const botaoRemoverChip = screen.getByRole("button", { name: /Remover filtro/i });
    expect(botaoRemoverChip.className).toContain("min-h-6");
    expect(botaoRemoverChip.className).toContain("min-w-6");
    expect(botaoRemoverChip.className).toContain("inline-flex");
    expect(botaoRemoverChip.className).toContain("items-center");
    expect(botaoRemoverChip.className).toContain("justify-center");

    const botaoConfirmar = await screen.findByRole("button", { name: /para confirmar/i });
    expect(botaoConfirmar.className).toContain("min-h-6");
    expect(botaoConfirmar.className).toContain("px-1");

    const botaoOrganizar = screen.getByRole("button", { name: "Organizar" });
    expect(botaoOrganizar.className).toContain("min-h-6");
    expect(botaoOrganizar.className).toContain("px-1");
  });

  it("Extrato usa o calendário único nas três sub-abas", async () => {
    cenarioPadrao();
    renderizarExtrato();

    expect(await screen.findByRole("button", { name: /out 2026/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mês anterior" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Próximo mês" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Ano" }));
    expect(screen.getByRole("button", { name: "2026" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Contracheque" }));
    expect(screen.getByRole("button", { name: "2026" })).toBeInTheDocument();
  });

  // INT-EX-: EstadoDaCaixa com classes focus-visible neutras e aria-disabled em Organizar
  it("INT-EX-P3: botões de EstadoDaCaixa têm foco visível e Organizar tem estilos de aria-disabled", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
      if (cmd === "scan_list_months") return Promise.resolve(["OUT"]);
      if (cmd === "scan_month") return Promise.resolve(CONTAS_TESTE);
      if (cmd === "extracao_status") return Promise.resolve({ emAndamento: false, fila: 0 });
      if (cmd === "caixa_pendentes") {
        return Promise.resolve([
          {
            caminho: "doc.pdf",
            arquivo: "doc.pdf",
            motivo: "novo",
            duplicado: false,
            nomeSugerido: "doc",
            valorCentavos: 1000,
            dataPagamento: null,
            destinatario: null,
            categoriaSugerida: null,
            naoGastoSugerido: false,
            tipo: "desconhecido",
            liquidoCentavos: null,
            mesReferencia: null,
            anoReferencia: null,
          },
        ]);
      }
      return Promise.resolve(null);
    });
    renderizarExtrato();
    await screen.findByText("Aluguel");

    const btnConfirmar = await screen.findByRole("button", { name: /para confirmar/i });
    const btnOrganizar = screen.getByRole("button", { name: "Organizar" });
    for (const btn of [btnConfirmar, btnOrganizar]) {
      expect(btn.className).toContain("rounded-sm");
      expect(btn.className).toContain("outline-none");
      expect(btn.className).toContain("focus-visible:ring-2");
      expect(btn.className).toContain("focus-visible:ring-focus");
    }
    expect(btnOrganizar.className).toContain("aria-disabled:opacity-50");
    expect(btnOrganizar.className).toContain("aria-disabled:cursor-not-allowed");
  });

  // INT-EX-: Ctrl+F ignora menu aberto e refoca Buscar conta se painel já está aberto
  it("INT-EX-P7: Ctrl+F ignora [role=menu] aberto e foca Buscar conta quando painel já está aberto", async () => {
    cenarioPadrao();
    renderizarExtrato();
    expect(await screen.findByText("Aluguel")).toBeInTheDocument();

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    try {
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      expect(screen.queryByLabelText("Buscar conta")).not.toBeInTheDocument();
    } finally {
      menu.remove();
    }

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const busca = await screen.findByLabelText("Buscar conta");
    const radioPagas = screen.getByRole("radio", { name: "Pagas" });
    radioPagas.focus();
    expect(document.activeElement).toBe(radioPagas);

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(busca));
  });

  // INT-EX-: região role="status" do vazio de filtro sempre montada
  it("INT-EX-P8: mantém o p[role=status] de filtro vazio sempre montado no mesmo nó", async () => {
    cenarioPadrao();
    renderizarExtrato();
    expect(await screen.findByText("Aluguel")).toBeInTheDocument();

    const noVazio = screen.getByRole("status", { name: "Resultado dos filtros" });
    expect(noVazio.tagName).toBe("P");
    expect(noVazio.className).toContain("sr-only");
    expect(noVazio.textContent).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Filtrar contas" }));
    fireEvent.change(screen.getByLabelText("Buscar conta"), { target: { value: "inexistente" } });

    await screen.findByText("Nenhuma conta com esses filtros. Use «Limpar tudo»");
    expect(noVazio.textContent).toBe("Nenhuma conta com esses filtros. Use «Limpar tudo»");
    expect(noVazio.className).not.toContain("sr-only");
  });

  // INT-EX-: MesVazio Escolher PDFs com aria-busy e "Importando…" em voo
  it("INT-EX-P9: MesVazio mostra Importando… e aria-busy=true enquanto importação está ocupada", async () => {
    let liberarEscolha!: (val: { cancelado: boolean; caminhos: string[] }) => void;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "scan_list_years") return Promise.resolve(["2026"]);
      if (cmd === "scan_list_months") return Promise.resolve(["OUT"]);
      if (cmd === "scan_month") return Promise.resolve([]);
      if (cmd === "extracao_status") return Promise.resolve({ emAndamento: false, fila: 0 });
      if (cmd === "docs_escolher_arquivos") {
        return new Promise((resolve) => {
          liberarEscolha = resolve;
        });
      }
      return Promise.resolve(null);
    });
    renderizarExtrato();

    const btn = await screen.findByRole("button", { name: "Escolher PDFs" });
    fireEvent.click(btn);

    const btnOcupado = await screen.findByRole("button", { name: "Importando…" });
    expect(btnOcupado).toHaveAttribute("aria-disabled", "true");
    expect(btnOcupado).toHaveAttribute("aria-busy", "true");

    liberarEscolha({ cancelado: true, caminhos: [] });
    await waitFor(() => expect(screen.getByRole("button", { name: "Escolher PDFs" })).not.toHaveAttribute("aria-busy"));
  });
});
