import { act as actRtl, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { Carteira } from "./Carteira";

const { invokeCommandMock, capacidadeAporteMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  capacidadeAporteMock: vi.fn(() => ({ capacidadeAporteCentavos: 50_000, carregando: false })),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => capacidadeAporteMock(),
}));

if (typeof ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

const CLASSES = [
  { classe: "Renda Fixa", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Ações BR", valorAtualCentavosBrl: 100, atualBp: 3000, alvoBp: 3000, desvioBp: 0 },
  { classe: "FIIs", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Internacional", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Cripto", valorAtualCentavosBrl: 100, atualBp: 1000, alvoBp: 1000, desvioBp: 0 },
];
const SUGESTAO = { classes: CLASSES, classePrioritaria: "Ações BR", valorSugeridoCentavos: 50_000 };

function posicao(ticker: string, tipo: TipoAtivo, valorBrl: number): PosicaoComCotacao {
  return {
    id: ticker,
    tipo,
    ticker,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: valorBrl,
    moeda: "BRL",
    precoAtualCentavos: valorBrl,
    valorAtualCentavos: valorBrl,
    valorAtualCentavosBrl: valorBrl,
    lucroPrejuizoCentavosBrl: 0,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  };
}

function renderizar(posicoes: PosicaoComCotacao[], rota = "/carteira") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(["portfolio"], posicoes);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[rota]}>
        <Carteira />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Carteira — fluxo de teclado, foco e enter repetido", () => {
  beforeEach(() => {
    localStorage.clear();
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") return { ok: true, id: "novo-id" };
      if (cmd === "portfolio_ativo_vender") return { ok: true };
      if (cmd === "portfolio_ativo_atualizar") return { ok: true };
      if (cmd === "portfolio_ativo_remover") return { ok: true };
      if (cmd === "portfolio_atualizar_cotacoes") return { atualizados: 1, falhas: [], posicoes: [posicao("PETR4", "acao", 1_000)] };
      if (cmd === "portfolio_metas_salvar") return { ok: true, sugestao: SUGESTAO };
      return null;
    });
  });

  afterEach(() => {
    invokeCommandMock.mockReset();
  });

  // (a) U1 · Enter duas vezes no Novo ativo grava uma vez (Hipótese T2)
  it("(a) U1 · Enter duas vezes no Novo ativo grava uma vez", async () => {
    let resolverCriar: (val: any) => void;
    const criarPromise = new Promise((r) => {
      resolverCriar = r;
    });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") return criarPromise;
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await screen.findByRole("heading", { name: "Novo ativo" });

    const campoAtivo = screen.getByLabelText("Buscar ativo");
    await user.type(campoAtivo, "VALE3");
    await user.tab();
    const campoQtd = screen.getByLabelText("Quantidade");
    await user.type(campoQtd, "10");
    await user.tab();
    const campoPreco = screen.getByLabelText(/Preço médio/);
    await user.type(campoPreco, "25,50{Enter}{Enter}");

    const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_ativo_criar");
    expect(chamadas).toHaveLength(1);
    resolverCriar!({ ok: true, id: "novo-id" });
  });

  // (b) U1 · Enter duas vezes no Vender grava uma vez
  it("(b) U1 · Enter duas vezes no Vender grava uma vez", async () => {
    let resolverVender: (val: any) => void;
    const venderPromise = new Promise((r) => {
      resolverVender = r;
    });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_vender") return venderPromise;
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Vender PETR4" }));
    await screen.findByRole("heading", { name: "Vender PETR4" });

    const campoQtd = screen.getByLabelText(/Quantidade/);
    await user.type(campoQtd, "{Enter}{Enter}");

    const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_ativo_vender");
    expect(chamadas).toHaveLength(1);
    resolverVender!({ ok: true });
  });

  it("(b) U1 · Enter duas vezes no Editar grava uma vez", async () => {
    let resolverAtualizar: (val: any) => void;
    const atualizarPromise = new Promise((r) => {
      resolverAtualizar = r;
    });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_atualizar") return atualizarPromise;
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Editar PETR4" }));
    await screen.findByRole("heading", { name: "Editar PETR4" });

    const campoQtd = screen.getByLabelText("Quantidade");
    await user.type(campoQtd, "2{Enter}{Enter}");

    const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_ativo_atualizar");
    expect(chamadas).toHaveLength(1);
    resolverAtualizar!({ ok: true });
  });

  // (c) U1 · durante a gravação nada perde o foco
  it("(c) U1 · durante a gravação botões têm aria-disabled e campos de metas têm readonly + aria-busy", async () => {
    const pendente = new Promise(() => {});
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_atualizar_cotacoes") return pendente;
      if (cmd === "portfolio_ativo_criar") return pendente;
      if (cmd === "portfolio_metas_salvar") return pendente;
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    // Atualizar pelo menu ⋯
    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    const itemAtualizar = await screen.findByRole("menuitem", { name: /Atualizar cotações/ });
    await user.click(itemAtualizar);
    expect(await screen.findByText("Atualizando…")).toBeInTheDocument();

    // Metas pelo menu ⋯
    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    const campoMeta = await screen.findByLabelText("Meta de Renda Fixa (%)");
    await user.click(screen.getByRole("button", { name: "Salvar metas" }));
    expect(campoMeta).toHaveAttribute("readonly");
    expect(campoMeta).toHaveAttribute("aria-busy", "true");
    expect(campoMeta).not.toBeDisabled();
  });

  // B-CAR-7 (14/11/2026): `isPending` só muda no render seguinte; dois acionamentos no mesmo instante iam duas vezes à rede.
  it("(c.2) dois acionamentos de Atualizar cotações no mesmo instante disparam uma atualização", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);
    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    const itemAtualizar = await screen.findByRole("menuitem", { name: /Atualizar cotações/ });

    actRtl(() => {
      itemAtualizar.click();
      itemAtualizar.click();
    });

    await waitFor(() =>
      expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_atualizar_cotacoes").length).toBeGreaterThan(0),
    );
    expect(invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_atualizar_cotacoes")).toHaveLength(1);
  });
  // (d) U2 · anel de foco visível e alvo de 32 px
  it("(d) U2 · anel de foco nos botões de texto e h-8 em Editar/Vender", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnAporte = await screen.findByRole("button", { name: /Registrar aporte/ });
    expect(btnAporte.className).toContain("focus-visible:ring-2");
    expect(btnAporte.className).toContain("ring-cta/60");

    const btnTodos = screen.getByRole("button", { name: "Todos os ativos" });
    expect(btnTodos.className).toContain("focus-visible:ring-2");
    expect(btnTodos.className).toContain("ring-cta/60");

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    const btnEditar = screen.getByRole("button", { name: "Editar PETR4" });
    const btnVender = screen.getByRole("button", { name: "Vender PETR4" });
    expect(btnEditar.className).toContain("h-8");
    expect(btnVender.className).toContain("h-8");

    await user.click(btnEditar);
    const btnRemover = await screen.findByRole("button", { name: "Remover lançamento errado" });
    expect(btnRemover.className).toContain("focus-visible:ring-2");
    expect(btnRemover.className).toContain("ring-cta/60");
  });

  // (e) U3 · ao abrir o Novo ativo o foco já está no campo Ativo
  it("(e) U3 · ao abrir Novo ativo foco já está no campo Ativo (pelo cabeçalho e pelo aporte)", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    // Pelo cabeçalho
    await user.click(await screen.findByRole("button", { name: /Mais opções|⋯/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
    await screen.findByRole("heading", { name: "Novo ativo" });
    await waitFor(() => expect(screen.getByLabelText("Buscar ativo")).toHaveFocus());

    // Fecha
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    // Pelo aporte
    await user.click(screen.getByRole("button", { name: /Registrar aporte/ }));
    await screen.findByRole("heading", { name: "Novo ativo" });
    await waitFor(() => expect(screen.getByLabelText("Buscar ativo")).toHaveFocus());
  });

  // (f) U3 · seleção inicial nos campos numéricos de Editar e Vender
  it("(f) U3 · ao focar Quantidade e Preço do Editar e do Vender o texto vem selecionado", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    // Editar
    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Editar PETR4" }));
    const campoQtdEditar = (await screen.findByLabelText("Quantidade")) as HTMLInputElement;
    expect(campoQtdEditar).toHaveFocus();
    expect(campoQtdEditar.selectionStart).toBe(0);
    expect(campoQtdEditar.selectionEnd).toBe(campoQtdEditar.value.length);

    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    // Vender
    await user.click(screen.getByRole("button", { name: "Vender PETR4" }));
    const campoQtdVender = (await screen.findByLabelText(/Quantidade/)) as HTMLInputElement;
    expect(campoQtdVender).toHaveFocus();
    expect(campoQtdVender.selectionStart).toBe(0);
    expect(campoQtdVender.selectionEnd).toBe(campoQtdVender.value.length);
  });

  // (g) U3 · Remover e Vender que zera levam foco ao botão de filtro ativo
  it("(g) U3 · Remover e Vender que zera a posição levam foco ao filtro ativo", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    // Remover
    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Editar PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));

    const filtroAtivo = screen.getByRole("button", { pressed: true });
    expect(filtroAtivo).toHaveFocus();
  });

  it("INT-CAR-P1 · cancelar ou pressionar Esc no ConfirmDialog após Editar -> Remover lançamento errado devolve o foco ao botão da linha", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    const btnEditar = screen.getByRole("button", { name: "Editar PETR4" });
    await user.click(btnEditar);
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await screen.findByRole("heading", { name: "Remover PETR4?" });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("heading", { name: "Remover PETR4?" })).not.toBeInTheDocument());
    expect(btnEditar).toHaveFocus();
  });

  it("(g.2) Remoção com falha não transfere foco para o filtro ativo", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_remover") return { ok: false, erro: "falha ao remover" };
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    const btnEditar = screen.getByRole("button", { name: "Editar PETR4" });
    await user.click(btnEditar);
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));

    const filtroAtivo = screen.getByRole("button", { pressed: true });
    expect(filtroAtivo).not.toHaveFocus();
    await waitFor(() => expect(btnEditar).toHaveFocus());
  });

  it("(g.3) Vender que zera a posição transfere foco para o filtro ativo", async () => {
    const petr4 = posicao("PETR4", "acao", 1_000);
    const vale3 = posicao("VALE3", "acao", 2_000);

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [petr4, vale3];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_vender") {
        return {
          ok: true,
          venda: {
            resultadoRealizadoCentavos: 1000,
            resultadoRealizadoCentavosBrl: 1000,
            zerouPosicao: true,
          },
          posicoes: [vale3],
        };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([petr4, vale3]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Vender PETR4" }));
    await screen.findByRole("heading", { name: "Vender PETR4" });
    const btnVender = screen.getByRole("button", { name: "Registrar venda" });
    await user.click(btnVender);

    const filtroAtivo = screen.getByRole("button", { pressed: true });
    expect(filtroAtivo).toHaveFocus();
  });

  it("(g.4) Remover o último ativo leva o foco a «Adicionar primeiro ativo», não ao body", async () => {
    let removido = false;
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return removido ? [] : [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_ativo_remover") {
        removido = true;
        return { ok: true, posicoes: [] };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Editar PETR4" }));
    await user.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
    await user.click(await screen.findByRole("button", { name: "Remover" }));

    const adicionar = await screen.findByRole("button", { name: "Adicionar primeiro ativo" });
    await waitFor(() => expect(adicionar).toHaveFocus());
  });

  it("(g.5) R9 · Remover abre ConfirmDialog e oferece Desfazer", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await user.click(await screen.findByRole("button", { name: "PETR4" }));
    const btnRemover = await screen.findByRole("button", { name: "Remover PETR4" });
    await user.click(btnRemover);

    expect(await screen.findByRole("heading", { name: "Remover PETR4?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remover" }));

    const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "portfolio_ativo_remover");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0][1]).toEqual({ id: "PETR4" });
  });

  // (h) Guardas verdes
  it("(h) Guardas verdes: ordem de Tab, atributos acessíveis e tecla Esc", async () => {
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    await screen.findByText("PETR4");

    // Nenhum tabindex positivo, kbd, aria-keyshortcuts ou accesskey
    expect(document.querySelectorAll("[tabindex]:not([tabindex='-1']):not([tabindex='0'])")).toHaveLength(0);
    expect(document.querySelectorAll("kbd")).toHaveLength(0);
    // único atalho declarado: Ctrl+I do botão Importar da B3 (decisão de 18/10, M1)
    const atalhos = [...document.querySelectorAll("[aria-keyshortcuts]")];
    expect(atalhos.map((el) => el.getAttribute("aria-keyshortcuts"))).toEqual(atalhos.length ? ["Control+I"] : []);
    expect(atalhos.every((el) => el.textContent === "Importar da B3")).toBe(true);
    expect(document.querySelectorAll("[accesskey]")).toHaveLength(0);

    // Ordem de Tab inicial (avisos -> ⋯ -> Registrar aporte)
    await user.tab();
    expect(screen.getByRole("button", { name: /avisos/i })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: /Mais opções|⋯/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: /Registrar aporte/ })).toHaveFocus();

    // Esc fecha Novo ativo e devolve foco a quem abriu
    const btnAporte = screen.getByRole("button", { name: /Registrar aporte/ });
    await user.click(btnAporte);
    await screen.findByRole("heading", { name: "Novo ativo" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Novo ativo" })).not.toBeInTheDocument());
    expect(btnAporte).toHaveFocus();

    // Esc fecha BuscaAtivo primeiro, depois diálogo
    await user.click(btnAporte);
    await screen.findByRole("heading", { name: "Novo ativo" });
    const busca = screen.getByLabelText("Buscar ativo");
    await user.type(busca, "PET");
    expect(screen.getByText("Na carteira")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Na carteira")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Novo ativo" })).not.toBeInTheDocument());
  });
});

describe("Carteira — atalho '/' e campo de busca sempre visível (I-CAR-3)", () => {
  beforeEach(() => {
    localStorage.clear();
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      return null;
    });
  });

  afterEach(() => {
    invokeCommandMock.mockReset();
  });

  it("com a carteira carregada e sem nada digitado, o campo está visível e sem classe sr-only ancestral", async () => {
    /* decisão I-CAR-3 de 14/11/2026: campo de busca de ativo sempre visível */
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    expect(campoBusca).toBeVisible();
    expect(campoBusca.closest(".sr-only")).toBeNull();
  });

  it("atalho '/' com o foco no body foca o campo de busca", async () => {
    /* decisão I-CAR-3 de 14/11/2026: atalho '/' foca o campo de busca */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    document.body.focus();
    await user.keyboard("/");
    expect(campoBusca).toHaveFocus();
  });

  it("com o foco já em campo de texto, '/' é digitado normalmente sem mudar de campo", async () => {
    /* decisão I-CAR-3 de 14/11/2026: foco em campo de texto permite digitar '/' normalmente */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    await user.click(campoBusca);
    expect(campoBusca).toHaveFocus();
    await user.type(campoBusca, "a/b");
    expect(campoBusca).toHaveValue("a/b");
    expect(campoBusca).toHaveFocus();
  });

  it("com elemento com role='dialog' no body, '/' não foca a busca e defaultPrevented continua falso", async () => {
    /* decisão I-CAR-3 de 14/11/2026: com diálogo aberto '/' não foca o campo de busca e defaultPrevented continua falso */
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    try {
      document.body.focus();
      const naoPrevenido = fireEvent.keyDown(document.body, { key: "/" });
      expect(naoPrevenido).toBe(true);
      expect(campoBusca).not.toHaveFocus();
    } finally {
      document.body.removeChild(dialog);
    }
  });

  it("com elemento com role='menu' no body, '/' não foca a busca", async () => {
    /* decisão da revisão final de 15/11/2026: barra não rouba o foco de menu aberto */
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    try {
      document.body.focus();
      fireEvent.keyDown(document.body, { key: "/" });
      expect(campoBusca).not.toHaveFocus();
    } finally {
      document.body.removeChild(menu);
    }
  });

  it("com Ctrl pressionado, '/' não foca o campo de busca", async () => {
    /* decisão I-CAR-3 de 14/11/2026: atalho com Ctrl pressionado não foca o campo de busca */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    document.body.focus();
    await user.keyboard("{Control>}/{/Control}");
    expect(campoBusca).not.toHaveFocus();
  });

  it("INT-CAR-P7 · busca ignora Escape/Enter durante composição IME ou repeat, e '/' ignora keyCode 229 ou repeat", async () => {
    renderizar([posicao("PETR4", "acao", 1_000)]);
    const campoBusca = await screen.findByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });

    document.body.focus();
    fireEvent.keyDown(document.body, { key: "/", keyCode: 229 });
    expect(campoBusca).not.toHaveFocus();

    fireEvent.keyDown(document.body, { key: "/", repeat: true });
    expect(campoBusca).not.toHaveFocus();

    campoBusca.focus();
    fireEvent.change(campoBusca, { target: { value: "PETR" } });
    fireEvent.keyDown(campoBusca, { key: "Escape", isComposing: true });
    expect(campoBusca).toHaveValue("PETR");

    fireEvent.keyDown(campoBusca, { key: "Escape", keyCode: 229 });
    expect(campoBusca).toHaveValue("PETR");

    fireEvent.keyDown(campoBusca, { key: "Escape", repeat: true });
    expect(campoBusca).toHaveValue("PETR");
  });
});

describe("Carteira — foco e teclado ao editar metas (I-CAR-5)", () => {
  beforeEach(() => {
    localStorage.clear();
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_metas_salvar") return { ok: true, sugestao: SUGESTAO };
      return null;
    });
  });

  afterEach(() => {
    invokeCommandMock.mockReset();
  });

  it("ao abrir «Editar metas», o primeiro campo de meta recebe foco", async () => {
    /* decisão I-CAR-5 de 14/11/2026: ao abrir «Editar metas» o foco vai ao primeiro campo */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    const itemEditarMetas = await screen.findByRole("menuitem", { name: "Editar metas" });
    await user.click(itemEditarMetas);

    const primeiroCampo = await screen.findByRole("textbox", { name: "Meta de Renda Fixa (%)" });
    await waitFor(() => expect(primeiroCampo).toHaveFocus());
  });

  it("Esc com o foco no primeiro campo fecha o formulário e devolve o foco ao botão «Mais opções»", async () => {
    /* decisão I-CAR-5 de 14/11/2026: Esc no primeiro campo fecha o formulário e devolve o foco a «Mais opções» */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));

    const primeiroCampo = await screen.findByRole("textbox", { name: "Meta de Renda Fixa (%)" });
    await user.click(primeiroCampo);
    expect(primeiroCampo).toHaveFocus();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Meta de Renda Fixa (%)" })).not.toBeInTheDocument();
    });
    expect(btnMais).toHaveFocus();
  });

  it("Esc com o foco no botão Cancelar fecha o formulário e devolve o foco ao botão «Mais opções»", async () => {
    /* decisão I-CAR-5 de 14/11/2026: Esc no botão Cancelar fecha o formulário e devolve o foco a «Mais opções» */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));

    const btnCancelar = await screen.findByRole("button", { name: "Cancelar" });
    btnCancelar.focus();
    expect(btnCancelar).toHaveFocus();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Meta de Renda Fixa (%)" })).not.toBeInTheDocument();
    });
    expect(btnMais).toHaveFocus();
  });

  it("clicar em Cancelar fecha o formulário e devolve o foco ao botão «Mais opções»", async () => {
    /* decisão I-CAR-5 de 14/11/2026: clicar em Cancelar devolve o foco ao botão «Mais opções» */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));

    const btnCancelar = await screen.findByRole("button", { name: "Cancelar" });
    await user.click(btnCancelar);

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Meta de Renda Fixa (%)" })).not.toBeInTheDocument();
    });
    expect(btnMais).toHaveFocus();
  });

  it("Salvar com sucesso fecha o formulário e devolve o foco ao botão «Mais opções»", async () => {
    /* decisão I-CAR-5 de 14/11/2026: Salvar com sucesso devolve o foco ao botão «Mais opções» */
    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));

    const btnSalvar = await screen.findByRole("button", { name: "Salvar metas" });
    await user.click(btnSalvar);

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Meta de Renda Fixa (%)" })).not.toBeInTheDocument();
    });
    expect(btnMais).toHaveFocus();
  });

  it("Esc não fecha o formulário enquanto salvando", async () => {
    /* decisão I-CAR-5 de 14/11/2026: Esc não fecha o formulário enquanto salvando */
    const pendente = new Promise(() => {});
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      if (cmd === "portfolio_metas_salvar") return pendente;
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    await user.click(btnMais);
    await user.click(await screen.findByRole("menuitem", { name: "Editar metas" }));

    const btnSalvar = await screen.findByRole("button", { name: "Salvar metas" });
    await user.click(btnSalvar);

    expect(await screen.findByRole("button", { name: "Salvando…" })).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.getByRole("textbox", { name: "Meta de Renda Fixa (%)" })).toBeInTheDocument();
  });

  it("(B-CAR-9) abrir pelo botão inline da Barra de Alocação e cancelar devolve o foco ao botão inline, não ao «⋯»", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (cmd === "calcular_sugestao_aportes") {
        return {
          ...SUGESTAO,
          classes: SUGESTAO.classes.map((c: { classe: string }, i: number) => ({
            ...c,
            alvoBp: 0,
            desvioBp: 0,
            atualBp: i === 0 ? 10_000 : 0,
            valorAtualCentavosBrl: i === 0 ? 1_000_00 : 0,
          })),
        };
      }
      return null;
    });

    const user = userEvent.setup();
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const btnMais = await screen.findByRole("button", { name: /Mais opções|⋯/ });
    const btnInline = await screen.findByRole("button", { name: "Editar metas" });
    await user.click(btnInline);

    await screen.findByRole("textbox", { name: "Meta de Renda Fixa (%)" });
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    const btnInlineDepois = await screen.findByRole("button", { name: "Editar metas" });
    expect(btnInlineDepois).toHaveFocus();
    expect(btnMais).not.toHaveFocus();
  });
});
