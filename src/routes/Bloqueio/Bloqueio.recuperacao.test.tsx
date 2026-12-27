import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { precisaTravar } from "@/lib/trava";

const estado = vi.hoisted(() => ({
  navigate: vi.fn(),
  invokeCommand: vi.fn(),
}));

vi.mock("react-router-dom", () => ({ useNavigate: () => estado.navigate }));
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

function renderBloqueio() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Bloqueio />
    </QueryClientProvider>
  );
}

describe("Bloqueio — recuperação do PIN e bloqueio por erros", () => {
  beforeEach(() => {
    sessionStorage.clear();
    estado.navigate.mockReset();
    estado.invokeCommand.mockReset();
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      return Promise.resolve();
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("bloqueio mostra o texto e o tempo, e o botão fica com aria-disabled", async () => {
    vi.useFakeTimers();
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: 30,
        });
      }
      return Promise.resolve();
    });

    renderBloqueio();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Muitas tentativas. Tente de novo em 30 s.");

    const botao = screen.getByRole("button", { name: "Desbloquear" });
    expect(botao).toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Muitas tentativas. Tente de novo em 29 s.");
  });

  it("o intervalo é limpo ao desmontar (fake timers)", async () => {
    vi.useFakeTimers();
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: 10,
        });
      }
      return Promise.resolve();
    });

    const { unmount } = renderBloqueio();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
    clearIntervalSpy.mockRestore();
  });

  it("botão «Esqueci o PIN» só aparece com recuperacaoAtiva", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: false,
          bloqueadoSegundos: null,
        });
      }
      return Promise.resolve();
    });

    const { unmount } = renderBloqueio();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /esqueci o pin/i })).toBeNull();
    });
    unmount();

    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      return Promise.resolve();
    });

    renderBloqueio();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /esqueci o pin/i })).toBeInTheDocument();
    });
  });

  it("chave errada mostra o erro e não desbloqueia", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.reject("Chave de recuperação incorreta.");
      }
      return Promise.resolve();
    });

    renderBloqueio();

    const botaoEsqueci = await screen.findByRole("button", { name: /esqueci o pin/i });
    fireEvent.click(botaoEsqueci);

    expect(screen.getByText("Recuperar o PIN")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Chave de recuperação"), {
      target: { value: "CHAVE-ERRADA" },
    });
    fireEvent.change(screen.getByLabelText("PIN novo"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Repetir PIN novo"), { target: { value: "1234" } });

    fireEvent.click(screen.getByRole("button", { name: "Trocar PIN" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Chave de recuperação incorreta.");
    });

    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
    expect(estado.navigate).not.toHaveBeenCalled();
  });

  it("sucesso desbloqueia, mostra a chave nova e só navega depois de «Guardei a chave»", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.resolve("NOVA-CHAVE-12345");
      }
      return Promise.resolve();
    });

    renderBloqueio();

    const botaoEsqueci = await screen.findByRole("button", { name: /esqueci o pin/i });
    fireEvent.click(botaoEsqueci);

    fireEvent.change(screen.getByLabelText("Chave de recuperação"), {
      target: { value: "CHAVE-ANTIGA" },
    });
    fireEvent.change(screen.getByLabelText("PIN novo"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Repetir PIN novo"), { target: { value: "1234" } });

    fireEvent.click(screen.getByRole("button", { name: "Trocar PIN" }));

    await waitFor(() => {
      expect(screen.getByText("NOVA-CHAVE-12345")).toBeInTheDocument();
    });

    expect(sessionStorage.getItem("trava:desbloqueado")).toBe("1");
    expect(screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).toBeInTheDocument();
    expect(estado.navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Guardei a chave" }));
    expect(estado.navigate).toHaveBeenCalledWith("/", { replace: true });
  });

  it("Esc fecha o painel mas não a janela da chave", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.resolve("CHAVE-GERADA-999");
      }
      return Promise.resolve();
    });

    renderBloqueio();

    const botaoEsqueci = await screen.findByRole("button", { name: /esqueci o pin/i });
    fireEvent.click(botaoEsqueci);

    expect(screen.getByText("Recuperar o PIN")).toBeInTheDocument();

    // Esc no painel fecha o painel
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByText("Recuperar o PIN")).toBeNull();
      expect(screen.getByLabelText("Senha")).toBeInTheDocument();
    });

    // Abre de novo e troca o PIN
    fireEvent.click(screen.getByRole("button", { name: /esqueci o pin/i }));
    fireEvent.change(screen.getByLabelText("Chave de recuperação"), { target: { value: "CHAVE" } });
    fireEvent.change(screen.getByLabelText("PIN novo"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Repetir PIN novo"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Trocar PIN" }));

    await waitFor(() => {
      expect(screen.getByText("CHAVE-GERADA-999")).toBeInTheDocument();
    });

    // Esc na janela da chave NÃO fecha a janela da chave
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("CHAVE-GERADA-999")).toBeInTheDocument();
  });

  it("Enter duplo manda apenas um seguranca_recuperar", async () => {
    let resolver: ((val: string) => void) | undefined;
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return new Promise<string>((res) => {
          resolver = res;
        });
      }
      return Promise.resolve();
    });

    renderBloqueio();

    const botaoEsqueci = await screen.findByRole("button", { name: /esqueci o pin/i });
    fireEvent.click(botaoEsqueci);

    fireEvent.change(screen.getByLabelText("Chave de recuperação"), { target: { value: "CHAVE" } });
    fireEvent.change(screen.getByLabelText("PIN novo"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Repetir PIN novo"), { target: { value: "1234" } });

    const form = screen.getByRole("button", { name: "Trocar PIN" }).closest("form")!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    await waitFor(() => {
      const chamadas = estado.invokeCommand.mock.calls.filter(([cmd]) => cmd === "seguranca_recuperar");
      expect(chamadas).toHaveLength(1);
    });

    act(() => {
      resolver?.("NOVA-CHAVE");
    });
  });

  it("durante seguranca_recuperar em voo, inputs ficam readOnly e botões usam aria-disabled mantendo foco", async () => {
    let resolver: ((val: string) => void) | undefined;
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return new Promise<string>((res) => {
          resolver = res;
        });
      }
      return Promise.resolve();
    });

    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));

    const campoChave = screen.getByLabelText("Chave de recuperação");
    const campoPin = screen.getByLabelText("PIN novo");
    const campoRepetir = screen.getByLabelText("Repetir PIN novo");
    const btnTrocar = screen.getByRole("button", { name: "Trocar PIN" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });

    await user.type(campoChave, "CHAVE");
    await user.type(campoPin, "1234");
    await user.type(campoRepetir, "1234");
    await user.click(btnTrocar);

    await waitFor(() => {
      expect(campoChave).toHaveAttribute("readOnly");
      expect(campoChave).not.toBeDisabled();
      expect(campoPin).toHaveAttribute("readOnly");
      expect(campoPin).not.toBeDisabled();
      expect(campoRepetir).toHaveAttribute("readOnly");
      expect(campoRepetir).not.toBeDisabled();
      expect(screen.getByRole("button", { name: "Trocando PIN…" })).not.toBeDisabled();
      expect(screen.getByRole("button", { name: "Trocando PIN…" })).toHaveAttribute("aria-disabled", "true");
      expect(btnCancelar).not.toBeDisabled();
      expect(btnCancelar).toHaveAttribute("aria-disabled", "true");
    });
    expect(screen.getByRole("button", { name: "Trocando PIN…" })).toHaveFocus();

    // Cancelar durante envio não fecha o painel
    await user.click(btnCancelar);
    expect(screen.getByText("Recuperar o PIN")).toBeInTheDocument();

    act(() => {
      resolver?.("NOVA-CHAVE");
    });
    expect(await screen.findByText("NOVA-CHAVE")).toBeInTheDocument();
  });

  it("validação marca aria-invalid e aria-describedby nos campos inválidos e foca o primeiro inválido", async () => {
    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));

    const campoChave = screen.getByLabelText("Chave de recuperação");
    const campoPin = screen.getByLabelText("PIN novo");
    const campoRepetir = screen.getByLabelText("Repetir PIN novo");
    const btnTrocar = screen.getByRole("button", { name: "Trocar PIN" });

    // Todos inválidos: primeiro inválido é Chave de recuperação
    await user.click(btnTrocar);
    expect(campoChave).toHaveFocus();
    expect(campoChave).toHaveAttribute("aria-invalid", "true");
    expect(campoPin).toHaveAttribute("aria-invalid", "true");
    expect(campoRepetir).toHaveAttribute("aria-invalid", "true");

    const erroChaveEl = screen.getByText("Digite a chave de recuperação.");
    const erroPinEl = screen.getByText("O PIN precisa ter pelo menos 4 caracteres.");
    const erroRepetirEl = screen.getByText("Repita o novo PIN.");
    expect(campoChave).toHaveAttribute("aria-describedby", erroChaveEl.id);
    expect(campoPin).toHaveAttribute("aria-describedby", erroPinEl.id);
    expect(campoRepetir).toHaveAttribute("aria-describedby", erroRepetirEl.id);

    // Chave válida, PIN curto -> foca PIN novo
    await user.type(campoChave, "CHAVE-OK");
    expect(campoChave).not.toHaveAttribute("aria-invalid", "true");
    await user.click(btnTrocar);
    expect(campoPin).toHaveFocus();

    // PIN válido, repetição diferente -> foca Repetir PIN novo
    await user.type(campoPin, "1234");
    await user.type(campoRepetir, "9999");
    await user.click(btnTrocar);
    expect(campoRepetir).toHaveFocus();
    expect(campoRepetir).toHaveAttribute("aria-invalid", "true");
  });

  it("onError do recuperarPin devolve o foco ao campo Chave de recuperação", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.reject("Chave de recuperação incorreta.");
      }
      return Promise.resolve();
    });

    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));

    const campoChave = screen.getByLabelText("Chave de recuperação");
    await user.type(campoChave, "CHAVE-ERRADA");
    await user.type(screen.getByLabelText("PIN novo"), "1234");
    await user.type(screen.getByLabelText("Repetir PIN novo"), "1234");
    await user.click(screen.getByRole("button", { name: "Trocar PIN" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Chave de recuperação incorreta.");
    });
    expect(campoChave).toHaveFocus();
  });

  it("(B-BLQ-6) detecta Caps Lock nos campos de novo PIN e repetição com aviso acessível", async () => {
    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));

    const campoPin = screen.getByLabelText("PIN novo");
    const campoRepetir = screen.getByLabelText("Repetir PIN novo");

    fireEvent.keyDown(campoPin, { key: "A", modifierCapsLock: true });
    const aviso = screen.getByText("Caps Lock ligado.");
    expect(aviso).toHaveAttribute("role", "status");
    expect(campoPin.getAttribute("aria-describedby")).toContain(aviso.id);

    fireEvent.keyUp(campoPin, { key: "a", modifierCapsLock: false });
    expect(screen.queryByText("Caps Lock ligado.")).toBeNull();

    fireEvent.keyDown(campoRepetir, { key: "A", modifierCapsLock: true });
    const avisoRepetir = screen.getByText("Caps Lock ligado.");
    expect(campoRepetir.getAttribute("aria-describedby")).toContain(avisoRepetir.id);

    fireEvent.blur(campoRepetir);
    expect(screen.queryByText("Caps Lock ligado.")).toBeNull();
  });

  it("leva o foco para o campo Chave de recuperação ao abrir Esqueci o PIN (B2-BLQ-6)", async () => {
    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));

    expect(screen.getByLabelText("Chave de recuperação")).toHaveFocus();
  });

  it("ao cancelar e reabrir Esqueci o PIN, campos de chave e PIN voltam ocultos (type=password) (B2-BLQ-7)", async () => {
    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));
    const botoesMostrar = screen.getAllByRole("button", { name: /^Mostrar / });
    await user.click(botoesMostrar[0]);
    await user.click(botoesMostrar[1]);
    expect(screen.getByLabelText("Chave de recuperação")).toHaveAttribute("type", "text");
    expect(screen.getByLabelText("PIN novo")).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await user.click(screen.getByRole("button", { name: /esqueci o pin/i }));

    expect(screen.getByLabelText("Chave de recuperação")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("PIN novo")).toHaveAttribute("type", "password");
  });

  it("no onSuccess de recuperarPin, mostrarChave e mostrarPin voltam para false (B2-BLQ-7)", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.resolve("NOVA-CHAVE-12345");
      }
      return Promise.resolve();
    });

    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));
    const botoesMostrar = screen.getAllByRole("button", { name: /^Mostrar / });
    await user.click(botoesMostrar[0]);
    await user.click(botoesMostrar[1]);
    await user.type(screen.getByLabelText("Chave de recuperação"), "CHAVE-ANTIGA");
    await user.type(screen.getByLabelText("PIN novo"), "1234");
    await user.type(screen.getByLabelText("Repetir PIN novo"), "1234");
    await user.click(screen.getByRole("button", { name: "Trocar PIN" }));

    await user.click(await screen.findByRole("button", { name: "Guardei a chave" }));

    expect(screen.getByLabelText("Chave de recuperação")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("PIN novo")).toHaveAttribute("type", "password");
  });

  it("renova a atividade ao clicar em Guardei a chave para não retravar após > minutosAutoTrava (B2-BLQ-8)", async () => {
    vi.useFakeTimers();
    const inicio = new Date("2026-11-25T12:00:00.000Z");
    vi.setSystemTime(inicio);
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 1,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.resolve("NOVA-CHAVE-12345");
      }
      return Promise.resolve();
    });

    renderBloqueio();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole("button", { name: /esqueci o pin/i }));
    fireEvent.change(screen.getByLabelText("Chave de recuperação"), { target: { value: "CHAVE" } });
    fireEvent.change(screen.getByLabelText("PIN novo"), { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Repetir PIN novo"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Trocar PIN" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    vi.setSystemTime(new Date(inicio.getTime() + 90_000));
    fireEvent.click(screen.getByRole("button", { name: "Guardei a chave" }));

    expect(precisaTravar(1)).toBe(false);
    vi.useRealTimers();
  });

  it("INT-BLQ-5 e INT-BLQ-10: painel de recuperação tem h1 semântico e toggles Mostrar com nome contextual, aria-controls, min-h-6 e focus-visible", async () => {
    const user = userEvent.setup();
    renderBloqueio();

    const btnEsqueci = await screen.findByRole("button", { name: "Esqueci o PIN" });
    expect(btnEsqueci.className).toContain("min-h-6");
    await user.click(btnEsqueci);

    expect(
      screen.getByRole("heading", { level: 1, name: "Recuperar o PIN" })
    ).toBeInTheDocument();

    const campoChave = screen.getByLabelText("Chave de recuperação");
    const campoPin = screen.getByLabelText("PIN novo");
    const campoRepetir = screen.getByLabelText("Repetir PIN novo");

    const toggleChave = screen.getByRole("button", { name: "Mostrar chave de recuperação" });
    expect(toggleChave).toHaveAttribute("aria-controls", campoChave.id);
    expect(toggleChave.className).toContain("min-h-6");
    expect(toggleChave.className).toContain("focus-visible:outline-2");

    const togglePin = screen.getByRole("button", { name: "Mostrar PIN novo" });
    expect(togglePin).toHaveAttribute("aria-controls", `${campoPin.id} ${campoRepetir.id}`);
    expect(togglePin.className).toContain("min-h-6");
    expect(togglePin.className).toContain("focus-visible:outline-2");
  });

  it("INT-BLQ-8: durante seguranca_recuperar em voo, form e botão Trocando PIN… expõem aria-busy=true", async () => {
    let resolver: ((val: string) => void) | undefined;
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return new Promise<string>((res) => {
          resolver = res;
        });
      }
      return Promise.resolve();
    });

    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));
    await user.type(screen.getByLabelText("Chave de recuperação"), "CHAVE");
    await user.type(screen.getByLabelText("PIN novo"), "1234");
    await user.type(screen.getByLabelText("Repetir PIN novo"), "1234");
    await user.click(screen.getByRole("button", { name: "Trocar PIN" }));

    await waitFor(() => {
      const btn = screen.getByRole("button", { name: "Trocando PIN…" });
      expect(btn).toHaveAttribute("aria-busy", "true");
      expect(btn.closest("form")).toHaveAttribute("aria-busy", "true");
    });

    act(() => {
      resolver?.("NOVA-CHAVE");
    });
  });

  it("INT-BLQ-15: extrai erro estruturado { mensagem } em seguranca_recuperar e liga erroGeralRecuperar ao aria-describedby da chave", async () => {
    estado.invokeCommand.mockImplementation((cmd: string) => {
      if (cmd === "seguranca_read") {
        return Promise.resolve({
          ativo: true,
          minutosAutoTrava: 15,
          limiteAtivo: true,
          exportarPedePin: true,
          recuperacaoAtiva: true,
          bloqueadoSegundos: null,
        });
      }
      if (cmd === "seguranca_recuperar") {
        return Promise.reject({ codigo: "CHAVE_INVALIDA", mensagem: "Chave expirada." });
      }
      return Promise.resolve();
    });

    const user = userEvent.setup();
    renderBloqueio();

    await user.click(await screen.findByRole("button", { name: /esqueci o pin/i }));
    const campoChave = screen.getByLabelText("Chave de recuperação");
    await user.type(campoChave, "CHAVE-EXPIRADA");
    await user.type(screen.getByLabelText("PIN novo"), "1234");
    await user.type(screen.getByLabelText("Repetir PIN novo"), "1234");
    await user.click(screen.getByRole("button", { name: "Trocar PIN" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Chave expirada.");
    expect(alerta.id).toBeTruthy();
    expect(campoChave).toHaveFocus();
    expect(campoChave.getAttribute("aria-describedby")).toContain(alerta.id);
  });
});
