import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar, ativarComTeclado, digitarPin, montarSecaoProtecao } from "@/test/protecaoRender";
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
  toastMock.error.mockReset();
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

/** Cenário: backup testado há pouco (ou não) e o banco cifrado ligado (ou não). */
function cenario({ backup = true, cifrado = false, pendente = false }: { backup?: boolean; cifrado?: boolean; pendente?: boolean } = {}) {
  reiniciarIpc((status) => {
    status.bancoCifrado = {
      ativo: cifrado,
      ativadoEm: cifrado ? "2026-01-12T12:00:00.000Z" : null,
      backupRecenteDisponivel: backup,
      migracaoPendente: pendente,
    };
    status.backupCifrado = {
      ultimoTesteEm: backup ? "2026-01-12T12:00:00.000Z" : null,
      validoParaBancoCifrado: backup,
    };
  });
}

// `hidden`: com o diálogo aberto o resto da página fica `aria-hidden`.
const interruptor = () => screen.getByRole("switch", { name: "Banco cifrado", hidden: true });
const cifrar = () => chamadasDe("protecao_banco_cifrar");
const decifrar = () => chamadasDe("protecao_banco_decifrar");

describe("SecaoProtecao: linha Banco cifrado", () => {
  it("desligada_com_backup_testado_o_interruptor_so_abre_o_dialogo_e_nao_chama_o_rust", async () => {
    cenario();
    montarSecaoProtecao("avancado");
    await assentar();
    expect(screen.queryByText("Em breve")).toBeNull();
    expect(interruptor().getAttribute("aria-checked")).toBe("false");
    expect(interruptor().hasAttribute("disabled")).toBe(false);

    ativarComTeclado(interruptor());
    await assentar();

    expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "Cifrar o banco" })).toBeTruthy();
    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(0);
    expect(cifrar()).toHaveLength(0);
    expect(interruptor().getAttribute("aria-checked")).toBe("false");
  });

  it("sem_backup_testado_o_interruptor_fica_inerte_com_o_motivo_e_o_botao_que_resolve", async () => {
    cenario({ backup: false });
    const aoIrParaBackup = vi.fn();
    montarSecaoProtecao("avancado", { aoIrParaBackup });
    await assentar();

    expect(interruptor().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Teste um backup cifrado antes.")).toBeTruthy();
    ativarComTeclado(screen.getByRole("button", { name: "Ir para Backup cifrado" }), "Enter");
    await assentar();

    expect(aoIrParaBackup).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ligada_mostra_desde_quando_e_desligar_pede_o_pin_da_linha_e_usa_o_comando_de_decifrar", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();
    expect(screen.getByText("Ligada desde 12/01")).toBeTruthy();

    ativarComTeclado(interruptor());
    await assentar();
    digitarPin(screen.getByLabelText("PIN para desligar"), PIN_DE_TESTE);
    fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement);
    await assentar();

    expect(decifrar()).toHaveLength(1);
    expect(decifrar()[0].args).toEqual({ dados: { pin: PIN_DE_TESTE } });
    // O banco só troca de arquivo no boot: nada de `protecao_camada_alternar` nem de «Desfazer».
    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(0);
    expect(toastMock).not.toHaveBeenCalled();
    expect(screen.getByText("Reiniciando…")).toBeTruthy();
  });

  it("desligar_com_pin_errado_fica_na_linha_e_o_estado_volta", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();

    ativarComTeclado(interruptor());
    await assentar();
    digitarPin(screen.getByLabelText("PIN para desligar"), "0000");
    fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement);
    await assentar();

    expect(screen.getByRole("alert").textContent).toContain("PIN incorreto");
    expect(screen.getByText("Ligada desde 12/01")).toBeTruthy();
    expect(screen.queryByText("Reiniciando…")).toBeNull();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("falha_ao_decifrar_mostra_o_erro_na_linha_e_nao_em_toast", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();
    ipc.falharCom = { codigo: "MIGRACAO_BANCO_FALHOU", mensagem: "O banco não foi alterado. Libere espaço no disco e tente de novo." };

    ativarComTeclado(interruptor());
    await assentar();
    digitarPin(screen.getByLabelText("PIN para desligar"), PIN_DE_TESTE);
    fireEvent.submit(screen.getByLabelText("PIN para desligar").closest("form") as HTMLFormElement);
    await assentar();

    expect(screen.getByRole("alert").textContent).toContain("O banco não foi alterado");
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(screen.queryByText("Reiniciando…")).toBeNull();
  });

  it("migracao_pendente_diz_que_aplica_ao_reiniciar", async () => {
    cenario({ pendente: true });
    montarSecaoProtecao("avancado");
    await assentar();

    expect(screen.getByText("Pendente: aplica ao reiniciar")).toBeTruthy();
  });

  it("ja_cifrado_com_backup_vencido_ainda_deixa_desligar", async () => {
    // O teste de 7 dias só é pré-requisito para cifrar; quem já está cifrado precisa poder decifrar.
    cenario({ cifrado: true, backup: false });
    montarSecaoProtecao("avancado");
    await assentar();

    expect(interruptor().hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText("Teste um backup cifrado antes.")).toBeNull();
  });

  it("em modo avancado, clicar em 'Ir para Backup cifrado' invoca acoes.irParaBackupCifrado / aoIrParaBackup (B-CFG-15)", async () => {
    cenario({ backup: false });
    const aoIrParaBackup = vi.fn();
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <SecaoProtecao parte="avancado" aoIrParaBackup={aoIrParaBackup} />
      </QueryClientProvider>,
    );
    await assentar();

    const botao = screen.getByRole("button", { name: "Ir para Backup cifrado" });
    fireEvent.click(botao);
    expect(aoIrParaBackup).toHaveBeenCalledTimes(1);
  });
});
