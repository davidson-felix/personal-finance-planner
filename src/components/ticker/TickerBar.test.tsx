import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TickerDados, TickerItem } from "@/hooks/useTicker";
import { TickerBar } from "./TickerBar";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

function renderBar(dados: TickerDados) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
    if (comando === "ticker_dados") return Promise.resolve(dados);
    return Promise.reject(new Error(`comando inesperado: ${comando}`));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TickerBar />
    </QueryClientProvider>,
  );
}

describe("TickerBar", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const DOLAR: TickerItem = {
    rotulo: "Dólar",
    valorCentavos: 500_00,
    lote: 1,
    unidade: "R$",
    fonteNome: "Banco Central do Brasil (PTAX)",
    fonteUrl: "https://www.bcb.gov.br/estabilidadefinanceira/historicocotacoes",
    obtidoEm: "2026-09-22T10:00:00Z",
  };

  it("nunca mostra item sem obtidoEm — AuditoriaFonte não teria proveniência pra exibir", async () => {
    renderBar({
      obtidoEm: "2026-09-22T10:00:00Z",
      itens: [
        { rotulo: "Dólar", valorCentavos: 500_00, lote: 1, unidade: "R$", fonteNome: null, fonteUrl: null, obtidoEm: null },
      ],
    });
    await screen.findByRole("button", { name: /ocultar cotações/i });
    expect(screen.queryByText("Dólar")).not.toBeInTheDocument();
  });

  it("passar o mouse não abre nada — a auditoria é por clique", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
    const item = (await screen.findAllByRole("button", { name: /Dólar/ }))[0];

    fireEvent.mouseEnter(item);

    expect(screen.queryByText("Banco Central do Brasil (PTAX)")).not.toBeInTheDocument();
    expect(screen.getAllByText("Dólar").length).toBeGreaterThan(0);
  });

  it("moeda abaixo de R$ 1,00 aparece em lote, nunca R$ 0,00", async () => {
    const peso = { ...DOLAR, rotulo: "Peso Argentino", valorCentavos: 337, lote: 1_000, fonteNome: "AwesomeAPI (câmbio)" };
    const iene = { ...DOLAR, rotulo: "Iene", valorCentavos: 330, lote: 100 };
    const guarani = { ...DOLAR, rotulo: "Guarani", valorCentavos: 130, lote: 10_000 };
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [peso, iene, guarani] });

    expect((await screen.findAllByText(/^1\.000 = R\$\s3,37$/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^100 = R\$\s3,30$/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^10\.000 = R\$\s1,30$/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/R\$\s0,00/)).not.toBeInTheDocument();
  });

  it("mostra todos os itens com proveniência em trilha duplicada, sem o limite de 3", async () => {
    const euro = { ...DOLAR, rotulo: "Euro", valorCentavos: 600_00 };
    const bitcoin = { ...DOLAR, rotulo: "Bitcoin", valorCentavos: 600_000_00 };
    const iene = { ...DOLAR, rotulo: "Iene", valorCentavos: 330, lote: 100 };
    const libra = { ...DOLAR, rotulo: "Libra", valorCentavos: 700_00 };
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [iene, libra, bitcoin, euro, DOLAR] });

    await screen.findAllByRole("button", { name: /Dólar/ });
    // A trilha tem duas cópias para emendar o laço, mas o leitor de tela e o Tab só veem a primeira.
    expect(screen.getAllByRole("button", { name: /Euro/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Bitcoin/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Iene/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Libra/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Libra/, hidden: true })).toHaveLength(2);
    // A cópia passa pela faixa metade do tempo: fora do Tab, mas o mouse ainda abre a fonte (sem `inert`).
    const [, copiaLibra] = screen.getAllByRole("button", { name: /Libra/, hidden: true });
    expect(copiaLibra.closest("[inert]")).toBeNull();
    expect(copiaLibra).toHaveAttribute("tabindex", "-1");
    fireEvent.click(copiaLibra);
    expect(await screen.findByText(/Libra ·/)).toBeInTheDocument();
    expect(screen.getByTestId("ticker-trilha")).toBeInTheDocument();
  });

  it("clicar numa cotação mostra fonte, domínio visível, link oficial e pausa a rolagem", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [{ ...DOLAR, variacaoBps: 31 }] });
    const item = (await screen.findAllByRole("button", { name: /Dólar/ }))[0];

    fireEvent.click(item);

    expect(await screen.findByText("Banco Central do Brasil (PTAX)")).toBeInTheDocument();
    expect(screen.getByText("bcb.gov.br")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /abrir fonte oficial/i })).toHaveAttribute("href", DOLAR.fonteUrl);
    expect(screen.getByTestId("ticker-trilha")).toHaveStyle({ animationPlayState: "paused" });
  });

  it("alta: variação verde sóbria com sinal de mais, sem seta, lida pelo leitor de tela", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [{ ...DOLAR, variacaoBps: 41 }] });
    const [variacao] = await screen.findAllByLabelText("subiu 0,41% desde o fechamento anterior");
    expect(variacao).toHaveTextContent("+0,41%");
    expect(variacao).toHaveClass("text-pos-sobria");
    expect(variacao.querySelector("svg")).toBeNull();
  });

  it("queda: variação coral sóbria com sinal de menos, sem seta", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [{ ...DOLAR, variacaoBps: -123 }] });
    const [variacao] = await screen.findAllByLabelText("caiu 1,23% desde o fechamento anterior");
    expect(variacao).toHaveTextContent("−1,23%");
    expect(variacao).toHaveClass("text-coral-sobria");
    expect(variacao.querySelector("svg")).toBeNull();
  });

  it("estável: sem seta nem cor, só 0,00%", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [{ ...DOLAR, variacaoBps: 0 }] });
    const [variacao] = await screen.findAllByLabelText("estável desde o fechamento anterior");
    expect(variacao).toHaveTextContent("0,00%");
    expect(variacao).toHaveClass("text-fg-muted");
    expect(variacao.querySelector("svg")).toBeNull();
  });

  // decisão D-VG-16 + T2 HD: SVG inline nitidíssimo com shape-rendering="geometricPrecision" e IDs isolados entre clones
  it("item com marcador BRL e USD renderiza SVG inline HD sem img e com IDs isolados entre clones", async () => {
    const petr4: TickerItem = {
      ...DOLAR,
      rotulo: "PETR4",
      marcador: "BRL",
      valorCentavos: 3_800,
    };
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [petr4, DOLAR] });
    const botoesDolar = await screen.findAllByRole("button", { name: /Dólar/, hidden: true });
    expect(botoesDolar).toHaveLength(2);
    expect(botoesDolar[0].querySelector("img")).toBeNull();

    const svg1 = botoesDolar[0].querySelector("svg");
    const svg2 = botoesDolar[1].querySelector("svg");
    expect(svg1).not.toBeNull();
    expect(svg2).not.toBeNull();
    expect(svg1).toHaveAttribute("shape-rendering", "geometricPrecision");

    const id1 = svg1!.querySelector("[id]")?.getAttribute("id");
    const id2 = svg2!.querySelector("[id]")?.getAttribute("id");
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);

    const [botaoPetr4] = screen.getAllByRole("button", { name: /PETR4/ });
    expect(botaoPetr4.querySelector('[data-marcador="BRL"] svg')).not.toBeNull();
  });

  it("SELIC e CDI exibem % a.a., marcador BRL e links oficiais BCB/B3 na auditoria", async () => {
    const selic: TickerItem = {
      rotulo: "SELIC",
      valorCentavos: 1_175,
      lote: 1,
      unidade: "% a.a.",
      fonteNome: "Banco Central do Brasil",
      fonteUrl: "https://www.bcb.gov.br/controleinflacao/taxaselic",
      obtidoEm: "2026-12-03T12:00:00Z",
      variacaoBps: 0,
      marcador: "BRL",
    };
    const cdi: TickerItem = {
      rotulo: "CDI",
      valorCentavos: 1_165,
      lote: 1,
      unidade: "% a.a.",
      fonteNome: "B3 (Taxa DI)",
      fonteUrl: "https://www.b3.com.br/pt_br/market-data-e-indices/indices/indices-de-segmentos-e-setoriais/di/",
      obtidoEm: "2026-12-03T12:00:00Z",
      variacaoBps: 0,
      marcador: "BRL",
    };
    renderBar({ obtidoEm: "2026-12-03T12:00:00Z", itens: [selic, cdi] });
    const [btnSelic] = await screen.findAllByRole("button", { name: /SELIC/ });
    expect(btnSelic).toHaveTextContent("11,75 % a.a.");
    fireEvent.click(btnSelic);
    expect(await screen.findByText("Banco Central do Brasil")).toBeInTheDocument();
    expect(screen.getByText("bcb.gov.br")).toBeInTheDocument();
  });

  it("sem fechamento anterior não inventa variação", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [{ ...DOLAR, variacaoBps: null }] });
    await screen.findAllByRole("button", { name: /Dólar/ });
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("trilha T2 usa duração suave de 38 s e viewport com fade lateral .t2-viewport", async () => {
    const euro = { ...DOLAR, rotulo: "Euro", valorCentavos: 600_00 };
    const { container } = renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR, euro] });

    const trilha = await screen.findByTestId("ticker-trilha");
    expect(trilha.style.animationDuration).toBe("38s");
    expect(trilha).toHaveClass("t2-track");
    expect(container.querySelector(".t2-viewport")).toBeInTheDocument();
  });

  it("botão Pausar/Rodar pausa e retoma a trilha", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
    const trilha = await screen.findByTestId("ticker-trilha");
    const btnPausar = screen.getByRole("button", { name: "Pausar" });
    expect(btnPausar).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(btnPausar);
    const btnRodar = screen.getByRole("button", { name: "Rodar" });
    expect(btnRodar).toHaveAttribute("aria-pressed", "true");
    expect(trilha).toHaveClass("paused");
    expect(trilha).toHaveStyle({ animationPlayState: "paused" });

    fireEvent.click(btnRodar);
    expect(screen.getByRole("button", { name: "Pausar" })).toHaveAttribute("aria-pressed", "false");
    expect(trilha).not.toHaveClass("paused");
  });

  it("letreiro no estilo da maquete: sem selo nem losango, região Cotações", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
    await screen.findAllByRole("button", { name: /Dólar/ });

    expect(screen.getByRole("region", { name: "Cotações" })).toBeInTheDocument();
    expect(screen.queryByText("◆")).toBeNull();
    expect(screen.queryByText("Cotações")).toBeNull();
  });

  it("falha ao ocultar cotações reverte preferência e exibe erro ao usuário", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
      if (comando === "ticker_preferencia_definir") return Promise.reject(new Error("erro ao gravar"));
      if (comando === "ticker_dados") return Promise.resolve({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TickerBar />
      </QueryClientProvider>,
    );

    const ocultar = await screen.findByRole("button", { name: /ocultar cotações/i });
    fireEvent.click(ocultar);

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringMatching(/Não foi possível salvar a preferência.*erro ao gravar/),
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    expect(await screen.findByRole("region", { name: "Cotações" })).toBeInTheDocument();
  });

  it("INT-CSC-P5: trilha pausa em focus-within e respeita prefers-reduced-motion", async () => {
    const { container } = renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
    const trilha = await screen.findByTestId("ticker-trilha");

    expect(trilha.className).toContain("focus-within:[animation-play-state:paused]");
    expect(trilha.className).toContain("motion-reduce:[animation-name:none]");
    expect(trilha.className).toContain("motion-reduce:flex-wrap");

    const conteinerTrilha = container.querySelector(".min-w-0.flex-1.overflow-hidden");
    expect(conteinerTrilha).toBeInTheDocument();
    expect(conteinerTrilha?.className).not.toContain("overflow-x-auto");

    const [, copia] = screen.getAllByRole("button", { name: /Dólar/, hidden: true });
    expect(copia.parentElement?.className).toContain("motion-reduce:hidden");
  });

  it("INT-CSC-P9: auditoria tem diálogo nomeado, botão expõe aria-haspopup/expanded e clique na 2ª cópia não foca dentro de aria-hidden", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
    const principal = (await screen.findAllByRole("button", { name: /Dólar/ }))[0];

    expect(principal).toHaveAttribute("aria-haspopup", "dialog");
    expect(principal).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(principal);
    expect(await screen.findByRole("dialog", { name: /Dólar/ })).toBeInTheDocument();
    expect(principal).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(principal).toHaveAttribute("aria-expanded", "false");

    const [, copia] = screen.getAllByRole("button", { name: /Dólar/, hidden: true });
    const mouseDownCancelado = !fireEvent.mouseDown(copia);
    expect(mouseDownCancelado).toBe(true);
    fireEvent.click(copia);
    expect(await screen.findByRole("dialog", { name: /Dólar/ })).toBeInTheDocument();
    expect((document.activeElement as HTMLElement | null)?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it("INT-CSC-P10: botão Ocultar cotações tem focus-visible, oferece Desfazer e devolve foco para <main>", async () => {
    const successSpy = vi.spyOn(toast, "success").mockImplementation(() => "toast-ticker");
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
      if (comando === "ticker_preferencia_definir") return Promise.resolve();
      if (comando === "ticker_dados") return Promise.resolve({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <main>Conteúdo</main>
        <TickerBar />
      </QueryClientProvider>,
    );

    const ocultar = await screen.findByRole("button", { name: /ocultar cotações/i });
    expect(ocultar.className).toContain("min-h-6");
    expect(ocultar.className).toContain("focus-visible:ring-2");
    expect(ocultar.className).toContain("focus-visible:ring-focus");
    expect(ocultar.className).toContain("focus-visible:outline-none");

    const itemCotacao = (await screen.findAllByRole("button", { name: /Dólar/ }))[0];
    expect(itemCotacao.className).toContain("min-h-6");
    expect(itemCotacao.className).toContain("focus-visible:ring-focus");

    ocultar.focus();
    fireEvent.click(ocultar);

    await waitFor(() =>
      expect(successSpy).toHaveBeenCalledWith(
        "Cotações ocultadas.",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Desfazer" }),
        }),
      ),
    );
    expect(document.querySelector("main")).toHaveFocus();
  });

  it("REV-REACT-5: move foco para <main> imediatamente ao clicar Ocultar antes da mutação otimista terminar", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
      if (comando === "ticker_preferencia_definir") return new Promise(() => {});
      if (comando === "ticker_dados") return Promise.resolve({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <main>Conteúdo</main>
        <TickerBar />
      </QueryClientProvider>,
    );

    const ocultar = await screen.findByRole("button", { name: /ocultar cotações/i });
    ocultar.focus();
    fireEvent.click(ocultar);

    expect(document.querySelector("main")).toHaveFocus();
  });

  it("INT-CSC-P11: carregamento expõe role=\"status\" e falha em ticker_dados expõe role=\"alert\"", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
      if (comando === "ticker_dados") return new Promise(() => {});
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc1}>
        <TickerBar />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("status")).toHaveTextContent("Carregando cotações…");
    unmount();

    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
      if (comando === "ticker_dados") return Promise.reject(new Error("sem rede"));
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc2}>
        <TickerBar />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar as cotações");
  });

  it("(T2 HD) faixa usa border-hairline, bg-bg-window e controles Pausar e Ocultar", async () => {
    renderBar({ obtidoEm: "2026-09-22T10:00:00Z", itens: [DOLAR] });
    const regiao = await screen.findByRole("region", { name: "Cotações" });
    expect(regiao).toHaveClass("border-hairline", "bg-bg-window");
    expect(screen.getByRole("button", { name: "Pausar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ocultar cotações/i })).toHaveTextContent("Ocultar");
  });
});
