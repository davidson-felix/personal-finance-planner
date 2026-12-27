import { describe, expect, it, vi } from "vitest";
import { parseMesesDeAnosInput, parsePercentualInput } from "@/lib/format";
import type { CalculadoraComAlavanca } from "./alavancas";
import { ORDEM_PRESETS, PRESETS_CALCULADORA, aplicarPreset, presetAtivo, type CampoPreset } from "./presets";

type MockDefinir = ReturnType<typeof vi.fn<(texto: string) => void>>;

const TODAS_CHAVES_POR_CALC: Record<CalculadoraComAlavanca, { chave: string; tipo: "percentual" | "anos" | "outro"; valorPadrao: number }[]> = {
  "juros-compostos": [
    { chave: "meses", tipo: "anos", valorPadrao: 240 },
    { chave: "taxaAnualBp", tipo: "percentual", valorPadrao: 1_000 },
    { chave: "aporteCentavos", tipo: "outro", valorPadrao: 50_000 },
    { chave: "inicialCentavos", tipo: "outro", valorPadrao: 0 },
    { chave: "inflacaoAnualBp", tipo: "percentual", valorPadrao: 450 },
  ],
  "sac-price": [
    { chave: "principalCentavos", tipo: "outro", valorPadrao: 30_000_000 },
    { chave: "taxaAnualBp", tipo: "percentual", valorPadrao: 1_100 },
    { chave: "meses", tipo: "anos", valorPadrao: 360 },
  ],
  "amortizar-investir": [
    { chave: "saldoDevedorCentavos", tipo: "outro", valorPadrao: 10_000_000 },
    { chave: "taxaDividaAnualBp", tipo: "percentual", valorPadrao: 1_200 },
    { chave: "meses", tipo: "anos", valorPadrao: 120 },
    { chave: "valorExtraCentavos", tipo: "outro", valorPadrao: 2_000_000 },
    { chave: "rendimentoAnualBp", tipo: "percentual", valorPadrao: 1_000 },
    { chave: "aliquotaIrBp", tipo: "percentual", valorPadrao: 1_500 },
  ],
  "idade-do-milhao": [
    { chave: "idadeAtualAnos", tipo: "outro", valorPadrao: 30 },
    { chave: "patrimonioAtualCentavos", tipo: "outro", valorPadrao: 0 },
    { chave: "aporteMensalCentavos", tipo: "outro", valorPadrao: 100_000 },
    { chave: "taxaAnualBp", tipo: "percentual", valorPadrao: 1_000 },
    { chave: "metaCentavos", tipo: "outro", valorPadrao: 100_000_000 },
    { chave: "inflacaoAnualBp", tipo: "percentual", valorPadrao: 450 },
  ],
  "independencia-financeira": [
    { chave: "gastoMensalCentavos", tipo: "outro", valorPadrao: 500_000 },
    { chave: "patrimonioAtualCentavos", tipo: "outro", valorPadrao: 0 },
    { chave: "aporteMensalCentavos", tipo: "outro", valorPadrao: 100_000 },
    { chave: "taxaAnualBp", tipo: "percentual", valorPadrao: 700 },
    { chave: "taxaRetiradaBp", tipo: "percentual", valorPadrao: 400 },
  ],
};

function criarCampos(
  calc: CalculadoraComAlavanca,
  textosPreset: Record<string, string>,
): { campos: CampoPreset[]; spies: Record<string, MockDefinir> } {
  const spies: Record<string, MockDefinir> = {};
  const campos: CampoPreset[] = TODAS_CHAVES_POR_CALC[calc].map(({ chave, tipo, valorPadrao }) => {
    const texto = textosPreset[chave];
    const valor =
      texto !== undefined
        ? tipo === "anos"
          ? parseMesesDeAnosInput(texto)
          : parsePercentualInput(texto)
        : valorPadrao;
    const definir = vi.fn<(texto: string) => void>();
    spies[chave] = definir;
    return { chave, campo: { valor, definir } };
  });
  return { campos, spies };
}

const CALCULADORAS: CalculadoraComAlavanca[] = [
  "juros-compostos",
  "sac-price",
  "amortizar-investir",
  "idade-do-milhao",
  "independencia-financeira",
];

const CAMPOS_PESSOAIS = [
  "inicialCentavos",
  "aporteCentavos",
  "principalCentavos",
  "saldoDevedorCentavos",
  "taxaDividaAnualBp",
  "valorExtraCentavos",
  "idadeAtualAnos",
  "patrimonioAtualCentavos",
  "aporteMensalCentavos",
  "metaCentavos",
  "gastoMensalCentavos",
] as const;

describe("presets", () => {
  it("ORDEM_PRESETS expõe Conservador, Base e Otimista na ordem esperada", () => {
    expect(ORDEM_PRESETS).toEqual([
      { id: "conservador", rotulo: "Conservador" },
      { id: "base", rotulo: "Base" },
      { id: "otimista", rotulo: "Otimista" },
    ]);
  });

  it.each(CALCULADORAS)("aplica os 3 presets em %s sem tocar em patrimônio, gasto, saldo, idade ou aporte", (calc) => {
    for (const { id } of ORDEM_PRESETS) {
      const esperado = PRESETS_CALCULADORA[calc][id];
      const { campos, spies } = criarCampos(calc, {});

      aplicarPreset(calc, id, campos);

      for (const [chave, texto] of Object.entries(esperado)) {
        expect(spies[chave]).toHaveBeenCalledTimes(1);
        expect(spies[chave]).toHaveBeenCalledWith(texto);
      }
      for (const item of campos) {
        if (!(item.chave in esperado)) {
          expect(spies[item.chave]).not.toHaveBeenCalled();
        }
      }
      for (const pessoal of CAMPOS_PESSOAIS) {
        if (spies[pessoal]) expect(spies[pessoal]).not.toHaveBeenCalled();
      }
    }
  });

  it.each(CALCULADORAS)("presetAtivo detecta os 3 presets em %s e ignora valores pessoais", (calc) => {
    for (const { id } of ORDEM_PRESETS) {
      const valores = PRESETS_CALCULADORA[calc][id];
      const { campos } = criarCampos(calc, valores);
      for (const item of campos) {
        if (!(item.chave in valores)) {
          item.campo.valor = 999_999;
        }
      }
      expect(presetAtivo(calc, campos)).toBe(id);
    }
  });

  it("presetAtivo é imune a variações de formatação ('10' vs '10,0' vs '10.00' e '30' vs '30,0') e retorna null em valor customizado ou ausente", () => {
    const jurosFormatado: CampoPreset[] = [
      { chave: "taxaAnualBp", campo: { valor: parsePercentualInput("10,0"), definir: vi.fn<(t: string) => void>() } },
      { chave: "inflacaoAnualBp", campo: { valor: parsePercentualInput("4,50"), definir: vi.fn<(t: string) => void>() } },
    ];
    expect(presetAtivo("juros-compostos", jurosFormatado)).toBe("base");

    const sacFormatado: CampoPreset[] = [
      { chave: "taxaAnualBp", campo: { valor: parsePercentualInput("11.00"), definir: vi.fn<(t: string) => void>() } },
      { chave: "meses", campo: { valor: parseMesesDeAnosInput("30,0"), definir: vi.fn<(t: string) => void>() } },
    ];
    expect(presetAtivo("sac-price", sacFormatado)).toBe("base");

    const jurosCustomizado: CampoPreset[] = [
      { chave: "taxaAnualBp", campo: { valor: 1_100, definir: vi.fn<(t: string) => void>() } },
      { chave: "inflacaoAnualBp", campo: { valor: 450, definir: vi.fn<(t: string) => void>() } },
    ];
    expect(presetAtivo("juros-compostos", jurosCustomizado)).toBeNull();

    const jurosVazio: CampoPreset[] = [
      { chave: "taxaAnualBp", campo: { valor: null, definir: vi.fn<(t: string) => void>() } },
      { chave: "inflacaoAnualBp", campo: { valor: 450, definir: vi.fn<(t: string) => void>() } },
    ];
    expect(presetAtivo("juros-compostos", jurosVazio)).toBeNull();
  });
});
