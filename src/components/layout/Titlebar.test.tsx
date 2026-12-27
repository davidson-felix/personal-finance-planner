import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PeriodoVisaoGeralProvider, usePeriodoVisaoGeral } from "@/lib/periodoVisaoGeral";
import { definirOculto } from "@/lib/privacidade";

const { minimizeMock, toggleMaximizeMock, closeMock, startDraggingMock, invokeCommandMock } = vi.hoisted(() => ({
  minimizeMock: vi.fn(async () => {}),
  toggleMaximizeMock: vi.fn(async () => {}),
  closeMock: vi.fn(async () => {}),
  startDraggingMock: vi.fn(async () => {}),
  invokeCommandMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    minimize: minimizeMock,
    toggleMaximize: toggleMaximizeMock,
    close: closeMock,
    startDragging: startDraggingMock,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/hooks/useIconTheme", () => ({ useIconThemeRead: () => ({ data: "silver" }) }));

import { Titlebar } from "./Titlebar";

function renderTitlebarNavegavel({
  rota = "/",
  aoAbrirCentral = vi.fn(),
}: {
  rota?: string;
  aoAbrirCentral?: () => void;
} = {}) {
  invokeCommandMock.mockImplementation(async (cmd: string) => {
    if (cmd === "frase_preferencia_ler") return true;
    if (cmd === "scan_list_years") return ["2026"];
    if (cmd === "scan_list_months") return ["SET", "OUT", "NOV", "DEZ"];
    if (cmd === "backup_status") return { configurado: true, ultimoBackup: new Date().toISOString() };
    return null;
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[rota]}>
        <PeriodoVisaoGeralProvider>
          <Titlebar aoAbrirCentral={aoAbrirCentral} />
        </PeriodoVisaoGeralProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  minimizeMock.mockReset();
  minimizeMock.mockResolvedValue(undefined);
  toggleMaximizeMock.mockReset();
  toggleMaximizeMock.mockResolvedValue(undefined);
  closeMock.mockReset();
  closeMock.mockResolvedValue(undefined);
  startDraggingMock.mockReset();
  startDraggingMock.mockResolvedValue(undefined);
  invokeCommandMock.mockReset();
  invokeCommandMock.mockResolvedValue(null);
});
afterEach(() => act(() => definirOculto(false)));

describe("Titlebar: botão do olho", () => {
  it("olho_muda_de_forma_pressed_e_title_mantendo_rotulo_estatico_e_atalho_sem_mexer_na_regiao_de_arrastar", () => {
    const { container } = render(<Titlebar />);
    const arrastar = container.querySelector("[data-tauri-drag-region]");
    const antes = arrastar?.outerHTML;

    const olho = screen.getByRole("button", { name: "Esconder valores" });
    expect(olho.getAttribute("aria-pressed")).toBe("false");
    expect(olho.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+P");
    expect(olho.getAttribute("title")).toBe("Esconder valores (Ctrl+Shift+P)");
    const iconeAberto = olho.innerHTML;

    fireEvent.click(olho);

    const fechado = screen.getByRole("button", { name: "Esconder valores" });
    expect(fechado.getAttribute("aria-pressed")).toBe("true");
    expect(fechado.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+P");
    expect(fechado.getAttribute("title")).toBe("Mostrar valores (Ctrl+Shift+P)");
    expect(fechado.innerHTML).not.toBe(iconeAberto);
    expect(container.querySelector("[data-tauri-drag-region]")?.outerHTML).toBe(antes);
  });

  it("o_olho_vem_antes_de_minimizar_no_grupo_de_controles", () => {
    render(<Titlebar />);
    const nomes = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(nomes.indexOf("Esconder valores")).toBe(0);
    expect(nomes.indexOf("Minimizar")).toBe(1);
  });

  it("(INT-CSC-L12) rejeição de minimize/toggleMaximize/close não gera unhandledRejection e botões têm feedback active", async () => {
    const nodeProcess = (
      globalThis as unknown as {
        process?: {
          on(e: "unhandledRejection", fn: (r: unknown) => void): void;
          off(e: "unhandledRejection", fn: (r: unknown) => void): void;
        };
      }
    ).process;
    expect(nodeProcess).toBeDefined();
    const rejeicoes: unknown[] = [];
    const aoRejeitar = (motivo: unknown) => {
      rejeicoes.push(motivo);
    };
    nodeProcess?.on("unhandledRejection", aoRejeitar);

    minimizeMock.mockRejectedValue(new Error("falha minimizar"));
    toggleMaximizeMock.mockRejectedValue(new Error("falha maximizar"));
    closeMock.mockRejectedValue(new Error("falha fechar"));

    try {
      render(<Titlebar />);
      const olho = screen.getByRole("button", { name: "Esconder valores" });
      const min = screen.getByRole("button", { name: "Minimizar" });
      const max = screen.getByRole("button", { name: "Maximizar" });
      const fechar = screen.getByRole("button", { name: "Fechar" });

      expect(olho).toHaveClass("active:bg-border-hover");
      expect(min).toHaveClass("active:bg-border-hover");
      expect(max).toHaveClass("active:bg-border-hover");
      expect(fechar).toHaveClass("active:bg-negative");

      fireEvent.click(min);
      fireEvent.click(max);
      fireEvent.click(fechar);

      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(rejeicoes).toEqual([]);
    } finally {
      nodeProcess?.off("unhandledRejection", aoRejeitar);
    }
  });
});

describe("Titlebar H1 + M7 + B1", () => {
  it("exibe 5 abas centrais, pílula de versão como link para Configurações, B1 lupa 30x30 e LivrinhoFrase 30x30 fora do drag-region", async () => {
    const aoAbrirCentral = vi.fn();
    const { container } = renderTitlebarNavegavel({ rota: "/", aoAbrirCentral });

    const drag = container.querySelector("[data-tauri-drag-region]")!;
    expect(drag.className).toContain("min-w-0");
    expect(drag.className).toContain("overflow-hidden");
    expect(screen.getByText("Planejador de Contas").className).toContain("truncate");

    const versaoLink = screen.getByRole("link", { name: /Configurações/i });
    expect(versaoLink).toHaveAttribute("href", "/configuracoes");

    const nav = screen.getByRole("navigation", { name: "Abas" });
    const abas = ["Visão Geral", "Extrato", "Orçamentos", "Carteira", "Calculadoras"];
    for (const nome of abas) {
      expect(nav).toHaveTextContent(nome);
    }
    const abaAtiva = screen.getByRole("link", { name: "Visão Geral" });
    expect(abaAtiva.className).toContain("border-positive");

    const lupa = screen.getByRole("button", { name: "Buscar (Ctrl K)" });
    expect(lupa).toHaveAttribute("aria-haspopup", "dialog");
    expect(lupa).toHaveAttribute("aria-keyshortcuts", "Control+K");
    expect(lupa.className).toContain("size-7.5");
    expect(drag.contains(lupa)).toBe(false);

    fireEvent.click(lupa);
    expect(aoAbrirCentral).toHaveBeenCalledTimes(1);

    const livrinho = screen.getByRole("button", { name: "Frase do Investidor" });
    expect(livrinho.className).toContain("size-7.5");

    const olho = screen.getByRole("button", { name: "Esconder valores" });
    expect(olho.className).toContain("size-7.5");

    expect(screen.getByRole("button", { name: "Minimizar" })).toHaveClass("h-9");
    expect(screen.getByRole("button", { name: "Maximizar" })).toHaveClass("h-9");
    expect(screen.getByRole("button", { name: "Fechar" })).toHaveClass("h-9");
  });

  it("M7 aparece na rota '/' e abre popover 4x3 com Mês atual; fica oculto em outras rotas", async () => {
    const { unmount } = renderTitlebarNavegavel({ rota: "/" });

    const gatilho = await screen.findByRole("button", { name: /Escolher mês/i });
    expect(gatilho).toBeInTheDocument();

    fireEvent.click(gatilho);
    const dialog = await screen.findByRole("dialog", { name: /Escolher mês de 2026/i });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mês atual" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dezembro" })).toBeInTheDocument();

    unmount();

    renderTitlebarNavegavel({ rota: "/extrato" });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Escolher mês/i })).not.toBeInTheDocument());
  });

  it("arrasta janela ao pressionar botão esquerdo na área livre do header e maximiza no duplo clique, sem roubar cliques de botões/links", () => {
    const { container } = renderTitlebarNavegavel({ rota: "/" });
    const header = screen.getByRole("banner");
    const dragNativo = container.querySelector("[data-tauri-drag-region]") as HTMLElement;
    const lupa = screen.getByRole("button", { name: "Buscar (Ctrl K)" });
    const extrato = screen.getByRole("link", { name: "Extrato" });

    fireEvent.mouseDown(lupa, { button: 0, detail: 1 });
    fireEvent.mouseDown(extrato, { button: 0, detail: 1 });
    fireEvent.mouseDown(dragNativo, { button: 0, detail: 1 });
    expect(startDraggingMock).not.toHaveBeenCalled();

    fireEvent.mouseDown(header, { button: 0, detail: 1 });
    expect(startDraggingMock).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(header, { button: 0, detail: 2 });
    expect(toggleMaximizeMock).toHaveBeenCalledTimes(1);
  });

  it("M7 navega entre meses via ‹ › e grade 4x3, e usePeriodoVisaoGeral() retorna null fora do provider", async () => {
    let valorFora: unknown = "nao-lido";
    function SondaFora() {
      valorFora = usePeriodoVisaoGeral();
      return null;
    }
    const { unmount: unmountSonda } = render(<SondaFora />);
    expect(valorFora).toBeNull();
    unmountSonda();

    renderTitlebarNavegavel({ rota: "/" });
    const gatilho = await screen.findByRole("button", { name: /Escolher mês/i });
    const textoInicial = gatilho.textContent;

    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    expect(gatilho.textContent).not.toBe(textoInicial);

    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));
    expect(gatilho.textContent).toBe(textoInicial);

    fireEvent.click(gatilho);
    const outubro = await screen.findByRole("button", { name: "Outubro" });
    fireEvent.click(outubro);
    expect(gatilho.textContent).toBe("Out 2026");
  });
});
