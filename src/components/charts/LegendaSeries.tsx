import { Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SerieGrafico } from "./GraficoSimulacao";
import { corDaSerie, tracoDaSerie } from "./estiloSerie";
import { idDaSerie } from "./useSeriesVisiveis";

interface PropsLegenda {
  series: readonly SerieGrafico[];
  visiveis: ReadonlySet<string>;
  alternar: (id: string) => void;
}

function Traco({ serie, ligada }: { serie: SerieGrafico; ligada: boolean }) {
  return (
    <svg width="16" height="8" aria-hidden="true" className={cn("shrink-0", !ligada && "opacity-35")}>
      <line
        x1="1"
        y1="4"
        x2="15"
        y2="4"
        stroke={corDaSerie(serie.cor)}
        strokeWidth={serie.vencedora ? 3 : 2}
        strokeDasharray={tracoDaSerie(serie)}
        strokeLinecap="round"
      />
    </svg>
  );
}

function ItemLegenda({ serie, ligada, unica, alternar }: { serie: SerieGrafico; ligada: boolean; unica: boolean; alternar: (id: string) => void }) {
  const indisponivel = serie.indisponivel;
  return (
    <li>
      <button
        type="button"
        aria-pressed={ligada}
        disabled={indisponivel !== undefined}
        aria-disabled={unica || undefined}
        title={unica ? "Pelo menos uma série fica no gráfico" : undefined}
        onClick={() => alternar(idDaSerie(serie))}
        className={cn(
          "flex min-h-7 items-center gap-1.5 rounded px-1.5 py-0.5 text-left outline-none transition-colors motion-reduce:transition-none",
          "hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-cta/60",
          "disabled:cursor-not-allowed disabled:hover:bg-transparent",
          ligada ? "text-fg-muted" : "text-fg-subtle",
          unica && "cursor-default",
        )}
      >
        <Traco serie={serie} ligada={ligada} />
        <span className={cn(serie.vencedora && ligada && "font-medium text-fg")}>
          {serie.rotulo}
        </span>
        {/* Vírgula só para leitor de tela: sem ela o nome acessível sai "Na poupança0,6654%". */}
        {serie.detalhe && (
          <span className="font-mono tabular-nums text-fg-subtle">
            <span className="sr-only">, </span>
            {serie.detalhe}
          </span>
        )}
        {indisponivel && <span className="text-fg-subtle">— {indisponivel}</span>}
        {serie.aviso && !indisponivel && (
          <span className="text-warning">
            <span className="sr-only">, </span>· {serie.aviso}
          </span>
        )}
        {serie.vencedora && (
          <span className="flex items-center gap-1 text-positive">
            <Trophy className="size-3" aria-hidden="true" />
            mais vantajoso
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * Legenda que liga e desliga séries: cada item é um botão (`aria-pressed`),
 * alcançável por Tab e acionado por Enter/Espaço. A última série visível
 * não desliga (`aria-disabled`); a indisponível (sem dado hoje) fica
 * desabilitada com o motivo escrito ao lado — nunca some calada.
 */
export function LegendaSeries({ series, visiveis, alternar }: PropsLegenda) {
  if (series.length < 2) return null;
  return (
    <ul aria-label="Séries do gráfico — clique para mostrar ou ocultar" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      {series.map((s) => {
        const ligada = visiveis.has(idDaSerie(s));
        return (
          <ItemLegenda key={idDaSerie(s)} serie={s} ligada={ligada} unica={ligada && visiveis.size === 1} alternar={alternar} />
        );
      })}
    </ul>
  );
}
