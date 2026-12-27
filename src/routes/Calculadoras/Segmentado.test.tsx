import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Segmentado } from "./Segmentado";

const OPCOES = [
  { valor: "a", rotulo: "Parcela" },
  { valor: "b", rotulo: "Saldo" },
  { valor: "c", rotulo: "Juros" },
] as const;

function Controlado() {
  const [valor, setValor] = useState<"a" | "b" | "c">("a");
  return <Segmentado rotulo="Visão" opcoes={OPCOES} valor={valor} onChange={setValor} />;
}

describe("Segmentado", () => {
  it("uma parada de Tab só: a opção escolhida", () => {
    render(<Controlado />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  });

  it("setas movem a escolha e o foco, dando a volta nas pontas", () => {
    render(<Controlado />);
    const grupo = screen.getByRole("radiogroup", { name: "Visão" });
    fireEvent.keyDown(grupo, { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "Juros" }).getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Juros" }));
    fireEvent.keyDown(grupo, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Parcela" }).getAttribute("aria-checked")).toBe("true");
  });

  it("INT-CALC-C3: ignora modificadores, IME, defaultPrevented e lista vazia ou seleção ausente", () => {
    render(<Controlado />);
    const grupo = screen.getByRole("radiogroup", { name: "Visão" });

    fireEvent.keyDown(grupo, { key: "ArrowRight", altKey: true });
    expect(screen.getByRole("radio", { name: "Parcela" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(grupo, { key: "ArrowRight", isComposing: true });
    expect(screen.getByRole("radio", { name: "Parcela" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(grupo, { key: "ArrowRight", keyCode: 229 });
    expect(screen.getByRole("radio", { name: "Parcela" }).getAttribute("aria-checked")).toBe("true");

    const evPrevented = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    evPrevented.preventDefault();
    grupo.dispatchEvent(evPrevented);
    expect(screen.getByRole("radio", { name: "Parcela" }).getAttribute("aria-checked")).toBe("true");

    const aoMudar = vi.fn();
    const { rerender } = render(<Segmentado rotulo="Vazio" opcoes={[]} valor={"x" as string} onChange={aoMudar} />);
    fireEvent.keyDown(screen.getByRole("radiogroup", { name: "Vazio" }), { key: "ArrowRight" });
    expect(aoMudar).not.toHaveBeenCalled();

    rerender(<Segmentado rotulo="SemAtual" opcoes={OPCOES} valor={"inexistente" as "a"} onChange={aoMudar} />);
    fireEvent.keyDown(screen.getByRole("radiogroup", { name: "SemAtual" }), { key: "ArrowLeft" });
    expect(aoMudar).toHaveBeenCalledWith("c");
  });
});
