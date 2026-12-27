import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Bloqueio } from "./Bloqueio";

const estado = vi.hoisted(() => ({
  responder: undefined as ((correta: boolean) => void) | undefined,
  segurancaReadPromessa: undefined as Promise<{ ativo: boolean; minutosAutoTrava: number }> | undefined,
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: (cmd: string) => {
    if (cmd === "seguranca_read") {
      return estado.segurancaReadPromessa ?? Promise.resolve({ ativo: true, minutosAutoTrava: 15 });
    }
    if (cmd === "seguranca_verificar") {
      return new Promise<boolean>((resolve) => {
        estado.responder = resolve;
      });
    }
    return Promise.resolve(undefined);
  },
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

function renderTeclado(comCache = true) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  if (comCache) {
    queryClient.setQueryData(["seguranca"], { ativo: true, minutosAutoTrava: 15 });
  }
  queryClient.setQueryData(["icon-theme"], "ouro");

  const router = createMemoryRouter(
    [
      { path: "/bloqueio", element: <Bloqueio /> },
      { path: "/", element: <p>App aberto</p> },
    ],
    { initialEntries: ["/bloqueio"] }
  );

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

describe("Bloqueio — fluxo principal só com teclado", () => {
  beforeEach(() => {
    sessionStorage.clear();
    estado.responder = undefined;
    estado.segurancaReadPromessa = undefined;
  });

  it("foco no campo quando a leitura da seguranca termina", async () => {
    let resolverSeguranca!: (dados: { ativo: boolean; minutosAutoTrava: number }) => void;
    estado.segurancaReadPromessa = new Promise((resolve) => {
      resolverSeguranca = resolve;
    });

    renderTeclado(false);
    const campo = screen.getByLabelText("Senha");
    expect(campo).toBeDisabled();

    await act(async () => {
      resolverSeguranca({ ativo: true, minutosAutoTrava: 15 });
    });

    await waitFor(() => expect(campo).toBeEnabled());
    expect(campo).toHaveFocus();
  });

  it("só com teclado: erra, limpa com Esc e desbloqueia sem mouse", async () => {
    const user = userEvent.setup();
    renderTeclado();
    const campo = screen.getByLabelText("Senha");
    expect(campo).toHaveFocus();
    await user.keyboard("0000{Enter}");
    await waitFor(() => expect(estado.responder).toBeDefined());
    await act(async () => estado.responder!(false));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(campo).toHaveFocus();
    estado.responder = undefined;
    await user.keyboard("12{Escape}");
    expect(campo).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.keyboard("1234");
    await user.tab();
    expect(screen.getByRole("button", { name: "Mostrar senha" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Desbloquear" })).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(campo).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(estado.responder).toBeDefined());
    await act(async () => estado.responder!(true));
    expect(await screen.findByText("App aberto")).toBeInTheDocument();
    expect(sessionStorage.getItem("trava:desbloqueado")).toBe("1");
  });

  it("devolve o foco ao campo depois de senha errada enviada pelo clique no botao", async () => {
    const user = userEvent.setup();
    renderTeclado();
    const campo = screen.getByLabelText("Senha");
    await user.type(campo, "0000");
    const botao = screen.getByRole("button", { name: "Desbloquear" });
    botao.focus();
    expect(campo).not.toHaveFocus();
    await user.click(botao);
    await waitFor(() => expect(estado.responder).toBeDefined());
    await act(async () => estado.responder!(false));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(campo).toHaveFocus();
    expect(campo).toHaveValue("");
  });
});
