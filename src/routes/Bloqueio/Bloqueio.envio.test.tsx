import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  responder: undefined as ((correta: boolean) => void) | undefined,
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: (cmd: string, args?: unknown) => estado.invokeCommand(cmd, args),
}));

vi.mock("@/hooks/useIconTheme", () => ({
  useIconThemeRead: () => ({ data: undefined, isPending: false, isError: false }),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

if (typeof ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
}

import { Bloqueio } from "./Bloqueio";

function renderComProviders() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Bloqueio />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("Bloqueio — envio e proteções de formulário", () => {
  beforeEach(() => {
    estado.invokeCommand.mockReset();
    estado.responder = undefined;
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({ ativo: true, minutosAutoTrava: 15 });
      }
      if (cmd === "seguranca_verificar") {
        return new Promise<boolean>((resolve) => {
          estado.responder = resolve;
        });
      }
      return Promise.resolve();
    });
  });

  it("Enter duplo no formulário dispara apenas uma conferência de senha", async () => {
    renderComProviders();
    const input = screen.getByLabelText("Senha");
    await waitFor(() => expect(input).toBeEnabled());

    fireEvent.change(input, { target: { value: "1234" } });
    const form = input.closest("form")!;

    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    await waitFor(() => {
      const chamadasVerificar = estado.invokeCommand.mock.calls.filter(
        ([cmd]) => cmd === "seguranca_verificar"
      );
      expect(chamadasVerificar).toHaveLength(1);
    });
  });

  it("submit do formulário com o campo vazio não dispara conferência", async () => {
    renderComProviders();
    const input = screen.getByLabelText("Senha");
    await waitFor(() => expect(input).toBeEnabled());

    const form = input.closest("form")!;
    act(() => {
      fireEvent.submit(form);
    });

    await new Promise((r) => setTimeout(r, 50));
    const chamadasVerificar = estado.invokeCommand.mock.calls.filter(
      ([cmd]) => cmd === "seguranca_verificar"
    );
    expect(chamadasVerificar).toHaveLength(0);
  });

  it(
    "durante a conferência o campo fica só leitura, com foco, e a barra de espera aparece",
    async () => {
    renderComProviders();
    const campo = screen.getByLabelText("Senha");
    await waitFor(() => expect(campo).toBeEnabled());

    fireEvent.change(campo, { target: { value: "1234" } });
    campo.focus();
    const form = campo.closest("form")!;
    act(() => {
      fireEvent.submit(form);
    });

    await waitFor(() => expect(campo).toHaveAttribute("aria-busy", "true"));
    expect(campo).not.toBeDisabled();
    expect(campo).toHaveAttribute("readonly");
    expect(document.activeElement).toBe(campo);
    expect(screen.getByRole("button", { name: "Verificando…" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("barra-gravacao")).toBeInTheDocument();
  });

  it("senha errada devolve o campo vazio, editável e com foco", async () => {
    renderComProviders();
    const campo = screen.getByLabelText("Senha");
    await waitFor(() => expect(campo).toBeEnabled());

    fireEvent.change(campo, { target: { value: "1234" } });
    campo.focus();
    const form = campo.closest("form")!;
    act(() => {
      fireEvent.submit(form);
    });

    await waitFor(() => expect(estado.responder).toBeDefined());
    await act(async () => {
      estado.responder!(false);
    });

    await screen.findByRole("alert");
    expect(campo).toHaveValue("");
    expect(campo).not.toHaveAttribute("readonly");
    expect(campo).not.toBeDisabled();
    expect(document.activeElement).toBe(campo);
  });

  it("INT-BLQ-5, INT-BLQ-8 e INT-BLQ-9: durante conferência em voo, trava Esqueci o PIN, sinaliza aria-busy e ignora Escape", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({ ativo: true, minutosAutoTrava: 15, recuperacaoAtiva: true });
      }
      if (cmd === "seguranca_verificar") {
        return new Promise<boolean>((resolve) => {
          estado.responder = resolve;
        });
      }
      return Promise.resolve();
    });

    renderComProviders();
    const campo = screen.getByLabelText("Senha");
    await waitFor(() => expect(campo).toBeEnabled());

    fireEvent.change(campo, { target: { value: "1234" } });
    const form = campo.closest("form")!;
    act(() => {
      fireEvent.submit(form);
    });

    await waitFor(() => expect(campo).toHaveAttribute("aria-busy", "true"));
    expect(form).toHaveAttribute("aria-busy", "true");

    const btnVerificando = screen.getByRole("button", { name: "Verificando…" });
    expect(btnVerificando).toHaveAttribute("aria-busy", "true");

    const btnEsqueci = screen.getByRole("button", { name: "Esqueci o PIN" });
    expect(btnEsqueci).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(btnEsqueci);
    expect(screen.queryByText("Recuperar o PIN")).toBeNull();

    // INT-BLQ-9: Escape durante conferência em voo não limpa campo readOnly
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(campo).toHaveValue("1234");
  });
});
