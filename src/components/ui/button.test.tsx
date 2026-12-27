import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "./button";

describe("Button — variante cta", () => {
  it("usa os tokens de CTA e mantém o foco visível", () => {
    render(<Button variant="cta">Registrar aporte</Button>);
    const botao = screen.getByRole("button", { name: "Registrar aporte" });
    expect(botao).toHaveClass("bg-cta", "text-cta-foreground", "hover:bg-cta-hover", "focus-visible:ring-3");
    expect(botao).not.toHaveClass("bg-primary");
  });
});
