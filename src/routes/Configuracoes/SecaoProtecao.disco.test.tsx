import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar, montarSecaoProtecao } from "@/test/protecaoRender";
import { SecaoProtecao } from "./SecaoProtecao";

const { toastMock, discoControle } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
  discoControle: { segurar: false, soltar: null as (() => void) | null },
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder: rustFalso } = await import("@/test/protecaoIpc");
  const interceptar = async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "protecao_disco_abrir_config" && discoControle.segurar) {
      discoControle.segurar = false;
      const resposta = rustFalso(cmd, args);
      await new Promise<void>((r) => {
        discoControle.soltar = r;
      });
      return resposta;
    }
    return rustFalso(cmd, args);
  };
  return {
    ...original,
    invokeCommand: interceptar,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      interceptar(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

const ABRIR = "Abrir no Windows";
const MENSAGEM_DO_RUST =
  "Não foi possível abrir a configuração do Windows. Abra Configurações > Privacidade e segurança > Criptografia de dispositivo.";

beforeEach(() => {
  reiniciarIpc();
  discoControle.segurar = false;
  discoControle.soltar = null;
  toastMock.error.mockReset();
});

describe("SecaoProtecao: disco protegido", () => {
  it("abrir_chama_o_comando_rust_sem_mandar_uri", async () => {
    montarSecaoProtecao("avancado");
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: ABRIR }));
    await assentar();

    const chamadas = chamadasDe("protecao_disco_abrir_config");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0].args).toBeUndefined();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("(B2-CFG-6) parte avancado: erro em Abrir no Windows usa toast persistente", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoProtecao parte="avancado" />
      </QueryClientProvider>,
    );
    await assentar();
    ipc.falharCom = { codigo: "URI_ESQUEMA_INVALIDO", mensagem: MENSAGEM_DO_RUST };

    fireEvent.click(screen.getByRole("button", { name: ABRIR }));
    await assentar();

    expect(toastMock.error).toHaveBeenCalledWith(
      MENSAGEM_DO_RUST,
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
  });

  it("INT-CFG-P2: clique duplo em Abrir no Windows envia 1 IPC e expõe aria-disabled e aria-busy em voo", async () => {
    montarSecaoProtecao("avancado");
    await assentar();

    discoControle.segurar = true;
    const botao = screen.getByRole("button", { name: ABRIR });
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() => expect(discoControle.soltar).not.toBeNull());

    expect(botao).toHaveAttribute("aria-disabled", "true");
    expect(botao).toHaveAttribute("aria-busy", "true");
    expect(chamadasDe("protecao_disco_abrir_config")).toHaveLength(1);

    await act(async () => discoControle.soltar?.());
    await assentar();
    expect(botao).not.toHaveAttribute("aria-disabled");
    expect(botao).not.toHaveAttribute("aria-busy");
  });
});
