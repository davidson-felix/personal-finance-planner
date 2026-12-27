import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./confirm-dialog";

describe("ConfirmDialog", () => {
  it("dois cliques seguidos no botão de confirmar chamam onConfirm uma vez só", () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open={true}
        onOpenChange={onOpenChange}
        title="Remover arquivos"
        description="Tem certeza?"
        confirmLabel="Remover"
        onConfirm={onConfirm}
      />,
    );
    const botaoConfirmar = screen.getByRole("button", { name: "Remover" });
    act(() => {
      fireEvent.click(botaoConfirmar);
      fireEvent.click(botaoConfirmar);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("ao reabrir o diálogo, permite confirmar novamente", () => {
    const onConfirm = vi.fn();
    const { rerender } = render(
      <ConfirmDialog
        open={true}
        onOpenChange={() => {}}
        title="Remover"
        description="Tem certeza?"
        onConfirm={onConfirm}
      />,
    );
    const botaoConfirmar = screen.getByRole("button", { name: "Confirmar" });
    fireEvent.click(botaoConfirmar);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // Fecha e reabre
    rerender(
      <ConfirmDialog
        open={false}
        onOpenChange={() => {}}
        title="Remover"
        description="Tem certeza?"
        onConfirm={onConfirm}
      />,
    );
    rerender(
      <ConfirmDialog
        open={true}
        onOpenChange={() => {}}
        title="Remover"
        description="Tem certeza?"
        onConfirm={onConfirm}
      />,
    );
    const botaoNovo = screen.getByRole("button", { name: "Confirmar" });
    fireEvent.click(botaoNovo);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
