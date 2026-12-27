import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

const PASSO_POR_TECLA: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Escolha entre 2–3 opções curtas (visão do gráfico, modo de amortizar):
 * botões lado a lado, a escolhida em destaque. Grupo de rádio no padrão
 * ARIA: uma parada de Tab só (a opção escolhida) e setas movem a escolha,
 * dando a volta nas pontas.
 */
export function Segmentado<T extends string>({
  rotulo,
  opcoes,
  valor,
  onChange,
}: {
  rotulo: string;
  opcoes: readonly { valor: T; rotulo: string }[];
  valor: T;
  onChange: (valor: T) => void;
}) {
  function aoTeclar(evento: KeyboardEvent<HTMLDivElement>) {
    if (
      evento.defaultPrevented ||
      evento.nativeEvent.isComposing ||
      evento.keyCode === 229 ||
      evento.altKey ||
      evento.ctrlKey ||
      evento.metaKey ||
      evento.shiftKey ||
      opcoes.length === 0
    ) {
      return;
    }
    const passo = PASSO_POR_TECLA[evento.key];
    if (passo === undefined) return;
    evento.preventDefault();
    const atual = Math.max(0, opcoes.findIndex((o) => o.valor === valor));
    const proxima = opcoes[(atual + passo + opcoes.length) % opcoes.length];
    onChange(proxima.valor);
    const botoes = evento.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]");
    botoes[opcoes.indexOf(proxima)]?.focus();
  }

  return (
    <div role="radiogroup" onKeyDown={aoTeclar} aria-label={rotulo} className="inline-flex rounded-lg border border-field-border p-0.5">
      {opcoes.map((opcao) => {
        const escolhida = opcao.valor === valor;
        return (
          <button
            key={opcao.valor}
            type="button"
            role="radio"
            aria-checked={escolhida}
            tabIndex={escolhida ? 0 : -1}
            onClick={() => onChange(opcao.valor)}
            className={cn(
              "min-h-7 rounded-md px-2.5 py-1 text-xs outline-none transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-cta/60",
              escolhida ? "bg-surface-hover font-medium text-fg" : "text-fg-muted hover:text-fg",
            )}
          >
            {opcao.rotulo}
          </button>
        );
      })}
    </div>
  );
}
