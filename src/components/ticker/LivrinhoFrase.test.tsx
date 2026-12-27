import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LivrinhoFrase } from "./LivrinhoFrase";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderLivrinho(visivelInicial: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(["frase", "preferencia"], visivelInicial);
  return render(
    <QueryClientProvider client={queryClient}>
      <LivrinhoFrase />
    </QueryClientProvider>,
  );
}

describe("LivrinhoFrase", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    vi.mocked(toast.error).mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("falha ao salvar preferência exibe aviso de erro ao usuário e reverte aria-pressed", async () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "frase_preferencia_ler") return Promise.resolve(true);
      if (cmd === "frase_preferencia_definir") return Promise.reject(new Error("falha no sqlite"));
      return Promise.reject(new Error(`comando inesperado: ${cmd}`));
    });

    renderLivrinho(true);
    const botao = screen.getByRole("button", { name: "Frase do Investidor" });
    expect(botao).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(botao);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/Não foi possível salvar a preferência.*falha no sqlite/),
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    await waitFor(() => expect(botao).toHaveAttribute("aria-pressed", "true"));
  });

  it("INT-CSC-P12: enquanto preferência carrega (visivel === undefined), botão fica aria-disabled e ignora clique", () => {
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "frase_preferencia_ler") return new Promise(() => {});
      return Promise.resolve();
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <LivrinhoFrase />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "Frase do Investidor" });
    expect(botao).toHaveAttribute("aria-disabled", "true");
    expect(botao.className).toContain("size-7.5");
    expect(botao.className).toContain("focus-visible:ring-2");
    expect(botao.className).toContain("focus-visible:ring-focus");
    fireEvent.click(botao);
    expect(invokeCommandMock).not.toHaveBeenCalledWith("frase_preferencia_definir", expect.anything());
  });
});
