import { describe, expect, it, vi } from "vitest";
import { parseCentavosInput, parseMesesDeAnosInput, parsePercentualInput } from "@/lib/format";
import { descreverAmortizar, descreverMilhao } from "./descricoesSimulacao";
import {
  erroDoNome,
  inteiroDa,
  NOME_MAXIMO,
  separarPorFixacao,
  sugerirNome,
  tempoRelativo,
  type SimulacaoSalva,
} from "./historicoSimulacoes";
import { restaurarCampos, textoDoCampo, type EstadoCampo } from "./useCampo";

describe("tempoRelativo", () => {
  const agora = new Date("2026-09-26T12:00:00.000Z");
  it.each([
    ["2026-09-26T11:59:40.000Z", "agora"],
    ["2026-09-26T11:55:00.000Z", "há 5 minutos"],
    ["2026-09-26T09:00:00.000Z", "há 3 horas"],
    ["2026-09-25T11:00:00.000Z", "ontem"],
    ["2026-09-24T12:00:00.000Z", "há 2 dias"],
    ["2026-08-28T12:00:00.000Z", "há 29 dias"],
    // Fronteiras do item 10:
    ["2026-09-26T11:59:01.000Z", "agora"], // 59 s
    ["2026-09-26T11:59:00.000Z", "há 1 minuto"], // 60 s
    ["2026-09-25T12:01:00.000Z", "há 23 horas"], // 23h59
    ["2026-09-25T12:00:00.000Z", "ontem"], // 24 h
    ["2026-09-24T12:00:00.000Z", "há 2 dias"], // 48 h
    ["2026-09-26T12:05:00.000Z", "agora"], // no futuro (relógio voltou)
  ])("%s → %s", (iso, esperado) => {
    expect(tempoRelativo(iso, agora)).toBe(esperado);
  });

  it("B23: data ilegível não derruba a lista", () => {
    expect(tempoRelativo("lixo", agora)).toBe("");
    expect(tempoRelativo("", agora)).toBe("");
  });
});

describe("textoDoCampo — o inverso exato do leitor do campo", () => {
  it("meses → anos em texto volta ao mesmo mês, em todo prazo de 1 mês a 100 anos", () => {
    for (let meses = 1; meses <= 1_200; meses += 1) {
      expect(parseMesesDeAnosInput(textoDoCampo("anos", meses))).toBe(meses);
    }
    expect(textoDoCampo("anos", 30)).toBe("2,5");
    expect(textoDoCampo("anos", 240)).toBe("20");
  });

  it("centavos e pontos-base voltam iguais", () => {
    for (const centavos of [0, 1, 99, 150_025, 10_000_000_000_000]) {
      expect(parseCentavosInput(textoDoCampo("reais", centavos))).toBe(centavos);
    }
    for (const bp of [0, 1, 450, 1_250, 10_000]) {
      expect(parsePercentualInput(textoDoCampo("percentual", bp))).toBe(bp);
    }
  });
});

describe("restaurarCampos", () => {
  const campo = (tipo: EstadoCampo["tipo"]): EstadoCampo => ({
    tipo,
    texto: "",
    definir: vi.fn(),
    valor: null,
    invalido: false,
    tocado: false,
  });

  it("entrada estranha não restaura nada — nem pela metade", () => {
    const campos = { aporte: campo("reais"), prazo: campo("anos") };
    const chaves = { aporte: "aporteCentavos", prazo: "meses" };

    expect(restaurarCampos(campos, chaves, { aporteCentavos: 100, meses: 1.5 })).toBe(false);
    expect(restaurarCampos(campos, chaves, { aporteCentavos: 100 })).toBe(false);
    expect(campos.aporte.definir).not.toHaveBeenCalled();

    expect(restaurarCampos(campos, chaves, { aporteCentavos: 100, meses: 12 })).toBe(true);
    expect(campos.aporte.definir).toHaveBeenCalledWith("1,00");
    expect(campos.prazo.definir).toHaveBeenCalledWith("1");
  });
});

describe("descrições da lista", () => {
  const base = { id: 1, simuladoEm: "2026-09-26T12:00:00.000Z", resultadoMeses: null, fixadoEm: null, nome: null } as const;
  const amortizar = {
    saldoDevedorCentavos: 10_000_000,
    taxaDividaAnualBp: 1_200,
    meses: 120,
    valorExtraCentavos: 2_000_000,
    rendimentoAnualBp: 1_000,
    aliquotaIrBp: 1_500,
    modo: "parcela",
  };

  it("amortizar ou investir diz quem vence pelo sinal guardado", () => {
    const investir: SimulacaoSalva = { ...base, calculadora: "amortizar_investir", entrada: amortizar, resultadoCentavos: -50_000 };
    expect(descreverAmortizar(investir)?.resultado.replace(/\s/g, " ")).toBe("investir vale R$ 500,00 a mais");
    expect(descreverAmortizar(investir)?.resumo).toContain("reduz parcela");
    expect(descreverAmortizar({ ...investir, resultadoCentavos: 0 })?.resultado).toBe("empate");
  });

  it("entrada sem os campos esperados some da lista em vez de mostrar lixo", () => {
    const quebrada: SimulacaoSalva = { ...base, calculadora: "idade_do_milhao", entrada: { x: 1 }, resultadoCentavos: 1 };
    expect(descreverMilhao(quebrada)).toBeNull();
  });

  it("(B-CALC-21) descreverMilhao distingue meta já alcançada quando resultadoMeses é 0", () => {
    const milhaoEntrada = {
      patrimonioAtualCentavos: 150_000_000,
      aporteMensalCentavos: 0,
      metaCentavos: 100_000_000,
      idadeAtualAnos: 30,
      taxaAnualBp: 1_000,
      inflacaoAnualBp: 450,
    };
    const alcancada: SimulacaoSalva = {
      ...base,
      calculadora: "idade_do_milhao",
      entrada: milhaoEntrada,
      resultadoCentavos: 150_000_000,
      resultadoMeses: 0,
    };
    expect(descreverMilhao(alcancada)?.resultado).toBe("meta já alcançada");

    const futura: SimulacaoSalva = {
      ...base,
      calculadora: "idade_do_milhao",
      entrada: milhaoEntrada,
      resultadoCentavos: 100_000_000,
      resultadoMeses: 360,
    };
    expect(descreverMilhao(futura)?.resultado).toBe("aos 30 anos");
  });
});

describe("nome do cenário fixado", () => {
  it("segue a regra do Rust: aparado, 1–60 caracteres (não bytes), sem quebra de linha", () => {
    expect(erroDoNome("  Financiamento imóvel — Banco Exemplo ")).toBeNull();
    expect(erroDoNome("   ")).toBe("Dê um nome ao cenário.");
    expect(erroDoNome("ç".repeat(NOME_MAXIMO))).toBeNull();
    expect(erroDoNome("ç".repeat(NOME_MAXIMO + 1))).toContain("até 60");
    expect(erroDoNome("linha\nquebrada")).toContain("quebra de linha");
  });

  it("B21: erroDoNome recusa separador de linha unicode", () => {
    expect(erroDoNome("Plano\u2028A")).toBe("O nome não pode ter quebra de linha nem tabulação.");
    expect(erroDoNome("Plano\u2029A")).toBe("O nome não pode ter quebra de linha nem tabulação.");
  });

  it("sugere o resumo, cortado com reticências para caber no limite", () => {
    expect(sugerirNome({ resultado: "R$ 1,00", resumo: " R$ 500,00/mês · 10% a.a. " })).toBe("R$ 500,00/mês · 10% a.a.");
    const longo = sugerirNome({ resultado: "", resumo: "x".repeat(80) });
    expect(Array.from(longo)).toHaveLength(NOME_MAXIMO);
    expect(longo.endsWith("…")).toBe(true);
    expect(erroDoNome(longo)).toBeNull();
  });

  it("corta resumo de 70 caracteres com emoji e acento NFD sem quebrar par substituto e cabe em erroDoNome", () => {
    // Resumo de 70 caracteres terminando em emoji: 69 caracteres 'a' + '🚀' (1 code point, 2 unidades UTF-16)
    const comEmoji = "a".repeat(69) + "🚀";
    expect(Array.from(comEmoji)).toHaveLength(70);
    const sugeridoEmoji = sugerirNome({ resultado: "", resumo: comEmoji });
    expect(sugeridoEmoji.endsWith("…")).toBe(true);
    expect(erroDoNome(sugeridoEmoji)).toBeNull();
    expect(Array.from(sugeridoEmoji).length).toBeLessThanOrEqual(NOME_MAXIMO);

    // Resumo de 70 caracteres terminando em letra acentuada decomposta (NFD): 68 caracteres 'a' + "e\u0301" (2 code points)
    const comNfd = "a".repeat(68) + "e\u0301";
    expect(Array.from(comNfd)).toHaveLength(70);
    const sugeridoNfd = sugerirNome({ resultado: "", resumo: comNfd });
    expect(sugeridoNfd.endsWith("…")).toBe(true);
    expect(erroDoNome(sugeridoNfd)).toBeNull();
    expect(Array.from(sugeridoNfd).length).toBeLessThanOrEqual(NOME_MAXIMO);
  });
});

describe("inteiroDa", () => {
  it("chave ausente, 1.5, '5', NaN, 2 ** 53 → null; 0 e -1 → o número", () => {
    const entrada: Record<string, unknown> = {
      fracao: 1.5,
      texto: "5",
      naoNumero: NaN,
      estouro: 2 ** 53,
      zero: 0,
      negativo: -1,
    };
    expect(inteiroDa(entrada, "ausente")).toBeNull();
    expect(inteiroDa(entrada, "fracao")).toBeNull();
    expect(inteiroDa(entrada, "texto")).toBeNull();
    expect(inteiroDa(entrada, "naoNumero")).toBeNull();
    expect(inteiroDa(entrada, "estouro")).toBeNull();
    expect(inteiroDa(entrada, "zero")).toBe(0);
    expect(inteiroDa(entrada, "negativo")).toBe(-1);
  });
});

describe("separarPorFixacao", () => {
  it("mantém a ordem recebida dentro de cada grupo", () => {
    const base = {
      calculadora: "juros_compostos" as const,
      entrada: {},
      resultadoCentavos: 0,
      resultadoMeses: null,
      simuladoEm: "2026-09-26T12:00:00.000Z",
    };
    const f1 = { simulacao: { ...base, id: 1, fixadoEm: "2026-09-20", nome: "F1" } };
    const r1 = { simulacao: { ...base, id: 2, fixadoEm: null, nome: null } };
    const f2 = { simulacao: { ...base, id: 3, fixadoEm: "2026-09-21", nome: "F2" } };
    const r2 = { simulacao: { ...base, id: 4, fixadoEm: null, nome: null } };
    const f3 = { simulacao: { ...base, id: 5, fixadoEm: "2026-09-22", nome: "F3" } };
    const r3 = { simulacao: { ...base, id: 6, fixadoEm: null, nome: null } };

    const { fixados, recentes } = separarPorFixacao([f1, r1, f2, r2, f3, r3]);
    expect(fixados).toEqual([f1, f2, f3]);
    expect(recentes).toEqual([r1, r2, r3]);
  });
});
