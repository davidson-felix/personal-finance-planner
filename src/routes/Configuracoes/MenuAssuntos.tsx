import { useRef, type KeyboardEvent } from "react";
import { cn } from "cn";
import { ASSUNTOS, type AssuntoConfig } from "./ancoras";
import { classePonto } from "./selo";

function IconeAssunto({ icone }: { icone: AssuntoConfig }) {
  switch (icone) {
    case "protecao":
      return (
        <svg
          className="ico size-4 shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.8]"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
      );
    case "backup":
      return (
        <svg
          className="ico size-4 shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.8]"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M4 7h16v12H4z" />
          <path d="M4 7l2-3h12l2 3" />
          <path d="M12 11v5M9.5 13.5L12 16l2.5-2.5" />
        </svg>
      );
    case "arquivos":
      return (
        <svg
          className="ico size-4 shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.8]"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
        </svg>
      );
    case "avisos":
      return (
        <svg
          className="ico size-4 shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.8]"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" />
          <path d="M10 20a2 2 0 004 0" />
        </svg>
      );
    case "aparencia":
      return (
        <svg
          className="ico size-4 shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.8]"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="8" />
          <path d="M12 4a8 8 0 000 16z" fill="currentColor" />
        </svg>
      );
    case "sobre":
      return (
        <svg
          className="ico size-4 shrink-0 fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.8]"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="8" />
          <path d="M12 11v5M12 8h.01" />
        </svg>
      );
  }
}

interface MenuAssuntosProps {
  ativo: AssuntoConfig;
  aoMudarAssunto: (assunto: AssuntoConfig, focarTitulo?: boolean) => void;
  statusMap?: Partial<Record<AssuntoConfig, "ok" | "warn" | "neutro">>;
}

export function MenuAssuntos({ ativo, aoMudarAssunto, statusMap }: MenuAssuntosProps) {
  const botoesRef = useRef<(HTMLButtonElement | null)[]>([]);

  function aoTeclar(indice: number, e: KeyboardEvent<HTMLButtonElement>) {
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey
    ) {
      return;
    }
    const total = ASSUNTOS.length;
    let proximo: number | null = null;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      proximo = (indice + 1) % total;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      proximo = (indice - 1 + total) % total;
    } else if (e.key === "Home") {
      proximo = 0;
    } else if (e.key === "End") {
      proximo = total - 1;
    }
    if (proximo !== null) {
      e.preventDefault();
      botoesRef.current[proximo]?.focus();
    }
  }

  return (
    <nav
      aria-label="Assuntos"
      className="b-nav flex flex-wrap items-center gap-0.5 border-b border-border pb-px"
    >
      {ASSUNTOS.map((assunto, indice) => {
        const isAtivo = assunto.id === ativo;
        const status = statusMap?.[assunto.id] ?? "neutro";
        return (
          <button
            key={assunto.id}
            ref={(el) => {
              botoesRef.current[indice] = el;
            }}
            data-cat={assunto.id}
            type="button"
            aria-current={isAtivo ? "true" : undefined}
            onClick={() => aoMudarAssunto(assunto.id, true)}
            onKeyDown={(e) => aoTeclar(indice, e)}
            className={cn(
              "relative flex items-center gap-2 rounded-t-lg px-3 py-2 text-left text-sm whitespace-nowrap text-fg-muted transition-colors outline-none hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cta",
              isAtivo &&
                "font-medium text-fg after:absolute after:inset-x-2.5 after:-bottom-px after:h-0.5 after:rounded-full after:bg-cta",
            )}
          >
            <IconeAssunto icone={assunto.icone} />
            <span className="n truncate">{assunto.nome}</span>
            <span
              aria-hidden="true"
              className={cn(
                "dot size-2 rounded-full",
                classePonto(status),
              )}
            />
            {status === "warn" && <span className="sr-only">, precisa de atenção</span>}
          </button>
        );
      })}
    </nav>
  );
}
