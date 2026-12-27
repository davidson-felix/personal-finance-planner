import { describe, expect, it } from "vitest";
import { MAXIMO_ENTRADAS_RESPOSTAS } from "@/types/calculadoras";
import { ALAVANCAS, type CalculadoraComAlavanca, efeito } from "./alavancas";

const textoDe = (frase: string) => frase.replace(/\u00a0/g, " ");

describe("ALAVANCAS e efeito", () => {
  it("limites ergonômicos dos sliders são consistentes em todas as calculadoras", () => {
    for (const calc of Object.keys(ALAVANCAS) as CalculadoraComAlavanca[]) {
      const tabela = ALAVANCAS[calc];
      expect(tabela.campos.length).toBeLessThanOrEqual(MAXIMO_ENTRADAS_RESPOSTAS);
      for (const c of tabela.campos) {
        expect(c.passo).toBeGreaterThan(0);
        const piso = c.minimo ?? 0;
        const pisoSlider = c.pisoSlider ?? piso;
        expect(piso).toBeLessThanOrEqual(c.tetoSlider);
        expect(pisoSlider).toBeLessThanOrEqual(c.tetoSlider);
        if (c.maximo !== undefined) {
          expect(c.tetoSlider).toBeLessThanOrEqual(c.maximo);
        }
      }
    }
  });

  it("gera frases e sentidos corretos em cada calculadora", () => {
    expect(efeito("juros-compostos", 10_000)).toMatchObject({
      sentido: "ajuda",
      frase: expect.stringMatching(/^termina com R\$\s100,00 a mais$/),
    });
    expect(efeito("juros-compostos", -10_000)).toMatchObject({
      sentido: "atrapalha",
      frase: expect.stringMatching(/^termina com R\$\s100,00 a menos$/),
    });
    expect(efeito("sac-price", -10_000).sentido).toBe("muda");
    expect(textoDe(efeito("sac-price", -10_000).frase)).toBe("a diferença entre SAC e Price cai R$ 100,00");
    expect(textoDe(efeito("amortizar-investir", 500).frase)).toBe("pende R$ 5,00 para amortizar");
    expect(efeito("idade-do-milhao", -14)).toEqual({ sentido: "ajuda", frase: "chega 1 ano e 2 meses antes" });
    expect(efeito("independencia-financeira", 12)).toEqual({ sentido: "atrapalha", frase: "chega 1 ano depois" });
  });
});
