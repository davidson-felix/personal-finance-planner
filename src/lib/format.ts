import { estaOculto, MASCARA_OCULTA } from "@/lib/privacidade";

const FORMATADOR_BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

/**
 * Centavos (nunca float) → string BRL. Formatador cacheado no módulo — criar
 * um `Intl.NumberFormat` novo a cada chamada (o que `toLocaleString` faz por
 * baixo dos panos) é bem mais caro do que reusar uma instância e chamar
 * `.format()`. Chamada em massa nas tabelas (Orçamento, Extrato), então o
 * ganho é por render, não por clique isolado.
 */
export function formatCentavos(centavos: number): string {
  if (estaOculto()) return MASCARA_OCULTA;
  return FORMATADOR_BRL.format(reaisExatos(centavos));
}

/**
 * Centavos inteiros → decimal exato em texto ("-1234.05"), que o `Intl` lê sem
 * passar por float: `centavos / 100` perde o último centavo perto de
 * `MAX_SAFE_INTEGER` e mantém `-0`, que sairia "-R$ 0,00". Valor fora de
 * inteiro seguro (nunca deveria chegar) segue pelo caminho numérico.
 */
function reaisExatos(centavos: number): `${number}` | number {
  if (!Number.isSafeInteger(centavos)) return centavos / 100;
  const absoluto = Math.abs(centavos);
  const resto = absoluto % 100;
  return `${centavos < 0 ? "-" : ""}${(absoluto - resto) / 100}.${resto < 10 ? "0" : ""}${resto}` as `${number}`;
}

/** `-0` (média com estorno, `Math.round(-0.4)`) vira `0` antes de dividir: o `Intl` imprimiria "-R$ 0,00". */
function semZeroNegativo(centavos: number): number {
  return centavos === 0 ? 0 : centavos;
}

/** Cache de formatadores por moeda — mesmo racional de `FORMATADOR_BRL`. */
const FORMATADORES_MOEDA = new Map<string, Intl.NumberFormat>([["BRL", FORMATADOR_BRL]]);

/** Centavos → string na moeda informada ("R$ 35,50", "US$ 227,53"). */
export function formatMoedaCentavos(centavos: number, moeda: string): string {
  if (estaOculto()) return MASCARA_OCULTA;
  let formatador = FORMATADORES_MOEDA.get(moeda);
  if (formatador === undefined) {
    formatador = new Intl.NumberFormat("pt-BR", { style: "currency", currency: moeda });
    FORMATADORES_MOEDA.set(moeda, formatador);
  }
  return formatador.format(semZeroNegativo(centavos) / 100);
}

const FORMATADOR_BRL_COM_SINAL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  signDisplay: "exceptZero",
});

/** Centavos → BRL sempre com sinal ("+R$ 350,00", "-R$ 12,00"), pra lucro/prejuízo. */
export function formatCentavosComSinal(centavos: number): string {
  if (estaOculto()) return MASCARA_OCULTA;
  return FORMATADOR_BRL_COM_SINAL.format(semZeroNegativo(centavos) / 100);
}

const MICROS_POR_UNIDADE = 1_000_000;
const CASAS_MICROS = 6;
const FORMATADOR_QUANTIDADE = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 6 });

/** Micro-unidades → quantidade pt-BR ("1.500,25"), até 6 casas, sem zeros à direita. */
export function formatQuantidadeMicros(micros: number): string {
  if (estaOculto()) return MASCARA_OCULTA;
  return FORMATADOR_QUANTIDADE.format(micros / MICROS_POR_UNIDADE);
}

const FORMATADOR_COTACAO = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

/** Cotação do letreiro em centavos → número pt-BR sem moeda ("5,5"); a unidade quem põe é o chamador. */
export function formatCotacaoCentavos(centavos: number): string {
  if (estaOculto()) return MASCARA_OCULTA;
  return FORMATADOR_COTACAO.format(centavos / 100);
}

/**
 * Centavos → texto editável pt-BR ("1500,00"): o inverso exato de
 * `parseCentavosInput`, com a vírgula decimal que o usuário digita.
 */
export function formatCentavosInput(centavos: number | null): string {
  if (centavos === null) return "";
  const sinal = centavos < 0 ? "-" : "";
  const absoluto = Math.abs(centavos);
  return `${sinal}${Math.trunc(absoluto / 100)},${String(absoluto % 100).padStart(2, "0")}`;
}

/**
 * Centavos → texto editável pt-BR com ponto de milhar ("1.500,00"). Também é
 * o inverso exato de `parseCentavosInput` (o ponto é lido como milhar). É o
 * formato que os campos de dinheiro mostram depois de Enter ou de sair do campo.
 */
export function formatCentavosInputMilhar(centavos: number | null): string {
  // Cada dígito seguido de grupos de 3 dígitos até a vírgula ganha um ponto: "1500,00" → "1.500,00".
  return formatCentavosInput(centavos).replace(/\d(?=(\d{3})+,)/g, "$&.");
}

const SO_DIGITOS = /^\d*$/;

/**
 * Sem vírgula, o ponto pode ser o decimal de quem digita no padrão
 * americano: com 1–2 dígitos depois ("49.90", "1.5") vira vírgula; no fim
 * ("1.") é só um inteiro. Com 3 dígitos ("1.234") continua milhar.
 */
function normalizarPontoDecimal(bruto: string): string {
  if (bruto.includes(",")) return bruto;
  if (bruto.endsWith(".")) return bruto.slice(0, -1);
  const partes = bruto.split(".");
  const decimal = partes.length === 2 && partes[1].length >= 1 && partes[1].length <= 2;
  return decimal ? bruto.replace(".", ",") : bruto;
}

/**
 * Texto pt-BR → inteiro com `casas` decimais embutidas, só com texto e
 * inteiros (nunca `Number("1,005") * 100`, que dá 100,4999…). Ponto é
 * milhar e sai, salvo o ponto decimal de `normalizarPontoDecimal`; vírgula
 * é o decimal; o primeiro dígito descartado arredonda meio-para-cima.
 * `null` para vazio, `NaN` para inválido, negativo ou grande demais para
 * um inteiro seguro.
 */
function parseDecimalPtBr(texto: string, casas: number): number | null {
  const bruto = texto.trim();
  if (bruto === "") return null;

  const partes = normalizarPontoDecimal(bruto).split(",");
  if (partes.length > 2) return NaN;
  const [inteiraComPontos, fracao = ""] = partes;
  if (inteiraComPontos.includes(".")) {
    if (!/^\d{1,3}(\.\d{3})+$/.test(inteiraComPontos)) return NaN;
  }
  const inteira = inteiraComPontos.replace(/\./g, "");
  if ((inteira === "" && fracao === "") || !SO_DIGITOS.test(inteira) || !SO_DIGITOS.test(fracao)) return NaN;

  const digitos = inteira + fracao.slice(0, casas).padEnd(casas, "0");
  const valor = Number(digitos) + ((fracao[casas] ?? "0") >= "5" ? 1 : 0);
  return Number.isSafeInteger(valor) ? valor : NaN;
}

/**
 * Texto pt-BR ("1.500,25") → micro-unidades. Mesmas regras de
 * `parseCentavosInput`, ponto decimal incluído ("0.5" → 500000): `null` para
 * vazio, `NaN` para inválido ou negativo. Zero volta como 0 — quem exige
 * "maior que zero" valida no chamador.
 */
export function parseMicrosInput(texto: string): number | null {
  return parseDecimalPtBr(texto, CASAS_MICROS);
}

/**
 * Texto de input em formato pt-BR ("1.500,00") → centavos. `null` para
 * campo vazio (o chamador decide o que isso significa — em geral "remover
 * meta"); `NaN` para texto inválido ou negativo, nunca lançado como
 * exceção. Ponto com 1–2 dígitos depois e sem vírgula é lido como decimal
 * ("49.90" → 4990, "1.5" → 150); ponto no fim é inteiro ("1." → 100).
 * Pontos como separador de milhar ("1.500,00", "1.234") continuam funcionando.
 * Aceita o "R$" na frente: valor copiado da tela ("R$ 1.234,50") não vira
 * "Valor inválido" (B17).
 */
export function parseCentavosInput(texto: string): number | null {
  const valor = texto.trim();
  const semMoeda = valor.replace(/^R\$\s*/i, "");
  // "R$" sozinho é texto inválido, nunca campo vazio — vazio remove a meta.
  if (semMoeda === "" && valor !== "") return NaN;
  return parseDecimalPtBr(semMoeda, 2);
}

/**
 * Texto em % ("37,5") → pontos-base (3750). Mesmas regras de
 * `parseCentavosInput`, com uma exceção: sem vírgula, um único ponto é o
 * decimal ("10.5" → 10,5%). Percentual nunca tem separador de milhar, e
 * ler "10.5" como 105% seria o erro mais provável de quem digita.
 */
export function parsePercentualInput(texto: string): number | null {
  const semVirgula = !texto.includes(",") && texto.split(".").length === 2;
  return parseDecimalPtBr(semVirgula ? texto.replace(".", ",") : texto, 2);
}

/** Texto de prazo em anos ("2,5") → meses inteiros (30), meio-para-cima. */
export function parseMesesDeAnosInput(texto: string): number | null {
  const centesimosDeAno = parsePercentualInput(texto);
  if (centesimosDeAno === null || Number.isNaN(centesimosDeAno)) return centesimosDeAno;
  return Math.floor((centesimosDeAno * 12 + 50) / 100);
}

/** Texto só de dígitos ("30") → inteiro. `null` vazio, `NaN` inválido. */
export function parseInteiroInput(texto: string): number | null {
  const bruto = texto.trim();
  if (bruto === "") return null;
  if (!/^\d+$/.test(bruto)) return NaN;
  const valor = Number(bruto);
  return Number.isSafeInteger(valor) ? valor : NaN;
}

const FORMATADOR_BRL_COMPACTO = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  notation: "compact",
  maximumFractionDigits: 1,
  // Sinal só em negativo que sobrevive ao arredondamento: -0 e -R$ 0,01 saem "R$ 0".
  signDisplay: "negative",
});

/** Centavos → BRL curto para eixo de gráfico ("R$ 1,2 mi", "R$ 350 mil"). */
export function formatCentavosCompacto(centavos: number): string {
  if (estaOculto()) return MASCARA_OCULTA;
  return FORMATADOR_BRL_COMPACTO.format(centavos / 100);
}

export function plural(n: number, singular: string, pluralizado: string): string {
  return `${n} ${n === 1 ? singular : pluralizado}`;
}

/** Rótulo curto do eixo X de meses: "8m" em prazos curtos, "5a" nos longos. */
export function formatarEixoMeses(totalMeses: number): (mes: number) => string {
  return totalMeses <= 36 ? (mes) => `${mes}m` : (mes) => `${Math.round(mes / 12)}a`;
}

/** Meses → "3 meses", "2 anos", "2 anos e 3 meses". */
export function formatDuracao(totalMeses: number): string {
  const anos = Math.trunc(totalMeses / 12);
  const meses = totalMeses % 12;
  if (anos === 0) return plural(meses, "mês", "meses");
  if (meses === 0) return plural(anos, "ano", "anos");
  return `${plural(anos, "ano", "anos")} e ${plural(meses, "mês", "meses")}`;
}

/** Pontos-base → texto editável em % sem zeros à direita (3750 → "37,5", 4000 → "40"). */
export function formatPercentualInput(bp: number): string {
  return formatPercentualBp(bp, 2).replace("%", "").replace(/,?0+$/, "");
}

export interface LancamentoRapido {
  valorCentavos: number;
  categoria?: string;
}

const REGEX_LANCAMENTO_RAPIDO = /^(\d+(?:[.,]\d{1,2})?)(?:\s+(.*))?$/;

/**
 * "120 mercado" → { valorCentavos: 12000, categoria: "mercado" }, pro
 * lançamento rápido do Central de Comandos. `null` quando o texto não
 * começa com um número (usuário ainda buscando conta/ação, não lançando).
 */
export function parseLancamentoRapido(texto: string): LancamentoRapido | null {
  const match = REGEX_LANCAMENTO_RAPIDO.exec(texto.trim());
  if (!match) return null;

  const centavos = parseCentavosInput(match[1]);
  if (centavos === null || Number.isNaN(centavos) || centavos <= 0) return null;

  const categoria = match[2]?.trim();
  return { valorCentavos: centavos, categoria: categoria || undefined };
}

/** 100% em pontos-base — a escala dos percentuais que vêm do Rust. */
export const BP_TOTAL = 10_000;

/**
 * Retorno em pontos-base, truncado. `null` quando não há custo de
 * aquisição pra comparar (preço médio 0) — nunca divide por zero, nunca
 * fabrica um percentual sem sentido.
 */
export function calcularRetornoBp(lucroCentavos: number, custoCentavos: number): number | null {
  if (custoCentavos <= 0) return null;
  return Math.trunc((lucroCentavos * BP_TOTAL) / custoCentavos);
}

/**
 * Pontos-base → "7,5%" (pt-BR), truncando em `casas` (0 a 2) sem passar
 * por `toFixed`. `comSinal` põe "+" nos positivos; zero nunca leva sinal.
 */
export function formatPercentualBp(bp: number, casas = 1, opcoes?: { comSinal?: boolean }): string {
  const potencia = 10 ** casas;
  const unidades = Math.trunc(Math.abs(bp) / 10 ** (2 - casas));
  const inteira = Math.trunc(unidades / potencia);
  const texto = casas === 0 ? `${inteira}` : `${inteira},${String(unidades % potencia).padStart(casas, "0")}`;
  const sinal = unidades === 0 ? "" : bp < 0 ? "-" : opcoes?.comSinal ? "+" : "";
  return `${sinal}${texto}%`;
}

const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const FORMATADOR_DIA_SEMANA = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });

/**
 * Dia da semana abreviado em pt-BR ("seg", "ter", ..., "dom"), minúsculo e sem ponto final.
 * Recebe data ISO `AAAA-MM-DD`. Devolve `null` se data for nula ou fora do formato.
 */
export function diaSemanaAbreviado(iso: string | null): string | null {
  if (!iso) return null;
  const partes = DATA_ISO.exec(iso);
  if (!partes) return null;
  const [, ano, mes, dia] = partes;
  const data = new Date(Number(ano), Number(mes) - 1, Number(dia));
  return FORMATADOR_DIA_SEMANA.format(data).replace(/\.$/, "").toLowerCase();
}

/**
 * Dia do mês com 2 dígitos ("07", "29") de uma data ISO `AAAA-MM-DD`.
 * Devolve "—" quando não há vencimento ou texto fora do formato.
 */
export function diaDoMes(iso: string | null): string {
  if (!iso) return "—";
  const partes = DATA_ISO.exec(iso);
  if (!partes) return "—";
  return partes[3];
}

/**
 * Vencimento `AAAA-MM-DD` (formato que o backend grava) em "DD/MM" — ou
 * "DD/MM/AAAA" com `comAno`. Recorta a string em vez de passar por `Date`,
 * que em UTC-3 recuaria o dia. `null` fica `null` para cada tela escolher o
 * próprio "—"/"sem vencimento"; texto fora do padrão passa como veio.
 */
export function formatVencimento(iso: string | null, opcoes?: { comAno?: boolean }): string | null {
  if (iso == null) return null;
  const partes = DATA_ISO.exec(iso);
  if (!partes) return iso;
  const [, ano, mes, dia] = partes;
  return opcoes?.comAno ? `${dia}/${mes}/${ano}` : `${dia}/${mes}`;
}

/**
 * Mesmas 12 chaves de `MESES` em `src-tauri/src/scanner/descoberta.rs` (e do
 * CHECK constraint de `lancamentos_avulsos.mes` na migration) — a UI nunca
 * inventa uma ordem/rótulo próprios.
 */
export const MESES_LABEL: Record<string, string> = {
  JAN: "Janeiro",
  FEV: "Fevereiro",
  MAR: "Março",
  ABR: "Abril",
  MAI: "Maio",
  JUN: "Junho",
  JUL: "Julho",
  AGO: "Agosto",
  SET: "Setembro",
  OUT: "Outubro",
  NOV: "Novembro",
  DEZ: "Dezembro",
};

/** As mesmas 12 chaves em ordem cronológica (o backend devolve mapas sem ordem). */
export const ORDEM_MESES = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"] as const;

/** "setembro" para 9 — minúsculo, para compor "setembro de 2026". */
export function mesPorExtenso(mes: number): string {
  const chave = ORDEM_MESES[mes - 1];
  return chave ? MESES_LABEL[chave].toLowerCase() : String(mes);
}
