import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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

const CAMINHO_FICTICIO = String.raw`C:\Perfis\Teste\OneDrive\app\planejador.db`;

beforeEach(() => {
  reiniciarIpc();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

const verificarAgora = () => screen.getByRole("button", { name: "Verificar agora" });

describe("SecaoProtecao: pastas fora da nuvem", () => {
  it("verificar_agora_so_aparece_com_a_camada_ligada", async () => {
    reiniciarIpc((status) => {
      status.pastasSeguras.ativo = false;
    });
    montarSecaoProtecao("avancado");
    await assentar();

    expect(screen.queryByRole("button", { name: "Verificar agora" })).toBeNull();
  });

  it("achou_nuvem_mostra_atencao_e_o_caminho_sem_mover_nada", async () => {
    ipc.pastasAchadas = { codigo: "pasta_sincronizada_onedrive", caminhos: [CAMINHO_FICTICIO] };
    montarSecaoProtecao("avancado");
    await assentar();

    fireEvent.click(verificarAgora());
    await assentar();

    expect(chamadasDe("protecao_pastas_verificar")).toHaveLength(1);
    expect(screen.getAllByText("Atenção: OneDrive").length).toBeGreaterThan(0);
    expect(screen.getByTitle(CAMINHO_FICTICIO).textContent).toBe(CAMINHO_FICTICIO);
  });

  it("limpo_confirma_na_tela_e_some_o_alerta", async () => {
    reiniciarIpc((status) => {
      status.pastasSeguras.alertaSincronizacao = "pasta_sincronizada_dropbox";
      status.pastasSeguras.pastasAfetadas = [CAMINHO_FICTICIO];
    });
    montarSecaoProtecao("avancado");
    await assentar();

    fireEvent.click(verificarAgora());
    await assentar();

    expect(screen.queryByText("Atenção: Dropbox")).toBeNull();
    expect(screen.queryByTitle(CAMINHO_FICTICIO)).toBeNull();
    expect(toastMock.success).toHaveBeenCalledWith("Nenhuma pasta na nuvem.", { duration: 2000 });
  });

  it("clique_duplo_com_a_varredura_em_voo_faz_uma_chamada_so", async () => {
    montarSecaoProtecao("avancado");
    await assentar();

    ipc.segurarProximo = true;
    fireEvent.click(verificarAgora());
    await waitFor(() => expect(ipc.soltar).not.toBeNull());
    const emVoo = screen.getByRole("button", { name: "Verificando…" });
    fireEvent.click(emVoo);
    expect(emVoo.getAttribute("aria-disabled")).toBe("true");
    expect(emVoo.getAttribute("aria-busy")).toBe("true");
    await act(async () => ipc.soltar?.());
    await assentar();

    expect(chamadasDe("protecao_pastas_verificar")).toHaveLength(1);
    expect(verificarAgora().getAttribute("aria-disabled")).toBe("false");
    expect(verificarAgora().getAttribute("aria-busy")).toBeNull();
  });

  it("falha_avisa_em_linguagem_simples", async () => {
    ipc.falharCom = { codigo: "ERRO_INTERNO", mensagem: "Algo deu errado. Tente de novo." };
    montarSecaoProtecao("avancado");
    await assentar();

    fireEvent.click(verificarAgora());
    await assentar();

    expect(toastMock.error).toHaveBeenCalledWith(
      "Algo deu errado. Tente de novo.",
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
  });
});
