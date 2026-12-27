import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Input } from "./input";

describe("Input", () => {
  it("usa a borda de campo e o foco pelos tokens, não a borda de 7% que some sobre a superfície", () => {
    render(<Input aria-label="Nome" />);

    const classes = screen.getByRole("textbox", { name: "Nome" }).className.split(/\s+/);

    expect(classes).toContain("border-field-border");
    expect(classes).not.toContain("border-input");
    expect(classes).toContain("focus-visible:border-focus");
    expect(classes).toContain("focus-visible:ring-focus/50");
    expect(classes).not.toContain("focus-visible:border-ring");
  });
});
