import { fireEvent, render, screen } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desfazerUltima, ehCtrlZ, oferecerDesfazer, useCtrlZDaProtecao } from "./desfazerProtecao";

vi.mock("sonner", () => ({ toast: { success: vi.fn(() => "id"), error: vi.fn(), dismiss: vi.fn() } }));

afterEach(() => {
  desfazerUltima();
});

function Tela() {
  useCtrlZDaProtecao();
  return (
    <div
      role="dialog"
      tabIndex={-1}
      aria-label="Painel com Desfazer próprio"
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        if (ehCtrlZ(e)) e.preventDefault();
      }}
    >
      <button type="button">Fechar</button>
    </div>
  );
}

describe("useCtrlZDaProtecao", () => {
  it("Ctrl+Z solto desfaz a última mudança oferecida", () => {
    const desfazer = vi.fn();
    render(<Tela />);
    oferecerDesfazer("Água marcada como paga.", desfazer);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(desfazer).toHaveBeenCalledTimes(1);
  });

  // B-VG-3 (varredura 03/11): o painel da caixa desfazia o movimento e o ouvinte da janela desfazia também o último «pago».
  it("Ctrl+Z que um painel já tratou (preventDefault) não desfaz a mudança de fora", () => {
    const desfazer = vi.fn();
    render(<Tela />);
    oferecerDesfazer("Água marcada como paga.", desfazer);
    fireEvent.keyDown(screen.getByRole("button", { name: "Fechar" }), { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("Ctrl+Z com modal/dialogo montado desfaz quando a tecla ocorre fora do controle com prevencao", () => {
    const desfazer = vi.fn();
    render(<Tela />);
    oferecerDesfazer("Luz marcada como paga.", desfazer);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(desfazer).toHaveBeenCalledTimes(1);
  });

  it("INT-CSC-P6: Ctrl+Z com repeat, isComposing ou keyCode 229 não dispara desfazer", () => {
    const desfazer = vi.fn();
    render(<Tela />);
    oferecerDesfazer("Água marcada como paga.", desfazer);

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, repeat: true });
    expect(desfazer).not.toHaveBeenCalled();

    const evComposing = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(evComposing, "isComposing", { value: true });
    window.dispatchEvent(evComposing);
    expect(desfazer).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, keyCode: 229 });
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("INT-CSC-P8: Ctrl+Z é bloqueado com select-content[data-open], mas permitido em popover não-modal (Recentes)", () => {
    const desfazer = vi.fn();
    render(<Tela />);
    oferecerDesfazer("Água marcada como paga.", desfazer);

    const select = document.createElement("div");
    select.setAttribute("data-slot", "select-content");
    select.setAttribute("data-open", "");
    document.body.appendChild(select);
    try {
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
      expect(desfazer).not.toHaveBeenCalled();
    } finally {
      select.remove();
    }

    const popover = document.createElement("div");
    popover.setAttribute("data-slot", "popover-content");
    document.body.appendChild(popover);
    try {
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
      expect(desfazer).toHaveBeenCalledTimes(1);
    } finally {
      popover.remove();
    }
  });

  it("INT-CSC-P8: Ctrl+Z com foco em role=\"textbox\" ou nó Text dentro de contenteditable não é roubado", () => {
    const desfazer = vi.fn();
    render(<Tela />);
    oferecerDesfazer("Água marcada como paga.", desfazer);

    const textbox = document.createElement("div");
    textbox.setAttribute("role", "textbox");
    textbox.tabIndex = 0;
    document.body.appendChild(textbox);
    try {
      fireEvent.keyDown(textbox, { key: "z", ctrlKey: true });
      expect(desfazer).not.toHaveBeenCalled();
    } finally {
      textbox.remove();
    }

    const editavel = document.createElement("div");
    editavel.setAttribute("contenteditable", "true");
    const noTexto = document.createTextNode("editando");
    editavel.appendChild(noTexto);
    document.body.appendChild(editavel);
    try {
      noTexto.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
      expect(desfazer).not.toHaveBeenCalled();
    } finally {
      editavel.remove();
    }
  });
});
