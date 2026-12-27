import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Switch } from "./switch";

describe("Switch", () => {
  it("expõe o estado via role=switch e aria-checked", () => {
    render(<Switch checked aria-label="Mostrar ticker" onCheckedChange={() => {}} />);

    expect(screen.getByRole("switch", { name: "Mostrar ticker" })).toHaveAttribute("aria-checked", "true");
  });

  it("chama onCheckedChange com o valor invertido ao clicar", () => {
    const onCheckedChange = vi.fn();
    render(<Switch checked={false} aria-label="Avisar" onCheckedChange={onCheckedChange} />);

    fireEvent.click(screen.getByRole("switch"));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("desligado usa a borda de campo e o foco usa o token de foco, não valores soltos", () => {
    render(<Switch checked={false} aria-label="Avisar" onCheckedChange={() => {}} />);

    const classes = screen.getByRole("switch").className;

    expect(classes).toContain("border-field-border");
    expect(classes).not.toContain("border-border-hover");
    expect(classes).toContain("focus-visible:ring-focus");
    expect(classes).not.toContain("ring-cta");
  });

  it("ligado usa o token bg-cta-foreground no polegar para contraste WCAG 1.4.11, não bg-white", () => {
    render(<Switch checked aria-label="Avisar" onCheckedChange={() => {}} />);

    const polegar = screen.getByRole("switch").querySelector("span");
    expect(polegar).not.toBeNull();
    expect(polegar?.className).toContain("bg-cta-foreground");
    expect(polegar?.className).not.toContain("bg-white");
  });

  it("fica desabilitado e não dispara enquanto a preferência carrega", () => {
    const onCheckedChange = vi.fn();
    render(<Switch checked carregando aria-label="Avisar" onCheckedChange={onCheckedChange} />);

    const interruptor = screen.getByRole("switch");
    fireEvent.click(interruptor);

    expect(interruptor).toBeDisabled();
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
