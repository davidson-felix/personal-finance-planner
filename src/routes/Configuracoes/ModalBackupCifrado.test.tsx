import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chamadasDe, ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar } from "@/test/protecaoRender";
import { ModalBackupCifrado, type ModoBackupCifrado } from "./ModalBackupCifrado";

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

const FRASE = "frase ficticia longa";
const NOME_NOVO = "planejador_20261016_120000.planbak";

// Stubs de jsdom que o Dialog do Base UI exige (mesmo molde de EditarAtivoDialog.test.tsx).
beforeEach(() => {
  reiniciarIpc();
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

/** Botão que abre o diálogo, como na linha «Backup cifrado». */
function Bancada({ modoInicial }: { modoInicial: ModoBackupCifrado }) {
  const [modo, setModo] = useState<ModoBackupCifrado | null>(null);
  return (
    <>
      <button type="button" id="gatilho" onClick={() => setModo(modoInicial)}>
        Abrir
      </button>
      <ModalBackupCifrado modo={modo} idDoGatilho="gatilho" aoFechar={() => setModo(null)} />
    </>
  );
}

async function abrir(modo: ModoBackupCifrado, seguranca?: { ativo: boolean; exportarPedePin: boolean }) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (seguranca) {
    ipc.temPin = seguranca.ativo;
    ipc.exportarPedePin = seguranca.exportarPedePin;
    cliente.setQueryData(["seguranca"], {
      ativo: seguranca.ativo,
      exportarPedePin: seguranca.exportarPedePin,
      minutosAutoTrava: 10,
      limiteAtivo: true,
      recuperacaoAtiva: false,
      bloqueadoSegundos: null,
    });
  }
  render(
    <QueryClientProvider client={cliente}>
      <Bancada modoInicial={modo} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
  await assentar();
  // A lista de backups pode demorar mais que os 20 ms do `assentar` sob carga.
  await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
}

const frase = () => screen.getByLabelText("Frase");
const repetir = () => screen.getByLabelText("Repetir a frase");
const pin = () => screen.getByLabelText("PIN");
const exportar = () => screen.getByRole("button", { name: "Exportar" });
const digitar = (campo: HTMLElement, valor: string) => fireEvent.change(campo, { target: { value: valor } });
const ehPrimario = (botao: HTMLElement) => botao.className.includes("bg-cta");

function textoDescrito(campo: HTMLElement): string {
  const ids = campo.getAttribute("aria-describedby") ?? "";
  return ids
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

describe("ModalBackupCifrado: exportar", () => {
  it("T-UX18: exportar_so_acende_primario_com_duas_frases_iguais_de_12_ou_mais_e_erro_vai_ao_campo", async () => {
    await abrir("exportar");

    expect(ehPrimario(exportar())).toBe(false);
    digitar(frase(), "onze letras");
    digitar(repetir(), "onze letras");
    expect(ehPrimario(exportar())).toBe(false);
    fireEvent.click(exportar());
    await assentar();
    expect(chamadasDe("protecao_backup_cifrado_exportar")).toHaveLength(0);
    expect(frase().getAttribute("aria-invalid")).toBe("true");
    expect(textoDescrito(frase())).toContain("12 caracteres ou mais");

    digitar(frase(), FRASE);
    digitar(repetir(), `${FRASE}!`);
    fireEvent.click(exportar());
    await assentar();
    expect(chamadasDe("protecao_backup_cifrado_exportar")).toHaveLength(0);
    expect(repetir().getAttribute("aria-invalid")).toBe("true");
    expect(textoDescrito(repetir())).toContain("As frases não conferem.");

    digitar(repetir(), FRASE);
    expect(ehPrimario(exportar())).toBe(true);
    expect(frase().getAttribute("aria-invalid")).not.toBe("true");
  });

  it("T-UX19: nenhum_campo_de_caminho_e_depois_do_export_o_foco_vai_a_testar_agora", async () => {
    await abrir("exportar");
    const dialogo = screen.getByRole("dialog");
    expect(dialogo.querySelectorAll("input")).toHaveLength(2);

    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);
    fireEvent.click(exportar());
    await assentar();

    expect(chamadasDe("protecao_backup_cifrado_exportar")[0].args).toEqual({ dados: { fraseSenha: FRASE } });
    expect(screen.getByText(NOME_NOVO)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Testar agora" })));
  });

  it("mostrar_alterna_o_tipo_dos_dois_campos_com_aria_pressed", async () => {
    await abrir("exportar");
    const mostrar = screen.getByRole("button", { name: "Mostrar" });
    expect(mostrar.getAttribute("aria-pressed")).toBe("false");
    expect(frase().getAttribute("type")).toBe("password");

    fireEvent.click(mostrar);

    expect(mostrar.getAttribute("aria-pressed")).toBe("true");
    expect(frase().getAttribute("type")).toBe("text");
    expect(repetir().getAttribute("type")).toBe("text");
  });

  it("gerar_a_frase_nao_deixa_o_campo_pin_em_texto", async () => {
    await abrir("exportar", { ativo: true, exportarPedePin: true });

    expect(pin().getAttribute("type")).toBe("password");
    expect(frase().getAttribute("type")).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Gerar frase" }));

    expect(frase().getAttribute("type")).toBe("text");
    expect(repetir().getAttribute("type")).toBe("text");
    expect(pin().getAttribute("type")).toBe("password");
  });

  it("pin_errado_limpa_o_campo_e_devolve_o_foco", async () => {
    await abrir("exportar", { ativo: true, exportarPedePin: true });

    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);
    digitar(pin(), "0000");

    ipc.falharCom = { codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." };

    fireEvent.click(exportar());
    await assentar();

    expect((pin() as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(pin());
    expect(textoDescrito(pin())).toContain("PIN incorreto. Digite de novo.");
  });

  it("mostrar_da_frase_e_do_pin_sao_independentes", async () => {
    await abrir("exportar", { ativo: true, exportarPedePin: true });

    const mostrarFrase = screen.getByRole("button", { name: "Mostrar" });
    const mostrarPin = screen.getByRole("button", { name: "Mostrar PIN" });

    expect(frase().getAttribute("type")).toBe("password");
    expect(pin().getAttribute("type")).toBe("password");

    fireEvent.click(mostrarPin);
    expect(pin().getAttribute("type")).toBe("text");
    expect(frase().getAttribute("type")).toBe("password");

    fireEvent.click(mostrarFrase);
    expect(pin().getAttribute("type")).toBe("text");
    expect(frase().getAttribute("type")).toBe("text");
  });

  it("cache_sem_pin_com_rust_recusando_mostra_o_campo_e_o_erro_na_tela", async () => {
    await abrir("exportar", { ativo: true, exportarPedePin: false });

    expect(screen.queryByLabelText("PIN")).toBeNull();

    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);

    ipc.falharCom = { codigo: "PIN_OBRIGATORIO", mensagem: "Digite o PIN para exportar." };

    fireEvent.click(exportar());
    await assentar();

    expect(screen.getByLabelText("PIN")).toBeTruthy();
    expect(screen.getByText("Digite o PIN para exportar.")).toBeTruthy();
  });

  it("T-UX17: esc_fecha_exceto_em_voo_e_foco_volta_ao_botao", async () => {
    await abrir("exportar");
    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);
    ipc.segurarProximo = true;

    fireEvent.click(exportar());
    await waitFor(() => expect(ipc.soltar).not.toBeNull());
    fireEvent.click(exportar());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await assentar();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    await act(async () => ipc.soltar?.());
    await assentar();
    expect(chamadasDe("protecao_backup_cifrado_exportar")).toHaveLength(1);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await assentar();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("gatilho"));
  });
});

describe("ModalBackupCifrado: testar restauração", () => {
  it("testar_agora_leva_o_nome_exportado_e_pede_a_frase_de_novo", async () => {
    await abrir("exportar");
    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);
    fireEvent.click(exportar());
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: "Testar agora" }));
    await assentar();

    expect((screen.getByLabelText("Arquivo") as HTMLSelectElement).value).toBe(NOME_NOVO);
    expect((frase() as HTMLInputElement).value).toBe("");
  });

  it("manda_so_o_nome_e_a_frase_e_fecha_com_o_teste_confirmado", async () => {
    ipc.backupsCifrados = [
      { nome: "planejador_20261015_080000.planbak", tamanhoBytes: 2048 },
      { nome: "planejador_20261001_080000.planbak", tamanhoBytes: 1024 },
    ];
    await abrir("testar");

    fireEvent.change(screen.getByLabelText("Arquivo"), { target: { value: "planejador_20261001_080000.planbak" } });
    digitar(frase(), FRASE);
    fireEvent.click(screen.getByRole("button", { name: "Testar restauração" }));
    await assentar();

    expect(chamadasDe("protecao_backup_cifrado_testar")[0].args).toEqual({
      dados: { nome: "planejador_20261001_080000.planbak", fraseSenha: FRASE },
    });
    expect(toastMock.success).toHaveBeenCalledWith("Restauração testada.", { duration: 2000 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("frase_errada_mostra_o_erro_no_campo_e_o_dialogo_fica_aberto", async () => {
    ipc.backupsCifrados = [{ nome: "planejador_20261015_080000.planbak", tamanhoBytes: 2048 }];
    await abrir("testar");
    const mensagem = "Não foi possível abrir o backup. A frase está errada ou o arquivo está danificado.";
    ipc.falharCom = { codigo: "BACKUP_CORROMPIDO", mensagem };

    digitar(frase(), FRASE);
    fireEvent.click(screen.getByRole("button", { name: "Testar restauração" }));
    await assentar();

    expect(frase().getAttribute("aria-invalid")).toBe("true");
    expect(textoDescrito(frase())).toContain(mensagem);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  // O portão de 27/10 reprovou aqui: sob carga a lista demorou mais que o `assentar` de 20 ms.
  it("lista_de_backups_lenta_nao_deixa_o_teste_procurar_a_frase_antes_da_hora", async () => {
    ipc.backupsCifrados = [{ nome: "planejador_20261015_080000.planbak", tamanhoBytes: 2048 }];
    ipc.atrasoListarMs = 50;
    await abrir("testar");

    expect(frase()).toBeTruthy();
  });

  it("sem_backup_cifrado_mostra_o_estado_vazio_com_exportar", async () => {
    await abrir("testar");

    await waitFor(() => expect(screen.getByText("Nenhum backup cifrado ainda.")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Exportar backup…" }));
    await assentar();
    expect(screen.getByLabelText("Repetir a frase")).toBeTruthy();
    expect(document.activeElement).toBe(frase());
  });

  it("INT-CFG-P3: validação cliente e erro do Rust movem foco ao primeiro campo inválido em Exportar e Testar", async () => {
    await abrir("exportar", { ativo: true, exportarPedePin: true });
    expect(document.activeElement).toBe(frase());

    // Frase curta foca frase()
    exportar().focus();
    digitar(frase(), "curta");
    digitar(repetir(), "curta");
    fireEvent.click(exportar());
    expect(document.activeElement).toBe(frase());

    // Frases diferentes foca repetir()
    exportar().focus();
    digitar(frase(), FRASE);
    digitar(repetir(), `${FRASE}!`);
    fireEvent.click(exportar());
    expect(document.activeElement).toBe(repetir());

    // Sem PIN foca pin()
    exportar().focus();
    digitar(repetir(), FRASE);
    fireEvent.click(exportar());
    expect(document.activeElement).toBe(pin());

    // ERROS_DA_FRASE do Rust em Exportar foca frase()
    digitar(pin(), "1234");
    ipc.falharCom = { codigo: "FRASE_SENHA_CURTA", mensagem: "Frase curta no Rust." };
    exportar().focus();
    fireEvent.click(exportar());
    await assentar();
    expect(document.activeElement).toBe(frase());
  });

  it("INT-CFG-P3: clicar Testar agora (com atrasoListarMs) foca frase em Testar e erro foca frase", async () => {
    ipc.atrasoListarMs = 30;
    await abrir("exportar");
    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);
    fireEvent.click(exportar());
    await assentar();

    fireEvent.click(screen.getByRole("button", { name: "Testar agora" }));
    // Carregando… deve ter role=status e aria-live=polite (INT-CFG-)
    const carregando = await screen.findByText("Carregando…");
    expect(carregando).toHaveAttribute("role", "status");
    expect(carregando).toHaveAttribute("aria-live", "polite");

    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(frase()));

    // Submeter frase curta em Testar foca frase()
    const btnTestar = screen.getByRole("button", { name: "Testar restauração" });
    btnTestar.focus();
    digitar(frase(), "curta");
    fireEvent.click(btnTestar);
    expect(document.activeElement).toBe(frase());

    // ERROS_DA_FRASE do Rust em Testar foca frase()
    digitar(frase(), FRASE);
    ipc.falharCom = { codigo: "BACKUP_CORROMPIDO", mensagem: "Frase errada." };
    btnTestar.focus();
    fireEvent.click(btnTestar);
    await assentar();
    expect(document.activeElement).toBe(frase());
  });

  it("INT-CFG-P5+P7+P11: status polite sempre montado nos rodapés, aria-busy no submit e select travado em voo", async () => {
    await abrir("exportar");
    const statusExportar = screen.getByRole("status");
    expect(statusExportar).toHaveAttribute("aria-live", "polite");
    expect(statusExportar.textContent).toBe("");

    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);
    ipc.segurarProximo = true;
    fireEvent.click(exportar());
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(statusExportar.textContent).toBe("Exportando…");
    expect(exportar()).toHaveAttribute("aria-busy", "true");
    await act(async () => ipc.soltar?.());
    await assentar();

    // Agora testa etapa Testar com 2 backups
    ipc.backupsCifrados = [
      { nome: "planejador_20261015_080000.planbak", tamanhoBytes: 2048 },
      { nome: "planejador_20261001_080000.planbak", tamanhoBytes: 1024 },
    ];
    fireEvent.click(screen.getByRole("button", { name: "Testar agora" }));
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());

    const statusTestar = screen.getByRole("status");
    expect(statusTestar).toHaveAttribute("aria-live", "polite");
    expect(statusTestar.textContent).toBe("");

    const selectArquivo = screen.getByLabelText("Arquivo") as HTMLSelectElement;
    const valorAntes = selectArquivo.value;
    digitar(frase(), FRASE);
    ipc.segurarProximo = true;
    const btnTestar = screen.getByRole("button", { name: "Testar restauração" });
    fireEvent.click(btnTestar);
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    expect(statusTestar.textContent).toBe("Testando…");
    expect(btnTestar).toHaveAttribute("aria-busy", "true");
    expect(selectArquivo).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(selectArquivo, { target: { value: "planejador_20261001_080000.planbak" } });
    expect(selectArquivo.value).toBe(valorAntes);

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
        <Bancada modoInicial="exportar" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    await assentar();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const outro = document.getElementById("outro-alvo") as HTMLButtonElement;
    outro.focus();
    await assentar();
    expect(document.activeElement).toBe(outro);

    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    await assentar();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    unmount();
    await assentar();
  });

  it("(REV-TS-3) desmontar Exportar com mutação em voo rejeitando com PIN_INCORRETO não tenta focar após unmount", async () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={cliente}>
        <Bancada modoInicial="exportar" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    await assentar();

    digitar(frase(), FRASE);
    digitar(repetir(), FRASE);

    ipc.segurarProximo = true;
    ipc.falharCom = { codigo: "PIN_INCORRETO", mensagem: "PIN errado." };
    fireEvent.click(exportar());
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    const spyFocus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      unmount();
      spyFocus.mockClear();
      await act(async () => {
        ipc.soltar?.();
      });
      await assentar();

      expect(spyFocus).not.toHaveBeenCalled();
    } finally {
      spyFocus.mockRestore();
    }
  });

  it("VIS-CFG-S3: BotaoMostrar alinha na mesma linha do Label correspondente com aria-controls e rodapé tem flex-wrap", async () => {
    await abrir("exportar", { ativo: true, exportarPedePin: true });

    const labelFrase = screen.getByText("Frase").closest("label")!;
    const btnMostrar = screen.getByRole("button", { name: "Mostrar" });
    expect(btnMostrar.parentElement).toBe(labelFrase.parentElement);
    expect(btnMostrar.parentElement).toHaveClass("flex", "items-center", "justify-between", "gap-2");
    expect(btnMostrar).toHaveAttribute("aria-controls", "backup-cifrado-frase backup-cifrado-repetir");

    const labelPin = screen.getByText("PIN").closest("label")!;
    const btnMostrarPin = screen.getByRole("button", { name: "Mostrar PIN" });
    expect(btnMostrarPin.parentElement).toBe(labelPin.parentElement);
    expect(btnMostrarPin.parentElement).toHaveClass("flex", "items-center", "justify-between", "gap-2");
    expect(btnMostrarPin).toHaveAttribute("aria-controls", "backup-cifrado-pin");

    expect(exportar().parentElement).toHaveClass("flex-wrap");
  });

  it("VIS-CFG-S3: em Testar, BotaoMostrar alinha com Label de Frase com aria-controls e rodapé tem flex-wrap", async () => {
    ipc.backupsCifrados = [{ nome: "planejador_20261015_080000.planbak", tamanhoBytes: 2048 }];
    await abrir("testar");

    const labelFrase = screen.getByText("Frase").closest("label")!;
    const btnMostrar = screen.getByRole("button", { name: "Mostrar" });
    expect(btnMostrar.parentElement).toBe(labelFrase.parentElement);
    expect(btnMostrar.parentElement).toHaveClass("flex", "items-center", "justify-between", "gap-2");
    expect(btnMostrar).toHaveAttribute("aria-controls", "backup-cifrado-frase");

    const btnTestar = screen.getByRole("button", { name: "Testar restauração" });
    expect(btnTestar.parentElement).toHaveClass("flex-wrap");
  });
});
