import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { ErroAplicacao, ErrorBoundary } from "./ErroAplicacao";

vi.mock("@/lib/apm", () => ({
  quandoOcioso: () => () => {},
  registrarTti: vi.fn(),
}));

vi.mock("@/components/layout/AppShell", () => ({
  AppShell: () => <Outlet />,
}));

vi.mock("@/routes/VisaoGeral/VisaoGeral", () => ({
  VisaoGeral: () => {
    throw new Error("falha sincrona na rota inicial");
  },
}));

vi.mock("@/routes/Bloqueio/Bloqueio", () => ({
  Bloqueio: () => null,
}));

function FilhoQueQuebra(): never {
  throw new Error("falha sincrona de render");
}

describe("ErroAplicacao e ErrorBoundary", () => {
  beforeEach(() => {
    window.location.hash = "#/";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ErrorBoundary renderiza os filhos normalmente quando não há erro", () => {
    render(
      <ErrorBoundary>
        <p>Conteúdo normal</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText("Conteúdo normal")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("ErrorBoundary captura erro síncrono de filho, exibe alerta acessível e chama recarregar ao clicar no botão", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const recarregar = vi.fn();

    render(
      <ErrorBoundary recarregar={recarregar}>
        <FilhoQueQuebra />
      </ErrorBoundary>,
    );

    const alerta = screen.getByRole("alert");
    expect(alerta).toHaveTextContent("Ocorreu um erro ao exibir esta tela.");
    expect(alerta).toHaveTextContent("Seus dados estão salvos. Recarregue o aplicativo para continuar.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Ocorreu um erro ao exibir esta tela.");

    const botao = screen.getByRole("button", { name: "Recarregar" });
    expect(botao).toHaveFocus();

    const user = userEvent.setup();
    await user.click(botao);
    expect(recarregar).toHaveBeenCalledOnce();
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it("rota '/' protegida por errorElement exibe ErroAplicacao quando um filho de rota lança erro", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    render(<App />);

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Ocorreu um erro ao exibir esta tela.");
    expect(alerta).toHaveTextContent("Seus dados estão salvos. Recarregue o aplicativo para continuar.");
    expect(screen.queryByText(/Unexpected Application Error/i)).not.toBeInTheDocument();

    const botao = screen.getByRole("button", { name: "Recarregar" });
    expect(botao).toHaveFocus();
  });

  it("ErroAplicacao aceita callback recarregar customizado", async () => {
    const recarregar = vi.fn();
    render(<ErroAplicacao recarregar={recarregar} />);

    const botao = screen.getByRole("button", { name: "Recarregar" });
    expect(botao).toHaveFocus();

    const user = userEvent.setup();
    await user.click(botao);
    expect(recarregar).toHaveBeenCalledOnce();
  });

  it("(Proposta B) exibe ícone CircleAlert decorativo, h1 text-base font-semibold e container w-full max-w-sm", () => {
    const { container } = render(<ErroAplicacao recarregar={vi.fn()} />);
    const svg = container.querySelector("main svg");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg?.getAttribute("class")).toContain("size-8");
    expect(svg?.getAttribute("class")).toContain("text-fg-muted");

    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveClass("text-base", "font-semibold");
    expect(h1.closest(".w-full.max-w-sm")).not.toBeNull();
  });
});
