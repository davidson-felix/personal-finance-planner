import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TickerDados, TickerItem } from "@/hooks/useTicker";
import { definirOculto, estaOculto } from "@/lib/privacidade";
import { marcarDesbloqueado } from "@/lib/trava";
import { AppShell } from "./AppShell";
import appShellFonte from "./AppShell.tsx?raw";

const { invokeCommandMock, startDraggingMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  startDraggingMock: vi.fn(async () => {}),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    minimize: async () => {},
    toggleMaximize: async () => {},
    close: async () => {},
    startDragging: startDraggingMock,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/hooks/useIconTheme", () => ({ useIconThemeRead: () => ({ data: "silver" }) }));

const ITENS_12: TickerItem[] = [
  { rotulo: "Dólar", valorCentavos: 500_00, lote: 1, unidade: "R$", fonteNome: "BCB", fonteUrl: "https://bcb", obtidoEm: "2026-09-22T10:00:00Z", marcador: "USD", variacaoBps: 25 },
  { rotulo: "Euro", valorCentavos: 600_00, lote: 1, unidade: "R$", fonteNome: "BCB", fonteUrl: "https://bcb", obtidoEm: "2026-09-22T10:00:00Z", marcador: "EUR", variacaoBps: -10 },
  { rotulo: "Bitcoin", valorCentavos: 600000_00, lote: 1, unidade: "US$", fonteNome: "Yahoo", fonteUrl: "https://yahoo", obtidoEm: "2026-09-22T10:00:00Z", marcador: "BTC", variacaoBps: 150 },
  { rotulo: "Ibovespa", valorCentavos: 130000_00, lote: 1, unidade: "pts", fonteNome: "B3", fonteUrl: "https://b3", obtidoEm: "2026-09-22T10:00:00Z", marcador: "BRL", variacaoBps: 50 },
  { rotulo: "S&P 500", valorCentavos: 5000_00, lote: 1, unidade: "pts", fonteNome: "Yahoo", fonteUrl: "https://yahoo", obtidoEm: "2026-09-22T10:00:00Z", marcador: "USD", variacaoBps: 10 },
  { rotulo: "Nasdaq", valorCentavos: 18000_00, lote: 1, unidade: "pts", fonteNome: "Yahoo", fonteUrl: "https://yahoo", obtidoEm: "2026-09-22T10:00:00Z", marcador: "USD", variacaoBps: -20 },
  { rotulo: "Dow Jones", valorCentavos: 40000_00, lote: 1, unidade: "pts", fonteNome: "Yahoo", fonteUrl: "https://yahoo", obtidoEm: "2026-09-22T10:00:00Z", marcador: "USD", variacaoBps: 5 },
  { rotulo: "Ouro", valorCentavos: 2500_00, lote: 1, unidade: "US$", fonteNome: "Yahoo", fonteUrl: "https://yahoo", obtidoEm: "2026-09-22T10:00:00Z", marcador: "XAU", variacaoBps: 0 },
  { rotulo: "Libra", valorCentavos: 700_00, lote: 1, unidade: "R$", fonteNome: "BCB", fonteUrl: "https://bcb", obtidoEm: "2026-09-22T10:00:00Z", marcador: "GBP", variacaoBps: 12 },
  { rotulo: "PETR4", valorCentavos: 38_00, lote: 1, unidade: "R$", fonteNome: "B3", fonteUrl: "https://b3", obtidoEm: "2026-09-22T10:00:00Z", marcador: "BRL", variacaoBps: -45 },
  { rotulo: "VALE3", valorCentavos: 62_00, lote: 1, unidade: "R$", fonteNome: "B3", fonteUrl: "https://b3", obtidoEm: "2026-09-22T10:00:00Z", marcador: "BRL", variacaoBps: 30 },
  { rotulo: "AAPL", valorCentavos: 230_00, lote: 1, unidade: "US$", fonteNome: "Yahoo", fonteUrl: "https://yahoo", obtidoEm: "2026-09-22T10:00:00Z", marcador: "USD", variacaoBps: 80 },
];

function renderShell(visivel: boolean, itens: TickerItem[] = ITENS_12) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "ticker_preferencia_ler") return Promise.resolve(visivel);
    if (comando === "ticker_dados") return Promise.resolve({ obtidoEm: "2026-09-22T10:00:00Z", itens } satisfies TickerDados);
    if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: new Date().toISOString() });
    if (comando === "protecao_status") return Promise.resolve(null);
    if (comando === "scan_list_years" || comando === "scan_list_months") return Promise.resolve([]);
    return Promise.resolve(null);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <AppShell />,
        children: [{ index: true, element: <div>Conteúdo da rota</div> }],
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

async function renderShellPronto(visivel: boolean, itens: TickerItem[] = ITENS_12) {
  const view = renderShell(visivel, itens);
  await screen.findByRole("navigation", { name: "Abas" });
  return view;
}

describe("AppShell · guardião 8b estilo 5", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
    definirOculto(false);
    invokeCommandMock.mockReset();
  });

  it("com a preferência ligada e 12 itens, a barra mostra a região «Cotações», 12 botões de cotação acessíveis (a cópia do laço fica fora do Tab), um SVG inline por item e o contêiner com .t2-viewport", async () => {
    const { container } = renderShell(true, ITENS_12);

    // Região acessível «Cotações»
    expect(await screen.findByRole("region", { name: "Cotações" })).toBeInTheDocument();

    // 12 botões acessíveis; a trilha visual tem 24 (duplicada para o laço sem salto)
    const botoes = screen.getAllByRole("button", { name: /Dólar|Euro|Bitcoin|Ibovespa|S&P|Nasdaq|Dow|Ouro|Libra|PETR4|VALE3|AAPL/ });
    expect(botoes).toHaveLength(12);
    // A segunda cópia da trilha existe só para o laço visual: fora do Tab e do leitor de tela, mas clicável.
    expect(screen.getAllByRole("button", { name: /PETR4/, hidden: true })).toHaveLength(2);

    // Um SVG inline por item
    const svgs = container.querySelectorAll("[data-marcador] svg");
    expect(svgs).toHaveLength(24);

    // Contêiner com .t2-viewport e overflow-hidden
    const conteinerTrilha = container.querySelector(".t2-viewport.min-w-0.flex-1.overflow-hidden");
    expect(conteinerTrilha).toBeInTheDocument();
  });

  it("com a preferência desligada, nada da barra de cotações aparece", async () => {
    renderShell(false, ITENS_12);

    expect(screen.queryByText("Cotações")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /ocultar cotações/i })).not.toBeInTheDocument();
  });
});

describe("AppShell · atalho Ctrl+K", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
    definirOculto(false);
    invokeCommandMock.mockReset();
  });

  it("Ctrl+K abre a central de comandos quando não há diálogo aberto", async () => {
    await renderShellPronto(false);
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();

    const evento = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evento);
    });

    expect(await screen.findByRole("dialog", { name: "Central de Comandos" })).toBeInTheDocument();
    expect(evento.defaultPrevented).toBe(true);
  });

  it("Ctrl+K fecha a central de comandos quando ela já está aberta", async () => {
    await renderShellPronto(false);
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();

    // 1o Ctrl+K abre
    const evAbrir = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evAbrir);
    });
    expect(await screen.findByRole("dialog", { name: "Central de Comandos" })).toBeInTheDocument();

    // 2o Ctrl+K fecha
    const evFechar = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evFechar);
    });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
    expect(evFechar.defaultPrevented).toBe(true);
  });

  it("Ctrl+K não abre quando há [role=\"dialog\"] aberto", async () => {
    await renderShellPronto(false);
    const dialogo = document.createElement("div");
    dialogo.setAttribute("role", "dialog");
    document.body.appendChild(dialogo);
    try {
      const evento = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
      act(() => {
        window.dispatchEvent(evento);
      });
      expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
      expect(evento.defaultPrevented).toBe(false);
    } finally {
      dialogo.remove();
    }
  });

  it("Ctrl+K não abre quando há [role=\"alertdialog\"] aberto", async () => {
    await renderShellPronto(false);
    const alerta = document.createElement("div");
    alerta.setAttribute("role", "alertdialog");
    document.body.appendChild(alerta);
    try {
      const evento = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
      act(() => {
        window.dispatchEvent(evento);
      });
      expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
      expect(evento.defaultPrevented).toBe(false);
    } finally {
      alerta.remove();
    }
  });

  it("Shift+Ctrl+K e Ctrl+Alt+K não abrem a central de comandos", async () => {
    await renderShellPronto(false);
    fireEvent.keyDown(window, { key: "K", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true, altKey: true });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
  });

  it("Ctrl+K durante composição de IME (isComposing ou keyCode === 229) não abre a central de comandos", async () => {
    await renderShellPronto(false);
    const evComposing = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(evComposing, "isComposing", { value: true });
    act(() => {
      window.dispatchEvent(evComposing);
    });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true, keyCode: 229 });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
  });

  it("(B2-CASCA-1) fechar a central via Ctrl+K limpa o texto digitado ao reabrir", async () => {
    await renderShellPronto(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const campo = await screen.findByRole("combobox");
    fireEvent.change(campo, { target: { value: "120 mercado" } });
    expect(campo).toHaveValue("120 mercado");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(await screen.findByRole("combobox")).toHaveValue("");
  });

  it("(INT-CSC-L1) sincroniza commandBarOpenRef em useLayoutEffect e funciona em StrictMode", async () => {
    expect(appShellFonte).toMatch(/useLayoutEffect\(\(\)\s*=>\s*\{\s*commandBarOpenRef\.current\s*=\s*commandBarOpen;/);
    expect(appShellFonte).not.toMatch(/useRef\(commandBarOpen\);\s*\r?\n\s*commandBarOpenRef\.current\s*=/);

    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "ticker_preferencia_ler") return Promise.resolve(false);
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: new Date().toISOString() });
      if (comando === "scan_list_years" || comando === "scan_list_months") return Promise.resolve([]);
      return Promise.resolve(null);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <AppShell />,
          children: [{ index: true, element: <div>Conteúdo da rota</div> }],
        },
      ],
      { initialEntries: ["/"] },
    );
    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </StrictMode>,
    );
    await screen.findByRole("navigation", { name: "Abas" });

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(await screen.findByRole("dialog", { name: "Central de Comandos" })).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
  });

  it("(INT-CSC-L2) Ctrl+K com repeat apenas chama preventDefault sem alternar e respeita defaultPrevented", async () => {
    await renderShellPronto(false);

    // Repeat com central fechada: não abre, mas chama preventDefault
    const evRepeatFechada = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(evRepeatFechada);
    });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();
    expect(evRepeatFechada.defaultPrevented).toBe(true);

    // defaultPrevented prévio: não abre
    const evConsumido = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    evConsumido.preventDefault();
    act(() => {
      window.dispatchEvent(evConsumido);
    });
    expect(screen.queryByRole("dialog", { name: "Central de Comandos" })).not.toBeInTheDocument();

    // Abre normalmente com Ctrl+K sem repeat
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(await screen.findByRole("dialog", { name: "Central de Comandos" })).toBeInTheDocument();

    // Repeat com central aberta: mantém aberta e chama preventDefault
    const evRepeatAberta = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(evRepeatAberta);
    });
    expect(screen.getByRole("dialog", { name: "Central de Comandos" })).toBeInTheDocument();
    expect(evRepeatAberta.defaultPrevented).toBe(true);
  });

  it("(H1 + B1) botão da lupa na Titlebar abre o CommandBarModal", async () => {
    marcarDesbloqueado();
    renderShell(false);
    const lupa = screen.getByRole("button", { name: "Buscar (Ctrl K)" });
    fireEvent.click(lupa);
    expect(await screen.findByRole("dialog", { name: "Central de Comandos" })).toBeInTheDocument();
  });

  it("B-CSC-3: Ctrl+Shift+P ignora eventos com defaultPrevented, repeat, isComposing ou keyCode 229", async () => {
    marcarDesbloqueado();
    renderShell(false);
    await act(async () => {});
    expect(estaOculto()).toBe(false);

    const evPrevented = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    evPrevented.preventDefault();
    act(() => {
      window.dispatchEvent(evPrevented);
    });
    expect(estaOculto()).toBe(false);

    const evRepeat = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, repeat: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(evRepeat);
    });
    expect(estaOculto()).toBe(false);

    const evComposing = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(evComposing, "isComposing", { value: true });
    act(() => {
      window.dispatchEvent(evComposing);
    });
    expect(estaOculto()).toBe(false);

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true, keyCode: 229 });
    expect(estaOculto()).toBe(false);

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    expect(estaOculto()).toBe(true);
  });
});

describe("AppShell · B-BLQ-1 retenção durante leitura de segurança", () => {
  beforeEach(() => {
    sessionStorage.clear();
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
    invokeCommandMock.mockReset();
  });

  it("enquanto seguranca_read está pendente sem trava:desbloqueado, retém Sidebar, TickerBar e Outlet exibindo container neutro bg-black e monta ao resolver com ativo=false", async () => {
    let resolverSeguranca!: (v: unknown) => void;
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "seguranca_read") {
        return new Promise((resolve) => {
          resolverSeguranca = resolve;
        });
      }
      if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
      if (comando === "ticker_dados") return Promise.resolve({ obtidoEm: "2026-09-22T10:00:00Z", itens: ITENS_12 } satisfies TickerDados);
      if (comando === "backup_status") return Promise.resolve({ configurado: true, destino: "C:/Backups", ultimoBackup: new Date().toISOString() });
      return Promise.resolve(null);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <AppShell />,
          children: [{ index: true, element: <div>Conteúdo sensível</div> }],
        },
        {
          path: "/bloqueio",
          element: <div>Tela de Bloqueio</div>,
        },
      ],
      { initialEntries: ["/"] },
    );

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("navigation", { name: "Abas" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Cotações" })).not.toBeInTheDocument();
    expect(screen.queryByText("Conteúdo sensível")).not.toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass("bg-black");

    await act(async () => {
      resolverSeguranca({ ativo: false, minutosAutoTrava: 15, limiteAtivo: true, exportarPedePin: false, recuperacaoAtiva: false, bloqueadoSegundos: null });
    });

    expect(await screen.findByText("Conteúdo sensível")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Abas" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Cotações" })).toBeInTheDocument();
  });

  it("redireciona para /bloqueio sem montar Outlet quando seguranca_read resolve com ativo=true ou falha", async () => {
    let montouOutlet = false;
    function RotaProtegida() {
      montouOutlet = true;
      return <div>Conteúdo protegido</div>;
    }

    let resolverSeguranca!: (v: unknown) => void;
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "seguranca_read") {
        return new Promise((resolve) => {
          resolverSeguranca = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <AppShell />,
          children: [{ index: true, element: <RotaProtegida /> }],
        },
        {
          path: "/bloqueio",
          element: <div>Tela de Bloqueio</div>,
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(montouOutlet).toBe(false);

    await act(async () => {
      resolverSeguranca({ ativo: true, minutosAutoTrava: 15, limiteAtivo: true, exportarPedePin: false, recuperacaoAtiva: false, bloqueadoSegundos: null });
    });

    expect(await screen.findByText("Tela de Bloqueio")).toBeInTheDocument();
    expect(montouOutlet).toBe(false);
  });

  it("com trava:desbloqueado na sessão, monta imediatamente mesmo com seguranca_read pendente", () => {
    marcarDesbloqueado();
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "seguranca_read") return new Promise(() => {});
      if (comando === "ticker_preferencia_ler") return Promise.resolve(false);
      return Promise.resolve(null);
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <AppShell />,
          children: [{ index: true, element: <div>Conteúdo liberado</div> }],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Conteúdo liberado")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Abas" })).toBeInTheDocument();
  });

  it("permite arrastar a janela pela borda esquerda sem interferir nos cliques internos", async () => {
    startDraggingMock.mockClear();
    marcarDesbloqueado();
    const { container } = await renderShellPronto(false);
    const bordaEsquerda = container.querySelector('[data-borda-arrastar="esquerda"]') as HTMLElement;
    expect(bordaEsquerda).toBeInTheDocument();

    fireEvent.mouseDown(bordaEsquerda, { button: 0, detail: 1 });
    expect(startDraggingMock).toHaveBeenCalledTimes(1);
  });
});
