import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar } from "@/test/protecaoRender";
import { ModalBackupCifrado, type ModoBackupCifrado } from "./ModalBackupCifrado";

const { toastMock, invokeMock } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
  invokeMock: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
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
  localStorage.clear();
  reiniciarIpc();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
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

async function abrir(modo: ModoBackupCifrado = "exportar", prepararCliente?: (cliente: QueryClient) => void) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  prepararCliente?.(cliente);
  render(
    <QueryClientProvider client={cliente}>
      <Bancada modoInicial={modo} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
  await assentar();
}

const frase = () => screen.getByLabelText("Frase") as HTMLInputElement;
const repetir = () => screen.getByLabelText("Repetir a frase") as HTMLInputElement;

describe("ModalBackupCifrado: ajuda para criar frase", () => {
  it("botões de ajuda aparecem por padrão", async () => {
    await abrir("exportar");

    expect(screen.getByRole("button", { name: "Gerar frase" })).toBeInTheDocument();
    const botaoCopiar = screen.getByRole("button", { name: "Copiar frase" });
    expect(botaoCopiar).toBeInTheDocument();
    expect(botaoCopiar).toBeDisabled();
    expect(screen.getByRole("button", { name: "Desligar ajuda da frase" })).toBeInTheDocument();
  });

  it("«Gerar frase» preenche os dois campos iguais e mostra o texto", async () => {
    await abrir("exportar");

    const botaoGerar = screen.getByRole("button", { name: "Gerar frase" });
    fireEvent.click(botaoGerar);

    expect(frase().value).toHaveLength(29);
    expect(repetir().value).toBe(frase().value);
    expect(frase().type).toBe("text");
    expect(repetir().type).toBe("text");

    // Com frase gerada, o botão copiar fica habilitado
    expect(screen.getByRole("button", { name: "Copiar frase" })).not.toBeDisabled();
  });

  it("«Copiar frase» chama area_transferencia_copiar_segredo com a frase", async () => {
    invokeMock.mockResolvedValue(undefined);

    await abrir("exportar");

    fireEvent.click(screen.getByRole("button", { name: "Gerar frase" }));
    const fraseGerada = frase().value;

    const botaoCopiar = screen.getByRole("button", { name: "Copiar frase" });
    fireEvent.click(botaoCopiar);
    await assentar();

    expect(invokeMock).toHaveBeenCalledWith("area_transferencia_copiar_segredo", {
      texto: fraseGerada,
    });
    expect(toastMock.success).toHaveBeenCalledWith(
      "Frase copiada. O app tenta limpar a área de transferência em 30 s. Cole no Bitwarden agora.",
      expect.anything(),
    );
  });

  it("aviso_diz_que_nao_sera_limpa_com_o_interruptor_desligado", async () => {
    ipc.limpezaAtiva = false;
    invokeMock.mockResolvedValue(undefined);

    await abrir("exportar");

    fireEvent.click(screen.getByRole("button", { name: "Gerar frase" }));
    const fraseGerada = frase().value;

    const botaoCopiar = screen.getByRole("button", { name: "Copiar frase" });
    fireEvent.click(botaoCopiar);
    await assentar();

    expect(invokeMock).toHaveBeenCalledWith("area_transferencia_copiar_segredo", {
      texto: fraseGerada,
    });
    expect(toastMock.success).toHaveBeenCalledWith(
      "Frase copiada. A área de transferência não será limpa.",
      expect.anything(),
    );
  });

  it("«Desligar ajuda da frase» esconde os botões e a preferência fica salva", async () => {
    await abrir("exportar");

    const botaoDesligar = screen.getByRole("button", { name: "Desligar ajuda da frase" });
    fireEvent.click(botaoDesligar);

    expect(screen.queryByRole("button", { name: "Gerar frase" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copiar frase" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desligar ajuda da frase" })).not.toBeInTheDocument();

    const botaoLigar = screen.getByRole("button", { name: "Ligar ajuda da frase" });
    expect(botaoLigar).toBeInTheDocument();
    expect(localStorage.getItem("protecao:ajuda-de-frase")).toBe("0");

    // Clicar em ligar restaura os botões
    fireEvent.click(botaoLigar);
    expect(screen.getByRole("button", { name: "Gerar frase" })).toBeInTheDocument();
    expect(localStorage.getItem("protecao:ajuda-de-frase")).toBe("1");
  });

  it("com localStorage '0' os botões não aparecem", async () => {
    localStorage.setItem("protecao:ajuda-de-frase", "0");
    await abrir("exportar");

    expect(screen.queryByRole("button", { name: "Gerar frase" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copiar frase" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desligar ajuda da frase" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ligar ajuda da frase" })).toBeInTheDocument();
  });

  it("Tab alcança os botões na ordem Mostrar, Frase, Repetir, Gerar, Copiar, Desligar", async () => {
    const usuario = userEvent.setup();
    await abrir("exportar");

    // Gera frase para habilitar o botão Copiar frase
    fireEvent.click(screen.getByRole("button", { name: "Gerar frase" }));

    // Foca o botão Mostrar na linha do rótulo Frase
    const btnMostrar = screen.getByRole("button", { name: "Mostrar" });
    btnMostrar.focus();
    expect(btnMostrar).toHaveFocus();

    await usuario.tab();
    expect(frase()).toHaveFocus();

    await usuario.tab();
    expect(repetir()).toHaveFocus();

    await usuario.tab();
    expect(screen.getByRole("button", { name: "Gerar frase" })).toHaveFocus();

    await usuario.tab();
    expect(screen.getByRole("button", { name: "Copiar frase" })).toHaveFocus();

    await usuario.tab();
    expect(screen.getByRole("button", { name: "Desligar ajuda da frase" })).toHaveFocus();
  });

  it("VIS-CFG-S3+S5: ajudaLigada agrupa os 3 botões em bloco discreto e links usam min-h-6", async () => {
    await abrir("exportar");

    const btnGerar = screen.getByRole("button", { name: "Gerar frase" });
    const btnCopiar = screen.getByRole("button", { name: "Copiar frase" });
    const btnDesligar = screen.getByRole("button", { name: "Desligar ajuda da frase" });
    const bloco = btnGerar.parentElement!;

    expect(btnCopiar.parentElement).toBe(bloco);
    expect(btnDesligar.parentElement).toBe(bloco);
    expect(bloco).toHaveClass("rounded-lg", "border", "border-border", "bg-surface", "p-2.5", "flex", "flex-wrap", "items-center", "gap-2");
    expect(btnDesligar).toHaveClass("min-h-6");
    expect(btnDesligar.className).not.toContain("min-h-[24px]");

    fireEvent.click(btnDesligar);
    const btnLigar = screen.getByRole("button", { name: "Ligar ajuda da frase" });
    expect(btnLigar).toHaveClass("min-h-6");
    expect(btnLigar.className).not.toContain("min-h-[24px]");
  });

  it("INT-CFG-P11: com exportação em voo Gerar frase e alternar ajuda ficam bloqueados com aria-disabled", async () => {
    await abrir("exportar");

    const btnGerar = screen.getByRole("button", { name: "Gerar frase" });
    fireEvent.click(btnGerar);
    const fraseAntes = frase().value;

    ipc.segurarProximo = true;
    fireEvent.click(screen.getByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(ipc.soltar).not.toBeNull());

    const btnDesligarAjuda = screen.getByRole("button", { name: "Desligar ajuda da frase" });
    expect(btnGerar).toHaveAttribute("aria-disabled", "true");
    expect(btnDesligarAjuda).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(btnGerar);
    expect(frase().value).toBe(fraseAntes);

    fireEvent.click(btnDesligarAjuda);
    expect(screen.getByRole("button", { name: "Gerar frase" })).toBeInTheDocument();

    await act(async () => ipc.soltar?.());
    await assentar();
  });
});
