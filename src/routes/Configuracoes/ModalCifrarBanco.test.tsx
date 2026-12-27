import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, PIN_DE_TESTE, reiniciarIpc } from "@/test/protecaoIpc";
import { ativarComTeclado, assentar, digitarPin } from "@/test/protecaoRender";
import { ModalCifrarBanco } from "./ModalCifrarBanco";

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

// Meio-dia UTC: o «dd/mm» é o mesmo em qualquer fuso do Brasil.
const TESTADO_EM = "2026-01-12T12:00:00.000Z";

// Stubs de jsdom que o Dialog do Base UI exige (mesmo molde de ModalResumoIA.test.tsx).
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

interface Cenario {
  backupRecente?: boolean;
  temPin?: boolean;
}

const acoes = { definirPin: vi.fn(), irParaBackupCifrado: vi.fn() };

function Bancada({ backupRecente, temPin }: Required<Cenario>) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <button type="button" id="gatilho" onClick={() => setAberto(true)}>
        Abrir
      </button>
      <ModalCifrarBanco
        aberto={aberto}
        backupRecente={backupRecente}
        backupTestadoEm={backupRecente ? TESTADO_EM : null}
        temPin={temPin}
        idDoGatilho="gatilho"
        acoes={acoes}
        aoFechar={() => setAberto(false)}
      />
    </>
  );
}

/** Abre o diálogo só pelo teclado (Enter no gatilho), como o resto da seção. */
async function abrir({ backupRecente = true, temPin = true }: Cenario = {}) {
  acoes.definirPin.mockReset();
  acoes.irParaBackupCifrado.mockReset();
  // O Rust falso confere o mesmo fato que o modal recebe por prop.
  ipc.status.bancoCifrado.backupRecenteDisponivel = backupRecente;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Bancada backupRecente={backupRecente} temPin={temPin} />
    </QueryClientProvider>,
  );
  ativarComTeclado(screen.getByRole("button", { name: "Abrir" }), "Enter");
  await assentar();
  return within(screen.getByRole("dialog"));
}

const cifrar = () => screen.queryByRole("button", { name: "Cifrar e reiniciar" });
const comandos = () => chamadasDe("protecao_banco_cifrar");

function digitarEEnviar(dialogo: ReturnType<typeof within>, pin: string) {
  digitarPin(dialogo.getByLabelText("PIN"), pin);
  fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
}

describe("ModalCifrarBanco", () => {
  it("sem_pre_requisito_nao_existe_botao_cifrar_e_aparece_o_que_resolve", async () => {
    // Sem backup testado: a lista diz o que falta e só o botão que resolve existe.
    const semBackup = await abrir({ backupRecente: false });
    expect(semBackup.getByText("Backup cifrado testado nos últimos 7 dias")).toBeTruthy();
    expect(semBackup.getByText("PIN configurado")).toBeTruthy();
    expect(cifrar()).toBeNull();
    expect(semBackup.queryByLabelText("PIN")).toBeNull();
    expect(semBackup.queryByRole("button", { name: "Definir PIN" })).toBeNull();
    ativarComTeclado(semBackup.getByRole("button", { name: "Ir para Backup cifrado" }), "Enter");
    await assentar();
    expect(acoes.irParaBackupCifrado).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(comandos()).toHaveLength(0);
  });

  it("sem_pin_nao_existe_botao_cifrar_e_aparece_definir_pin", async () => {
    const semPin = await abrir({ temPin: false });
    expect(cifrar()).toBeNull();
    expect(semPin.queryByRole("button", { name: "Ir para Backup cifrado" })).toBeNull();
    ativarComTeclado(semPin.getByRole("button", { name: "Definir PIN" }), "Enter");
    await assentar();
    expect(acoes.definirPin).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(comandos()).toHaveLength(0);
  });

  it("sem_nenhum_dos_dois_mostra_os_dois_botoes_e_nenhum_campo_de_pin", async () => {
    const dialogo = await abrir({ backupRecente: false, temPin: false });

    expect(cifrar()).toBeNull();
    expect(dialogo.queryByLabelText("PIN")).toBeNull();
    expect(dialogo.getByRole("button", { name: "Ir para Backup cifrado" })).toBeTruthy();
    expect(dialogo.getByRole("button", { name: "Definir PIN" })).toBeTruthy();
  });

  it("pre_requisitos_tem_icone_e_texto_e_nao_prometem_espaco_em_disco", async () => {
    const dialogo = await abrir();
    const itens = dialogo.getAllByRole("listitem");

    expect(itens).toHaveLength(2);
    expect(itens[0].textContent).toContain("Backup cifrado testado em 12/01");
    expect(itens[1].textContent).toContain("PIN configurado");
    // O estado vive no texto e no ícone, nunca só na cor.
    for (const item of itens) expect(item.querySelector("svg")).not.toBeNull();
    expect(dialogo.queryByText(/espaço/i)).toBeNull();
    expect(dialogo.getByText(/O app fecha e abre de novo/)).toBeTruthy();
    expect(dialogo.getByText(/O banco atual fica guardado na pasta de restauração/)).toBeTruthy();
  });

  it("com_tudo_pronto_o_pin_no_teclado_cifra_e_mostra_reiniciando_sem_toast", async () => {
    const dialogo = await abrir();
    expect(cifrar()).not.toBeNull();
    expect(document.activeElement).toBe(dialogo.getByLabelText("PIN"));

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();

    expect(comandos()).toHaveLength(1);
    expect(comandos()[0].args).toEqual({ dados: { pin: PIN_DE_TESTE } });
    expect(dialogo.getByText("Reiniciando…")).toBeTruthy();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("promessa_que_nunca_resolve_continua_em_reiniciando_e_enter_duplo_cifra_uma_vez", async () => {
    const dialogo = await abrir();
    ipc.segurarProximo = true;

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(dialogo.getByText("Reiniciando…")).toBeTruthy();
    expect(cifrar()?.getAttribute("aria-disabled")).toBe("true");
    expect(comandos()).toHaveLength(1);
    // Esc não fecha com o Rust trabalhando: o app reinicia sozinho.
    fireEvent.keyDown(dialogo.getByLabelText("PIN"), { key: "Escape" });
    await assentar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => ipc.soltar?.());
  });

  it("pin_vazio_nao_chama_o_rust", async () => {
    const dialogo = await abrir();

    fireEvent.submit(dialogo.getByLabelText("PIN").closest("form") as HTMLFormElement);
    await assentar();

    expect(comandos()).toHaveLength(0);
  });

  it("erro_do_rust_fica_no_dialogo_sem_toast_e_o_pin_volta_vazio_com_foco", async () => {
    const dialogo = await abrir();

    digitarEEnviar(dialogo, "9999");
    await assentar();

    const alerta = dialogo.getByRole("alert");
    expect(alerta.textContent).toContain("PIN incorreto. Digite de novo.");
    expect(toastMock.error).not.toHaveBeenCalled();
    expect((dialogo.getByLabelText("PIN") as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(dialogo.getByLabelText("PIN"));
    expect(dialogo.queryByText("Reiniciando…")).toBeNull();
    // O erro fica até ser fechado; Fechar devolve o foco ao campo.
    ativarComTeclado(within(alerta.parentElement as HTMLElement).getByRole("button", { name: "Fechar" }), "Enter");
    await assentar();
    expect(dialogo.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(dialogo.getByLabelText("PIN"));
  });

  it("falha_da_migracao_diz_que_o_banco_nao_foi_alterado_e_deixa_tentar_de_novo", async () => {
    const dialogo = await abrir();
    ipc.falharCom = { codigo: "MIGRACAO_BANCO_FALHOU", mensagem: "O banco não foi alterado. Libere espaço no disco e tente de novo." };

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();
    expect(dialogo.getByRole("alert").textContent).toContain("O banco não foi alterado");

    ipc.falharCom = null;
    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();
    expect(comandos()).toHaveLength(2);
    expect(dialogo.getByText("Reiniciando…")).toBeTruthy();
  });

  it("operacao_em_andamento_e_aviso_neutro_sem_role_alert", async () => {
    const dialogo = await abrir();
    ipc.falharCom = { codigo: "OPERACAO_EM_ANDAMENTO", mensagem: "Já está em andamento." };

    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await assentar();

    expect(dialogo.queryByRole("alert")).toBeNull();
    expect(dialogo.getByText("Já está em andamento.")).toBeTruthy();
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

  it("esc_cancela_sem_chamar_o_rust_e_o_foco_volta_ao_gatilho", async () => {
    const dialogo = await abrir();

    fireEvent.keyDown(dialogo.getByLabelText("PIN"), { key: "Escape" });
    await assentar();

    expect(comandos()).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement?.id).toBe("gatilho");
  });

  it("INT-CFG-P5+P7: status polite sempre montado no rodapé e em voo Cancelar tem aria-disabled e submit tem aria-busy", async () => {
    const dialogo = await abrir();
    const status = dialogo.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("");

    ipc.segurarProximo = true;
    digitarEEnviar(dialogo, PIN_DE_TESTE);
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(status.textContent).toBe("Reiniciando…");
    expect(dialogo.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    expect(cifrar()).toHaveAttribute("aria-busy", "true");

    await act(async () => ipc.soltar?.());
  });

  it("INT-CFG-P6: mover foco antes do tick após fechar não rouba foco e desmontar não lança erro", async () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={cliente}>
        <button type="button" id="outro-alvo">
          Outro
        </button>
        <Bancada backupRecente temPin />
      </QueryClientProvider>,
    );
    ativarComTeclado(screen.getByRole("button", { name: "Abrir" }), "Enter");
    await assentar();

    const dialogo = within(screen.getByRole("dialog"));
    fireEvent.click(dialogo.getByRole("button", { name: "Cancelar" }));
    const outro = document.getElementById("outro-alvo") as HTMLButtonElement;
    outro.focus();
    await assentar();

    expect(document.activeElement).toBe(outro);

    ativarComTeclado(screen.getByRole("button", { name: "Abrir" }), "Enter");
    await assentar();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    unmount();
    await assentar();
  });

  it("INT-CFG-P12: clicar em Cifrar e reiniciar com PIN vazio devolve foco ao campo PIN", async () => {
    const dialogo = await abrir();
    const btnCifrar = dialogo.getByRole("button", { name: "Cifrar e reiniciar" });
    btnCifrar.focus();
    expect(btnCifrar).toHaveFocus();

    fireEvent.click(btnCifrar);
    await assentar();

    expect(comandos()).toHaveLength(0);
    expect(dialogo.getByLabelText("PIN")).toHaveFocus();
  });

  it("VIS-CFG-S1: rodapé do formulário usa flex-wrap", async () => {
    const dialogo = await abrir();
    const btnCifrar = dialogo.getByRole("button", { name: "Cifrar e reiniciar" });
    expect(btnCifrar.parentElement).toHaveClass("flex-wrap");
  });
});
