import { describe, expect, it } from "vitest";
import { formatarTempoCotacoes, instanteCotacaoDesatualiza } from "./cotacoes";

const AGORA = new Date("2026-09-28T12:00:00Z");

function ha(ms: number): string {
  return new Date(AGORA.getTime() - ms).toISOString();
}

describe("formatarTempoCotacoes", () => {
  it("sem cotação nenhuma", () => {
    expect(formatarTempoCotacoes(null, AGORA)).toEqual({ texto: "sem cotações", desatualizada: false });
  });

  it("menos de 1 min, data futura ou inválida contam como agora", () => {
    expect(formatarTempoCotacoes(ha(30_000), AGORA).texto).toBe("cotações agora");
    expect(formatarTempoCotacoes(ha(-5_000), AGORA).texto).toBe("cotações agora");
    expect(formatarTempoCotacoes("não é data", AGORA).texto).toBe("cotações agora");
  });

  it("minutos e horas, ainda frescas", () => {
    expect(formatarTempoCotacoes(ha(5 * 60_000), AGORA)).toEqual({ texto: "cotações há 5 min", desatualizada: false });
    expect(formatarTempoCotacoes(ha(3 * 3_600_000), AGORA)).toEqual({ texto: "cotações há 3 h", desatualizada: false });
  });

  it("a partir de 1 dia fica desatualizada, com singular e plural", () => {
    expect(formatarTempoCotacoes(ha(24 * 3_600_000), AGORA)).toEqual({ texto: "cotações há 1 dia", desatualizada: true });
    expect(formatarTempoCotacoes(ha(3 * 24 * 3_600_000), AGORA)).toEqual({
      texto: "cotações há 3 dias",
      desatualizada: true,
    });
  });

  it("o mesmo ISO muda de texto quando o relógio avança", () => {
    const iso = ha(59 * 60_000);
    expect(formatarTempoCotacoes(iso, AGORA).texto).toBe("cotações há 59 min");
    expect(formatarTempoCotacoes(iso, new Date(AGORA.getTime() + 60_000)).texto).toBe("cotações há 1 h");
  });
});

describe("instanteCotacaoDesatualiza", () => {
  it("é 24 h depois da cotação, o mesmo limite de formatarTempoCotacoes", () => {
    const iso = "2026-10-27T12:00:00.000Z";
    const instante = instanteCotacaoDesatualiza(iso)!;
    expect(instante).toBe(Date.parse(iso) + 24 * 60 * 60_000);
    expect(formatarTempoCotacoes(iso, new Date(instante - 1)).desatualizada).toBe(false);
    expect(formatarTempoCotacoes(iso, new Date(instante)).desatualizada).toBe(true);
  });

  it("sem cotação ou data ilegível devolve null", () => {
    expect(instanteCotacaoDesatualiza(null)).toBeNull();
    expect(instanteCotacaoDesatualiza("ontem")).toBeNull();
  });
});
