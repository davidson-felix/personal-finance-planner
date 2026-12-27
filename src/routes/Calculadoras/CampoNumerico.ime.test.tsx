import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CampoComAlavanca } from "./CampoComAlavanca";
import { CampoNumerico } from "./CampoNumerico";

function montar() {
  const normalizar = vi.fn((texto: string) => `${texto},00`);
  const definir = vi.fn();
  render(
    <CampoNumerico id="valor" rotulo="Valor" texto="1500" invalido={false} definir={definir} normalizar={normalizar} />,
  );
  return { campo: screen.getByLabelText(/Valor/), normalizar, definir };
}

describe("CampoNumerico: Enter com IME", () => {
  it("não confirma o Enter que fecha a composição do IME (isComposing)", () => {
    const { campo, normalizar, definir } = montar();
    fireEvent.keyDown(campo, { key: "Enter", isComposing: true });
    expect(normalizar).not.toHaveBeenCalled();
    expect(definir).not.toHaveBeenCalled();
  });

  it("não confirma o Enter com keyCode 229 (navegador que não marca isComposing)", () => {
    const { campo, normalizar, definir } = montar();
    fireEvent.keyDown(campo, { key: "Enter", keyCode: 229 });
    expect(normalizar).not.toHaveBeenCalled();
    expect(definir).not.toHaveBeenCalled();
  });

  it("o Enter normal continua confirmando e normalizando o valor", () => {
    const { campo, normalizar, definir } = montar();
    fireEvent.keyDown(campo, { key: "Enter" });
    expect(normalizar).toHaveBeenCalledWith("1500");
    expect(definir).toHaveBeenCalledWith("1500,00");
  });

  it("INT-CALC-C4: ignora Enter repetido (repeat) e evento já tratado (defaultPrevented) em CampoNumerico e CampoComAlavanca", () => {
    const { campo, normalizar, definir } = montar();
    fireEvent.keyDown(campo, { key: "Enter", repeat: true });
    const evPrevented = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    evPrevented.preventDefault();
    campo.dispatchEvent(evPrevented);
    expect(normalizar).not.toHaveBeenCalled();
    expect(definir).not.toHaveBeenCalled();

    const normAlavanca = vi.fn((texto: string) => `${texto},00`);
    const defAlavanca = vi.fn();
    render(
      <CampoComAlavanca
        id="alavanca"
        rotulo="Aporte"
        texto="500"
        invalido={false}
        definir={defAlavanca}
        normalizar={normAlavanca}
        tipo="reais"
        valor={50_000}
        passo={10_000}
        tetoSlider={500_000}
      />,
    );
    const inputAlavanca = screen.getByRole("textbox", { name: "Aporte" });
    fireEvent.keyDown(inputAlavanca, { key: "Enter", repeat: true });
    const evAlavanca = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    evAlavanca.preventDefault();
    inputAlavanca.dispatchEvent(evAlavanca);
    expect(normAlavanca).not.toHaveBeenCalled();
    expect(defAlavanca).not.toHaveBeenCalled();
  });
});
