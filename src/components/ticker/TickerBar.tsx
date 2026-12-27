import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { useTickerDados, useTickerPreferencia, useTickerPreferenciaDefinir, type TickerItem } from "@/hooks/useTicker";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { formatCentavos, formatCotacaoCentavos } from "@/lib/format";
import { MarcadorTickerSvg } from "@/lib/tickerSvgs";
import { DetalheFonteTicker } from "@/components/AuditoriaFonte";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { usePrivacidade } from "@/hooks/usePrivacidade";

/** Duração fixa suave do letreiro contínuo T2 HD (decisão aprovada do protótipo). */
export const DURACAO_T2_SEGUNDOS = 38;

const FORMATADOR_LOTE = new Intl.NumberFormat("pt-BR");

/** Moeda que vale menos de R$ 1,00 vem em lote ("100 = R$ 3,30", como os
 * bancos cotam o iene) — nunca "R$ 0,00". O lote e a conta vêm do Rust. */
function formatarValor(item: TickerItem): string {
  const prefixoLote = item.lote > 1 ? `${FORMATADOR_LOTE.format(item.lote)} = ` : "";
  if (item.unidade === "R$") return prefixoLote + formatCentavos(item.valorCentavos);
  const valor = formatCotacaoCentavos(item.valorCentavos);
  return `${prefixoLote}${valor} ${item.unidade}`;
}

const FORMATADOR_PERCENTUAL = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Variação percentual com sinal e cor sóbria (+0,31% / −0,12%), sem ícone de seta. */
function Variacao({ bps }: { bps: number }) {
  const percentual = FORMATADOR_PERCENTUAL.format(Math.abs(bps) / 100);
  if (bps === 0) {
    return (
      <span aria-label="estável desde o fechamento anterior" className="tabular-nums text-fg-muted">
        {percentual}%
      </span>
    );
  }
  const subiu = bps > 0;
  return (
    <span
      aria-label={`${subiu ? "subiu" : "caiu"} ${percentual}% desde o fechamento anterior`}
      className={cn("tabular-nums", subiu ? "text-pos-sobria" : "text-coral-sobria")}
    >
      {subiu ? "+" : "−"}
      {percentual}%
    </span>
  );
}

/** Item em auditoria: o próprio item e o nó clicado, que ancora o popover. */
interface Selecao {
  item: TickerItem;
  ancora: HTMLElement;
}

/** Um item da faixa: SVG inline HD (bandeira 18×13 ou redondo 16×16) + rótulo + valor + variação.
 * É um botão — clicar abre a auditoria da fonte (um popover só para a faixa inteira). */
const TickerItemButton = memo(function TickerItemButton({
  item,
  onAuditar,
  expandido = false,
  botaoRef,
  copia = false,
}: {
  item: TickerItem;
  onAuditar: (selecao: Selecao) => void;
  expandido?: boolean;
  botaoRef?: (el: HTMLButtonElement | null) => void;
  /** Segunda cópia da trilha: o mouse clica, mas o Tab não passa duas vezes. */
  copia?: boolean;
}) {
  return (
    <span aria-hidden={copia || undefined} className={copia ? "contents motion-reduce:hidden" : "contents"}>
      <button
        ref={botaoRef}
        type="button"
        tabIndex={copia ? -1 : undefined}
        title="Ver a fonte desta cotação"
        aria-haspopup="dialog"
        aria-expanded={!copia && expandido}
        onMouseDown={(evento) => {
          if (copia) evento.preventDefault();
        }}
        onClick={(evento) => {
          if (copia && document.activeElement === evento.currentTarget) {
            evento.currentTarget.blur();
          }
          onAuditar({ item, ancora: evento.currentTarget });
        }}
        className="flex min-h-6 items-center gap-2 rounded-sm px-2 py-1 text-rotulo whitespace-nowrap text-fg-muted outline-none transition-colors hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
      >
        <MarcadorTickerSvg rotulo={item.rotulo} marcador={item.marcador} />
        <span className="font-semibold text-fg">{item.rotulo}</span>
        <span className="tabular-nums">{formatarValor(item)}</span>
        {item.variacaoBps != null && <Variacao bps={item.variacaoBps} />}
      </button>
    </span>
  );
});

/**
 * Letreiro contínuo T2 HD no rodapé do programa:
 * - Ícones SVG inline HD (18×13 bandeiras, 16×16 redondos) com IDs isolados por clone.
 * - Duração suave de 38s via `@keyframes t2-scroll` (`translate3d`) e fade lateral `.t2-viewport`.
 * - Pausa no hover, foco, popover aberto ou botão "Pausar"/"Rodar".
 * - Botão "Ocultar" com `oferecerDesfazer("Cotações ocultadas.")`.
 */
export const TickerBar = memo(function TickerBar() {
  usePrivacidade();
  const { data: visivel } = useTickerPreferencia();
  const dadosQuery = useTickerDados(visivel === true);
  const definirPreferencia = useTickerPreferenciaDefinir();
  const travarOcultar = useTravaDeEnvio();
  const [selecao, setSelecao] = useState<Selecao | null>(null);
  const [pausado, setPausado] = useState(false);
  const botoesPrincipaisRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const refCallbacksRef = useRef<Map<string, (el: HTMLButtonElement | null) => void>>(new Map());

  const obterRefPrincipal = useCallback((rotulo: string) => {
    const cache = refCallbacksRef.current;
    let fn = cache.get(rotulo);
    if (!fn) {
      fn = (el) => {
        if (el) botoesPrincipaisRef.current.set(rotulo, el);
        else botoesPrincipaisRef.current.delete(rotulo);
      };
      cache.set(rotulo, fn);
    }
    return fn;
  }, []);

  const itens = useMemo(
    () => (dadosQuery.data?.itens ?? []).filter((item) => item.obtidoEm),
    [dadosQuery.data?.itens],
  );
  const itensDuplicados = useMemo(() => [...itens, ...itens], [itens]);

  useEffect(() => {
    const rotulos = new Set(itens.map((item) => item.rotulo));
    for (const chave of refCallbacksRef.current.keys()) {
      if (!rotulos.has(chave)) {
        refCallbacksRef.current.delete(chave);
        botoesPrincipaisRef.current.delete(chave);
      }
    }
    if (!selecao) return;
    if (!rotulos.has(selecao.item.rotulo)) {
      setSelecao(null);
    }
  }, [itens, selecao]);

  if (!visivel) return null;

  const mostrarStatus = itens.length === 0 && !dadosQuery.isError;
  const textoStatus = mostrarStatus
    ? dadosQuery.isLoading
      ? "Carregando cotações…"
      : "Cotações indisponíveis"
    : "";
  const trilhaPausada = pausado || selecao !== null;

  return (
    <div
      data-nao-essencial
      role="region"
      aria-label="Cotações"
      className="flex min-h-10 shrink-0 items-center gap-3.5 overflow-hidden border-t border-hairline bg-bg-window px-4.5 py-1.5 font-sans text-rotulo tabular-nums text-fg-muted motion-reduce:min-h-10"
    >
      <div className="t2-viewport min-w-0 flex-1 overflow-hidden">
        <span role="status" aria-live="polite" className={mostrarStatus ? "text-fg-muted" : "sr-only"}>
          {textoStatus}
        </span>
        {itens.length === 0 && dadosQuery.isError ? (
          <span role="alert" className="text-coral-sobria">
            Não foi possível carregar as cotações
          </span>
        ) : itens.length > 0 ? (
          <div
            data-testid="ticker-trilha"
            className={cn(
              "t2-track focus-within:[animation-play-state:paused] motion-reduce:w-auto motion-reduce:flex-wrap motion-reduce:gap-y-1 motion-reduce:will-change-auto motion-reduce:[animation-name:none]",
              trilhaPausada && "paused",
            )}
            style={{
              animationDuration: `${DURACAO_T2_SEGUNDOS}s`,
              animationPlayState: trilhaPausada ? "paused" : undefined,
            }}
          >
            {itensDuplicados.map((item, indice) => {
              const copia = indice >= itens.length;
              return (
                // A segunda cópia só emenda o laço: fora do Tab e do leitor de tela, mas clicável (passa
                // pela faixa metade do tempo); `inert` travaria o clique do mouse.
                <TickerItemButton
                  key={`${item.rotulo}-${indice}`}
                  item={item}
                  onAuditar={setSelecao}
                  expandido={selecao?.item.rotulo === item.rotulo}
                  botaoRef={copia ? undefined : obterRefPrincipal(item.rotulo)}
                  copia={copia}
                />
              );
            })}
          </div>
        ) : null}
      </div>

      <Popover open={selecao !== null} onOpenChange={(aberto) => !aberto && setSelecao(null)}>
        {selecao?.item.obtidoEm && (
          <PopoverContent
            anchor={selecao.ancora}
            side="top"
            className="w-80 border border-hairline-strong bg-bg-elev p-4"
            finalFocus={() => {
              const principal = botoesPrincipaisRef.current.get(selecao.item.rotulo);
              return principal?.isConnected ? principal : false;
            }}
          >
            <PopoverTitle className="flex items-center gap-2.5 text-sm font-semibold text-fg">
              <MarcadorTickerSvg rotulo={selecao.item.rotulo} marcador={selecao.item.marcador} />
              <span>
                {selecao.item.rotulo} · <span className="tabular-nums">{formatarValor(selecao.item)}</span>
              </span>
            </PopoverTitle>
            <DetalheFonteTicker
              fonteNome={selecao.item.fonteNome}
              fonteUrl={selecao.item.fonteUrl}
              obtidoEm={selecao.item.obtidoEm}
              variacao={selecao.item.variacaoBps != null ? <Variacao bps={selecao.item.variacaoBps} /> : undefined}
            />
          </PopoverContent>
        )}
      </Popover>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          aria-pressed={pausado}
          onClick={() => setPausado((p) => !p)}
          className="inline-flex min-h-6 items-center rounded-sm px-2 text-rotulo font-medium text-fg-muted outline-none transition-colors hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          {pausado ? "Rodar" : "Pausar"}
        </button>
        <button
          type="button"
          title="Ocultar cotações (reative em Configurações)"
          aria-label="Ocultar cotações"
          aria-disabled={definirPreferencia.isPending || undefined}
          onClick={(evento) => {
            if (definirPreferencia.isPending) return;
            const tinhaFoco = document.activeElement === evento.currentTarget;
            travarOcultar((liberar) => {
              if (tinhaFoco) {
                const principal = document.querySelector<HTMLElement>("main");
                if (principal) {
                  if (!principal.hasAttribute("tabindex")) {
                    principal.setAttribute("tabindex", "-1");
                  }
                  principal.focus();
                }
              }
              definirPreferencia.mutate(false, {
                onSuccess: () => {
                  oferecerDesfazer("Cotações ocultadas.", async () => {
                    try {
                      await definirPreferencia.mutateAsync(true);
                    } catch {
                      /* avisado pelo onError de useTickerPreferenciaDefinir */
                    }
                  });
                },
                onSettled: liberar,
              });
            });
          }}
          className="inline-flex min-h-6 items-center rounded-sm px-1 text-rotulo text-fg-muted underline decoration-white/25 underline-offset-4 transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
        >
          Ocultar
        </button>
      </div>
    </div>
  );
});
