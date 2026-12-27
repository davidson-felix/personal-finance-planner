import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { Carteira } from "./Carteira";

const { invokeCommandMock, capacidadeAporteMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  capacidadeAporteMock: vi.fn(() => ({ capacidadeAporteCentavos: null as number | null, carregando: false })),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));
vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => capacidadeAporteMock(),
}));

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
  invokeCommandMock.mockImplementation(async (comando: string) => {
    if (comando === "portfolio_listar") return posicoes;
    if (comando === "portfolio_status_b3") return null;
    return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[rota]}>
        <Carteira />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Carteira — classes e cartões", () => {
  beforeEach(() => {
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
    vi.unstubAllGlobals();
    invokeCommandMock.mockReset();
    vi.clearAllMocks();
  });

  it("sem cripto na carteira o cartão Cripto não aparece", async () => {
    renderizar([posicao("PETR4", "acao", 1_000)]);
    await screen.findByText("PETR4");
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cripto/ })).not.toBeInTheDocument();
  });

  it("com cripto o cartão aparece", async () => {
    renderizar([posicao("PETR4", "acao", 1_000), posicao("BTC-USD", "cripto", 3_000)]);
    await screen.findByText("PETR4");
    expect(await screen.findByRole("button", { name: /Cripto/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toBeInTheDocument();
  });

  it("abre na classe pedida na URL ?classe=, com o subtotal da classe", async () => {
    renderizar([posicao("PETR4", "acao", 1_000), posicao("VOO", "etf_us", 3_000)], "/carteira?classe=internacional");
    await screen.findByText("VOO");
    const cartao = screen.getByRole("button", { name: /Internacional/ });
    expect(cartao).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getAllByText("R$ 30,00").length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole("button", { name: "VOO" }));
    expect(screen.getByRole("button", { name: "Editar VOO" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vender VOO" })).toBeInTheDocument();
  });

  it("traduz ?aba= antigo mantendo compatibilidade com links antigos", async () => {
    renderizar([posicao("PETR4", "acao", 1_000), posicao("VOO", "etf_us", 3_000)], "/carteira?aba=internacional");
    await screen.findByText("VOO");
    const cartao = screen.getByRole("button", { name: /Internacional/ });
    expect(cartao).toHaveAttribute("aria-pressed", "true");
  });

  it("erro de carregamento mostra alerta e botão 'Tentar de novo'", async () => {
    invokeCommandMock.mockRejectedValue(new Error("falha de conexão"));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível abrir a carteira. Tente de novo.");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("sugestão com erro mostra alerta e não 'Nenhum aporte'", async () => {
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "calcular_sugestao_aportes") throw new Error("falha ao sugerir");
      return null;
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível calcular o aporte.");
    expect(screen.queryByText(/Nenhum aporte sugerido/)).not.toBeInTheDocument();
  });

  it("falha ao ler o aportado do mês: 'Tentar de novo' refaz essa leitura e a sugestão que também falhou", async () => {
    const refazerAportado = vi.fn();
    capacidadeAporteMock.mockReturnValue({
      capacidadeAporteCentavos: null,
      carregando: false,
      erroAportado: true,
      refazerAportado,
    } as never);
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "calcular_sugestao_aportes") throw new Error("falha ao sugerir");
      return null;
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const aviso = await screen.findByText("Não foi possível ler o que já foi aportado neste mês.");
    expect(screen.queryByText(/Defina a receita em/)).not.toBeInTheDocument();
    const sugestoesAntes = invokeCommandMock.mock.calls.filter(([c]) => c === "calcular_sugestao_aportes").length;

    fireEvent.click(within(aviso.parentElement as HTMLElement).getByRole("button", { name: "Tentar de novo" }));

    expect(refazerAportado).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(invokeCommandMock.mock.calls.filter(([c]) => c === "calcular_sugestao_aportes").length).toBe(sugestoesAntes + 1),
    );
  });

  it("abrir Novo ativo pelo cabeçalho não mostra sugestão de aporte de outra classe", async () => {
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "calcular_sugestao_aportes") {
        return {
          classes: [],
          classePrioritaria: "Renda Fixa",
          valorSugeridoCentavos: 150_000,
        };
      }
      return null;
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Clica no "Novo ativo" pelo menu do cabeçalho
    fireEvent.click(await screen.findByRole("button", { name: "Mais opções" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));

    // O diálogo abre, mas não deve exibir a sugestão de aporte da outra classe
    expect(await screen.findByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
    expect(screen.queryByText(/Aporte sugerido para a classe/)).not.toBeInTheDocument();
  });

  function renderizarComSugestao(posicoes: PosicaoComCotacao[], rota = "/carteira") {
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return posicoes;
      if (comando === "calcular_sugestao_aportes") {
        return { classes: [], classePrioritaria: "Renda Fixa", valorSugeridoCentavos: 150_000 };
      }
      return null;
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[rota]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("'Adicionar' de classe vazia não mostra sugestão de aporte de outra classe", async () => {
    renderizarComSugestao([posicao("PETR4", "acao", 1_000)], "/carteira?classe=renda-fixa");
    // Espera a sugestão chegar (o CTA do aporte só aparece com ela pronta).
    expect(await screen.findByRole("button", { name: /Registrar aporte/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar ativo" }));
    expect(await screen.findByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
    expect(screen.queryByText(/Aporte sugerido para a classe/)).not.toBeInTheDocument();
  });

  it("'Registrar aporte' abre Novo ativo com a sugestão do mês", async () => {
    renderizarComSugestao([posicao("PETR4", "acao", 1_000)]);
    fireEvent.click(await screen.findByRole("button", { name: /Registrar aporte/ }));
    expect(await screen.findByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
    expect(screen.getByText(/Aporte sugerido para a classe/)).toBeInTheDocument();
  });

  it("herói do patrimônio aparece com as posições prontas mesmo com a sugestão pendente", async () => {
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "portfolio_listar") return Promise.resolve([posicao("PETR4", "acao", 123_456)]);
      return new Promise(() => {}); // sugestão nunca chega
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("PETR4");
    const valores = screen.getAllByText("R$ 1.234,56");
    expect(valores.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Investido:")).toBeInTheDocument();
  });

  it("Atualizar cotações pelo menu ⋯ mostra 'Atualizando…' sem derrubar a tela", async () => {
    renderizar([posicao("PETR4", "acao", 1_000)]);
    expect(await screen.findByText("PETR4")).toBeInTheDocument();
    const base = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation(async (comando: string, ...resto: unknown[]) =>
      comando === "portfolio_atualizar_cotacoes" ? new Promise(() => {}) : base(comando, ...resto),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Atualizar cotações" }));
    expect(await screen.findByText("Atualizando…")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Carteira" })).toBeInTheDocument();
  });

  it("depois de remover, o foco vai para o filtro de classe, não para outro botão pressionado da janela", async () => {
    const privacidade = document.createElement("button");
    privacidade.setAttribute("aria-pressed", "true");
    document.body.prepend(privacidade);
    try {
      renderizar([posicao("PETR4", "acao", 1_000), posicao("VALE3", "acao", 2_000)]);
      expect(await screen.findByText("PETR4")).toBeInTheDocument();
      const base = invokeCommandMock.getMockImplementation()!;
      invokeCommandMock.mockImplementation(async (comando: string, ...resto: unknown[]) =>
        comando === "portfolio_ativo_remover" ? { ok: true } : base(comando, ...resto),
      );
      fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
      fireEvent.click(screen.getByRole("button", { name: "Editar PETR4" }));
      fireEvent.click(await screen.findByRole("button", { name: "Remover lançamento errado" }));
      await screen.findByRole("heading", { name: "Remover PETR4?" });
      fireEvent.click(screen.getByRole("button", { name: "Remover" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Todos os ativos" })).toHaveFocus());
    } finally {
      privacidade.remove();
    }
  });

  it("remover só é alcançável via Editar -> 'Remover lançamento errado' -> confirmação", async () => {
    renderizar([posicao("PETR4", "acao", 1_000)]);
    expect(await screen.findByText("PETR4")).toBeInTheDocument();

    // Na tabela não há botão Remover
    expect(screen.queryByRole("button", { name: "Remover PETR4" })).not.toBeInTheDocument();

    // Abre o detalhe e clica em Editar
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
    const botaoEditar = screen.getByRole("button", { name: "Editar PETR4" });
    fireEvent.click(botaoEditar);

    // Diálogo Editar aberto
    expect(await screen.findByRole("heading", { name: "Editar PETR4" })).toBeInTheDocument();

    // Clica no link Remover lançamento errado
    const linkRemover = screen.getByRole("button", { name: "Remover lançamento errado" });
    fireEvent.click(linkRemover);

    // Diálogo de confirmação de remoção aberto
    expect(await screen.findByRole("heading", { name: "Remover PETR4?" })).toBeInTheDocument();
    expect(screen.getByText(/Apaga o ativo da carteira\. Use só para lançamento errado/)).toBeInTheDocument();
  });

  it("estado carregando exibe cabeçalho e N2 com traços, sem texto 'Carregando…' visível", () => {
    invokeCommandMock.mockReturnValue(new Promise(() => {})); // pending forever
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { name: "Carteira" })).toBeInTheDocument();
    expect(screen.getByText("Quanto tenho")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toBeInTheDocument();
    // decisão I-CAR-8 de 14/11/2026: «Carregando…» existe só para leitor de tela (sr-only), nunca solto na vista.
    for (const texto of screen.queryAllByText("Carregando…")) expect(texto).toHaveClass("sr-only");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("carteira vazia exibe mensagem e botão de adicionar primeiro ativo", async () => {
    renderizar([]);
    expect(await screen.findByText("Carteira vazia.")).toBeInTheDocument();
    expect(screen.getByText("Registre o que você já tem para ver patrimônio e alocação.")).toBeInTheDocument();

    const botaoAdicionar = screen.getByRole("button", { name: "Adicionar primeiro ativo" });
    expect(botaoAdicionar).toBeInTheDocument();

    fireEvent.click(botaoAdicionar);
    expect(await screen.findByRole("heading", { name: "Novo ativo" })).toBeInTheDocument();
  });

  it("carteira vazia não mostra as três perguntas nem os cartões, e o aviso mensal da B3 continua no botão", async () => {
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [];
      if (comando === "portfolio_status_b3") {
        return {
          pastaConfigurada: true,
          ultimaImportacao: null,
          avisoMensal: true,
          semVinculo: [],
          incompletos: [],
          rendaFixaAberta: [],
        };
      }
      return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Carteira vazia.")).toBeInTheDocument();
    expect(screen.queryByText("Quanto tenho")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Alocação por classe" })).not.toBeInTheDocument();
    expect(screen.queryByText(/sem cotação/)).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "1 aviso" })).toBeInTheDocument();
  });

  it("com portfolio_status_b3 devolvendo ultimaImportacao, o cabeçalho mostra data e nome do arquivo, e botão chama portfolio_b3_mostrar_arquivo", async () => {
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "portfolio_status_b3") {
        return {
          pastaConfigurada: true,
          ultimaImportacao: {
            arquivoNome: "movimentacao-2026-10-10.xlsx",
            importadoEm: "2026-10-10T17:02:00",
          },
          avisoMensal: false,
          semVinculo: [],
          incompletos: [],
          rendaFixaAberta: [],
        };
      }
      if (comando === "portfolio_b3_mostrar_arquivo") return undefined;
      return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /avisos/i }));
    expect(await screen.findByText(/Última importação: 10\/10 17:02 ·/)).toBeInTheDocument();
    const botaoArquivo = screen.getByRole("button", { name: "movimentacao-2026-10-10.xlsx" });
    expect(botaoArquivo).toBeInTheDocument();
    fireEvent.click(botaoArquivo);
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_b3_mostrar_arquivo"));
  });

  it("ao falhar abrir o arquivo da B3, exibe mensagem amigável sem texto interno de erro nem caminho", async () => {
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "portfolio_status_b3") {
        return {
          pastaConfigurada: true,
          ultimaImportacao: {
            arquivoNome: "movimentacao-2026-10-10.xlsx",
            importadoEm: "2026-10-10T17:02:00",
          },
          avisoMensal: false,
          semVinculo: [],
          incompletos: [],
          rendaFixaAberta: [],
        };
      }
      if (comando === "portfolio_b3_mostrar_arquivo") {
        throw new Error("ERRO_INTERNO C:\\Users\\teste\\Downloads\\movimentacao.xlsx");
      }
      return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /avisos/i }));
    const botaoArquivo = await screen.findByRole("button", { name: "movimentacao-2026-10-10.xlsx" });
    fireEvent.click(botaoArquivo);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Não foi possível abrir o arquivo. Confira se ele ainda está na pasta de onde foi importado.",
        expect.anything(),
      );
    });

    for (const call of vi.mocked(toast.error).mock.calls) {
      expect(String(call[0])).not.toContain("ERRO_INTERNO");
      expect(String(call[0])).not.toContain("C:\\Users");
    }
  });

  it("com statusB3 avisoMensal true a ação de importar aparece no painel de avisos sem destaque bg-cta", async () => {
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "portfolio_status_b3") {
        return {
          pastaConfigurada: true,
          ultimaImportacao: null,
          avisoMensal: true,
          semVinculo: [],
          incompletos: [],
          rendaFixaAberta: [],
        };
      }
      return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /avisos/i }));
    const botaoImportar = await screen.findByRole("button", { name: /Importar da B3/ });
    expect(botaoImportar).toBeInTheDocument();
    expect(botaoImportar).not.toHaveClass("bg-cta");
  });

  it("com statusB3 avisoMensal false o painel de avisos não exibe o aviso mensal de importação", async () => {
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [posicao("PETR4", "acao", 1_000)];
      if (comando === "portfolio_status_b3") {
        return {
          pastaConfigurada: true,
          ultimaImportacao: { arquivoNome: "movimentacao-teste.xlsx", importadoEm: "2026-10-01T09:00:00Z" },
          avisoMensal: false,
          semVinculo: [],
          incompletos: [],
          rendaFixaAberta: [],
        };
      }
      return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /avisos/i }));
    await screen.findByText("movimentacao-teste.xlsx");
    expect(screen.queryByText(/Baixe a Movimentação da B3/)).not.toBeInTheDocument();
  });

  it("campo de busca filtra os ativos sem alterar contagens e totais, e Esc limpa", async () => {
    const p1 = posicao("PETR4", "acao", 20_000);
    const p2 = posicao("VALE3", "acao", 30_000);
    const p3 = { ...posicao("AAPL", "etf_us", 50_000), tickerGlobal: "Apple Inc." };

    renderizar([p1, p2, p3]);

    await screen.findByText("PETR4");
    expect(screen.getByText("Todos os ativos (3)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Ações BR/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Internacional/ })).toBeInTheDocument();

    const campoBusca = screen.getByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    expect(campoBusca).toBeInTheDocument();
    expect(campoBusca).toHaveAttribute("placeholder", "Buscar ativo (ticker ou nome)");

    // Digita "PETR"
    fireEvent.change(campoBusca, { target: { value: "PETR" } });

    // Em Todos os ativos: só PETR4 aparece
    expect(screen.getByText("PETR4")).toBeInTheDocument();
    expect(screen.queryByText("VALE3")).not.toBeInTheDocument();
    expect(screen.queryByText("AAPL")).not.toBeInTheDocument();

    // Totais continuam os da carteira inteira: 200 + 300 + 500 = 1.000,00
    expect(screen.getByText("R$ 1.000,00")).toBeInTheDocument();

    // Troca para o cartão Ações BR: busca mantida
    fireEvent.click(screen.getByRole("button", { name: /Ações BR/ }));
    expect(screen.getByText("PETR4")).toBeInTheDocument();
    expect(screen.queryByText("VALE3")).not.toBeInTheDocument();

    // Troca para o cartão Internacional: nenhum ativo com «PETR»
    fireEvent.click(screen.getByRole("button", { name: /Internacional/ }));
    expect(screen.getByText("Nenhum ativo com «PETR» em Internacional.")).toBeInTheDocument();
    const botaoLimpar = screen.getByRole("button", { name: "Limpar busca" });
    expect(botaoLimpar).toBeInTheDocument();

    // Limpar busca restaura os ativos na classe
    fireEvent.click(botaoLimpar);
    expect(campoBusca).toHaveValue("");
    expect(screen.getByText("AAPL")).toBeInTheDocument();

    // Busca pelo tickerGlobal sem acento e caixa
    fireEvent.change(campoBusca, { target: { value: "apple" } });
    expect(screen.getByText("AAPL")).toBeInTheDocument();

    // Esc limpa e mantém o foco no campo
    campoBusca.focus();
    fireEvent.keyDown(campoBusca, { key: "Escape" });
    expect(campoBusca).toHaveValue("");
    expect(document.activeElement).toBe(campoBusca);

    // Enter não faz nada
    fireEvent.change(campoBusca, { target: { value: "VALE" } });
    fireEvent.keyDown(campoBusca, { key: "Enter" });
    expect(campoBusca).toHaveValue("VALE");
  });

  it("virada de meia-noite invalida portfolio e status-b3", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 9, 10, 23, 59, 55));
      let chamadasListar = 0;
      let chamadasStatusB3 = 0;
      invokeCommandMock.mockImplementation(async (comando: string) => {
        if (comando === "portfolio_listar") {
          chamadasListar++;
          return [posicao("PETR4", "acao", 1_000)];
        }
        if (comando === "portfolio_status_b3") {
          chamadasStatusB3++;
          return {
            pastaConfigurada: true,
            ultimaImportacao: null,
            avisoMensal: false,
            semVinculo: [],
            incompletos: [],
            rendaFixaAberta: [],
          };
        }
        return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
      });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const invalidar = vi.spyOn(queryClient, "invalidateQueries");
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Carteira />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(chamadasListar).toBe(1);
      expect(chamadasStatusB3).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(invalidar).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["portfolio"] }));
      expect(invalidar).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ["portfolio", "status-b3"] }),
        expect.anything(),
      );
      expect(chamadasListar).toBe(2);
      expect(chamadasStatusB3).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("INT-CAR-P4 · erro de portfolio_listar mantém role='alert' só no <p> e Tentar de novo bloqueia reentrada em voo", async () => {
    let resolverSegunda: ((v: PosicaoComCotacao[]) => void) | null = null;
    let tentativas = 0;
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "portfolio_listar") {
        tentativas += 1;
        if (tentativas === 1) return Promise.reject(new Error("falha de conexão"));
        return new Promise<PosicaoComCotacao[]>((resolve) => {
          resolverSegunda = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const alerta = await screen.findByRole("alert");
    expect(alerta.tagName).toBe("P");
    expect(within(alerta).queryByRole("button")).toBeNull();

    const botao = screen.getByRole("button", { name: "Tentar de novo" });
    fireEvent.click(botao);
    fireEvent.click(botao);

    await waitFor(() => expect(tentativas).toBe(2));
    const botaoEmVoo = await screen.findByRole("button", { name: "Tentando…" });
    expect(botaoEmVoo).toHaveAttribute("aria-disabled", "true");
    expect(botaoEmVoo).toHaveAttribute("aria-busy", "true");

    fireEvent.click(botaoEmVoo);
    expect(tentativas).toBe(2);

    await act(async () => {
      resolverSegunda?.([posicao("PETR4", "acao", 1_000)]);
    });
    expect(await screen.findByText("PETR4")).toBeInTheDocument();
  });

  it("INT-CAR-P11 · contador sr-only tem role='status' e InfoCotacoes mantém região role='status' sempre montada", async () => {
    let resolverCotacoes: ((v: unknown) => void) | null = null;
    renderizar([posicao("PETR4", "acao", 1_000), posicao("VALE3", "acao", 2_000)]);

    const contador = await screen.findByText(/Todos os ativos \(2\)/);
    expect(contador).toHaveAttribute("role", "status");
    expect(contador).toHaveAttribute("aria-live", "polite");
    expect(contador).toHaveClass("sr-only");

    const regioesStatus = screen.getAllByRole("status");
    expect(regioesStatus).toHaveLength(2);
    const statusCotacoes = regioesStatus.find((el) => el !== contador);
    expect(statusCotacoes).toBeDefined();
    expect(statusCotacoes).toHaveAttribute("aria-live", "polite");
    expect(statusCotacoes).toHaveTextContent("");

    const campoBusca = screen.getByRole("textbox", { name: "Buscar ativo (ticker ou nome)" });
    fireEvent.change(campoBusca, { target: { value: "PETR" } });
    expect(contador).toHaveTextContent("Todos os ativos (1)");

    const base = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((comando: string, ...resto: unknown[]) => {
      if (comando === "portfolio_atualizar_cotacoes") {
        return new Promise((resolve) => {
          resolverCotacoes = resolve;
        });
      }
      return base(comando, ...resto);
    });

    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Atualizar cotações" }));

    expect(await screen.findByText("Atualizando…")).toBeInTheDocument();
    await waitFor(() => expect(statusCotacoes).toHaveTextContent("Atualizando cotações…"));

    await act(async () => {
      resolverCotacoes?.({ atualizados: 1, falhas: [], posicoes: [posicao("PETR4", "acao", 1_000)] });
    });
    await waitFor(() => expect(statusCotacoes).toHaveTextContent(""));
  });

  it("B-CAR-2: vender a última posição movendo carteira para vazia foca 'Adicionar primeiro ativo' em vez do body", async () => {
    renderizar([posicao("PETR4", "acao", 1_000)]);
    expect(await screen.findByText("PETR4")).toBeInTheDocument();

    const base = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation(async (comando: string, ...resto: unknown[]) => {
      if (comando === "portfolio_ativo_vender") {
        return {
          ok: true,
          erro: null,
          posicoes: [],
          venda: { id: 1, resultadoRealizadoCentavos: 0, resultadoRealizadoCentavosBrl: 0, zerouPosicao: true },
        };
      }
      return base(comando, ...resto);
    });

    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
    fireEvent.click(screen.getByRole("button", { name: "Vender PETR4" }));
    fireEvent.click(await screen.findByRole("button", { name: "Registrar venda" }));

    const adicionarPrimeiro = await screen.findByRole("button", { name: "Adicionar primeiro ativo" });
    await waitFor(() => expect(adicionarPrimeiro).toHaveFocus());
  });

  it("B-CAR-3: desabilita 'Editar metas' no menu ⋯ quando carteira vazia ou com erro e fecha editandoMetas se posições zerarem", async () => {
    // 1. Carteira vazia
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return [];
      if (comando === "portfolio_status_b3") return null;
      return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
    });
    const qcVazia = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const v1 = render(
      <QueryClientProvider client={qcVazia}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Adicionar primeiro ativo" });
    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    const itemVazia = await screen.findByRole("menuitem", { name: "Editar metas" });
    expect(itemVazia).toHaveAttribute("aria-disabled", "true");
    v1.unmount();

    // 2. Erro de leitura
    invokeCommandMock.mockReset();
    invokeCommandMock.mockRejectedValue(new Error("falha de conexão"));
    const qcErro = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const v2 = render(
      <QueryClientProvider client={qcErro}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    const itemErro = await screen.findByRole("menuitem", { name: "Editar metas" });
    expect(itemErro).toHaveAttribute("aria-disabled", "true");
    v2.unmount();

    // 3. Abrindo Editar metas, zerando posições e voltando a ter posição não reabre formulário
    let listaAtual: PosicaoComCotacao[] = [posicao("PETR4", "acao", 1_000)];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return listaAtual;
      if (comando === "portfolio_status_b3") return null;
      if (comando === "portfolio_ativo_remover") {
        listaAtual = [];
        return { ok: true, erro: null, posicoes: [] };
      }
      return {
        classes: [{ classe: "Ações BR", valorAtualCentavosBrl: 1_000, atualBp: 10_000, alvoBp: 10_000, desvioBp: 0 }],
        classePrioritaria: null,
        valorSugeridoCentavos: null,
      };
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/carteira"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("PETR4");
    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
    expect(await screen.findByRole("button", { name: "Salvar metas" })).toBeInTheDocument();

    // Remove a última posição -> zera carteira
    fireEvent.click(screen.getByRole("button", { name: "PETR4" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover PETR4" }));
    await screen.findByRole("heading", { name: "Remover PETR4?" });
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    await screen.findByRole("button", { name: "Adicionar primeiro ativo" });

    // Reaparece uma posição -> formulário de metas deve continuar fechado
    listaAtual = [posicao("VALE3", "acao", 2_000)];
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ["portfolio"] });
    });
    await screen.findByText("VALE3");
    expect(screen.queryByRole("button", { name: "Salvar metas" })).not.toBeInTheDocument();
  });

  it("B-CAR-4: 'Tentar de novo' mostra 'Tentando…' e aria-busy='true' enquanto só refazerAportado está em andamento", async () => {
    let resolverAportado: (() => void) | null = null;
    const refazerAportado = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolverAportado = resolve;
        }),
    );
    capacidadeAporteMock.mockReturnValue({
      capacidadeAporteCentavos: null,
      carregando: false,
      erroAportado: true,
      refazerAportado,
    } as never);
    renderizar([posicao("PETR4", "acao", 1_000)]);

    const aviso = await screen.findByText("Não foi possível ler o que já foi aportado neste mês.");
    const botao = within(aviso.parentElement as HTMLElement).getByRole("button", { name: "Tentar de novo" });
    fireEvent.click(botao);

    expect(refazerAportado).toHaveBeenCalledTimes(1);
    const tentando = await within(aviso.parentElement as HTMLElement).findByRole("button", { name: "Tentando…" });
    expect(tentando).toHaveAttribute("aria-busy", "true");
    expect(tentando).toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      resolverAportado?.();
    });
    await waitFor(() =>
      expect(within(aviso.parentElement as HTMLElement).getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument(),
    );
  });

  it("ao remover última posição de Cripto com meta 0% no filtro Cripto, foco vai a controle seguro e não para document.body", async () => {
    let listaAtual: PosicaoComCotacao[] = [posicao("PETR4", "acao", 1_000), posicao("BTC-USD", "cripto", 2_000)];
    invokeCommandMock.mockImplementation(async (comando: string) => {
      if (comando === "portfolio_listar") return listaAtual;
      if (comando === "portfolio_status_b3") return null;
      if (comando === "portfolio_ativo_remover") {
        listaAtual = [posicao("PETR4", "acao", 1_000)];
        return { ok: true, erro: null, posicoes: listaAtual };
      }
      return {
        classes: [
          { classe: "Ações BR", valorAtualCentavosBrl: 1_000, atualBp: 10_000, alvoBp: 10_000, desvioBp: 0 },
          { classe: "Cripto", valorAtualCentavosBrl: 0, atualBp: 0, alvoBp: 0, desvioBp: 0 },
        ],
        classePrioritaria: null,
        valorSugeridoCentavos: null,
      };
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/carteira?classe=cripto"]}>
          <Carteira />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("BTC-USD");
    fireEvent.click(screen.getByRole("button", { name: "BTC-USD" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover BTC-USD" }));
    await screen.findByRole("heading", { name: "Remover BTC-USD?" });
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));

    await waitFor(() => expect(screen.queryByText("BTC-USD")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(screen.getByRole("button", { name: "Todos os ativos" })).toHaveFocus();
  });
});
