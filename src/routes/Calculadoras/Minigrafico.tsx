import { memo } from "react";

export interface LinhaMinigrafico {
  valores: readonly number[];
  /** Mesmas cores 1 e 2 dos gráficos grandes (`--color-serie-N`). */
  cor: 1 | 2;
  tracejada?: boolean;
}

const LARGURA = 100;
const ALTURA = 32;
/** Folga para o traço não cortar no topo e no pé. */
const MARGEM = 2;

function pontos(valores: readonly number[], minimo: number, maximo: number): string {
  const faixa = maximo - minimo || 1;
  const passo = valores.length > 1 ? LARGURA / (valores.length - 1) : 0;
  return valores
    .map((v, i) => {
      const y = ALTURA - MARGEM - ((v - minimo) / faixa) * (ALTURA - 2 * MARGEM);
      return `${(i * passo).toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

/**
 * Forma da série no cartão da Mesa: SVG puro, sem eixo nem Recharts. É
 * decoração (`aria-hidden`): a resposta escrita no cartão é a informação.
 * Todas as linhas dividem a mesma escala, para a comparação valer.
 */
export const Minigrafico = memo(function Minigrafico({ linhas }: { linhas: readonly LinhaMinigrafico[] }) {
  const todos = linhas.flatMap((l) => l.valores);
  if (todos.length < 2) return <div aria-hidden className="h-8" />;
  const minimo = Math.min(...todos);
  const maximo = Math.max(...todos);
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${LARGURA} ${ALTURA}`}
      preserveAspectRatio="none"
      className="h-8 w-full overflow-visible"
      data-testid="minigrafico"
    >
      {linhas.map((l, i) => (
        <polyline
          key={i}
          points={pontos(l.valores, minimo, maximo)}
          fill="none"
          stroke={`var(--color-serie-${l.cor})`}
          strokeWidth={1.5}
          strokeDasharray={l.tracejada ? "3 2" : undefined}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
});
