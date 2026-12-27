import { describe, expect, it } from "vitest";
import { gerarFrase } from "./geradorFrase";

const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

describe("geradorFrase", () => {
  it("gera frase com tamanho 29, grupos de 4 ligados por hífen e apenas símbolos do alfabeto", () => {
    const frase = gerarFrase();
    expect(frase).toHaveLength(29);

    const partes = frase.split("-");
    expect(partes).toHaveLength(6);
    // 6 grupos de 4 ligados por hífen totalizam 5 hífens e 24 símbolos (24 + 5 = 29 caracteres)
    expect((frase.match(/-/g) ?? []).length).toBe(5);

    for (const parte of partes) {
      expect(parte).toHaveLength(4);
      for (const char of parte) {
        expect(ALFABETO).toContain(char);
      }
    }
  });

  it("gera 100 frases todas diferentes", () => {
    const frases = new Set<string>();
    for (let i = 0; i < 100; i++) {
      frases.add(gerarFrase());
    }
    expect(frases.size).toBe(100);
  });
});
