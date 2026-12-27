import { mensagemDeErro } from "@/lib/erros";

/**
 * Espelho de `calculadoras::historico` (Rust, migrations 0015 e 0016): o
 * histórico do botão "Recentes" — os cenários fixados (★, com nome, não
 * expiram) e as simulações recentes (30 dias, no máximo 20). Chaves
 * travadas por teste de contrato no Rust
 * (`contrato_da_simulacao_salva_so_inteiros`).
 */

/** Os mesmos nomes do `CHECK` de `calculadora_simulacoes`. */
export type IdCalculadora =
  | "juros_compostos"
  | "sac_price"
  | "amortizar_investir"
  | "idade_do_milhao"
  | "independencia_financeira";

export interface SimulacaoSalva {
  id: number;
  calculadora: IdCalculadora;
  /** A entrada da calculadora como foi gravada (JSON canônico, só inteiros e o `modo`). */
  entrada: Record<string, unknown>;
  /** O número grande da tela, em centavos. */
  resultadoCentavos: number;
  /** Idade final ou meses até a meta, quando a pergunta é "quando". */
  resultadoMeses: number | null;
  simuladoEm: string;
  /** Quando foi fixada (★); `null` = recente, sai em 30 dias. */
  fixadoEm: string | null;
  /** O nome dado ao fixar; `null` exatamente quando `fixadoEm` é `null`. */
  nome: string | null;
}

/** Espelho de `historico::fixados::TETO_FIXADOS_POR_CALCULADORA`: ao chegar nele, a tela avisa e não fixa. */
export const TETO_FIXADOS = 30;
/** Espelho de `NOME_MAXIMO_CARACTERES` (e do `CHECK` da 0016): conta caracteres, não bytes. */
export const NOME_MAXIMO = 60;

// U+2028/U+2029 não são `Cc`, mas quebram a linha na lista de Fixados.
const CARACTERE_DE_CONTROLE = /[\p{Cc}\u2028\u2029]/u;

const caracteres = (texto: string) => Array.from(texto).length;

/** A mesma regra do Rust: aparado, 1–60 caracteres, sem quebra de linha. `null` = nome válido. */
export function erroDoNome(nome: string): string | null {
  const aparado = nome.trim();
  if (aparado === "") return "Dê um nome ao cenário.";
  if (caracteres(aparado) > NOME_MAXIMO) return `O nome pode ter até ${NOME_MAXIMO} caracteres.`;
  if (CARACTERE_DE_CONTROLE.test(aparado)) return "O nome não pode ter quebra de linha nem tabulação.";
  return null;
}

/** Nome sugerido ao fixar: o resumo da simulação, cortado para caber em 60 caracteres. */
export function sugerirNome(descricao: DescricaoSimulacao): string {
  const resumo = descricao.resumo.trim();
  if (caracteres(resumo) <= NOME_MAXIMO) return resumo;
  return `${Array.from(resumo).slice(0, NOME_MAXIMO - 1).join("").trimEnd()}…`;
}

/** Separa os cenários fixados dos recentes, mantendo a ordem que o Rust mandou. */
export function separarPorFixacao<T extends { simulacao: SimulacaoSalva }>(itens: T[]): { fixados: T[]; recentes: T[] } {
  return {
    fixados: itens.filter((i) => i.simulacao.fixadoEm !== null),
    recentes: itens.filter((i) => i.simulacao.fixadoEm === null),
  };
}

export interface SimulacaoNova {
  calculadora: IdCalculadora;
  entrada: object;
  resultadoCentavos: number;
  resultadoMeses: number | null;
}

/** O que cada calculadora guarda do resultado dela. */
export interface ResultadoGravado {
  centavos: number;
  meses: number | null;
}

// "auto" só para "agora" e "ontem"; o resto numérico ("há 2 dias", não "anteontem").
const RELATIVO_AUTO = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });
const RELATIVO_NUMERICO = new Intl.RelativeTimeFormat("pt-BR", { numeric: "always" });

const UNIDADES: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** ISO → "agora", "há 5 minutos", "há 3 horas", "ontem", "há 2 dias". */
export function tempoRelativo(iso: string, agora: Date = new Date()): string {
  const passado = agora.getTime() - new Date(iso).getTime();
  // Data ilegível: o item aparece sem a data em vez de o RangeError derrubar a lista.
  if (Number.isNaN(passado)) return "";
  for (const [unidade, ms] of UNIDADES) {
    const quantos = Math.floor(passado / ms);
    if (quantos < 1) continue;
    return (unidade === "day" && quantos === 1 ? RELATIVO_AUTO : RELATIVO_NUMERICO).format(-quantos, unidade);
  }
  return RELATIVO_AUTO.format(0, "second");
}

/** Lê um inteiro da entrada salva; `null` se a chave faltar ou não for inteiro. */
export function inteiroDa(entrada: Record<string, unknown>, chave: string): number | null {
  const valor = entrada[chave];
  return Number.isSafeInteger(valor) ? (valor as number) : null;
}

/** Como a calculadora mostra uma simulação salva na lista "Recentes". */
export interface DescricaoSimulacao {
  /** O número grande, já formatado ("R$ 359.129,61", "aos 53 anos"). */
  resultado: string;
  /** As entradas principais, curtas ("R$ 500,00/mês · 10% a.a. · 20 anos"). */
  resumo: string;
}

const ERRO_TECNICO_HISTORICO = /^(histórico|historico)\b|\b(sqlx|sqlite|database is locked|disk i\/o error)\b/i;

/** Traduz erros técnicos de banco/IPC para frase simples, preservando validações de negócio do Rust. */
export function mensagemErroHistorico(erro: unknown): string {
  const texto = mensagemDeErro(erro);
  if (ERRO_TECNICO_HISTORICO.test(texto)) {
    return "Não foi possível atualizar o histórico agora. Tente de novo.";
  }
  return texto;
}
