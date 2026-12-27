import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar, montarSecaoProtecao } from "@/test/protecaoRender";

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
  toastMock.error.mockReset();
});

const captura = () => screen.getByRole("switch", { name: "Bloquear prints da janela" });

describe("SecaoProtecao: bloquear captura de tela", () => {
  it("liga_pelo_comando_de_camada_sem_pin", async () => {
    montarSecaoProtecao("basico");
    await assentar();
    expect(captura()).not.toBeDisabled();

    fireEvent.click(captura());
    await assentar();

    expect(chamadasDe("protecao_camada_alternar")).toEqual([
      { cmd: "protecao_camada_alternar", args: { requisicao: { camada: "capturaBloqueada", ativar: true, pin: undefined } } },
    ]);
    expect(captura()).toHaveAttribute("aria-checked", "true");
  });

  it("recusa_do_windows_fica_no_alerta_da_linha_e_o_interruptor_volta", async () => {
    ipc.falharCom = { codigo: "CAPTURA_DISPLAY_FALHOU", mensagem: "O Windows recusou o bloqueio de captura. A camada continua desligada." };
    montarSecaoProtecao("basico");
    await assentar();

    await act(async () => fireEvent.click(captura()));
    await assentar();

    expect(screen.getByRole("alert")).toHaveTextContent("O Windows recusou o bloqueio de captura.");
    expect(captura()).toHaveAttribute("aria-checked", "false");
  });

  it("flag_ligado_que_o_windows_nao_aplicou_mostra_nao_aplicada", async () => {
    reiniciarIpc((status) => {
      status.capturaBloqueada = { ativo: false, naoAplicada: true };
    });
    montarSecaoProtecao("basico");
    await assentar();

    expect(screen.getByText("Não aplicada")).toBeTruthy();
    expect(captura()).toHaveAttribute("aria-checked", "true");
  });
});
