import { type FocusEventHandler, type ReactNode, useEffect, useRef } from "react";

/** Marca a raiz de uma calculadora: ações de estado vazio acham ali o campo a focar (`primeiroCampoAPreencher`). */
const ATRIBUTO_RAIZ = "data-calculadora";

const canceladoresPendentes = new WeakMap<Element, () => void>();

function cancelarFocoPendente(raiz: Element): void {
  const cancelar = canceladoresPendentes.get(raiz);
  if (cancelar) {
    cancelar();
    canceladoresPendentes.delete(raiz);
  }
}

/**
 * Prefixos enviados pelos validadores do Rust cujo rótulo visível na tela usa
 * redação mais natural (decisão B-CALC-15 de 18/11/2026).
 */
const SINONIMOS_ROTULO: Record<string, readonly string[]> = {
  taxa: ["rendimento", "juros"],
  "taxa da dívida": ["juros da dívida"],
  "valor disponível": ["dinheiro disponível"],
  "alíquota de ir": ["ir sobre o rendimento"],
  "idade atual": ["sua idade hoje"],
  "gasto mensal": ["seu gasto mensal"],
  rentabilidade: ["rendimento real"],
};

function candidatasDoPrefixo(prefixo: string): readonly string[] {
  const extras = SINONIMOS_ROTULO[prefixo];
  return extras ? [prefixo, ...extras] : [prefixo];
}

function textoCasa(texto: string, candidatas: readonly string[]): boolean {
  return candidatas.some((c) => texto === c || texto.startsWith(c) || c.startsWith(texto));
}

function escaparIdCss(id: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(id)
    : id.replace(/([^\w-])/g, "\\$1");
}

function expandirPremissasEFocar(
  raiz: Element,
  botaoPremissas: HTMLButtonElement,
  encontrarAlvo: () => HTMLInputElement | null,
  fallbackFinal: () => HTMLInputElement | null,
): HTMLInputElement | null {
  cancelarFocoPendente(raiz);
  botaoPremissas.click();
  const imediato = encontrarAlvo();
  if (imediato) {
    imediato.focus();
    imediato.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    return imediato;
  }

  // Em ambientes React onde a montagem é agendada, tenta no microtask e re-tenta com requestAnimationFrame / setTimeout
  let concluido = false;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const cancelar = () => {
    concluido = true;
    if (rafId !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (canceladoresPendentes.get(raiz) === cancelar) {
      canceladoresPendentes.delete(raiz);
    }
  };

  canceladoresPendentes.set(raiz, cancelar);

  const focarAposExpansao = (permitirFallback: boolean) => {
    if (concluido) return;
    if (!raiz.isConnected) {
      cancelar();
      return;
    }
    const el = encontrarAlvo();
    if (el) {
      cancelar();
      el.focus();
      el.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      return;
    }
    if (permitirFallback && botaoPremissas.getAttribute("aria-expanded") === "true") {
      cancelar();
      const fb = fallbackFinal();
      fb?.focus();
      fb?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
  };

  queueMicrotask(() => focarAposExpansao(false));
  if (typeof requestAnimationFrame !== "undefined") {
    rafId = requestAnimationFrame(() => {
      rafId = null;
      focarAposExpansao(false);
    });
  }
  timerId = setTimeout(() => {
    timerId = null;
    focarAposExpansao(true);
    cancelar();
  }, 50);
  return null;
}

/**
 * O primeiro campo vazio ou marcado como inválido da calculadora que contém
 * `origem` — ou o primeiro campo, se todos estão preenchidos.
 * Se houver `aviso` de erro (do Rust ou sintático), foca prioritariamente o
 * campo correspondente ao rótulo anunciado e abre premissas recolhidas se necessário.
 */
export function primeiroCampoAPreencher(origem: Element | null, aviso?: string | null): HTMLInputElement | null {
  const raiz = origem?.closest(`[${ATRIBUTO_RAIZ}]`);
  if (!raiz) return null;

  const seletor = "input:not([type=hidden]):not([type=range]):not(:disabled):not([readonly])";
  const listarCampos = () => Array.from(raiz.querySelectorAll<HTMLInputElement>(seletor));
  const ehCampoPendente = (c: HTMLInputElement) =>
    c.getAttribute("aria-invalid") === "true" || c.value.trim() === "";
  const encontrarPendente = () => listarCampos().find(ehCampoPendente) ?? null;
  const buscarBotaoPremissas = () =>
    Array.from(raiz.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.toLowerCase().includes("premissas") && b.getAttribute("aria-expanded") !== "true",
    );

  const fallback = () => {
    const pendente = encontrarPendente();
    if (pendente) return pendente;
    const podeExpandirPremissas =
      aviso != null && aviso !== "" && (!aviso.includes(":") || aviso.startsWith("Preencha os campos vazios"));
    const botaoPremissas = podeExpandirPremissas ? buscarBotaoPremissas() : undefined;
    if (botaoPremissas) {
      return expandirPremissasEFocar(
        raiz,
        botaoPremissas,
        encontrarPendente,
        () => listarCampos()[0] ?? null,
      );
    }
    return listarCampos()[0] ?? null;
  };

  // 1. Tentar encontrar campo pelo rótulo apontado no erro (ex.: "Período: ...", "Valor disponível: ...")
  if (aviso && aviso.includes(":")) {
    const prefixo = aviso.split(":")[0]?.trim().toLowerCase();
    if (prefixo) {
      const candidatas = candidatasDoPrefixo(prefixo);
      const acharPorRotulo = () => {
        const labels = Array.from(raiz.querySelectorAll<HTMLLabelElement>("label[for]"));
        for (const label of labels) {
          const texto = label.textContent?.trim().toLowerCase() ?? "";
          if (texto && textoCasa(texto, candidatas)) {
            const id = label.htmlFor;
            if (!id) continue;
            const input = raiz.querySelector<HTMLInputElement>(
              `#${escaparIdCss(id)}:not([type=hidden]):not([type=range]):not(:disabled):not([readonly])`,
            );
            if (input) return input;
          }
        }
        const inputsComAria = Array.from(
          raiz.querySelectorAll<HTMLInputElement>("input[aria-label]:not([type=range])"),
        );
        for (const input of inputsComAria) {
          const aria = input.getAttribute("aria-label")?.trim().toLowerCase() ?? "";
          if (aria && textoCasa(aria, candidatas)) {
            return input;
          }
        }
        return null;
      };

      const input = acharPorRotulo();
      if (input) return input;

      // Só expande «Mais premissas» quando o erro nomeia uma premissa recolhida (ou em fixture sem metadata).
      const botaoPremissas = buscarBotaoPremissas();
      const declaradas = botaoPremissas?.getAttribute("data-premissas") ?? null;
      const podeEstarRecolhido =
        declaradas === null || declaradas.split("|").some((r) => r && textoCasa(r, candidatas));
      if (botaoPremissas && podeEstarRecolhido) {
        return expandirPremissasEFocar(raiz, botaoPremissas, acharPorRotulo, fallback);
      }
    }
  }

  // 2. Fallback: primeiro campo marcado como inválido ou vazio
  return fallback();
}

/**
 * Foca o primeiro campo a preencher e garante rolagem na tela (scrollIntoView).
 * Se o campo pertencer a premissas recolhidas, aciona a expansão e aguarda a renderização.
 */
export function focarPrimeiroCampo(origem: Element | null, aviso?: string | null): void {
  const campo = primeiroCampoAPreencher(origem, aviso);
  if (campo) {
    campo.focus();
    campo.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }
}

/**
 * Casca (P8 §1): a resposta com o selo e Recentes no cabeçalho; os Cenários
 * (gaveta fechada, opcional); «Seus números» (as Alavancas); o detalhe
 * (gráfico, fontes, gavetas). Estreita: uma coluna nessa ordem. A partir de
 * 1000 px (L9, escolha A): números à esquerda, resposta e detalhe à direita,
 * com a ordem do DOM intacta (Tab e leitor de tela seguem a mesma sequência).
 * As seis calculadoras usam esta casca.
 */
export function CascaCalculadora({
  recentes,
  resposta,
  cenarios,
  numeros,
  children,
  onBlur,
}: {
  recentes?: ReactNode;
  resposta: ReactNode;
  cenarios?: ReactNode;
  numeros: ReactNode;
  children?: ReactNode;
  onBlur?: FocusEventHandler<HTMLDivElement>;
}) {
  const raizRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const raiz = raizRef.current;
    return () => {
      if (raiz) cancelarFocoPendente(raiz);
    };
  }, []);

  return (
    <div
      ref={raizRef}
      {...{ [ATRIBUTO_RAIZ]: "" }}
      className="flex max-w-none flex-col gap-4 min-[1000px]:grid min-[1000px]:grid-cols-[17.5rem_minmax(0,1fr)] min-[1000px]:items-start min-[1000px]:gap-x-6 min-[1000px]:gap-y-4"
      onBlur={onBlur}
    >
      <div
        data-resposta
        className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-border-hover/70 bg-bg-elevated p-4 min-[1000px]:col-start-2 min-[1000px]:row-start-1"
      >
        <div className="min-w-0 flex-1">{resposta}</div>
        {(cenarios || recentes) && (
          <div className="flex shrink-0 items-center gap-2">
            {cenarios}
            {recentes}
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-4 min-[1000px]:col-start-1 min-[1000px]:row-span-2 min-[1000px]:row-start-1">
        {numeros}
      </div>
      {children && (
        <div className="flex min-w-0 flex-col gap-4 min-[1000px]:col-start-2 min-[1000px]:row-start-2">{children}</div>
      )}
    </div>
  );
}
