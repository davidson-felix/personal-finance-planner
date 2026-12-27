import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ABAS, type IdAba } from "./abas";
import { CARTOES } from "./CartaoMesa";

/** Colunas da grade como o navegador desenhou (3, 2 ou 1 pelo tamanho da janela); sem layout (jsdom), 1. */
function colunasDaGrade(grade: HTMLElement | null): number {
  if (!grade) return 1;
  const modelo = getComputedStyle(grade).gridTemplateColumns;
  return modelo && modelo !== "none" ? modelo.trim().split(/\s+/).length : 1;
}

/**
 * Entrada da aba: os seis cartões com a resposta de cada calculadora. Um
 * cartão só entra no Tab (tabindex móvel); setas andam pela grade, Home e
 * End vão às pontas, Enter ou Espaço abre. O foco começa em `focoInicial`
 * (o cartão de onde a pessoa voltou) ou no primeiro.
 */
export function Mesa({ focoInicial, aoAbrir }: { focoInicial: IdAba | null; aoAbrir: (id: IdAba) => void }) {
  const [atual, setAtual] = useState(() => Math.max(0, ABAS.findIndex((a) => a.id === focoInicial)));
  const grade = useRef<HTMLUListElement>(null);
  const cartoes = useRef<(HTMLButtonElement | null)[]>([]);

  // Foco por ref só ao montar (nunca `autoFocus`): a Mesa monta ao abrir a aba e ao voltar de uma calculadora.
  useEffect(() => {
    cartoes.current[atual]?.focus();
  }, []);

  function mover(evento: KeyboardEvent<HTMLUListElement>) {
    if (
      evento.defaultPrevented ||
      evento.nativeEvent.isComposing ||
      evento.keyCode === 229 ||
      evento.altKey ||
      evento.ctrlKey ||
      evento.metaKey ||
      evento.shiftKey
    ) {
      return;
    }
    const colunas = colunasDaGrade(grade.current);
    const ultimo = ABAS.length - 1;
    const destinos: Record<string, number> = {
      ArrowRight: atual + 1,
      ArrowLeft: atual - 1,
      ArrowDown: atual + colunas,
      ArrowUp: atual - colunas,
      Home: 0,
      End: ultimo,
    };
    const destino = destinos[evento.key];
    if (destino === undefined) return;
    evento.preventDefault();
    const proximo = Math.min(ultimo, Math.max(0, destino));
    setAtual(proximo);
    cartoes.current[proximo]?.focus();
  }

  return (
    <ul
      ref={grade}
      aria-label="Mesa das calculadoras"
      onKeyDown={mover}
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
    >
      {ABAS.map(({ id }, i) => {
        const Cartao = CARTOES[id];
        return (
          <li key={id}>
            <Cartao
              ref={(el) => {
                cartoes.current[i] = el;
              }}
              tabIndex={i === atual ? 0 : -1}
              aoAbrir={() => {
                setAtual(i);
                aoAbrir(id);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
