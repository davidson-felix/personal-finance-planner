/**
 * frasesInvestidor.ts — citações de investidores para a frase do dia.
 *
 * Regra: só entra citação com origem verificável — livro, carta anual,
 * memorando ou discurso datado — e cada uma traz o trecho no idioma
 * original, para ser conferido na própria obra com um clique. Frase de
 * internet sem obra identificada fica de fora, mesmo sendo famosa. Na dúvida
 * sobre a obra, o ano ou a redação original, a frase não entra (mesma
 * disciplina de "nunca fabricar número financeiro" aplicada a dado editorial).
 */

import { FRASES_CONFERIDAS } from "./frasesConferidas";
import { FRASES_MERCADO } from "./frasesMercado";
import { FRASES_VALOR } from "./frasesValor";

export interface FraseInvestidor {
  id: string;
  /** Tradução livre para o português — é o que aparece no rodapé. */
  texto: string;
  autor: string;
  fonte: string;
  /** Ano da primeira publicação da obra citada. */
  ano: number;
  /** Trecho como está na obra, no idioma original. É o que se busca para conferir. */
  original: string;
  /** Documento primário público (carta, memorando, discurso), quando existe. */
  url?: string;
}

export const FRASES_INVESTIDORES: FraseInvestidor[] = [...FRASES_VALOR, ...FRASES_MERCADO, ...FRASES_CONFERIDAS];

/** Palavras do original usadas na busca: o bastante para ser distintivo,
 * pouco o bastante para sobreviver a pequenas variações entre edições. */
const PALAVRAS_BUSCA_TRECHO = 12;

/**
 * Busca do trecho original no Google Livros, entre aspas (frase exata). É a
 * conferência rápida para citações de livro, que não têm um endereço público
 * do texto integral.
 */
export function linkBuscaTrecho(original: string): string {
  // Aspas internas quebrariam a busca por frase exata; reticências marcam corte, não texto.
  const trecho = original
    .replace(/["“”…]/gu, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, PALAVRAS_BUSCA_TRECHO)
    .join(" ")
    .replace(/[.,;:!?'’]+$/u, "");
  const url = new URL("https://www.google.com/search");
  url.searchParams.set("tbm", "bks");
  url.searchParams.set("q", `"${trecho}"`);
  return url.toString();
}

/** Maior divisor comum, para achar um passo que percorra a lista inteira. */
function mdc(a: number, b: number): number {
  while (b) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

/**
 * Um passo que seja coprimo com `n`. Coprimo garante que somar o passo
 * repetidamente visite TODOS os índices antes de voltar ao ponto de
 * partida. Perto de n/2 para o salto ser grande e a ordem parecer bem
 * embaralhada.
 */
function passo(n: number): number {
  for (let p = Math.floor(n / 2) + 1; p < n; p++) {
    if (mdc(p, n) === 1) return p;
  }
  return 1;
}

/** Dias inteiros desde 1970 no fuso LOCAL — vira à meia-noite daqui. */
function diaLocal(d: Date): number {
  return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);
}

/**
 * Uma frase NOVA por dia, e a MESMA o dia inteiro — mesmo algoritmo do app
 * legado (`sortearFraseInvestidor`): índice vem do número do dia, então
 * reabrir o app não troca a frase, a virada acontece à meia-noite local, e
 * todas as frases aparecem antes de qualquer uma repetir (garantido pelo
 * passo coprimo).
 */
export function sortearFraseInvestidor(quando: Date = new Date()): FraseInvestidor | null {
  const n = FRASES_INVESTIDORES.length;
  if (!n) return null;
  return FRASES_INVESTIDORES[(diaLocal(quando) * passo(n)) % n];
}
