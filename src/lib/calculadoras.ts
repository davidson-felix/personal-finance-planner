/**
 * calculadoras.ts — leitura das séries que as calculadoras recebem do Rust
 * (`src-tauri/src/calculadoras/`). A conta em si mora lá, em centavos
 * inteiros; aqui só se interpreta o resultado para a tela.
 */

import { formatDuracao } from "@/lib/format";

/** Mês de uma série → texto do tooltip/tabela: "Hoje", "em 5 anos e 3 meses". */
export function rotuloMes(mes: number): string {
  return mes === 0 ? "Hoje" : `em ${formatDuracao(mes)}`;
}

/**
 * Onde as curvas de duas opções se cruzam pela última vez: o mês a partir
 * do qual quem termina na frente fica na frente até o fim. `null` se ela
 * liderou (ou empatou) o tempo todo — não houve virada para contar.
 */
export function mesDaVirada<P extends { mes: number }>(
  serie: readonly P[],
  valorA: (p: P) => number,
  valorB: (p: P) => number,
): number | null {
  const ultimo = serie[serie.length - 1];
  if (!ultimo) return null;
  const sinalFinal = Math.sign(valorA(ultimo) - valorB(ultimo));
  if (sinalFinal === 0) return null;

  for (let i = serie.length - 1; i >= 0; i--) {
    if (Math.sign(valorA(serie[i]) - valorB(serie[i])) === -sinalFinal) {
      return serie[i + 1]?.mes ?? null;
    }
  }
  return null;
}

