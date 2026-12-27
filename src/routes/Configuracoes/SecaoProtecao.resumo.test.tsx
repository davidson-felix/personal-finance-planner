import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar, montarSecaoProtecao } from "@/test/protecaoRender";
import { SecaoProtecao } from "./SecaoProtecao";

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
  toastMock.mockReset();
  toastMock.success.mockReset();
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => vi.unstubAllGlobals());


describe("SecaoProtecao: linha Resumo para IA", () => {
  it("ligar_abre_a_previa_e_so_o_botao_do_dialogo_grava", async () => {
    montarSecaoProtecao("avancado");
    await assentar();
    expect(screen.getByRole("button", { name: "Gerar" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Gerar" }));
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await assentar();
    expect(within(screen.getByRole("dialog")).getByText("Resumo para IA", { selector: "h2" })).toBeTruthy();
    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(0);
    expect(chamadasDe("protecao_resumo_ia_gravar")).toHaveLength(0);

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Ligar e gravar" }));
    await assentar();

    expect(chamadasDe("protecao_resumo_ia_gravar")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Atualizar ou desligar…" })).toBeTruthy();
  });

  it("desligar_com_pin_errado_mantem_a_camada_e_o_erro_fica_no_dialogo", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "resumo.json" };
    });
    montarSecaoProtecao("avancado");
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: "Atualizar ou desligar…" }));
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await assentar();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Desligar resumo" }));
    await assentar();

    fireEvent.change(screen.getByLabelText("PIN"), { target: { value: "0000" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await assentar();

    expect(screen.getByRole("alert").textContent).toContain("PIN incorreto");
    expect(ipc.status.resumoIA.ativo).toBe(true);
  });

  it("atualizar_arquivo_reabre_a_previa_sem_desligar_a_camada", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "resumo.json" };
    });
    montarSecaoProtecao("avancado");
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: "Atualizar ou desligar…" }));
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await assentar();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Atualizar arquivo" }));
    await assentar();

    expect(chamadasDe("protecao_resumo_ia_gravar")).toHaveLength(1);
    expect(ipc.status.resumoIA.ativo).toBe(true);
  });

  it("desligar_pelo_modal_com_jaLigada_desliga_camada_e_apaga_arquivo (B-CFG-16)", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "resumo.json" };
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <SecaoProtecao parte="avancado" />
      </QueryClientProvider>,
    );
    await assentar();

    const btnResumo = screen.getByRole("button", { name: "Atualizar ou desligar…" });
    fireEvent.click(btnResumo);
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await assentar();

    const btnDesligar = within(screen.getByRole("dialog")).getByRole("button", { name: "Desligar resumo" });
    fireEvent.click(btnDesligar);
    await assentar();

    // Diálogo de PIN aberto automaticamente pelo usePinParaExportar
    const inputPin = screen.getByLabelText("PIN");
    fireEvent.change(inputPin, { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await assentar();

    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(1);
    expect(chamadasDe("protecao_camada_alternar")[0]?.args).toEqual({
      requisicao: { camada: "resumoIA", ativar: false, pin: "1234" },
    });
    expect(ipc.status.resumoIA).toEqual({ ativo: false, caminhoArquivo: null });
    expect(toastMock.success).toHaveBeenCalledWith("Resumo para IA: desligado. Arquivo apagado.", {
      duration: 2000,
    });
    expect(toastMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
