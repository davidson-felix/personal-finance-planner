import type { TotalMes } from "@/types/domain";

/** Chave das contas sem categoria (nenhuma categoria real é vazia). */
const SEM_CATEGORIA = "";
const ROTULO_SEM_CATEGORIA = "Sem categoria";

export const chaveCategoria = (categoria: string | null | undefined) => categoria?.trim() || SEM_CATEGORIA;
export const rotuloCategoria = (chave: string) => chave || ROTULO_SEM_CATEGORIA;

export interface CategoriaDoAno {
  chave: string;
  rotulo: string;
  /** Centavos somados nos meses do ano. */
  total: number;
  /** Fração do total do ano, de 0 a 1; a tela arredonda. */
  parte: number;
  /** Total ÷ meses com valor (o divisor de `mediaMensalCentavos`); `null` sem nenhum. */
  mediaMensal: number | null;
}

/**
 * Soma o `porCategoria` que o Rust já devolve em cada mês do `scan_year_total`.
 * A soma vem da mesma varredura do Extrato, então o total do ano bate com os meses.
 */
export function categoriasDoAno(totais: Record<string, TotalMes> | undefined): {
  total: number;
  categorias: CategoriaDoAno[];
} {
  const somas = new Map<string, number>();
  let total = 0;
  let mesesComValor = 0;
  for (const mes of Object.values(totais ?? {})) {
    total += mes.total;
    if (mes.contas - mes.pendentes > 0) mesesComValor += 1;
    for (const [categoria, valor] of Object.entries(mes.porCategoria)) {
      const chave = chaveCategoria(categoria);
      somas.set(chave, (somas.get(chave) ?? 0) + valor);
    }
  }

  const categorias = [...somas]
    .filter(([, soma]) => soma !== 0)
    .map(([chave, soma]) => ({
      chave,
      rotulo: rotuloCategoria(chave),
      total: soma,
      parte: total !== 0 ? soma / total : 0,
      mediaMensal: mesesComValor > 0 ? Math.round(soma / mesesComValor) : null,
    }))
    .sort((a, b) => b.total - a.total || a.rotulo.localeCompare(b.rotulo, "pt-BR"));

  return { total, categorias };
}


/** «12%»; o que arredondaria para 0 vira «<1%» para não parecer que não existe. */
export function textoDaParte(parte: number): string {
  const pct = Math.round(parte * 100);
  return pct === 0 && parte > 0 ? "<1%" : `${pct}%`;
}
