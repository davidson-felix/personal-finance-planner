import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { formatCentavos } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ContaArmada, Operador } from "./contaArmada";

/** O símbolo é para a vista; o leitor de tela ouve a palavra. */
const OPERADOR: Record<Operador, { simbolo: string; falado: string }> = {
  mais: { simbolo: "+", falado: "mais" },
  menos: { simbolo: "−", falado: "menos" },
  igual: { simbolo: "=", falado: "igual a" },
};

function Conta({ conta }: { conta: ContaArmada }) {
  const idTitulo = `conta-${conta.titulo.replace(/\W+/g, "-")}`;
  return (
    <section className="flex flex-col gap-1">
      <h3 id={idTitulo} className="text-xs font-medium text-fg-muted">
        {conta.titulo}
      </h3>
      <ol aria-labelledby={idTitulo} className="flex max-w-md flex-col font-mono text-sm tabular-nums">
        {conta.linhas.map((l, i) => {
          const op = l.operador ? OPERADOR[l.operador] : null;
          return (
            <li
              key={i}
              className={cn(
                "flex items-baseline gap-2 py-0.5",
                l.operador === "igual" && "mb-1 border-t border-border pt-1 font-semibold text-fg",
              )}
            >
              <span className="w-3 shrink-0 text-fg-muted">
                {op && (
                  <Fragment>
                    <span className="sr-only">{op.falado} </span>
                    <span aria-hidden="true">{op.simbolo}</span>
                  </Fragment>
                )}
              </span>
              <span className={cn("flex-1 font-sans", l.operador !== "igual" && "text-fg-muted")}>{l.rotulo}</span>
              <span className="text-fg">{formatCentavos(l.centavos)}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * Memória de cálculo sob demanda (Opção 3): começa sempre recolhida abaixo do
 * gráfico (nenhuma lista verticalizada empurra o gráfico para fora da tela).
 * Ao abrir, mostra a conta armada passo a passo com operadores acessíveis.
 */
export function EntenderConta({ contas }: { contas: ContaArmada[] }) {
  usePrivacidade();
  if (contas.length === 0) return null;
  return (
    <details className="group border-t border-border pt-3">
      <summary className="flex min-h-7 w-fit cursor-pointer list-none items-center gap-1.5 rounded text-xs font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none"
        />
        Ver memória de cálculo
      </summary>
      <div className="mt-3 grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface/70 p-4 sm:grid-cols-2">
        {contas.map((c) => (
          <Conta key={c.titulo} conta={c} />
        ))}
      </div>
    </details>
  );
}
