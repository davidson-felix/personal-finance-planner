import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotaoAtualizarCotacoes, BotaoMaterializarHistorico } from "./AcoesRapidas";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderComClient(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("AcoesRapidas — travas síncronas", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("BotaoAtualizarCotacoes impede disparos duplicados no mesmo tick e mantém aria-disabled em voo", async () => {
    const resolvers: ((v: unknown) => void)[] = [];
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );

    renderComClient(<BotaoAtualizarCotacoes />);
    const botao = screen.getByRole("button", { name: "Atualizar cotações" });

    await act(async () => {
      botao.click();
      botao.click();
    });

    await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "true"));
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvers.shift()?.({ atualizados: 2, falhas: [], posicoes: [] });
      await new Promise((r) => setTimeout(r, 0));
    });

    // Sem trava síncrona, a fila FILA_CARTEIRA dispara a 2ª chamada logo após a 1ª concluir
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_atualizar_cotacoes");
    await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "false"));
  });

  it("BotaoMaterializarHistorico impede disparos duplicados no mesmo tick e mantém aria-disabled em voo", async () => {
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolver = resolve;
        }),
    );

    renderComClient(<BotaoMaterializarHistorico />);
    const botao = screen.getByRole("button", { name: "Materializar histórico agora" });

    await act(async () => {
      botao.click();
      botao.click();
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("migracao_materializar_historico");
    await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "true"));

    await act(async () => {
      resolver({ anosProcessados: 1, mesesProcessados: 2, contasGravadas: 3 });
    });

    await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "false"));
  });

  it("BotaoAtualizarCotacoes exibe erro persistente via avisarErro quando falha", async () => {
    invokeCommandMock.mockRejectedValue(new Error("falha de rede"));
    renderComClient(<BotaoAtualizarCotacoes />);
    const botao = screen.getByRole("button", { name: "Atualizar cotações" });

    await act(async () => {
      botao.click();
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/falha de rede/),
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      );
    });
  });

  it("BotaoMaterializarHistorico exibe erro persistente via avisarErro quando falha", async () => {
    invokeCommandMock.mockRejectedValue(new Error("banco bloqueado"));
    renderComClient(<BotaoMaterializarHistorico />);
    const botao = screen.getByRole("button", { name: "Materializar histórico agora" });

    await act(async () => {
      botao.click();
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/banco bloqueado/),
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      );
    });
  });
});
