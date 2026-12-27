import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao, StatusB3 } from "@/types/domain";
import { PainelAvisosCarteira } from "./AvisosCarteira";
import { Carteira } from "./Carteira";

// Botão e painel de avisos pela fiação real da Carteira (o wrapper AvisosCarteira, só dos testes, saiu).

const { invokeCommandMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => ({
    capacidadeAporteCentavos: null,
    saldoNaContaCentavos: null,
    carregando: false,
  }),
}));

const STATUS_LIMPO: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [],
  incompletos: [],
  rendaFixaAberta: [],
};

const PENDENCIA = {
  ativoChave: "k1",
  produtoB3: "Ativo 1",
  classeB3: "Ações",
  quantidadeMicros: 1000,
  custoCentavos: 1000,
  sugestoes: [],
};

function posicao(ticker: string, comCotacao = true): PosicaoComCotacao {
  const valor = comCotacao ? 1_000 : null;
  return {
    id: ticker,
    tipo: "acao",
    ticker,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: 1_000,
    moeda: "BRL",
    precoAtualCentavos: valor,
    valorAtualCentavos: valor,
    valorAtualCentavosBrl: valor,
    lucroPrejuizoCentavosBrl: comCotacao ? 0 : null,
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

function renderizar({
  statusB3 = STATUS_LIMPO,
  semCotacao = 0,
}: { statusB3?: StatusB3 | null; semCotacao?: number } = {}) {
  const posicoes = [posicao("PETR4"), ...Array.from({ length: semCotacao }, (_, i) => posicao(`SEM${i}`, false))];
  invokeCommandMock.mockImplementation(async (comando: string) => {
    if (comando === "portfolio_listar") return posicoes;
    if (comando === "portfolio_status_b3") return statusB3;
    if (comando === "portfolio_atualizar_cotacoes") return new Promise(() => {});
    return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
  });
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/carteira"]}>
        <Carteira />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Carteira — botão e painel de avisos", () => {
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
    // A Missão do mês grava os passos vistos no localStorage.
    localStorage.clear();
  });

  it("sem avisos: botão cinza com rótulo 'Sem avisos' e painel fechado por padrão", async () => {
    renderizar();
    const botao = await screen.findByRole("button", { name: "Sem avisos" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(botao.className).toContain("text-fg-muted");
    expect(screen.queryByRole("region", { name: "Avisos da carteira" })).not.toBeInTheDocument();
  });

  it("com avisos: botão em tom âmbar com contagem exata batendo com listarAvisosCarteira", async () => {
    renderizar({
      statusB3: { ...STATUS_LIMPO, avisoMensal: true, semVinculo: [PENDENCIA] },
      semCotacao: 2,
    });
    // avisoMensal (1) + semVinculo (1) + semCotacao (1) = 3 avisos
    const botao = await screen.findByRole("button", { name: "3 avisos" });
    expect(botao.className).toContain("text-warning");
    expect(botao.className).toContain("border-warning/40");
  });

  it("clicar no botão abre o painel inline com a lista de avisos", async () => {
    renderizar({ semCotacao: 1 });
    const botao = await screen.findByRole("button", { name: "1 aviso" });
    fireEvent.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Avisos da carteira" })).toBeInTheDocument();
    expect(screen.getByText("1 sem cotação, fora do total")).toBeInTheDocument();
  });

  it("ativo sem cotação aparece no painel e Atualizar dispara a atualização das cotações", async () => {
    renderizar({ semCotacao: 2 });
    fireEvent.click(await screen.findByRole("button", { name: "1 aviso" }));
    expect(screen.getByText("2 sem cotação, fora do total")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar cotações" }));
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_atualizar_cotacoes"));
  });

  it("Esc fecha o painel e devolve o foco ao botão", async () => {
    const user = userEvent.setup();
    renderizar({ semCotacao: 1 });
    const botao = await screen.findByRole("button", { name: "1 aviso" });
    await user.click(botao);
    expect(screen.getByRole("region", { name: "Avisos da carteira" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Avisos da carteira" })).not.toBeInTheDocument();
    expect(botao).toHaveFocus();
  });

  it("pendências e renda fixa da B3 juntas: Resolver abre uma lista de pendências só, e só sob o aviso clicado", async () => {
    renderizar({
      statusB3: {
        ...STATUS_LIMPO,
        semVinculo: [PENDENCIA],
        rendaFixaAberta: [{ ativoChave: "CDB:X", produtoB3: "CDB - X", custoCentavos: 100000 }],
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "2 avisos" }));
    const [resolverPendencias] = screen.getAllByRole("button", { name: "Resolver" });
    fireEvent.click(resolverPendencias);

    expect(screen.getAllByRole("region", { name: "Pendências da B3" })).toHaveLength(1);
    expect(resolverPendencias).toHaveAttribute("aria-expanded", "true");
    const outro = screen.getAllByRole("button", { name: "Resolver" });
    expect(outro).toHaveLength(1);
    expect(outro[0]).toHaveAttribute("aria-expanded", "false");
  });

  it("pendências abertas pelo aviso fecham pelo Recolher do aviso", async () => {
    renderizar({ statusB3: { ...STATUS_LIMPO, semVinculo: [PENDENCIA] } });
    fireEvent.click(await screen.findByRole("button", { name: "1 aviso" }));
    fireEvent.click(screen.getByRole("button", { name: "Resolver" }));
    const recolher = screen.getByRole("button", { name: "Recolher" });
    expect(recolher).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Pendências da B3" })).toBeInTheDocument();

    fireEvent.click(recolher);
    expect(screen.queryByRole("region", { name: "Pendências da B3" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Resolver" })).toHaveAttribute("aria-expanded", "false");
  });

  it("Esc num campo das pendências da B3 não fecha o painel nem perde o rascunho", async () => {
    renderizar({ statusB3: { ...STATUS_LIMPO, semVinculo: [PENDENCIA] } });
    fireEvent.click(await screen.findByRole("button", { name: "1 aviso" }));
    fireEvent.click(screen.getByRole("button", { name: "Resolver" }));
    // Campo dentro da lista de pendências (os da B3 só aparecem ao escolher uma sugestão).
    const campo = document.createElement("input");
    screen.getByRole("region", { name: "Pendências da B3" }).appendChild(campo);
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.getByRole("region", { name: "Avisos da carteira" })).toBeInTheDocument();
  });

  it("Esc com o menu ⋯ aberto fecha só o menu e deixa o painel aberto", async () => {
    const user = userEvent.setup();
    renderizar({ semCotacao: 1 });
    await user.click(await screen.findByRole("button", { name: "1 aviso" }));
    await user.click(screen.getByRole("button", { name: "Mais opções" }));
    await screen.findByRole("menu");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Avisos da carteira" })).toBeInTheDocument();
  });

  it("Esc numa caixa de seleção do painel fecha o painel (não há rascunho a proteger)", async () => {
    renderizar({ statusB3: { ...STATUS_LIMPO, semVinculo: [PENDENCIA] } });
    fireEvent.click(await screen.findByRole("button", { name: "1 aviso" }));
    const caixa = document.createElement("input");
    caixa.type = "checkbox";
    screen.getByRole("region", { name: "Avisos da carteira" }).appendChild(caixa);
    fireEvent.keyDown(caixa, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Avisos da carteira" })).not.toBeInTheDocument();
  });

  it("cotação que passa de 24 h vira aviso na hora, junto com o rótulo do cabeçalho", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const agora = new Date(2026, 9, 27, 12, 0, 0);
      vi.setSystemTime(agora);
      const quaseUmDia = new Date(agora.getTime() - 24 * 60 * 60_000 + 60_000).toISOString();
      invokeCommandMock.mockImplementation(async (comando: string) => {
        if (comando === "portfolio_listar") return [{ ...posicao("PETR4"), cotacaoObtidaEm: quaseUmDia }];
        if (comando === "portfolio_status_b3") return STATUS_LIMPO;
        return { classes: [], classePrioritaria: null, valorSugeridoCentavos: null };
      });
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Carteira />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByRole("button", { name: "Sem avisos" });

      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      expect(screen.getByText("cotações há 1 dia")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "1 aviso" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // O aviso do mês só existe com avisoMensal ligado.
  it.each([
    ["status da B3 ainda sem resposta", null],
    ["avisoMensal desligado", { ...STATUS_LIMPO, avisoMensal: false }],
  ])("%s: nenhum aviso da Movimentação da B3", async (_caso, statusB3) => {
    renderizar({ statusB3 });
    fireEvent.click(await screen.findByRole("button", { name: "Sem avisos" }));
    expect(screen.queryByText("Baixe a Movimentação da B3 do mês")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Abrir Área do Investidor" })).not.toBeInTheDocument();
  });

  it("aviso mensal exibe o período, o link da Área do Investidor e o Importar da B3", async () => {
    renderizar({ statusB3: { ...STATUS_LIMPO, avisoMensal: true } });
    fireEvent.click(await screen.findByRole("button", { name: "1 aviso" }));
    expect(screen.getByText("Baixe a Movimentação da B3 do mês")).toBeInTheDocument();
    expect(screen.getByText(/período: dia 1º do mês passado até hoje/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Abrir Área do Investidor" });
    expect(link).toHaveAttribute("href", "https://www.investidor.b3.com.br");
    fireEvent.click(screen.getByRole("button", { name: "Importar da B3" }));
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_importar_b3_escolher"));
  });

  it("última importação exibe data/hora e nome do arquivo no painel", async () => {
    renderizar({
      statusB3: {
        ...STATUS_LIMPO,
        ultimaImportacao: { arquivoNome: "movimentacao-2026.xlsx", importadoEm: "2026-10-25T14:30:00Z" },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Sem avisos" }));
    expect(await screen.findByText(/Última importação:/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "movimentacao-2026.xlsx" })).toBeInTheDocument();
  });

  it("clicar em Resolver renderiza PendenciasB3 já aberto dentro do painel", async () => {
    renderizar({
      statusB3: { ...STATUS_LIMPO, semVinculo: [{ ...PENDENCIA, ativoChave: "TEST3", produtoB3: "Ações Teste" }] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "1 aviso" }));
    expect(screen.getByText("1 ativo da B3 para resolver")).toBeInTheDocument();
    // Pendências não visíveis antes de clicar em Resolver
    expect(screen.queryByText(/Achei Ações Teste na B3/)).not.toBeInTheDocument();

    const btnResolver = screen.getByRole("button", { name: "Resolver" });
    fireEvent.click(btnResolver);

    // Agora está aberto sem cabeçalho resumido duplicado
    expect(screen.getByText(/Achei Ações Teste na B3/)).toBeInTheDocument();
    expect(btnResolver).toHaveTextContent("Recolher");
  });

  it("B2-CAR-10: Esc não fecha PainelAvisosCarteira quando existe [role='menu'] ou [role='listbox'] aberto", () => {
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <div role="menu" />
        <PainelAvisosCarteira
          avisos={[]}
          statusB3={STATUS_LIMPO}
          onAtualizarCotacoes={vi.fn()}
          atualizandoCotacoes={false}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    unmount();

    const { unmount: unmount2 } = render(
      <QueryClientProvider client={qc}>
        <div role="listbox" />
        <PainelAvisosCarteira
          avisos={[]}
          statusB3={STATUS_LIMPO}
          onAtualizarCotacoes={vi.fn()}
          atualizandoCotacoes={false}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    unmount2();
  });

  it("INT-CAR-P7 · Esc com IME, repeat ou em elemento contentEditable não fecha PainelAvisosCarteira", () => {
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PainelAvisosCarteira
          avisos={[]}
          statusB3={STATUS_LIMPO}
          onAtualizarCotacoes={vi.fn()}
          atualizandoCotacoes={false}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );

    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(window, { key: "Escape", repeat: true });
    expect(onClose).not.toHaveBeenCalled();

    const editavel = document.createElement("div");
    editavel.contentEditable = "true";
    document.body.appendChild(editavel);
    try {
      fireEvent.keyDown(editavel, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      editavel.remove();
    }
  });

  it("INT-CAR-P8 · duplo clique rápido no arquivo da última importação B3 dispara 1 IPC com aria-disabled e aria-busy", async () => {
    let resolverArquivo: (() => void) | null = null;
    renderizar({
      statusB3: {
        ...STATUS_LIMPO,
        ultimaImportacao: { arquivoNome: "movimentacao-2026.xlsx", importadoEm: "2026-10-25T14:30:00Z" },
      },
    });
    const base = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((comando: string, ...resto: unknown[]) => {
      if (comando === "portfolio_b3_mostrar_arquivo") {
        return new Promise<void>((resolve) => {
          resolverArquivo = resolve;
        });
      }
      return base(comando, ...resto);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Sem avisos" }));
    const botaoArquivo = screen.getByRole("button", { name: "movimentacao-2026.xlsx" });
    fireEvent.click(botaoArquivo);
    fireEvent.click(botaoArquivo);

    await waitFor(() =>
      expect(invokeCommandMock.mock.calls.filter(([c]) => c === "portfolio_b3_mostrar_arquivo")).toHaveLength(1),
    );
    expect(botaoArquivo).toHaveAttribute("aria-disabled", "true");
    expect(botaoArquivo).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolverArquivo?.();
    });
  });

  it("INT-CAR-P9 · botões em voo no painel de avisos usam nome acessível 'Atualizando… cotações' / aria-busy e menu ⋯ desabilita itens em voo", async () => {
    renderizar({
      semCotacao: 1,
      statusB3: { ...STATUS_LIMPO, avisoMensal: true },
    });
    const base = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((comando: string, ...resto: unknown[]) => {
      if (comando === "portfolio_importar_b3_escolher") return new Promise(() => {});
      return base(comando, ...resto);
    });

    fireEvent.click(await screen.findByRole("button", { name: "2 avisos" }));
    fireEvent.click(screen.getByRole("button", { name: "Atualizar cotações" }));

    const btnAtualizando = await screen.findByRole("button", { name: "Atualizando… cotações" });
    expect(btnAtualizando).toHaveAttribute("aria-busy", "true");
    expect(btnAtualizando).toHaveAttribute("aria-disabled", "true");
    expect(btnAtualizando).toHaveTextContent("Atualizando…");

    fireEvent.click(screen.getByRole("button", { name: "Importar da B3" }));
    const btnImportando = await screen.findByRole("button", { name: "Importando…" });
    expect(btnImportando).toHaveAttribute("aria-busy", "true");
    expect(btnImportando).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    const itemAtualizar = await screen.findByRole("menuitem", { name: "Atualizar cotações" });
    const itemImportar = await screen.findByRole("menuitem", { name: /Importar da B3/ });
    expect(itemAtualizar).toHaveAttribute("aria-disabled", "true");
    expect(itemImportar).toHaveAttribute("aria-disabled", "true");
  });

  it("revisor · Esc já consumido (defaultPrevented) não fecha PainelAvisosCarteira e zerar B3 mantém foco no painel", async () => {
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const avisoB3 = {
      id: "b3-pendencias",
      texto: "1 ativo da B3 sem vínculo",
      acao: "resolver-b3" as const,
    };
    const statusComPendencia: StatusB3 = {
      ...STATUS_LIMPO,
      semVinculo: [
        {
          ativoChave: "PETR4",
          produtoB3: "PETR4",
          classeB3: "acao",
          quantidadeMicros: 1_000_000,
          custoCentavos: 10_000,
          sugestoes: [{ id: "1", ticker: "PETR4" }],
        },
      ],
    };

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <PainelAvisosCarteira
          avisos={[avisoB3]}
          statusB3={statusComPendencia}
          onAtualizarCotacoes={vi.fn()}
          atualizandoCotacoes={false}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );

    const eventoPrevented = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    eventoPrevented.preventDefault();
    window.dispatchEvent(eventoPrevented);
    expect(onClose).not.toHaveBeenCalled();

    const btnResolver = screen.getByRole("button", { name: "Resolver" });
    fireEvent.click(btnResolver);
    const btnLigar = screen.getByRole("button", { name: "Ligar" });
    btnLigar.focus();
    expect(btnLigar).toHaveFocus();

    rerender(
      <QueryClientProvider client={qc}>
        <PainelAvisosCarteira
          avisos={[]}
          statusB3={STATUS_LIMPO}
          onAtualizarCotacoes={vi.fn()}
          atualizandoCotacoes={false}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );

    const painel = document.getElementById("painel-avisos-carteira");
    await waitFor(() => expect(painel).toHaveFocus());
  });
});
