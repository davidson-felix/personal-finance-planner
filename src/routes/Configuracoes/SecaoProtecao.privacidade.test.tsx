import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar, digitarPin, montarSecaoProtecao } from "@/test/protecaoRender";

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
  reiniciarIpc((status) => {
    status.modoPrivacidade = { ativo: true, sempreAbrirOculto: false };
    status.camadasLigadas = 2;
  });
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

const sempreOculto = () => screen.getByRole("switch", { name: "Abrir sempre escondido" });

describe("SecaoProtecao: abrir sempre escondido", () => {
  it("so_aparece_com_esconder_valores_ligado", async () => {
    reiniciarIpc((status) => {
      status.modoPrivacidade = { ativo: false, sempreAbrirOculto: false };
    });
    montarSecaoProtecao("basico");
    await assentar();

    expect(screen.queryByRole("switch", { name: "Abrir sempre escondido" })).toBeNull();
  });

  it("INT-CFG-P8: com IPC pendente Abrir sempre escondido expõe aria-busy e aria-disabled sem perder foco", async () => {
    montarSecaoProtecao("basico");
    await assentar();

    const sw = sempreOculto();
    act(() => sw.focus());
    ipc.segurarProximo = true;
    fireEvent.click(sw);
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(sw).toHaveAttribute("aria-busy", "true");
    expect(sw).toHaveAttribute("aria-disabled", "true");
    expect(sw).not.toBeDisabled();
    expect(sw).toHaveFocus();

    await act(async () => ipc.soltar?.());
    await assentar();

    expect(sw).not.toHaveAttribute("aria-busy");
    expect(sw).not.toHaveAttribute("aria-disabled");
  });

  it("ligar_responde_na_hora_e_grava_pelo_comando_proprio_sem_pin", async () => {
    montarSecaoProtecao("basico");
    await assentar();
    expect(sempreOculto().getAttribute("aria-checked")).toBe("false");

    ipc.segurarProximo = true; // o Rust só responde quando o teste soltar
    fireEvent.click(sempreOculto());
    // Espera o IPC chegar ao Rust falso (preso): o que a tela mostra agora veio da troca otimista, não da resposta.
    await waitFor(() => expect(ipc.soltar).not.toBeNull());
    expect(sempreOculto().getAttribute("aria-checked")).toBe("true");
    expect(ipc.status.modoPrivacidade.sempreAbrirOculto).toBe(false);
    await act(async () => ipc.soltar?.());
    await assentar();

    expect(chamadasDe("protecao_privacidade_definir")).toEqual([
      { cmd: "protecao_privacidade_definir", args: { dados: { sempreAbrirOculto: true } } },
    ]);
    expect(ipc.status.modoPrivacidade.sempreAbrirOculto).toBe(true);
  });

  it("desligar_nao_pede_pin_porque_e_preferencia_e_nao_camada", async () => {
    reiniciarIpc((status) => {
      status.modoPrivacidade = { ativo: true, sempreAbrirOculto: true };
    });
    montarSecaoProtecao("basico");
    await assentar();

    fireEvent.click(sempreOculto());
    await assentar();

    expect(screen.queryByLabelText("PIN para desligar")).toBeNull();
    expect(ipc.status.modoPrivacidade.sempreAbrirOculto).toBe(false);
  });

  it("falha_do_rust_devolve_o_interruptor_e_avisa", async () => {
    ipc.falharCom = { codigo: "ARGUMENTO_INVALIDO", mensagem: "Pedido inválido." };
    montarSecaoProtecao("basico");
    await assentar();

    fireEvent.click(sempreOculto());
    await assentar();

    expect(sempreOculto().getAttribute("aria-checked")).toBe("false");
    expect(toastMock.error).toHaveBeenCalledWith(
      "Pedido inválido.",
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
  });

  it("desligar_esconder_valores_leva_o_sempre_oculto_junto", async () => {
    reiniciarIpc((status) => {
      status.modoPrivacidade = { ativo: true, sempreAbrirOculto: true };
    });
    montarSecaoProtecao("basico");
    await assentar();

    fireEvent.click(screen.getByRole("switch", { name: "Esconder valores" }));
    digitarPin(screen.getByLabelText("PIN para desligar"), PIN_DE_TESTE);
    await act(async () => fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement));
    await assentar();

    expect(ipc.status.modoPrivacidade).toEqual({ ativo: false, sempreAbrirOculto: false });
  });

  it("desfazer_de_desligar_esconder_valores_devolve_tambem_abrir_sempre_escondido", async () => {
    reiniciarIpc((status) => {
      status.modoPrivacidade = { ativo: true, sempreAbrirOculto: true };
    });
    montarSecaoProtecao("basico");
    await assentar();

    fireEvent.click(screen.getByRole("switch", { name: "Esconder valores" }));
    digitarPin(screen.getByLabelText("PIN para desligar"), PIN_DE_TESTE);
    await act(async () => fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement));
    await assentar();

    expect(ipc.status.modoPrivacidade).toEqual({ ativo: false, sempreAbrirOculto: false });

    const chamadas = toastMock.success.mock.calls as unknown as [string, { action?: { onClick: () => void } }][];
    const ultimo = chamadas[chamadas.length - 1];
    expect(ultimo[1].action?.onClick).toBeDefined();

    await act(async () => ultimo[1].action?.onClick());
    await assentar();

    expect(ipc.status.modoPrivacidade).toEqual({ ativo: true, sempreAbrirOculto: true });
    expect(screen.getByRole("switch", { name: "Esconder valores" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Abrir sempre escondido" })).toHaveAttribute("aria-checked", "true");
  });
});
