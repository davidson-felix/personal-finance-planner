import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desfazerUltima, limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { SecaoNotificacoes, SecaoRodape } from "./SecoesPreferencias";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toastMock) }));

afterEach(() => {
  limparDesfazerPendente();
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

function renderCom(ui: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("SecoesPreferencias", () => {
  it("leitura que falha avisa e desabilita o interruptor em vez de mostrá-lo ligado", async () => {
    invokeCommandMock.mockRejectedValue("banco indisponível");
    renderCom(<SecaoNotificacoes parte="basico" />);

    expect(await screen.findByText(/Não foi possível ler esta configuração/)).toBeInTheDocument();
    expect(screen.getByRole("switch")).toBeDisabled();
  });

  it("INT-CFG-C7: SecaoNotificacoes muda aria-checked imediatamente antes do IPC e reverte se falhar", async () => {
    let rejeitar: (e: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "notificacoes_read") return Promise.resolve({ ligadas: true });
      if (cmd === "notificacoes_definir") {
        return new Promise<void>((_, rej) => {
          rejeitar = rej;
        });
      }
      return Promise.resolve(null);
    });
    renderCom(<SecaoNotificacoes parte="basico" />);

    const sw = await screen.findByRole("switch", { name: "Avisar contas vencendo" });
    await waitFor(() => expect(sw).not.toBeDisabled());
    expect(sw).toHaveAttribute("aria-checked", "true");

    fireEvent.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "false");
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("notificacoes_definir", { ligadas: false }));

    rejeitar(new Error("falha ao gravar"));
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });

  it("INT-CFG-C7/C11: falha ao salvar frase ou cotações reverte o switch e chama toast.error apenas 1 vez", async () => {
    let rejeitarFrase: (e: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "frase_preferencia_ler" || cmd === "ticker_preferencia_ler") return Promise.resolve(true);
      if (cmd === "frase_preferencia_definir") {
        return new Promise<void>((_, rej) => {
          rejeitarFrase = rej;
        });
      }
      if (cmd === "ticker_preferencia_definir") return Promise.reject(new Error("disco bloqueado"));
      return Promise.resolve(null);
    });
    renderCom(<SecaoRodape parte="basico" />);

    const swFrase = await screen.findByRole("switch", { name: "Frase do dia no rodapé" });
    const swTicker = await screen.findByRole("switch", { name: "Cotações no rodapé" });
    await waitFor(() => expect(swFrase).not.toBeDisabled());

    fireEvent.click(swFrase);
    await waitFor(() => expect(swFrase).toHaveAttribute("aria-checked", "false"));
    rejeitarFrase(new Error("erro frase"));
    await waitFor(() => expect(swFrase).toHaveAttribute("aria-checked", "true"));
    expect(toastMock.error).toHaveBeenCalledTimes(1);

    toastMock.error.mockReset();
    fireEvent.click(swTicker);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(swTicker).toHaveAttribute("aria-checked", "true");
  });

  it("(REV-TS-2) Ctrl+Z (oferecerDesfazer) é ignorado enquanto nova mutação em SecaoNotificacoes está em voo", async () => {
    let chamadas = 0;
    let resolverSegundo!: () => void;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "notificacoes_read") return Promise.resolve({ ligadas: true });
      if (cmd === "notificacoes_definir") {
        chamadas++;
        if (chamadas === 1) return Promise.resolve(null);
        return new Promise<void>((res) => { resolverSegundo = res; });
      }
      return Promise.resolve(null);
    });
    renderCom(<SecaoNotificacoes parte="basico" />);

    const sw = await screen.findByRole("switch", { name: "Avisar contas vencendo" });
    await waitFor(() => expect(sw).not.toBeDisabled());

    fireEvent.click(sw);
    await waitFor(() => expect(chamadas).toBe(1));

    fireEvent.click(sw);
    await waitFor(() => expect(chamadas).toBe(2));
    expect(sw).toHaveAttribute("aria-checked", "true");

    desfazerUltima();
    expect(chamadas).toBe(2);
    expect(sw).toHaveAttribute("aria-checked", "true");

    resolverSegundo();
  });
});
