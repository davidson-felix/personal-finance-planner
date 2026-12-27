import { notifyManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focado, tab } from "@/test/tabular";
import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { ativarComTeclado, assentar, digitarPin, montarSecaoProtecao } from "@/test/protecaoRender";

/*
 * Teclado da seção Proteção, T-UX1…T-UX8). Rust falso em `@/test/protecaoIpc`.
 */

const { toastMock } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder: rustFalso } = await import("@/test/protecaoIpc");
  return {
    ...original,
    invokeCommand: rustFalso,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      rustFalso(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

beforeEach(() => {
  reiniciarIpc();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  notifyManager.setScheduler((cb) => setTimeout(cb, 0));
});

const interruptor = (nome: string) => screen.getByRole("switch", { name: nome });
const campoPin = () => screen.getByLabelText("PIN para desligar");

describe("SecaoProtecao: teclado", () => {
  it("T-UX1: Tab percorre os controles ativos de parte='basico' em ordem e volta ao início", async () => {
    montarSecaoProtecao("basico");
    await assentar();

    const ordem: string[] = [];
    for (let i = 0; i < 4; i++) {
      tab();
      ordem.push(document.activeElement?.id || focado());
    }

    expect(ordem).toEqual([
      "protecao-sw-modoPrivacidade",
      "bloqueio-senha-atual",
      "protecao-sw-bloqueioInatividade",
      "protecao-sw-capturaBloqueada",
    ]);
    tab();
    expect(document.activeElement?.id).toBe("protecao-sw-modoPrivacidade");
  });

  // O React Query avisa a tela num `setTimeout(0)`; o `act` não espera por ele, e sob carga a afirmação
  // rodava antes. A espera acontece com o Rust ainda preso, então a troca continua sendo a otimista.
  it.each([
    [" ", 0],
    ["Enter", 0],
    ["Enter", 5],
  ] as const)(
    "T-UX2 (%j, aviso do React Query atrasado %i ms): ligar sobe o interruptor antes de o Rust responder",
    async (tecla, atrasoAvisoMs) => {
      if (atrasoAvisoMs > 0) notifyManager.setScheduler((cb) => setTimeout(cb, atrasoAvisoMs));
      montarSecaoProtecao("basico");
      await assentar();
      ipc.segurarProximo = true;

      act(() => interruptor("Esconder valores").focus());
      await act(async () => ativarComTeclado(document.activeElement as HTMLElement, tecla));

      await waitFor(() => expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "true"));
      expect(chamadasDe("protecao_camada_alternar")).toHaveLength(1);
      expect(ipc.soltar).not.toBeNull();
      await act(async () => ipc.soltar?.());
      await assentar();
      expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "true");
    },
  );

  it("T-UX3: desligar abre o PIN na própria linha, com foco no campo, e o interruptor não muda antes", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = true;
      s.camadasLigadas = 2;
    });
    montarSecaoProtecao("basico");
    await assentar();

    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));

    expect(document.activeElement).toBe(campoPin());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "true");
    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(0);
  });

  it("T-UX4: Esc cancela o PIN e devolve o foco ao interruptor", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = true;
    });
    montarSecaoProtecao("basico");
    await assentar();
    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));

    fireEvent.keyDown(campoPin(), { key: "Escape" });

    expect(screen.queryByLabelText("PIN para desligar")).toBeNull();
    expect(document.activeElement).toBe(interruptor("Esconder valores"));
    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(0);
  });

  it("T-UX5: PIN errado limpa o campo, devolve o foco e deixa a mensagem na linha (sem toast, sem sumir)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = true;
    });
    montarSecaoProtecao("basico");
    await assentar();
    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
    digitarPin(campoPin(), "0000");

    await act(async () => fireEvent.submit(campoPin().closest("form") as HTMLFormElement));
    await assentar();

    const alerta = screen.getByRole("alert");
    expect(alerta).toHaveTextContent("PIN incorreto. Digite de novo.");
    expect(campoPin()).toHaveValue("");
    expect(document.activeElement).toBe(campoPin());
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "true");
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("T-UX6: conferindo usa aria-disabled (o botão segue focável) e Enter duplo manda um IPC só", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = true;
    });
    montarSecaoProtecao("basico");
    await assentar();
    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
    digitarPin(campoPin(), PIN_DE_TESTE);
    ipc.segurarProximo = true;
    const formulario = campoPin().closest("form") as HTMLFormElement;

    await act(async () => {
      fireEvent.submit(formulario);
      fireEvent.submit(formulario);
    });

    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(1);
    const botao = screen.getByRole("button", { name: "Conferindo…" });
    expect(botao).toHaveAttribute("aria-disabled", "true");
    expect(botao).not.toBeDisabled();
    await act(async () => ipc.soltar?.());
    await assentar();
    expect(interruptor("Esconder valores")).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByLabelText("PIN para desligar")).toBeNull();
    expect(document.activeElement).toBe(interruptor("Esconder valores"));
  });

  it("T-UX7: minutos usam select; escolher valor grava e mantém foco no select", async () => {
    reiniciarIpc((s) => {
      s.bloqueioInatividade.ativo = true;
      s.camadasLigadas = 2;
    });
    montarSecaoProtecao("basico");
    await assentar();
    const select = screen.getByLabelText("Minutos até trancar") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["1", "5", "15"]);
    expect(select.value).toBe("15");

    act(() => select.focus());
    fireEvent.change(select, { target: { value: "5" } });
    await assentar();

    expect(chamadasDe("protecao_inatividade_definir").map((c) => c.args)).toEqual([
      { dados: { minutos: 5, travarNaBandeja: false } },
    ]);
    expect(select.value).toBe("5");
    expect(document.activeElement).toBe(select);
  });

  it("T-UX8: sem PIN o interruptor fica inerte, o motivo está escrito e «Definir PIN» foca Bloqueio", async () => {
    ipc.temPin = false;
    montarSecaoProtecao("basico");
    await assentar();

    expect(interruptor("Trancar quando eu sair")).toBeDisabled();
    expect(screen.getByText("Defina um PIN em Bloqueio.")).toBeInTheDocument();
    const botoes = screen.getAllByRole("button", { name: "Definir PIN" });
    fireEvent.click(botoes[botoes.length - 1]);

    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Bloqueio" }));
  });

  it("duas trocas seguidas de minutos no mesmo act mandam uma chamada de protecao_inatividade_definir e um so Desfazer", async () => {
    reiniciarIpc((s) => {
      s.bloqueioInatividade.ativo = true;
      s.bloqueioInatividade.minutos = 15;
      s.camadasLigadas = 2;
    });
    montarSecaoProtecao("basico");
    await assentar();

    const select = screen.getByLabelText("Minutos até trancar") as HTMLSelectElement;
    act(() => select.focus());

    ipc.segurarProximo = true;
    await act(async () => {
      fireEvent.change(select, { target: { value: "5" } });
      fireEvent.change(select, { target: { value: "1" } });
    });
    await act(async () => ipc.soltar?.());
    await assentar();

    expect(chamadasDe("protecao_inatividade_definir")).toHaveLength(1);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledWith(
      "Travar após 5 min.",
      expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
    );
  });

  it("INT-CFG-P1: com desligamento em voo Esc e clique em Cancelar não desmontam PinInline", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = true;
    });
    montarSecaoProtecao("basico");
    await assentar();
    act(() => interruptor("Esconder valores").focus());
    await act(async () => ativarComTeclado(document.activeElement as HTMLElement));
    digitarPin(campoPin(), PIN_DE_TESTE);
    ipc.segurarProximo = true;

    await act(async () => {
      fireEvent.submit(campoPin().closest("form") as HTMLFormElement);
    });

    const cancelar = screen.getByRole("button", { name: "Cancelar" });
    expect(cancelar).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(campoPin(), { key: "Escape" });
    fireEvent.click(cancelar);
    expect(screen.getByLabelText("PIN para desligar")).toBeInTheDocument();

    await act(async () => ipc.soltar?.());
    await assentar();
    expect(screen.queryByLabelText("PIN para desligar")).toBeNull();
  });

  it("INT-CFG-P8: select de minutos expõe aria-busy e aria-disabled mantendo foco em voo e Desfazer respeita trava", async () => {
    reiniciarIpc((s) => {
      s.bloqueioInatividade.ativo = true;
      s.bloqueioInatividade.minutos = 15;
      s.camadasLigadas = 2;
    });
    montarSecaoProtecao("basico");
    await assentar();

    const select = screen.getByLabelText("Minutos até trancar") as HTMLSelectElement;
    act(() => select.focus());
    fireEvent.change(select, { target: { value: "5" } });
    await assentar();

    const chamadasToast = toastMock.success.mock.calls as unknown as [string, { action?: { onClick: () => void } }][];
    const desfazerPrimeiro = chamadasToast[chamadasToast.length - 1]?.[1]?.action?.onClick;
    expect(desfazerPrimeiro).toBeDefined();

    ipc.segurarProximo = true;
    fireEvent.change(select, { target: { value: "1" } });
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(select).toHaveAttribute("aria-busy", "true");
    expect(select).toHaveAttribute("aria-disabled", "true");
    expect(select).not.toBeDisabled();
    expect(select).toHaveFocus();

    // Desfazer clicado enquanto nova troca está em voo não dispara segunda chamada concorrente.
    desfazerPrimeiro?.();
    expect(chamadasDe("protecao_inatividade_definir")).toHaveLength(2);

    await act(async () => ipc.soltar?.());
    await assentar();
    expect(select).not.toHaveAttribute("aria-busy");
    expect(select).not.toHaveAttribute("aria-disabled");
  });
});
