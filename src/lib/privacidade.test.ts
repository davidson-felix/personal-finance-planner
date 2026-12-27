import { afterEach, describe, expect, it } from "vitest";
import {
  alternarOculto,
  definirOculto,
  estaOculto,
  MASCARA_OCULTA,
  assinarPrivacidade,
  comecarOcultoAteLer,
} from "@/lib/privacidade";
import {
  formatCentavos,
  formatCentavosCompacto,
  formatCentavosComSinal,
  formatCentavosInput,
  formatCentavosInputMilhar,
  formatCotacaoCentavos,
  formatMoedaCentavos,
  formatPercentualBp,
  formatQuantidadeMicros,
  formatVencimento,
} from "@/lib/format";

afterEach(() => definirOculto(false));

describe("modo privacidade", () => {
  it("comecarOcultoAteLer_deixa_a_sessao_oculta", () => {
    definirOculto(false);
    let chamadas = 0;
    const cancelar = assinarPrivacidade(() => chamadas++);
    comecarOcultoAteLer();
    expect(estaOculto()).toBe(true);
    expect(chamadas).toBe(1);
    cancelar();
  });
  it("modo_oculto_troca_so_os_formatadores_de_dinheiro_pela_mascara", () => {
    definirOculto(true);
    expect(formatCentavos(123456)).toBe(MASCARA_OCULTA);
    expect(formatMoedaCentavos(2500, "USD")).toBe(MASCARA_OCULTA);
    expect(formatCentavosComSinal(-500)).toBe(MASCARA_OCULTA);
    expect(formatCentavosCompacto(120_000_00)).toBe(MASCARA_OCULTA);
    expect(formatQuantidadeMicros(1_500_250_000)).toBe(MASCARA_OCULTA);
    expect(formatCotacaoCentavos(550)).toBe(MASCARA_OCULTA);
    // Campo em edição, percentual e data seguem à mostra.
    expect(formatCentavosInput(123456)).toBe("1234,56");
    expect(formatCentavosInputMilhar(123456)).toBe("1.234,56");
    expect(formatPercentualBp(750)).toBe("7,5%");
    expect(formatVencimento("2026-10-05")).toBe("05/10");
  });

  it("mostra_o_numero_quando_nao_esta_oculto", () => {
    expect(formatCentavos(123456)).toContain("1.234,56");
    expect(formatQuantidadeMicros(1_500_250_000)).toBe("1.500,25");
    expect(formatCotacaoCentavos(550)).toBe("5,5");
  });

  it("mascara_nao_deixa_passar_sinal_nem_digito", () => {
    definirOculto(true);
    for (const entrada of [-1, -0, Number.MAX_SAFE_INTEGER, Number.NaN]) {
      expect(formatCentavos(entrada)).toBe(MASCARA_OCULTA);
      expect(formatCentavosComSinal(entrada)).toBe(MASCARA_OCULTA);
      expect(formatMoedaCentavos(entrada, "BRL")).toBe(MASCARA_OCULTA);
    }
  });

  it("avisa_quem_assinou_so_quando_o_estado_muda", () => {
    let chamadas = 0;
    const cancelar = assinarPrivacidade(() => chamadas++);
    alternarOculto();
    definirOculto(true);
    expect(estaOculto()).toBe(true);
    expect(chamadas).toBe(1);
    cancelar();
    definirOculto(false);
    expect(chamadas).toBe(1);
  });
});
