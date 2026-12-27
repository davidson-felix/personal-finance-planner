import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PinInline } from "./PinInline";

describe("PinInline", () => {
  it("sem idErro no DOM não deixa aria-describedby órfão quando o PIN falha", async () => {
    render(
      <PinInline
        id="pin-sem-alvo"
        conferindo={false}
        aoConfirmar={() => Promise.reject(new Error("PIN incorreto"))}
        aoCancelar={vi.fn()}
      />,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    fireEvent.change(campo, { target: { value: "0000" } });
    fireEvent.submit(campo.closest("form") as HTMLFormElement);

    await waitFor(() => expect(campo).toHaveAttribute("aria-invalid", "true"));
    expect(campo).not.toHaveAttribute("aria-describedby");
    expect(campo).toHaveFocus();
  });

  it("com idErro aponta aria-describedby para o elemento de erro no DOM e limpa ao digitar", async () => {
    render(
      <>
        <PinInline
          id="pin-com-alvo"
          idErro="pin-com-alvo-erro"
          conferindo={false}
          aoConfirmar={() => Promise.reject(new Error("PIN incorreto"))}
          aoCancelar={vi.fn()}
        />
        <p id="pin-com-alvo-erro" role="alert">
          PIN incorreto.
        </p>
      </>,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    fireEvent.change(campo, { target: { value: "0000" } });
    fireEvent.submit(campo.closest("form") as HTMLFormElement);

    await waitFor(() => expect(campo).toHaveAttribute("aria-invalid", "true"));
    const idDescrito = campo.getAttribute("aria-describedby");
    expect(idDescrito).toBe("pin-com-alvo-erro");
    expect(document.getElementById(idDescrito ?? "")).toHaveTextContent("PIN incorreto.");

    fireEvent.change(campo, { target: { value: "1" } });
    expect(campo).not.toHaveAttribute("aria-invalid");
    expect(campo).not.toHaveAttribute("aria-describedby");
  });

  it("INT-CFG-P1+P5: com conferindo=true bloqueia Esc/Cancelar, expõe aria-disabled em Cancelar e aria-busy no submit", () => {
    const aoCancelar = vi.fn();
    render(
      <PinInline
        id="pin-em-voo"
        conferindo
        aoConfirmar={() => new Promise(() => {})}
        aoCancelar={aoCancelar}
      />,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    const btnEnviar = screen.getByRole("button", { name: "Conferindo…" });

    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");
    expect(btnEnviar).toHaveAttribute("aria-busy", "true");

    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.click(btnCancelar);

    expect(aoCancelar).not.toHaveBeenCalled();
  });

  it("INT-CFG-P1: Esc durante composição IME (isComposing ou keyCode 229) não cancela", () => {
    const aoCancelar = vi.fn();
    render(
      <PinInline
        id="pin-ime"
        conferindo={false}
        aoConfirmar={vi.fn().mockResolvedValue(undefined)}
        aoCancelar={aoCancelar}
      />,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    const evComposing = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(evComposing, "isComposing", { value: true });
    campo.dispatchEvent(evComposing);
    fireEvent.keyDown(campo, { key: "Escape", keyCode: 229 });

    expect(aoCancelar).not.toHaveBeenCalled();
  });

  it("INT-CFG-P12: clicar no submit com PIN vazio mantém 0 chamadas e devolve foco ao campo PIN", () => {
    const aoConfirmar = vi.fn().mockResolvedValue(undefined);
    render(
      <PinInline
        id="pin-vazio"
        conferindo={false}
        aoConfirmar={aoConfirmar}
        aoCancelar={vi.fn()}
      />,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    const btnEnviar = screen.getByRole("button", { name: "Desligar" });
    btnEnviar.focus();
    expect(btnEnviar).toHaveFocus();

    fireEvent.click(btnEnviar);

    expect(aoConfirmar).not.toHaveBeenCalled();
    expect(campo).toHaveFocus();
  });

  it("(REV-TS-1) Esc ou Cancelar no mesmo tick do submit não chama aoCancelar mesmo antes de conferindo atualizar", async () => {
    let resolver!: () => void;
    const aoConfirmar = vi.fn(() => new Promise<void>((res) => { resolver = res; }));
    const aoCancelar = vi.fn();
    render(
      <PinInline
        id="pin-mesmo-tick"
        conferindo={false}
        aoConfirmar={aoConfirmar}
        aoCancelar={aoCancelar}
      />,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    fireEvent.change(campo, { target: { value: "1234" } });
    fireEvent.submit(campo.closest("form") as HTMLFormElement);
    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(aoConfirmar).toHaveBeenCalledTimes(1);
    expect(aoCancelar).not.toHaveBeenCalled();

    resolver();
    await Promise.resolve();
  });

  it("VIS-CFG-S8: envolve o form em container discreto e usa w-full sm:w-36 no input", () => {
    render(
      <PinInline
        id="pin-visual"
        conferindo={false}
        aoConfirmar={vi.fn().mockResolvedValue(undefined)}
        aoCancelar={vi.fn()}
      />,
    );

    const campo = screen.getByLabelText("PIN para desligar");
    const form = campo.closest("form")!;
    expect(form).toHaveClass("rounded-lg", "border", "border-border", "bg-bg-elevated", "p-2.5");
    expect(campo).toHaveClass("w-full", "sm:w-36");
  });
});
