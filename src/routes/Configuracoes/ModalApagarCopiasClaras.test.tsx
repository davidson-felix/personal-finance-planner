import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { ativarComTeclado, assentar, digitarPin } from "@/test/protecaoRender";
import { ModalApagarCopiasClaras } from "./ModalApagarCopiasClaras";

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

// Stubs de jsdom que o Dialog do Base UI exige (mesmo molde de ModalCifrarBanco.test.tsx).
beforeEach(() => {
  reiniciarIpc((status) => {
    status.bancoCifrado = { ativo: true, ativadoEm: "2026-01-12T12:00:00.000Z", backupRecenteDisponivel: true, migracaoPendente: false };
  });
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

const acoes = { definirPin: vi.fn(), irParaBackupCifrado: vi.fn() };

function Bancada({ backupRecente }: { backupRecente: boolean }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <button type="button" id="gatilho" onClick={() => setAberto(true)}>
        Abrir
      </button>
      <ModalApagarCopiasClaras
        aberto={aberto}
        backupRecente={backupRecente}
        idDoGatilho="gatilho"
        acoes={acoes}
        aoFechar={() => setAberto(false)}
      />
    </>
  );
}

/** Abre o diálogo só pelo teclado (Enter no gatilho), como o resto da seção. */
async function abrir({ backupRecente = true }: { backupRecente?: boolean } = {}) {
  acoes.definirPin.mockReset();
  acoes.irParaBackupCifrado.mockReset();
  // O Rust falso confere o mesmo fato que o modal recebe por prop.
  ipc.status.bancoCifrado.backupRecenteDisponivel = backupRecente;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Bancada backupRecente={backupRecente} />
    </QueryClientProvider>,
  );
  ativarComTeclado(screen.getByRole("button", { name: "Abrir" }), "Enter");
  await assentar();
  const dialogo = within(screen.getByRole("dialog"));
  // A contagem vem do Rust falso: só segue quando ela terminou, com sucesso ou erro.
  await waitFor(() => expect(dialogo.queryByText("Contando as cópias…")).toBeNull());
  return dialogo;
}

const apagar = () => screen.queryByRole("button", { name: /^Apagar \d+ cópias?$/ });
const comandos = () => chamadasDe("protecao_copias_claras_apagar");

function digitarEEnviar(dialogo: ReturnType<typeof within>, pin: string) {
  digitarPin(dialogo.getByLabelText("PIN"), pin);
  fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
}

describe("ModalApagarCopiasClaras", () => {
  it("mostra_contagem_e_tamanho_por_tipo_e_o_total_sem_nenhum_caminho", async () => {
    const dialogo = await abrir();
    const itens = dialogo.getAllByRole("listitem").map((item) => item.textContent);

    expect(itens).toEqual([
      "Backups diários · 2 cópias · 8 KB",
      "Antes de migrar · 1 cópia · 4 KB",
      "Antes de restaurar · 3 cópias · 12 KB",
    ]);
    expect(dialogo.getByText("Total: 6 cópias · 24 KB")).toBeTruthy();
    expect(apagar()?.textContent).toBe("Apagar 6 cópias");
    // A tela mostra só contagens: nenhuma barra de caminho nem nome de arquivo.
    expect(screen.getByRole("dialog").textContent).not.toMatch(/[\\/]|\.db/);
  });

  it("tipo_sem_copias_nao_aparece_na_lista", async () => {
    ipc.copiasClaras.preMigracao = { quantidade: 0, tamanhoBytes: 0 };
    ipc.copiasClaras.totalArquivos = 5;
    const dialogo = await abrir();

    expect(dialogo.queryByText(/Antes de migrar/)).toBeNull();
    expect(apagar()?.textContent).toBe("Apagar 5 cópias");
  });

  it("sem_copias_diz_nenhuma_copia_e_nao_oferece_apagar_nem_pin", async () => {
    ipc.copiasClaras = {
      diarios: { quantidade: 0, tamanhoBytes: 0 },
      preMigracao: { quantidade: 0, tamanhoBytes: 0 },
      preRestauracao: { quantidade: 0, tamanhoBytes: 0 },
      totalArquivos: 0,
      totalBytes: 0,
    };
    const dialogo = await abrir();

    expect(dialogo.getByText("Nenhuma cópia em claro.")).toBeTruthy();
    expect(apagar()).toBeNull();
    expect(dialogo.queryByLabelText("PIN")).toBeNull();
    const botaoFechar = dialogo.getByRole("button", { name: "Fechar" });
    expect(botaoFechar).toBeTruthy();
    expect(botaoFechar.className).not.toContain("bg-cta");
  });

  it("sem_backup_cifrado_recente_nao_existe_botao_apagar_e_aparece_o_que_resolve", async () => {
    const dialogo = await abrir({ backupRecente: false });

    expect(apagar()).toBeNull();
    expect(dialogo.queryByLabelText("PIN")).toBeNull();
    expect(dialogo.getByText(/Teste um backup cifrado antes/)).toBeTruthy();
    ativarComTeclado(dialogo.getByRole("button", { name: "Ir para Backup cifrado" }), "Enter");
    await assentar();
    expect(acoes.irParaBackupCifrado).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(comandos()).toHaveLength(0);
  });

  it("avisa_que_apagar_nao_e_destruir_o_arquivo", async () => {
    const dialogo = await abrir();

    expect(dialogo.getByText(/o Windows ainda pode recuperá-lo/)).toBeTruthy();
    expect(dialogo.queryByText(/destru(i|ir|ição)\b/i)).toBeNull();
  });

  it("o_foco_comeca_no_pin_e_enter_apaga_mostrando_o_que_saiu_sem_toast", async () => {
    const dialogo = await abrir();
    expect(document.activeElement).toBe(dialogo.getByLabelText("PIN"));

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();

    expect(comandos()).toHaveLength(1);
    expect(comandos()[0].args).toEqual({ dados: { pin: PIN_DE_TESTE } });
    expect(dialogo.getByText("6 cópias apagadas · 24 KB liberados.")).toBeTruthy();
    expect(dialogo.queryByLabelText("PIN")).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
    // Resultado lido, Fechar leva o foco de volta ao gatilho.
    expect(document.activeElement).toBe(dialogo.getByRole("button", { name: "Fechar" }));
    ativarComTeclado(dialogo.getByRole("button", { name: "Fechar" }), "Enter");
    await assentar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("gatilho"));
  });

  it("apagamento_parcial_conta_as_falhas_e_diz_como_resolver", async () => {
    const dialogo = await abrir();
    ipc.apagarFalhas = 1;

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();

    expect(dialogo.getByText("5 cópias apagadas · 20 KB liberados.")).toBeTruthy();
    expect(dialogo.getByText(/1 cópia não saiu por inteiro/)).toBeTruthy();
    expect(dialogo.getByText(/Feche outros programas e tente de novo/)).toBeTruthy();
  });

  it("enter_duplo_apaga_uma_vez_e_esc_nao_fecha_com_o_rust_trabalhando", async () => {
    const dialogo = await abrir();
    ipc.segurarProximo = true;

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(comandos()).toHaveLength(1);
    expect(apagar()?.getAttribute("aria-disabled")).toBe("true");
    expect(dialogo.getByRole("status").textContent).toContain("Apagando…");
    fireEvent.keyDown(dialogo.getByLabelText("PIN"), { key: "Escape" });
    await assentar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => ipc.soltar?.());
    await assentar();
    expect(dialogo.getByText(/cópias apagadas/)).toBeTruthy();
  });

  it("pin_vazio_nao_chama_o_rust", async () => {
    const dialogo = await abrir();

    fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
    await assentar();

    expect(comandos()).toHaveLength(0);
  });

  it("pin_errado_fica_no_dialogo_sem_toast_o_pin_volta_vazio_com_foco_e_nada_e_apagado", async () => {
    const dialogo = await abrir();

    digitarEEnviar(dialogo, "9999");
    await assentar();

    const alerta = dialogo.getByRole("alert");
    expect(alerta.textContent).toContain("PIN incorreto. Digite de novo.");
    expect(toastMock.error).not.toHaveBeenCalled();
    expect((dialogo.getByLabelText("PIN") as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(dialogo.getByLabelText("PIN"));
    expect(ipc.copiasClaras.totalArquivos).toBe(6);
    // O erro fica até ser fechado; Fechar devolve o foco ao campo.
    ativarComTeclado(within(alerta.parentElement as HTMLElement).getByRole("button", { name: "Fechar" }), "Enter");
    await assentar();
    expect(dialogo.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(dialogo.getByLabelText("PIN"));
  });

  it("sem_backup_recente_vindo_do_rust_oferece_ir_para_backup_cifrado", async () => {
    const dialogo = await abrir();
    // O status do modal estava velho: o Rust é quem sabe que o teste venceu.
    ipc.status.bancoCifrado.backupRecenteDisponivel = false;

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();
    ativarComTeclado(dialogo.getByRole("button", { name: "Ir para Backup cifrado" }), "Enter");
    await assentar();

    expect(acoes.irParaBackupCifrado).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("erro_ao_contar_fica_no_dialogo_e_nao_oferece_apagar", async () => {
    ipc.falharCom = { codigo: "ERRO_INTERNO", mensagem: "Algo deu errado. Tente de novo." };
    const dialogo = await abrir();

    expect(dialogo.getByRole("alert").textContent).toContain("Algo deu errado. Tente de novo.");
    expect(apagar()).toBeNull();
    expect(dialogo.queryByLabelText("PIN")).toBeNull();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("esc_cancela_sem_chamar_o_rust_e_o_foco_volta_ao_gatilho", async () => {
    const dialogo = await abrir();

    fireEvent.keyDown(dialogo.getByLabelText("PIN"), { key: "Escape" });
    await assentar();

    expect(comandos()).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("gatilho"));
  });

  it("INT-CFG-P5+P7: status polite sempre montado no rodapé e em voo Cancelar tem aria-disabled e submit tem aria-busy", async () => {
    const dialogo = await abrir();
    const status = dialogo.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("");

    ipc.segurarProximo = true;
    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(status.textContent).toBe("Apagando…");
    expect(dialogo.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    expect(apagar()).toHaveAttribute("aria-busy", "true");

    await act(async () => ipc.soltar?.());
    await assentar();
  });

  it("INT-CFG-P6: mover foco antes do tick após fechar não rouba foco e desmontar não lança erro", async () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={cliente}>
        <button type="button" id="outro-alvo">
          Outro
        </button>
        <Bancada backupRecente />
      </QueryClientProvider>,
    );
    ativarComTeclado(screen.getByRole("button", { name: "Abrir" }), "Enter");
    await assentar();
    const dialogo = within(screen.getByRole("dialog"));
    await waitFor(() => expect(dialogo.queryByText("Contando as cópias…")).toBeNull());

    fireEvent.click(dialogo.getByRole("button", { name: "Cancelar" }));
    const outro = document.getElementById("outro-alvo") as HTMLButtonElement;
    outro.focus();
    await assentar();
    expect(document.activeElement).toBe(outro);

    ativarComTeclado(screen.getByRole("button", { name: "Abrir" }), "Enter");
    await assentar();
    const dialogo2 = within(screen.getByRole("dialog"));
    await waitFor(() => expect(dialogo2.queryByText("Contando as cópias…")).toBeNull());
    fireEvent.click(dialogo2.getByRole("button", { name: "Cancelar" }));
    unmount();
    await assentar();
  });

  it("INT-CFG-P12: clicar em Apagar cópias com PIN vazio devolve foco ao campo PIN", async () => {
    const dialogo = await abrir();
    const btnApagar = apagar() as HTMLElement;
    btnApagar.focus();
    expect(btnApagar).toHaveFocus();

    fireEvent.click(btnApagar);
    await assentar();

    expect(comandos()).toHaveLength(0);
    expect(dialogo.getByLabelText("PIN")).toHaveFocus();
  });

  it("VIS-CFG-S1+S2: rodapé do formulário tem flex-wrap e botão Apagar usa estilo destrutivo sem bg-cta", async () => {
    await abrir();
    const btnApagar = apagar() as HTMLElement;
    expect(btnApagar).toHaveClass("bt", "dan", "text-negative");
    expect(btnApagar.className).not.toContain("bg-cta");
    expect(btnApagar.parentElement).toHaveClass("flex-wrap");
  });
});
