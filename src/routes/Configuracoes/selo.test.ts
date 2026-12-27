import { describe, expect, it } from "vitest";
import { classePonto } from "./selo";

describe("grafite da aba Configurações", () => {
  it("pontinho do menu: em dia é neutro, atenção é âmbar, neutro some", () => {
    expect(classePonto("ok")).not.toMatch(/positive/);
    expect(classePonto("warn")).toContain("bg-warning");
    expect(classePonto("neutro")).toContain("bg-transparent");
  });
});
