/**
 * moedas.ts — catálogo de moedas e países, e a conversão entre elas.
 *
 * Porte de `moedas.js` do app legado (Electron). Mesma disciplina: este
 * arquivo só sabe QUAIS moedas existem e COMO escrevê-las — nenhuma taxa de
 * câmbio fica embutida aqui. Taxa chega de fora (comando Rust `conversor_taxas`,
 * ver `hooks/useConversor.ts`), com fonte e carimbo de hora, nunca fabricada.
 *
 * Casas decimais seguem o expoente do ISO 4217, não uma escolha arbitrária:
 * CLP, JPY e KRW não têm subdivisão — "¥ 1.240,00" estaria errado.
 *
 * Só entram moedas que alguma fonte do Rust cota (`conversor::MOEDAS_PTAX` e
 * `MOEDAS_AWESOMEAPI`, em sincronia manual). DOP, IDR, ISK, MAD, MYR, PAB,
 * QAR e VND saíram em 2026-09: nenhuma fonte as cota, e o seletor as
 * oferecia só para mostrar "sem cotação".
 */

import { estaOculto, MASCARA_OCULTA } from "@/lib/privacidade";

export interface Moeda {
  codigo: string;
  nome: string;
  simbolo: string;
  casas: 0 | 2;
}

interface Pais {
  pais: string;
  moeda: string;
}

/** Uma entrada por MOEDA, não por país — o euro é um só, ainda que onze
 * países desta lista o usem. */
export const MOEDAS: Moeda[] = [
  { codigo: "BRL", nome: "Real Brasileiro", simbolo: "R$", casas: 2 },
  { codigo: "USD", nome: "Dólar Americano", simbolo: "US$", casas: 2 },
  { codigo: "EUR", nome: "Euro", simbolo: "€", casas: 2 },
  { codigo: "GBP", nome: "Libra Esterlina", simbolo: "£", casas: 2 },
  { codigo: "JPY", nome: "Iene Japonês", simbolo: "¥", casas: 0 },
  { codigo: "CHF", nome: "Franco Suíço", simbolo: "CHF", casas: 2 },
  { codigo: "CAD", nome: "Dólar Canadense", simbolo: "C$", casas: 2 },
  { codigo: "AUD", nome: "Dólar Australiano", simbolo: "A$", casas: 2 },
  { codigo: "NZD", nome: "Dólar Neozelandês", simbolo: "NZ$", casas: 2 },
  { codigo: "ARS", nome: "Peso Argentino", simbolo: "AR$", casas: 2 },
  { codigo: "CLP", nome: "Peso Chileno", simbolo: "CLP$", casas: 0 },
  { codigo: "UYU", nome: "Peso Uruguaio", simbolo: "$U", casas: 2 },
  { codigo: "COP", nome: "Peso Colombiano", simbolo: "COL$", casas: 2 },
  { codigo: "PEN", nome: "Sol Peruano", simbolo: "S/", casas: 2 },
  { codigo: "MXN", nome: "Peso Mexicano", simbolo: "Mex$", casas: 2 },
  { codigo: "SEK", nome: "Coroa Sueca", simbolo: "kr", casas: 2 },
  { codigo: "NOK", nome: "Coroa Norueguesa", simbolo: "kr", casas: 2 },
  { codigo: "DKK", nome: "Coroa Dinamarquesa", simbolo: "kr.", casas: 2 },
  { codigo: "PLN", nome: "Złoty Polonês", simbolo: "zł", casas: 2 },
  { codigo: "CZK", nome: "Coroa Tcheca", simbolo: "Kč", casas: 2 },
  { codigo: "HUF", nome: "Forint Húngaro", simbolo: "Ft", casas: 2 },
  { codigo: "TRY", nome: "Lira Turca", simbolo: "₺", casas: 2 },
  { codigo: "ILS", nome: "Novo Shekel Israelense", simbolo: "₪", casas: 2 },
  { codigo: "AED", nome: "Dirham dos Emirados", simbolo: "AED", casas: 2 },
  { codigo: "SAR", nome: "Rial Saudita", simbolo: "SR", casas: 2 },
  { codigo: "CNY", nome: "Yuan Chinês", simbolo: "CN¥", casas: 2 },
  { codigo: "KRW", nome: "Won Sul-Coreano", simbolo: "₩", casas: 0 },
  { codigo: "HKD", nome: "Dólar de Hong Kong", simbolo: "HK$", casas: 2 },
  { codigo: "SGD", nome: "Dólar de Singapura", simbolo: "S$", casas: 2 },
  { codigo: "THB", nome: "Baht Tailandês", simbolo: "฿", casas: 2 },
  { codigo: "PHP", nome: "Peso Filipino", simbolo: "₱", casas: 2 },
  { codigo: "INR", nome: "Rupia Indiana", simbolo: "₹", casas: 2 },
  { codigo: "ZAR", nome: "Rand Sul-Africano", simbolo: "R", casas: 2 },
  { codigo: "EGP", nome: "Libra Egípcia", simbolo: "E£", casas: 2 },
  { codigo: "CRC", nome: "Colón Costa-Riquenho", simbolo: "₡", casas: 2 },
];

/** Para o seletor achar "Portugal" e responder "euro" — a pergunta de quem
 * procura é por país, não por código ISO. As bandeiras em `public/bandeiras/`
 * são nomeadas pelo código da MOEDA (`/bandeiras/{codigo}.svg`), uma por moeda. */
export const PAISES: Pais[] = [
  { pais: "Brasil", moeda: "BRL" },
  { pais: "Estados Unidos", moeda: "USD" },
  { pais: "Canadá", moeda: "CAD" },
  { pais: "México", moeda: "MXN" },
  { pais: "Argentina", moeda: "ARS" },
  { pais: "Chile", moeda: "CLP" },
  { pais: "Uruguai", moeda: "UYU" },
  { pais: "Colômbia", moeda: "COP" },
  { pais: "Peru", moeda: "PEN" },
  { pais: "Portugal", moeda: "EUR" },
  { pais: "Espanha", moeda: "EUR" },
  { pais: "França", moeda: "EUR" },
  { pais: "Itália", moeda: "EUR" },
  { pais: "Alemanha", moeda: "EUR" },
  { pais: "Holanda", moeda: "EUR" },
  { pais: "Bélgica", moeda: "EUR" },
  { pais: "Áustria", moeda: "EUR" },
  { pais: "Irlanda", moeda: "EUR" },
  { pais: "Grécia", moeda: "EUR" },
  { pais: "Croácia", moeda: "EUR" },
  { pais: "Reino Unido", moeda: "GBP" },
  { pais: "Suíça", moeda: "CHF" },
  { pais: "Suécia", moeda: "SEK" },
  { pais: "Noruega", moeda: "NOK" },
  { pais: "Dinamarca", moeda: "DKK" },
  { pais: "Polônia", moeda: "PLN" },
  { pais: "República Tcheca", moeda: "CZK" },
  { pais: "Hungria", moeda: "HUF" },
  { pais: "Turquia", moeda: "TRY" },
  { pais: "Israel", moeda: "ILS" },
  { pais: "Emirados Árabes Unidos", moeda: "AED" },
  { pais: "Arábia Saudita", moeda: "SAR" },
  { pais: "Japão", moeda: "JPY" },
  { pais: "China", moeda: "CNY" },
  { pais: "Coreia do Sul", moeda: "KRW" },
  { pais: "Hong Kong", moeda: "HKD" },
  { pais: "Singapura", moeda: "SGD" },
  { pais: "Tailândia", moeda: "THB" },
  { pais: "Filipinas", moeda: "PHP" },
  { pais: "Índia", moeda: "INR" },
  { pais: "África do Sul", moeda: "ZAR" },
  { pais: "Egito", moeda: "EGP" },
  { pais: "Austrália", moeda: "AUD" },
  { pais: "Nova Zelândia", moeda: "NZD" },
  { pais: "Costa Rica", moeda: "CRC" },
];

const PORCODIGO = new Map(MOEDAS.map((m) => [m.codigo, m]));

/** A moeda, ou `null` — nunca um objeto meia-boca com campos vazios. */
export function moeda(codigo: string | undefined | null): Moeda | null {
  return PORCODIGO.get(String(codigo ?? "").toUpperCase()) ?? null;
}

/** Os países que usam uma moeda. Onze respondem para 'EUR'. */
export function paisesDaMoeda(codigo: string): Pais[] {
  const c = codigo.toUpperCase();
  return PAISES.filter((p) => p.moeda === c);
}

/** Escala das taxas do conversor: BRL × 10⁹ por 1 unidade (`taxaBrlNanos` no Rust). */
export const NANOS_POR_REAL = 1_000_000_000;

/**
 * Teto do campo de valor do Conversor: 1 bilhão de unidades. Acima dele o
 * resultado passaria de 2⁵³ e sairia arredondado; este teto aguenta a
 * moeda de origem valer até ~90 mil vezes a de destino (hoje ~6 mil, libra → peso colombiano).
 */
export const CONVERSOR_MAXIMO_CENTESIMOS = 100_000_000_000;

/** Um formatador por quantidade de casas (só existem 0 e 2 no ISO 4217 do catálogo). */
const FORMATADOR_POR_CASAS: Record<0 | 2, Intl.NumberFormat> = {
  0: new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
  2: new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
};

/**
 * Centésimos da moeda (100 = 1 unidade, mesmo para o iene) → texto com as
 * casas do ISO 4217. Ausente vira '—', nunca zero.
 */
export function formatar(centesimos: number | null, codigo: string): string {
  if (centesimos == null || !Number.isFinite(centesimos)) return "—";
  if (estaOculto()) return MASCARA_OCULTA;
  const m = moeda(codigo);
  const n = FORMATADOR_POR_CASAS[m ? m.casas : 2].format(centesimos / 100);
  return m ? `${m.simbolo} ${n}` : n;
}

/**
 * 1 unidade da moeda vale quantos bilionésimos de real. O real vale 10⁹
 * por definição. Taxa ausente, zero ou negativa é ausência — nunca dividir
 * por ela.
 */
export function taxaEmNanos(codigo: string, taxas: Record<string, number>): number | null {
  const c = codigo.toUpperCase();
  if (c === "BRL") return NANOS_POR_REAL;
  const t = taxas[c];
  return Number.isSafeInteger(t) && t > 0 ? t : null;
}

/** `a × b / c` meio-para-cima, em BigInt — o produto passa de 2⁵³. */
function multiplicarDividir(a: number, b: number, c: number): number {
  const numerador = BigInt(a) * BigInt(b);
  const divisor = BigInt(c);
  const quociente = (numerador * 2n + divisor) / (divisor * 2n);
  return Number(quociente);
}

/**
 * Converte centésimos de `de` em centésimos de `para` pelas taxas em
 * nanos. `null` se faltar qualquer ponta — nunca cai para 1:1 ou zero.
 */
export function converter(centesimos: number, de: string, para: string, taxas: Record<string, number>): number | null {
  if (!Number.isSafeInteger(centesimos) || centesimos < 0) return null;
  const taxaDe = taxaEmNanos(de, taxas);
  const taxaPara = taxaEmNanos(para, taxas);
  if (taxaDe == null || taxaPara == null) return null;
  return multiplicarDividir(centesimos, taxaDe, taxaPara);
}

/** Quanto 1 `de` vale em `para`, em nanos (BRL/BRL = 10⁹). */
export function taxaDoPar(taxaDeNanos: number, taxaParaNanos: number): number {
  return multiplicarDividir(taxaDeNanos, NANOS_POR_REAL, taxaParaNanos);
}

const FORMATADOR_TAXA = new Intl.NumberFormat("pt-BR", { maximumSignificantDigits: 6 });

/** Taxa em nanos → "5,4321" ou "0,00340781" (6 dígitos significativos). */
export function formatarTaxa(nanos: number): string {
  return FORMATADOR_TAXA.format(nanos / NANOS_POR_REAL);
}

export interface PontoTaxa {
  data: string;
  taxaBrlNanos: number;
}

interface PontoPar {
  /** Índice do dia na série — eixo X numérico do gráfico. */
  dia: number;
  data: string;
  /** Quanto 1 `de` vale em `para`, em nanos. */
  taxaNanos: number;
}

/** Mesma régua de `taxaEmNanos`: fração ou valor ≤ 0 é ponto ausente (e `BigInt` lançaria). */
function taxaValida(taxa: number | undefined): taxa is number {
  return taxa !== undefined && Number.isSafeInteger(taxa) && taxa > 0;
}

/**
 * Evolução do par `de → para` a partir das duas séries contra o real
 * (`null` = a moeda é o próprio BRL, que vale 10⁹ todo dia). Só entram as
 * datas que as duas séries têm — nunca um dia com uma ponta inventada.
 */
export function serieDoPar(de: readonly PontoTaxa[] | null, para: readonly PontoTaxa[] | null): PontoPar[] {
  if (de === null && para === null) return [];
  const paraPorData = new Map((para ?? []).map((p) => [p.data, p.taxaBrlNanos]));
  const datas = (de ?? para ?? []).map((p) => p.data);
  const dePorData = new Map((de ?? []).map((p) => [p.data, p.taxaBrlNanos]));

  const pontos: PontoPar[] = [];
  for (const data of datas) {
    const taxaDe = de === null ? NANOS_POR_REAL : dePorData.get(data);
    const taxaPara = para === null ? NANOS_POR_REAL : paraPorData.get(data);
    if (!taxaValida(taxaDe) || !taxaValida(taxaPara)) continue;
    pontos.push({ dia: pontos.length, data, taxaNanos: taxaDoPar(taxaDe, taxaPara) });
  }
  return pontos;
}

/** Variação entre o primeiro e o último ponto, em pontos-base; `null` com menos de 2 pontos. */
export function variacaoBp(pontos: readonly PontoPar[]): number | null {
  const primeiro = pontos[0];
  const ultimo = pontos[pontos.length - 1];
  if (!primeiro || !ultimo || pontos.length < 2) return null;
  if (!Number.isSafeInteger(primeiro.taxaNanos) || !Number.isSafeInteger(ultimo.taxaNanos) || primeiro.taxaNanos <= 0) {
    return null;
  }
  const variacao = ((BigInt(ultimo.taxaNanos) - BigInt(primeiro.taxaNanos)) * 10_000n) / BigInt(primeiro.taxaNanos);
  const resultado = Number(variacao);
  return Number.isSafeInteger(resultado) ? resultado : null;
}
