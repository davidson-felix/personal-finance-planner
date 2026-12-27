import { usePrivacidade } from "@/hooks/usePrivacidade";
import { formatCentavos } from "@/lib/format";

export interface SegmentoComposicao {
  rotulo: string;
  valorCentavos: number;
  /** Cor da paleta de séries (`theme.css`): serie-1 (azul), serie-2 (laranja). */
  cor: "serie-1" | "serie-2";
}

const COR_VAR: Record<SegmentoComposicao["cor"], string> = {
  "serie-1": "var(--color-serie-1)",
  "serie-2": "var(--color-serie-2)",
};

/** Método de Hamilton: inteiros de percentual com total > 0 sempre somam 100%. */
function percentuaisExatos(valores: readonly number[], total: number): number[] {
  if (total <= 0) return valores.map(() => 0);
  const brutos = valores.map((v) => (v / total) * 100);
  const pisos = brutos.map(Math.floor);
  let restante = 100 - pisos.reduce((acc, p) => acc + p, 0);
  const ordem = brutos
    .map((b, i) => ({ i, resto: b - pisos[i], valor: valores[i] }))
    .filter((item) => item.valor > 0)
    .sort((a, b) => b.resto - a.resto || a.i - b.i);
  for (let k = 0; restante > 0 && k < ordem.length; k += 1) {
    pisos[ordem[k].i] += 1;
    restante -= 1;
  }
  return pisos;
}

/**
 * Barra proporcional horizontal (Opção 3): substitui a lista vertical de contas
 * acima do gráfico por uma leitura visual imediata (ex.: 33% aporte × 67% juros),
 * com rótulos, valores e percentuais escritos abaixo — a cor nunca fala sozinha.
 */
export function BarraComposicao({
  titulo,
  segmentos,
}: {
  titulo: string;
  segmentos: readonly SegmentoComposicao[];
}) {
  usePrivacidade();
  const positivos = segmentos.map((s) => ({ ...s, valor: Math.max(0, s.valorCentavos) }));
  const total = positivos.reduce((acc, s) => acc + s.valor, 0);
  const percentuais = percentuaisExatos(
    positivos.map((s) => s.valor),
    total,
  );

  return (
    <section aria-label={titulo} className="flex flex-col gap-2">
      <div
        aria-hidden="true"
        className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-surface-hover"
      >
        {positivos.map((s) => {
          const largura = total > 0 ? (s.valor / total) * 100 : 0;
          if (largura <= 0) return null;
          return (
            <div
              key={s.rotulo}
              style={{ width: `${largura.toFixed(2)}%`, backgroundColor: COR_VAR[s.cor] }}
              className="h-full transition-[width] duration-150 motion-reduce:transition-none"
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs tabular-nums text-fg-muted">
        {positivos.map((s, i) => (
          <span key={s.rotulo} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              style={{ backgroundColor: COR_VAR[s.cor] }}
              className="size-2 shrink-0 rounded-full"
            />
            <span>{s.rotulo}:</span>
            <strong className="font-mono font-medium text-fg">{formatCentavos(s.valorCentavos)}</strong>
            {total > 0 && <span className="text-fg-subtle">({percentuais[i]}%)</span>}
          </span>
        ))}
      </div>
    </section>
  );
}
