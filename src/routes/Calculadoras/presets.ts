import { parseMesesDeAnosInput, parsePercentualInput } from "@/lib/format";
import type { CalculadoraComAlavanca, EntradasComAlavanca } from "./alavancas";
import type { EstadoCampo } from "./useCampo";

/** Perfis rápidos de premissas de cenário (nunca alteram patrimônio, gasto, saldo ou aporte). */
export type IdPreset = "conservador" | "base" | "otimista";

export const ORDEM_PRESETS: readonly { id: IdPreset; rotulo: string }[] = [
  { id: "conservador", rotulo: "Conservador" },
  { id: "base", rotulo: "Base" },
  { id: "otimista", rotulo: "Otimista" },
];

export interface CampoPreset {
  chave: string;
  campo: Pick<EstadoCampo, "valor" | "definir">;
}

export type TabelaPresets = {
  [C in CalculadoraComAlavanca]: Record<IdPreset, Partial<Record<keyof EntradasComAlavanca[C] & string, string>>>;
};

export const PRESETS_CALCULADORA: TabelaPresets = {
  "juros-compostos": {
    conservador: { taxaAnualBp: "8", inflacaoAnualBp: "5" },
    base: { taxaAnualBp: "10", inflacaoAnualBp: "4,5" },
    otimista: { taxaAnualBp: "12,5", inflacaoAnualBp: "4" },
  },
  "sac-price": {
    conservador: { taxaAnualBp: "12,5", meses: "30" },
    base: { taxaAnualBp: "11", meses: "30" },
    otimista: { taxaAnualBp: "9,5", meses: "20" },
  },
  "amortizar-investir": {
    conservador: { rendimentoAnualBp: "8,5", aliquotaIrBp: "17,5" },
    base: { rendimentoAnualBp: "10", aliquotaIrBp: "15" },
    otimista: { rendimentoAnualBp: "12,5", aliquotaIrBp: "15" },
  },
  "idade-do-milhao": {
    conservador: { taxaAnualBp: "8", inflacaoAnualBp: "5" },
    base: { taxaAnualBp: "10", inflacaoAnualBp: "4,5" },
    otimista: { taxaAnualBp: "12,5", inflacaoAnualBp: "4" },
  },
  "independencia-financeira": {
    conservador: { taxaAnualBp: "5", taxaRetiradaBp: "3,5" },
    base: { taxaAnualBp: "7", taxaRetiradaBp: "4" },
    otimista: { taxaAnualBp: "9", taxaRetiradaBp: "4,5" },
  },
};

type TipoCampoPreset = "percentual" | "anos";

const TIPO_CAMPO_PRESET: Readonly<Record<string, TipoCampoPreset>> = {
  taxaAnualBp: "percentual",
  inflacaoAnualBp: "percentual",
  meses: "anos",
  rendimentoAnualBp: "percentual",
  aliquotaIrBp: "percentual",
  taxaRetiradaBp: "percentual",
};

const LEITOR_PRESET: Record<TipoCampoPreset, (texto: string) => number | null> = {
  percentual: parsePercentualInput,
  anos: parseMesesDeAnosInput,
};

function valorEsperadoPreset(chave: string, texto: string): number | null {
  const tipo = Object.prototype.hasOwnProperty.call(TIPO_CAMPO_PRESET, chave) ? TIPO_CAMPO_PRESET[chave] : undefined;
  return tipo ? LEITOR_PRESET[tipo](texto) : null;
}

/** Detecta qual preset está ativo comparando os valores numéricos já parseados (imune a "10" vs "10,0"). */
export function presetAtivo(calculadora: CalculadoraComAlavanca, campos: readonly CampoPreset[]): IdPreset | null {
  const porChave = new Map(campos.map((c) => [c.chave, c.campo.valor]));
  const tabela = PRESETS_CALCULADORA[calculadora];
  for (const { id } of ORDEM_PRESETS) {
    const entradas = Object.entries(tabela[id]).filter((e): e is [string, string] => typeof e[1] === "string");
    if (entradas.length === 0) continue;
    const bate = entradas.every(([chave, texto]) => {
      const esperado = valorEsperadoPreset(chave, texto);
      const atual = porChave.get(chave);
      return esperado !== null && !Number.isNaN(esperado) && atual === esperado;
    });
    if (bate) return id;
  }
  return null;
}

/** Aplica as premissas de um preset apenas nos campos definidos por ele. */
export function aplicarPreset(calculadora: CalculadoraComAlavanca, id: IdPreset, campos: readonly CampoPreset[]): void {
  const valores: Partial<Record<string, string>> = PRESETS_CALCULADORA[calculadora][id];
  for (const { chave, campo } of campos) {
    const texto = Object.prototype.hasOwnProperty.call(valores, chave) ? valores[chave] : undefined;
    if (typeof texto === "string") {
      campo.definir(texto);
    }
  }
}
