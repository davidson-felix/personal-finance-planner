import { memo, useCallback, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { type Query, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowLeftRight, House, Scale, Sunrise, Target, TrendingUp, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { formatCentavos, formatDuracao } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ABAS, type IdAba } from "./abas";

const NANOS_POR_CENTAVO = 10_000_000;

const ICONES: Record<IdAba, LucideIcon> = {
  "juros-compostos": TrendingUp,
  "sac-price": House,
  "amortizar-investir": Scale,
  "idade-do-milhao": Target,
  "independencia-financeira": Sunrise,
  conversor: ArrowLeftRight,
};

const PREFIXOS_CACHE: Record<IdAba, readonly unknown[]> = {
  "juros-compostos": ["calculadora", "calculadora_juros_compostos"],
  "sac-price": ["calculadora", "calculadora_financiamento"],
  "amortizar-investir": ["calculadora", "calculadora_amortizar_ou_investir"],
  "idade-do-milhao": ["calculadora", "calculadora_idade_do_milhao"],
  "independencia-financeira": ["calculadora", "calculadora_independencia"],
  conversor: ["conversor", "taxas"],
};

const EVENTOS_CACHE_RELEVANTES = new Set([
  "added",
  "updated",
  "removed",
  "observerAdded",
  "observerResultsUpdated",
]);

function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return valor !== null && typeof valor === "object";
}

function numeroFinito(valor: unknown): valor is number {
  return typeof valor === "number" && Number.isFinite(valor);
}

function casaPrefixo(queryKey: readonly unknown[], prefixo: readonly unknown[]): boolean {
  if (queryKey.length < prefixo.length) return false;
  return prefixo.every((parte, i) => queryKey[i] === parte);
}

const ultimasObservadas = new WeakMap<QueryClient, Map<IdAba, Query>>();

function registrarObservada(cliente: QueryClient, id: IdAba, query: Query): void {
  let porAba = ultimasObservadas.get(cliente);
  if (!porAba) {
    porAba = new Map();
    ultimasObservadas.set(cliente, porAba);
  }
  porAba.set(id, query);
}

function ultimaRespostaDoCache(cliente: QueryClient, id: IdAba, queries: Query[]): unknown {
  let ativa: Query | null = null;
  let recente: Query | null = null;
  for (const q of queries) {
    if (q.state.data === undefined) continue;
    if (q.getObserversCount() > 0 && (ativa === null || q.state.dataUpdatedAt >= ativa.state.dataUpdatedAt)) {
      ativa = q;
    }
    if (recente === null || q.state.dataUpdatedAt >= recente.state.dataUpdatedAt) {
      recente = q;
    }
  }
  if (ativa !== null) {
    registrarObservada(cliente, id, ativa);
    return ativa.state.data;
  }
  const porAba = ultimasObservadas.get(cliente);
  const lembrada = porAba?.get(id);
  if (lembrada !== undefined) {
    if (queries.includes(lembrada) && lembrada.state.data !== undefined) {
      return lembrada.state.data;
    }
    porAba?.delete(id);
  }
  return recente?.state.data;
}

function formatarResumoCache(id: IdAba, dado: unknown): string {
  if (!ehObjeto(dado)) return "";
  switch (id) {
    case "juros-compostos":
      return numeroFinito(dado.saldoFinalCentavos) ? formatCentavos(dado.saldoFinalCentavos) : "";
    case "sac-price":
      return numeroFinito(dado.economiaJurosCentavos) ? formatCentavos(dado.economiaJurosCentavos) : "";
    case "amortizar-investir":
      return numeroFinito(dado.diferencaCentavos) ? formatCentavos(Math.abs(dado.diferencaCentavos)) : "";
    case "idade-do-milhao": {
      if (dado.alcancou !== true) return "";
      if (dado.meses === 0) return "Já alcançada";
      if (numeroFinito(dado.idadeFinalMeses)) return `aos ${formatDuracao(dado.idadeFinalMeses)}`;
      return numeroFinito(dado.meses) ? formatDuracao(dado.meses) : "";
    }
    case "independencia-financeira": {
      if (dado.alcancou !== true || !numeroFinito(dado.meses)) return "";
      return dado.meses === 0 ? "Hoje" : `em ${formatDuracao(dado.meses)}`;
    }
    case "conversor": {
      if (!ehObjeto(dado.taxas)) return "";
      const dolar = dado.taxas.USD;
      if (!ehObjeto(dolar) || !numeroFinito(dolar.taxaBrlNanos)) return "";
      return `US$ 1 = ${formatCentavos(Math.round(dolar.taxaBrlNanos / NANOS_POR_CENTAVO))}`;
    }
  }
}

/**
 * Lê passivamente a última resposta já presente no QueryCache para `id`,
 * sem disparar `useQuery` nem `invokeCommand` (preserva o orçamento de IPC).
 */
function useResumoDoCache(id: IdAba): string {
  const queryClient = useQueryClient();
  const oculto = usePrivacidade();

  const assinar = useCallback(
    (aoMudar: () => void) =>
      queryClient.getQueryCache().subscribe((evento) => {
        if (!EVENTOS_CACHE_RELEVANTES.has(evento.type)) return;
        const chave = evento?.query?.queryKey;
        if (!Array.isArray(chave) || !casaPrefixo(chave, PREFIXOS_CACHE[id])) return;
        aoMudar();
      }),
    [queryClient, id],
  );

  const obterResumo = useCallback(() => {
    // Mantém dependência explícita para invalidar o snapshot quando `estaOculto()` muda dentro de `formatCentavos`.
    void oculto;
    const queries = queryClient.getQueryCache().findAll({ queryKey: PREFIXOS_CACHE[id] });
    return formatarResumoCache(id, ultimaRespostaDoCache(queryClient, id, queries));
  }, [queryClient, id, oculto]);

  return useSyncExternalStore(assinar, obterResumo, obterResumo);
}

const ItemRail = memo(function ItemRail({
  indice,
  id,
  rotuloCurto,
  ativa,
  aoAbrir,
  aoRegistrarRef,
}: {
  indice: number;
  id: IdAba;
  rotuloCurto: string;
  ativa: boolean;
  aoAbrir: (id: IdAba) => void;
  aoRegistrarRef: (indice: number, el: HTMLButtonElement | null) => void;
}) {
  const Icone = ICONES[id];
  const resumo = useResumoDoCache(id);
  const registrar = useCallback(
    (el: HTMLButtonElement | null) => aoRegistrarRef(indice, el),
    [aoRegistrarRef, indice],
  );

  return (
    <li>
      <button
        ref={registrar}
        type="button"
        data-aba={id}
        aria-current={ativa ? "page" : undefined}
        onClick={() => aoAbrir(id)}
        className={cn(
          "flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-cta/60 motion-reduce:transition-none",
          "min-[1140px]:w-full min-[1140px]:flex-col min-[1140px]:items-start min-[1140px]:gap-0.5",
          ativa
            ? "border-cta/55 bg-surface-hover text-fg"
            : "border-transparent text-fg-muted hover:bg-surface hover:text-fg",
        )}
      >
        <span className="flex max-w-full min-w-0 items-center gap-2 text-xs font-medium">
          <Icone aria-hidden className="size-3.5 shrink-0" />
          <span data-rail-rotulo="" className="truncate">
            {rotuloCurto}
          </span>
        </span>
        {" "}
        <span
          aria-hidden={resumo === "" ? "true" : undefined}
          className={cn(
            "font-mono text-[11px] tabular-nums",
            "min-[1140px]:pl-5.5",
            ativa ? "text-cta" : "text-fg-subtle",
          )}
        >
          {resumo || "—"}
        </span>
      </button>
    </li>
  );
});

/**
 * Rail lateral (ou barra compacta em telas menores) com retorno à Mesa e
 * troca direta entre as 6 calculadoras exibindo a mini-resposta do cache.
 */
export const RailCalculadoras = memo(function RailCalculadoras({
  ativa,
  aoAbrir,
  aoVoltar,
}: {
  ativa: IdAba;
  aoAbrir: (id: IdAba) => void;
  aoVoltar: () => void;
}) {
  const botoes = useRef<(HTMLButtonElement | null)[]>([]);
  const registrarRef = useCallback((indice: number, el: HTMLButtonElement | null) => {
    botoes.current[indice] = el;
  }, []);

  function aoTeclar(evento: KeyboardEvent<HTMLElement>) {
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

    const alvo = evento.target instanceof Node ? evento.target : null;
    const indiceAtual = botoes.current.findIndex(
      (b) => b !== null && (b === document.activeElement || b.contains(alvo)),
    );
    if (indiceAtual < 0) return;

    const total = ABAS.length;
    let proximo: number | null = null;
    if (evento.key === "ArrowDown" || evento.key === "ArrowRight") {
      proximo = (indiceAtual + 1) % total;
    } else if (evento.key === "ArrowUp" || evento.key === "ArrowLeft") {
      proximo = (indiceAtual - 1 + total) % total;
    } else if (evento.key === "Home") {
      proximo = 0;
    } else if (evento.key === "End") {
      proximo = total - 1;
    }
    if (proximo === null) return;

    evento.preventDefault();
    botoes.current[proximo]?.focus();
  }

  return (
    <aside
      aria-label="Navegação das calculadoras"
      className="flex flex-col gap-2 min-[1140px]:w-[12.5rem] min-[1140px]:shrink-0 min-[1140px]:rounded-xl min-[1140px]:border min-[1140px]:border-border-hover/60 min-[1140px]:bg-bg-elevated min-[1140px]:p-2.5"
    >
      <Button
        variant="ghost"
        size="sm"
        onClick={aoVoltar}
        className="w-fit justify-start focus-visible:ring-2 focus-visible:ring-cta/60"
      >
        <ArrowLeft aria-hidden />
        Voltar à Mesa
      </Button>
      <nav aria-label="Calculadoras" onKeyDown={aoTeclar}>
        <ul className="flex flex-wrap gap-1.5 min-[1140px]:flex-col min-[1140px]:gap-1">
          {ABAS.map(({ id, rotuloCurto }, indice) => (
            <ItemRail
              key={id}
              indice={indice}
              id={id}
              rotuloCurto={rotuloCurto}
              ativa={id === ativa}
              aoAbrir={aoAbrir}
              aoRegistrarRef={registrarRef}
            />
          ))}
        </ul>
      </nav>
    </aside>
  );
});
