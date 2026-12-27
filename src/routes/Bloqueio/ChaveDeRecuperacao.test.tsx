import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { copiarSegredoMock, toastMock, limpezaMock } = vi.hoisted(() => ({
  copiarSegredoMock: vi.fn(),
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
  limpezaMock: { ativo: true },
}));
vi.mock("@/lib/areaDeTransferencia", () => ({ copiarSegredo: copiarSegredoMock }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/hooks/useLimpezaAreaTransferencia", () => ({
  useLimpezaAreaTransferencia: () => limpezaMock,
}));

import { ChaveDeRecuperacao } from "./ChaveDeRecuperacao";

describe("ChaveDeRecuperacao", () => {
  beforeEach(() => {
    limpezaMock.ativo = true;
    copiarSegredoMock.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
  });

  it("mostra a chave, o aviso e aciona copiarSegredo", async () => {
    copiarSegredoMock.mockResolvedValueOnce(true);
    const aoConcluir = vi.fn();

    render(<ChaveDeRecuperacao chave="ABCDE-12345-FGHIJ-67890" aoConcluir={aoConcluir} />);

    expect(screen.getByText("ABCDE-12345-FGHIJ-67890")).toBeInTheDocument();
    expect(
      screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copiar chave" }));
    await waitFor(() => {
      expect(copiarSegredoMock).toHaveBeenCalledWith("ABCDE-12345-FGHIJ-67890");
      expect(toastMock.success).toHaveBeenCalledWith(
        "Chave copiada. O app tenta limpar a área de transferência em 30 s. Cole no Bitwarden agora.",
        expect.anything(),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Guardei a chave" }));
    expect(aoConcluir).toHaveBeenCalledTimes(1);
  });

  it("leva o foco para a janela ao abrir, para o teclado não ficar preso atrás da camada escura", () => {
    render(<ChaveDeRecuperacao chave="ABCDE-12345-FGHIJ-67890" aoConcluir={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("não fecha a janela no Esc", () => {
    const aoConcluir = vi.fn();
    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={aoConcluir} />);

    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(aoConcluir).not.toHaveBeenCalled();
    expect(screen.getByText("ABCDE-12345")).toBeInTheDocument();
  });

  it("aviso_diz_que_nao_sera_limpa_com_o_interruptor_desligado", async () => {
    limpezaMock.ativo = false;
    copiarSegredoMock.mockResolvedValueOnce(true);

    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Copiar chave" }));
    await waitFor(() => {
      expect(toastMock.success).toHaveBeenCalledWith(
        "Chave copiada. A área de transferência não será limpa.",
        expect.anything(),
      );
    });
  });

  it("Tab no último botão volta ao primeiro", async () => {
    const user = userEvent.setup();
    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);

    const primeiro = screen.getByRole("button", { name: "Copiar chave" });
    const ultimo = screen.getByRole("button", { name: "Guardei a chave" });

    ultimo.focus();
    expect(ultimo).toHaveFocus();

    await user.tab();
    expect(primeiro).toHaveFocus();
  });

  it("Shift+Tab no primeiro vai ao último", async () => {
    const user = userEvent.setup();
    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);

    const primeiro = screen.getByRole("button", { name: "Copiar chave" });
    const ultimo = screen.getByRole("button", { name: "Guardei a chave" });

    primeiro.focus();
    expect(primeiro).toHaveFocus();

    await user.tab({ shift: true });
    expect(ultimo).toHaveFocus();
  });

  it("Shift+Tab na própria janela com foco inicial vai ao último botão", async () => {
    const user = userEvent.setup();
    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);

    const dialog = screen.getByRole("dialog");
    const ultimo = screen.getByRole("button", { name: "Guardei a chave" });

    expect(dialog).toHaveFocus();

    await user.tab({ shift: true });
    expect(ultimo).toHaveFocus();
  });

  it("INT-BLQ-11: sinaliza Copiando… com aria-busy e aria-disabled e evita duplo clique durante cópia", async () => {
    let resolver: ((ok: boolean) => void) | undefined;
    copiarSegredoMock.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolver = resolve;
        })
    );

    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);
    const btnCopiar = screen.getByRole("button", { name: "Copiar chave" });

    fireEvent.click(btnCopiar);
    fireEvent.click(btnCopiar);

    expect(copiarSegredoMock).toHaveBeenCalledTimes(1);
    const btnCopiando = screen.getByRole("button", { name: "Copiando…" });
    expect(btnCopiando).toHaveAttribute("aria-busy", "true");
    expect(btnCopiando).toHaveAttribute("aria-disabled", "true");

    resolver?.(true);

    await waitFor(() => {
      const btnRestaurado = screen.getByRole("button", { name: "Copiar chave" });
      expect(btnRestaurado).not.toHaveAttribute("aria-busy");
      expect(btnRestaurado).not.toHaveAttribute("aria-disabled");
    });
  });

  it("INT-BLQ-12: liga aria-describedby ao aviso irreversível e marca o ícone como aria-hidden", () => {
    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);

    const dialog = screen.getByRole("dialog");
    const aviso = screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.");
    expect(aviso.id).toBeTruthy();
    expect(dialog).toHaveAttribute("aria-describedby", aviso.id);

    const icone = dialog.querySelector("svg");
    expect(icone).not.toBeNull();
    expect(icone).toHaveAttribute("aria-hidden", "true");
  });

  it("(Proposta B) dialog usa largura fluida w-full max-w-sm em vez de w-80", () => {
    render(<ChaveDeRecuperacao chave="ABCDE-12345" aoConcluir={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("w-full");
    expect(dialog.className).toContain("max-w-sm");
    expect(dialog.className).not.toContain("w-80");
  });
});
