import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErroBloqueio } from "./ErroBloqueio";

function Quebra(): never {
  throw new Error("falha de teste");
}

describe("ErroBloqueio", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("mostra alerta, botão Recarregar com foco e recarrega ao clicar", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const recarregar = vi.fn();

    const router = createMemoryRouter(
      [
        {
          path: "/bloqueio",
          element: <Quebra />,
          errorElement: <ErroBloqueio recarregar={recarregar} />,
        },
      ],
      { initialEntries: ["/bloqueio"] }
    );

    render(<RouterProvider router={router} />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("A tela de bloqueio não abriu.");

    const botao = screen.getByRole("button", { name: "Recarregar" });
    expect(botao).toHaveFocus();

    const user = userEvent.setup();
    await user.click(botao);
    expect(recarregar).toHaveBeenCalledOnce();
  });

  it("INT-BLQ-10 e INT-BLQ-11: expõe h1 semântico, type=button e trava duplo clique com Recarregando…", async () => {
    const recarregar = vi.fn();
    render(<ErroBloqueio recarregar={recarregar} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "A tela de bloqueio não abriu." })
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("A tela de bloqueio não abriu.");

    const botao = screen.getByRole("button", { name: "Recarregar" });
    expect(botao).toHaveAttribute("type", "button");

    const user = userEvent.setup();
    await user.click(botao);
    await user.click(botao);

    expect(recarregar).toHaveBeenCalledTimes(1);
    const btnRecarregando = screen.getByRole("button", { name: "Recarregando…" });
    expect(btnRecarregando).toHaveAttribute("aria-busy", "true");
    expect(btnRecarregando).toHaveAttribute("aria-disabled", "true");
  });

  it("(Proposta B) exibe ícone CircleAlert decorativo, h1 text-base font-semibold e container w-full max-w-sm", () => {
    const { container } = render(<ErroBloqueio recarregar={vi.fn()} />);
    const svg = container.querySelector("main svg");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg?.getAttribute("class")).toContain("size-8");
    expect(svg?.getAttribute("class")).toContain("text-fg-muted");

    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveClass("text-base", "font-semibold");
    expect(h1.parentElement?.className).toContain("w-full");
    expect(h1.parentElement?.className).toContain("max-w-sm");
  });
});
