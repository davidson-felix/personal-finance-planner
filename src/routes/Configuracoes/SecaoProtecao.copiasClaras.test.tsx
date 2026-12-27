import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar, ativarComTeclado, digitarPin, montarSecaoProtecao } from "@/test/protecaoRender";

const { toastMock, copiasControle } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
  copiasControle: { segurarListar: false, soltarListar: null as (() => void) | null },
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder: rustFalso } = await import("@/test/protecaoIpc");
  const interceptar = async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "protecao_copias_claras_listar" && copiasControle.segurarListar) {
      copiasControle.segurarListar = false;
      await new Promise<void>((r) => {
        copiasControle.soltarListar = r;
      });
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

beforeEach(() => {
  reiniciarIpc();
  copiasControle.segurarListar = false;
  copiasControle.soltarListar = null;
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

/** A contagem vem do Rust falso: espera ela chegar antes de olhar o diálogo. */
const contagemPronta = (dialogo: ReturnType<typeof within>) =>
  waitFor(() => expect(dialogo.queryByText("Contando as cópias…")).toBeNull());

const botao = () => document.getElementById("protecao-copias-claras-apagar");

describe("SecaoProtecao: apagar cópias em claro", () => {
  it("com_zero_copias_o_botao_fica_desabilitado", async () => {
    cenario({ cifrado: false });
    ipc.copiasClaras = {
      diarios: { quantidade: 0, tamanhoBytes: 0 },
      preMigracao: { quantidade: 0, tamanhoBytes: 0 },
      preRestauracao: { quantidade: 0, tamanhoBytes: 0 },
      totalArquivos: 0,
      totalBytes: 0,
    };
    montarSecaoProtecao("avancado");
    await assentar();

    expect(botao()).toBeDisabled();
  });

  it("com_o_banco_cifrado_o_botao_abre_o_dialogo_pelo_teclado_sem_chamar_apagar", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();
    expect(botao()).not.toBeNull();

    ativarComTeclado(botao() as HTMLElement, "Enter");
    await assentar();

    const dialogo = within(screen.getByRole("dialog"));
    await contagemPronta(dialogo);
    expect(dialogo.getByRole("heading", { name: "Apagar cópias em claro" })).toBeTruthy();
    expect(dialogo.getByText("Total: 6 cópias · 24 KB")).toBeTruthy();
    expect(chamadasDe("protecao_copias_claras_listar").length).toBeGreaterThanOrEqual(1);
    expect(chamadasDe("protecao_copias_claras_apagar")).toHaveLength(0);

    ativarComTeclado(dialogo.getByRole("button", { name: "Cancelar" }), "Enter");
    await assentar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(botao());
  });

  it("apagar_com_o_pin_chama_o_rust_relê_o_status_e_desabilita_o_botao_ao_zerar", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();
    ativarComTeclado(botao() as HTMLElement, "Enter");
    await assentar();
    const statusAntes = chamadasDe("protecao_status").length;

    const dialogo = within(screen.getByRole("dialog"));
    await contagemPronta(dialogo);
    digitarPin(dialogo.getByLabelText("PIN"), PIN_DE_TESTE);
    fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
    await assentar();

    expect(chamadasDe("protecao_copias_claras_apagar")).toHaveLength(1);
    expect(chamadasDe("protecao_status").length).toBeGreaterThan(statusAntes);
    expect(dialogo.getByText("6 cópias apagadas · 24 KB liberados.")).toBeTruthy();
    ativarComTeclado(dialogo.getByRole("button", { name: "Fechar" }), "Enter");
    await assentar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(botao()).toBeDisabled();
  });

  it("sem_backup_testado_o_dialogo_leva_ao_backup_cifrado_e_nao_oferece_apagar", async () => {
    cenario({ cifrado: true, backup: false });
    const aoIrParaBackup = vi.fn();
    montarSecaoProtecao("avancado", { aoIrParaBackup });
    await assentar();

    ativarComTeclado(botao() as HTMLElement, "Enter");
    await assentar();
    const dialogo = within(screen.getByRole("dialog"));
    await contagemPronta(dialogo);
    expect(dialogo.queryByLabelText("PIN")).toBeNull();
    ativarComTeclado(dialogo.getByRole("button", { name: "Ir para Backup cifrado" }), "Enter");
    await assentar();

    expect(aoIrParaBackup).toHaveBeenCalledTimes(1);
    expect(chamadasDe("protecao_copias_claras_apagar")).toHaveLength(0);
  });

  it("com_pasta_extra_configurada_o_dialogo_avisa_que_ela_fica_de_fora_sem_mostrar_o_caminho", async () => {
    cenario({ cifrado: true });
    ipc.pastaExtra = "E:\\Exemplo\\Pendrive";
    montarSecaoProtecao("avancado");
    await assentar();

    ativarComTeclado(botao() as HTMLElement, "Enter");
    await assentar();
    const dialogo = within(screen.getByRole("dialog"));
    await contagemPronta(dialogo);

    expect(
      dialogo.getByText("Sua pasta de cópia extra não é limpa por aqui. Apague as cópias antigas dela à mão."),
    ).toBeTruthy();
    expect(dialogo.queryByText(/Pendrive/)).toBeNull();
    expect(dialogo.getByLabelText("PIN")).toBeTruthy();
  });

  it("sem_pasta_extra_o_dialogo_nao_tem_aviso", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();

    ativarComTeclado(botao() as HTMLElement, "Enter");
    await assentar();
    const dialogo = within(screen.getByRole("dialog"));
    await contagemPronta(dialogo);

    expect(dialogo.queryByText(/cópia extra/)).toBeNull();
  });

  it("ao_reabrir_o_dialogo_nao_mostra_a_contagem_da_abertura_anterior", async () => {
    cenario({ cifrado: true });
    montarSecaoProtecao("avancado");
    await assentar();
    ativarComTeclado(botao() as HTMLElement, "Enter");
    await assentar();
    const primeiro = within(screen.getByRole("dialog"));
    await contagemPronta(primeiro);
    expect(primeiro.getByText(/^Total: 6 cópias/)).toBeTruthy();
    ativarComTeclado(primeiro.getByRole("button", { name: "Cancelar" }), "Enter");
    await assentar();
    expect(screen.queryByRole("dialog")).toBeNull();

    // O disco mudou enquanto o diálogo estava fechado (o backup do dia apagou cópias antigas).
    ipc.copiasClaras = {
      diarios: { quantidade: 1, tamanhoBytes: 2048 },
      preMigracao: { quantidade: 0, tamanhoBytes: 0 },
      preRestauracao: { quantidade: 0, tamanhoBytes: 0 },
      totalArquivos: 1,
      totalBytes: 2048,
    };
    ativarComTeclado(botao() as HTMLElement, "Enter");

    const segundo = within(screen.getByRole("dialog"));
    expect(segundo.queryByText(/^Total: 6 cópias/)).toBeNull();
    expect(segundo.queryByRole("button", { name: /^Apagar \d+ cópia/ })).toBeNull();
    await contagemPronta(segundo);
    expect(segundo.getByText(/^Total: 1 cópia /)).toBeTruthy();
  });

  it("INT-CFG-P12: botão Apagar cópias expõe aria-busy durante carregamento inicial da contagem", async () => {
    cenario({ cifrado: true });
    copiasControle.segurarListar = true;
    montarSecaoProtecao("avancado");
    await waitFor(() => expect(botao()).not.toBeNull());

    expect(botao()).toBeDisabled();
    expect(botao()).toHaveAttribute("aria-busy", "true");

    await act(async () => copiasControle.soltarListar?.());
    await assentar();

    expect(botao()).not.toHaveAttribute("aria-busy");
    expect(botao()).toBeEnabled();
  });
});
