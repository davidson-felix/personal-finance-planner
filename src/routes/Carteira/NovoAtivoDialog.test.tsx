import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao, TipoAtivo, TituloTesouro } from "@/types/domain";
import { NovoAtivoDialog } from "./NovoAtivoDialog";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

let posicoesRetornadas: PosicaoComCotacao[] = [];
let titulosRetornados: TituloTesouro[] = [];
let criarResultado: { ok: boolean; posicoes?: PosicaoComCotacao[]; erro?: string } = { ok: true, posicoes: [] };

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

  posicoesRetornadas = [];
  titulosRetornados = [];
  criarResultado = { ok: true, posicoes: [] };

  invokeCommandMock.mockImplementation(async (cmd: string) => {
    if (cmd === "portfolio_listar") return posicoesRetornadas;
    if (cmd === "portfolio_titulos_tesouro") return titulosRetornados;
    if (cmd === "portfolio_buscar_ativos") return [];
    if (cmd === "portfolio_ativo_criar") return criarResultado;
    return null;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

function criarPosicao(
  id: string,
  ticker: string,
  quantidadeMicros: number,
  precoMedioCentavos: number,
  extra: Partial<PosicaoComCotacao> = {},
): PosicaoComCotacao {
  return {
    id,
    tipo: "acao",
    ticker,
    tickerGlobal: null,
    quantidadeMicros,
    precoMedioCentavos,
    moeda: "BRL",
    precoAtualCentavos: precoMedioCentavos,
    valorAtualCentavos: precoMedioCentavos,
    valorAtualCentavosBrl: precoMedioCentavos,
    lucroPrejuizoCentavosBrl: 0,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
    ...extra,
  };
}

function renderizar(props: {
  tipoInicial?: TipoAtivo;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  posicoes?: PosicaoComCotacao[];
  titulosTesouro?: TituloTesouro[];
  semCachePortfolio?: boolean;
} = {}) {
  const onOpenChange = props.onOpenChange ?? vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (props.posicoes !== undefined) {
    posicoesRetornadas = props.posicoes;
  }
  if (props.titulosTesouro !== undefined) {
    titulosRetornados = props.titulosTesouro;
  }
  if (!props.semCachePortfolio) {
    queryClient.setQueryData(["portfolio"], posicoesRetornadas);
  }
  queryClient.setQueryData(["titulos-tesouro"], titulosRetornados);

  const result = render(
    <QueryClientProvider client={queryClient}>
      <NovoAtivoDialog
        open={props.open ?? true}
        onOpenChange={onOpenChange}
        tipoInicial={props.tipoInicial}
      />
    </QueryClientProvider>,
  );
  return { ...result, onOpenChange, queryClient };
}

describe("NovoAtivoDialog — contrato do IPC portfolio_ativo_criar", () => {
  it("moeda por tipo: USD só em acao_us, etf_us e cripto; BRL nas demais", async () => {
    const user = userEvent.setup();

    // 1. acao_us -> USD
    const { unmount: unmount1 } = renderizar({ tipoInicial: "acao_us" });
    await user.type(screen.getByLabelText("Buscar ativo"), "AAPL");
    await user.type(screen.getByLabelText("Quantidade"), "1");
    await user.type(screen.getByLabelText(/Preço médio/), "150");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ tipo: "acao_us", moeda: "USD" }),
      });
    });
    unmount1();

    // 2. etf_us -> USD
    const { unmount: unmount2 } = renderizar({ tipoInicial: "etf_us" });
    await user.type(screen.getByLabelText("Buscar ativo"), "VOO");
    await user.type(screen.getByLabelText("Quantidade"), "2");
    await user.type(screen.getByLabelText(/Preço médio/), "400");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ tipo: "etf_us", moeda: "USD" }),
      });
    });
    unmount2();

    // 3. cripto -> USD
    const { unmount: unmount3 } = renderizar({ tipoInicial: "cripto" });
    await user.type(screen.getByLabelText("Buscar ativo"), "BTC");
    await user.type(screen.getByLabelText("Quantidade"), "0,1");
    await user.type(screen.getByLabelText(/Preço médio/), "60000");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ tipo: "cripto", moeda: "USD" }),
      });
    });
    unmount3();

    // 4. acao -> BRL
    const { unmount: unmount4 } = renderizar({ tipoInicial: "acao" });
    await user.type(screen.getByLabelText("Buscar ativo"), "PETR4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ tipo: "acao", moeda: "BRL" }),
      });
    });
    unmount4();
  });

  it("tickerGlobal só em BDR/ETF Global e undefined se vazio ou só espaços", async () => {
    const user = userEvent.setup();

    // Em BDR com tickerGlobal vazio -> undefined
    const { unmount: unmount1 } = renderizar({ tipoInicial: "bdr" });
    expect(screen.getByLabelText("Ativo subjacente (opcional)")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Buscar ativo"), "AAPL34");
    await user.type(screen.getByLabelText("Quantidade"), "5");
    await user.type(screen.getByLabelText(/Preço médio/), "50");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ ticker: "AAPL34", tickerGlobal: undefined }),
      });
    });
    unmount1();

    // Em BDR com espaços -> undefined
    const { unmount: unmount2 } = renderizar({ tipoInicial: "bdr" });
    await user.type(screen.getByLabelText("Buscar ativo"), "MSFT34");
    await user.type(screen.getByLabelText("Ativo subjacente (opcional)"), "   ");
    await user.type(screen.getByLabelText("Quantidade"), "5");
    await user.type(screen.getByLabelText(/Preço médio/), "50");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ ticker: "MSFT34", tickerGlobal: undefined }),
      });
    });
    unmount2();

    // Em ETF Global com tickerGlobal preenchido -> valor com trim
    const { unmount: unmount3 } = renderizar({ tipoInicial: "etf_global" });
    await user.type(screen.getByLabelText("Buscar ativo"), "WRLD11");
    await user.type(screen.getByLabelText("Ativo subjacente (opcional)"), "  VT  ");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "100");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ ticker: "WRLD11", tickerGlobal: "VT" }),
      });
    });
    unmount3();

    // Em ação comum -> campo não existe e tickerGlobal é undefined
    const { unmount: unmount4 } = renderizar({ tipoInicial: "acao" });
    expect(screen.queryByLabelText("Ativo subjacente (opcional)")).toBeNull();
    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "60");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ ticker: "VALE3", tickerGlobal: undefined }),
      });
    });
    unmount4();
  });

  it("ticker com espaços é cortado e '0,5' converte para quantidadeMicros 500000", async () => {
    const user = userEvent.setup();
    renderizar({ tipoInicial: "acao" });

    await user.type(screen.getByLabelText("Buscar ativo"), "  BBAS3  ");
    await user.type(screen.getByLabelText("Quantidade"), "0,5");
    await user.type(screen.getByLabelText(/Preço médio/), "28,50");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({
          ticker: "BBAS3",
          quantidadeMicros: 500_000,
          precoMedioCentavos: 2_850,
        }),
      });
    });
  });

  it("preço '0' é aceito; '-1' e 'abc' não chamam o IPC", async () => {
    const user = userEvent.setup();

    // 1. Preço '0' aceito
    const { unmount: unmount1 } = renderizar({ tipoInicial: "acao" });
    await user.type(screen.getByLabelText("Buscar ativo"), "ITUB4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "0");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({ precoMedioCentavos: 0 }),
      });
    });
    unmount1();

    // 2. Preço '-1' recusado sem chamar IPC
    invokeCommandMock.mockClear();
    const { unmount: unmount2 } = renderizar({ tipoInicial: "acao" });
    await user.type(screen.getByLabelText("Buscar ativo"), "ITUB4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "-1");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(screen.getByText("Digite um preço médio válido (pode ser 0).")).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_criar", expect.anything());
    unmount2();

    // 3. Preço 'abc' recusado sem chamar IPC
    invokeCommandMock.mockClear();
    const { unmount: unmount3 } = renderizar({ tipoInicial: "acao" });
    await user.type(screen.getByLabelText("Buscar ativo"), "ITUB4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "abc");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(screen.getByText("Digite um preço médio válido (pode ser 0).")).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_criar", expect.anything());
    unmount3();
  });

  it("Tesouro: ticker do select quando online e '<título> <AAAA-MM-DD>' offline", async () => {
    const user = userEvent.setup();

    // 1. Online: select com títulos
    const titulos: TituloTesouro[] = [
      {
        ticker: "Tesouro Selic 2029",
        titulo: "Tesouro Selic",
        vencimento: "2029-03-01",
      },
    ];
    const { unmount: unmount1 } = renderizar({
      tipoInicial: "tesouro_direto",
      titulosTesouro: titulos,
    });

    const trigger = screen.getByRole("combobox", { name: "Título" });
    await user.click(trigger);
    const item = await screen.findByRole("option", { name: /Tesouro Selic · 01\/03\/2029/ });
    await user.click(item);

    await user.type(screen.getByLabelText("Quantidade"), "1");
    await user.type(screen.getByLabelText(/Preço médio/), "14500,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({
          tipo: "tesouro_direto",
          ticker: "Tesouro Selic 2029",
          moeda: "BRL",
        }),
      });
    });
    unmount1();

    // 2. Offline: campos livres compõem '<título> <AAAA-MM-DD>'
    const { unmount: unmount2 } = renderizar({
      tipoInicial: "tesouro_direto",
      titulosTesouro: [],
    });

    expect(screen.getByText(/Lista de títulos indisponível agora/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Título"), "Tesouro IPCA+");
    await user.type(screen.getByLabelText("Vencimento"), "2035-05-15");
    await user.type(screen.getByLabelText("Quantidade"), "2");
    await user.type(screen.getByLabelText(/Preço médio/), "3200,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_criar", {
        novo: expect.objectContaining({
          tipo: "tesouro_direto",
          ticker: "Tesouro IPCA+ 2035-05-15",
          moeda: "BRL",
        }),
      });
    });
    unmount2();
  });

  it("ok:false mantém o diálogo aberto e mostra a tradução do erro do backend", async () => {
    const user = userEvent.setup();
    criarResultado = { ok: false, erro: "ticker com caractere inválido" };
    const { onOpenChange } = renderizar({ tipoInicial: "acao" });

    await user.type(screen.getByLabelText("Buscar ativo"), "PETR4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    // Diálogo continua aberto (onOpenChange não foi chamado com false)
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    // Erro é traduzido por mensagemErroCarteira
    expect(screen.getByText("Código do ativo com caractere inválido. Use apenas letras e números.")).toBeInTheDocument();
  });
});

describe("NovoAtivoDialog — rolagem e validação acessível por campo", () => {
  it("DialogContent aplica max-h-[85vh] overflow-y-auto overflow-x-clip", () => {
    renderizar();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("max-h-[85vh]", "overflow-y-auto", "overflow-x-clip");
  });

  it("validação marca aria-invalid, aria-describedby e foca somente o campo inválido", async () => {
    const user = userEvent.setup();
    renderizar({ tipoInicial: "acao" });
    const inputAtivo = screen.getByLabelText("Buscar ativo");
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputPreco = screen.getByLabelText(/Preço médio/);
    const btnAdd = screen.getByRole("button", { name: "Adicionar" });

    // 1. Ativo vazio: foca e marca só Ativo; Quantidade e Preço ficam limpos
    await user.click(btnAdd);
    const erroAtivo = screen.getByText("Digite ou escolha o ativo.");
    expect(inputAtivo).toHaveFocus();
    expect(inputAtivo).toHaveAttribute("aria-invalid", "true");
    expect(inputAtivo).toHaveAttribute("aria-describedby", erroAtivo.id);
    expect(inputQtd).not.toHaveAttribute("aria-invalid", "true");
    expect(inputQtd).not.toHaveAttribute("aria-describedby", erroAtivo.id);
    expect(inputPreco).not.toHaveAttribute("aria-invalid", "true");
    expect(inputPreco).not.toHaveAttribute("aria-describedby", erroAtivo.id);

    // 2. Quantidade inválida (com ativo preenchido): foca e marca só Quantidade
    await user.type(inputAtivo, "PETR4");
    await user.type(inputPreco, "30");
    await user.click(btnAdd);
    const erroQtd = screen.getByText("Digite uma quantidade válida, maior que zero.");
    expect(inputQtd).toHaveFocus();
    expect(inputQtd).toHaveAttribute("aria-invalid", "true");
    expect(inputQtd).toHaveAttribute("aria-describedby", erroQtd.id);
    expect(inputAtivo).not.toHaveAttribute("aria-invalid", "true");
    expect(inputPreco).not.toHaveAttribute("aria-invalid", "true");
    expect(inputPreco).not.toHaveAttribute("aria-describedby", erroQtd.id);

    // 3. Preço médio inválido (com quantidade válida): foca e marca só Preço médio
    await user.type(inputQtd, "10");
    await user.clear(inputPreco);
    await user.type(inputPreco, "abc");
    await user.click(btnAdd);
    const erroPreco = screen.getByText("Digite um preço médio válido (pode ser 0).");
    expect(inputPreco).toHaveFocus();
    expect(inputPreco).toHaveAttribute("aria-invalid", "true");
    expect(inputPreco).toHaveAttribute("aria-describedby", erroPreco.id);
    expect(inputQtd).not.toHaveAttribute("aria-invalid", "true");
    expect(inputQtd).not.toHaveAttribute("aria-describedby", erroPreco.id);
  });

  it("Tesouro sem título selecionado marca e foca somente o combobox Título", async () => {
    const user = userEvent.setup();
    renderizar({
      tipoInicial: "tesouro_direto",
      titulosTesouro: [{ ticker: "Tesouro Selic 2029", titulo: "Tesouro Selic", vencimento: "2029-03-01" }],
    });
    const trigger = screen.getByRole("combobox", { name: "Título" });
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputPreco = screen.getByLabelText(/Preço médio/);

    await user.type(inputQtd, "1");
    await user.type(inputPreco, "100");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    const erro = screen.getByText("Escolha o título do Tesouro.");
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-invalid", "true");
    expect(trigger).toHaveAttribute("aria-describedby", erro.id);
    expect(inputQtd).not.toHaveAttribute("aria-invalid", "true");
    expect(inputPreco).not.toHaveAttribute("aria-invalid", "true");
  });
});

describe("NovoAtivoDialog — Desfazer seguro (B2-CAR-2)", () => {
  it("com cache ['portfolio'] ausente, Desfazer remove o ativo novo e nunca o existente mais antigo", async () => {
    const user = userEvent.setup();
    const existente = criarPosicao("id-existente", "PETR4", 10_000_000, 3_000);
    const novo = criarPosicao("id-novo", "VALE3", 10_000_000, 3_000);

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return new Promise(() => {});
      if (cmd === "portfolio_titulos_tesouro") return [];
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") return { ok: true, posicoes: [existente, novo] };
      if (cmd === "portfolio_ativo_remover") return { ok: true, posicoes: [existente] };
      return null;
    });

    renderizar({ tipoInicial: "acao", semCachePortfolio: true });

    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "VALE3 adicionado.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
      );
    });

    const chamada = toastMock.success.mock.calls.find((c: unknown[]) => c[0] === "VALE3 adicionado.");
    await (chamada?.[1] as { action: { onClick: () => Promise<void> } }).action.onClick();

    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_remover", { id: "id-existente" });
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_remover", { id: "id-novo" });
  });

  it("com cache ['portfolio'] ausente e outro lote idêntico na carteira, Desfazer avisa sem remover o existente", async () => {
    const user = userEvent.setup();
    const existente = criarPosicao("id-existente", "VALE3", 10_000_000, 3_000);
    const novo = criarPosicao("id-novo", "VALE3", 10_000_000, 3_000);

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return new Promise(() => {});
      if (cmd === "portfolio_titulos_tesouro") return [];
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") return { ok: true, posicoes: [existente, novo] };
      if (cmd === "portfolio_ativo_remover") return { ok: true, posicoes: [novo] };
      return null;
    });

    renderizar({ tipoInicial: "acao", semCachePortfolio: true });

    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "VALE3 adicionado.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
      );
    });

    const chamada = toastMock.success.mock.calls.find((c: unknown[]) => c[0] === "VALE3 adicionado.");
    await (chamada?.[1] as { action: { onClick: () => Promise<void> } }).action.onClick();

    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_remover", expect.anything());
    expect(toastMock.error).toHaveBeenCalledWith(
      "Não foi possível desfazer. Remova o ativo pela edição.",
      expect.anything(),
    );
  });

  it("se o ativo recém-adicionado já sumiu do cache nos 5 s, Desfazer avisa sem chamar portfolio_ativo_remover", async () => {
    const user = userEvent.setup();
    const existente = criarPosicao("id-existente", "PETR4", 10_000_000, 3_000);
    const novo = criarPosicao("id-novo", "VALE3", 10_000_000, 3_000);

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [existente];
      if (cmd === "portfolio_titulos_tesouro") return [];
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") return { ok: true, posicoes: [existente, novo] };
      if (cmd === "portfolio_ativo_remover") return { ok: false, erro: "ativo não encontrado", posicoes: [existente] };
      return null;
    });

    const { queryClient } = renderizar({ tipoInicial: "acao", posicoes: [existente] });

    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "VALE3 adicionado.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
      );
    });

    // Ativo foi removido ou vendido antes de clicar em Desfazer
    queryClient.setQueryData(["portfolio"], [existente]);

    const chamada = toastMock.success.mock.calls.find((c: unknown[]) => c[0] === "VALE3 adicionado.");
    await (chamada?.[1] as { action: { onClick: () => Promise<void> } }).action.onClick();

    expect(invokeCommandMock).not.toHaveBeenCalledWith("portfolio_ativo_remover", expect.anything());
    expect(toastMock.error).toHaveBeenCalledWith(
      "Esse ativo mudou depois de adicionado. Remova pela edição, se precisar.",
      expect.anything(),
    );
  });
});

describe("NovoAtivoDialog — acessibilidade e interatividade (Lote 2)", () => {
  it("INT-CAR-D1: devolve o foco ao botão gatilho ao fechar com Cancelar/Esc ou após adicionar", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    queryClient.setQueryData(["portfolio"], []);
    queryClient.setQueryData(["titulos-tesouro"], []);

    function Wrapper() {
      const [aberto, setAberto] = useState(false);
      return (
        <QueryClientProvider client={queryClient}>
          <button type="button" onClick={() => setAberto(true)}>
            Cadastrar ativo
          </button>
          {aberto && <NovoAtivoDialog open onOpenChange={setAberto} />}
        </QueryClientProvider>
      );
    }
    render(<Wrapper />);
    const gatilho = screen.getByRole("button", { name: "Cadastrar ativo" });

    gatilho.focus();
    await user.click(gatilho);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(gatilho).toHaveFocus());

    await user.click(gatilho);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(gatilho).toHaveFocus());

    await user.click(gatilho);
    await user.type(await screen.findByLabelText("Buscar ativo"), "PETR4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(gatilho).toHaveFocus());
  });

  it("INT-CAR-D3: erro do servidor associa aria-describedby em todos os campos e some ao editar", async () => {
    const user = userEvent.setup();
    criarResultado = { ok: false, erro: "ticker com caractere inválido" };
    renderizar({ tipoInicial: "acao" });

    const inputAtivo = screen.getByLabelText("Buscar ativo");
    const inputQtd = screen.getByLabelText("Quantidade");
    const inputPreco = screen.getByLabelText(/Preço médio/);

    await user.type(inputAtivo, "PETR4");
    await user.type(inputQtd, "10");
    await user.type(inputPreco, "30");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveAttribute("id", "novo-ativo-erro-servidor");
    expect(inputAtivo).toHaveAttribute("aria-describedby", "novo-ativo-erro-servidor");
    expect(inputQtd).toHaveAttribute("aria-describedby", "novo-ativo-erro-servidor");
    expect(inputPreco).toHaveAttribute("aria-describedby", "novo-ativo-erro-servidor");

    await user.type(inputQtd, "5");
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(inputAtivo).not.toHaveAttribute("aria-describedby");
    expect(inputQtd).not.toHaveAttribute("aria-describedby");
    expect(inputPreco).not.toHaveAttribute("aria-describedby");
  });

  it("INT-CAR-D4: bloqueia fechamento durante envio e expõe aria-busy/aria-disabled somente em voo", async () => {
    const user = userEvent.setup();
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [];
      if (cmd === "portfolio_titulos_tesouro") return [];
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") {
        return new Promise((r) => {
          resolver = r;
        });
      }
      return null;
    });
    const { onOpenChange } = renderizar({ tipoInicial: "acao" });

    const btnEnviar = screen.getByRole("button", { name: "Adicionar" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });

    expect(btnEnviar).not.toHaveAttribute("aria-disabled");
    expect(btnEnviar).not.toHaveAttribute("aria-busy");
    expect(btnCancelar).not.toHaveAttribute("aria-disabled");

    await user.type(screen.getByLabelText("Buscar ativo"), "PETR4");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30");
    await user.click(btnEnviar);

    await waitFor(() => expect(screen.getByRole("button", { name: "Adicionando…" })).toHaveAttribute("aria-busy", "true"));
    expect(screen.getByRole("button", { name: "Adicionando…" })).toHaveAttribute("aria-disabled", "true");
    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");

    await user.click(btnCancelar);
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    resolver({ ok: true, posicoes: [] });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("INT-CAR-D8: com tipoInicial='tesouro_direto' e títulos carregados, foco inicial entra em controle do diálogo", async () => {
    renderizar({
      tipoInicial: "tesouro_direto",
      titulosTesouro: [{ ticker: "Tesouro Selic 2029", titulo: "Tesouro Selic", vencimento: "2029-03-01" }],
    });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(dialog.contains(document.activeElement)).toBe(true);
    });
  });

  it("INT-CAR-D12: rótulo visível do campo de busca coincide com o nome acessível (WCAG 2.5.3)", () => {
    renderizar({ tipoInicial: "acao" });
    const input = screen.getByLabelText("Buscar ativo");
    const label = document.querySelector('label[for="busca-ativo-input"]');
    expect(label?.textContent?.trim()).toBe("Buscar ativo");
    expect(input).toHaveAccessibleName(/^Buscar ativo/);
  });

  it("INT-CAR-D14: Desfazer adição bloqueia reentrada síncrona enquanto remoção está em voo", async () => {
    const user = userEvent.setup();
    const novo = criarPosicao("id-novo", "VALE3", 10_000_000, 3_000);
    let resolverRemover!: (v: unknown) => void;

    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [];
      if (cmd === "portfolio_titulos_tesouro") return [];
      if (cmd === "portfolio_buscar_ativos") return [];
      if (cmd === "portfolio_ativo_criar") return { ok: true, posicoes: [novo] };
      if (cmd === "portfolio_ativo_remover") {
        return new Promise((r) => {
          resolverRemover = r;
        });
      }
      return null;
    });

    renderizar({ tipoInicial: "acao", posicoes: [] });

    await user.type(screen.getByLabelText("Buscar ativo"), "VALE3");
    await user.type(screen.getByLabelText("Quantidade"), "10");
    await user.type(screen.getByLabelText(/Preço médio/), "30,00");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "VALE3 adicionado.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
      );
    });

    const chamada = toastMock.success.mock.calls.find((c: unknown[]) => c[0] === "VALE3 adicionado.");
    const aoDesfazer = (chamada?.[1] as { action: { onClick: () => Promise<void> } }).action.onClick;

    aoDesfazer();
    aoDesfazer();

    await waitFor(() => {
      const chamadasRemover = invokeCommandMock.mock.calls.filter((c) => c[0] === "portfolio_ativo_remover");
      expect(chamadasRemover).toHaveLength(1);
    });

    resolverRemover({ ok: true, posicoes: [] });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Adição desfeita.", expect.anything()));
  });
});
