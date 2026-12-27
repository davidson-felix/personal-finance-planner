import { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { aumentarZoom, diminuirZoom, redefinirZoom, useZoomAvisos, useZoomFator } from "@/hooks/useZoom";
import { formatarPercentualZoom, proximoNivelZoom, ZOOM_MAXIMO, ZOOM_MINIMO, ZOOM_PADRAO } from "@/lib/zoom";

const DURACAO_VISIVEL_MS = 2500;

const BOTAO =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60 disabled:pointer-events-none disabled:opacity-40";

/**
 * Visor do zoom: aparece a cada ajuste (Ctrl + roda, Ctrl +/−/0, botões de Aparência),
 * fica 2,5 s e some; com o ponteiro em cima não some. Tem − / + e "100%" para redefinir.
 * O `transform: scale` ancorado no topo (`origin-top`) desfaz o zoom do webview só na pílula sem
 * deformar layout/hit-test como CSS `zoom` e sem invadir a Titlebar em fatores reduzidos (50%),
 * enquanto a posição (logo abaixo da barra de título) acompanha o zoom como o resto da tela.
 */
export function VisorZoom() {
  const fator = useZoomFator();
  const avisos = useZoomAvisos();
  const [visivel, setVisivel] = useState(false);
  const [anuncio, setAnuncio] = useState("");
  const vistos = useRef(avisos);
  const sobre = useRef(false);
  const focado = useRef(false);
  const grupoRef = useRef<HTMLDivElement>(null);
  const btnDiminuirRef = useRef<HTMLButtonElement>(null);
  const btnAumentarRef = useRef<HTMLButtonElement>(null);
  const btnRedefinirRef = useRef<HTMLButtonElement>(null);
  const focoAnteriorRef = useRef<HTMLElement | null>(null);
  const relogio = useRef<ReturnType<typeof setTimeout>>(undefined);

  const agendarSumico = useCallback(() => {
    clearTimeout(relogio.current);
    relogio.current = setTimeout(() => {
      const focoNoGrupo = grupoRef.current?.contains(document.activeElement) ?? false;
      if (!focoNoGrupo) focado.current = false;
      if (!sobre.current && !focoNoGrupo) setVisivel(false);
    }, DURACAO_VISIVEL_MS);
  }, []);

  useEffect(() => {
    if (avisos === vistos.current) return;
    vistos.current = avisos;
    setVisivel(true);
    setAnuncio(`Zoom da interface: ${formatarPercentualZoom(fator)}`);
    agendarSumico();
  }, [avisos, fator, agendarSumico]);

  useEffect(() => {
    if (!visivel) return;
    function aoTeclar(evento: KeyboardEvent) {
      if (evento.defaultPrevented || evento.isComposing || evento.keyCode === 229) return;
      if (evento.key !== "Escape") return;
      evento.preventDefault();
      const estavaFocadoNoGrupo =
        focado.current || (grupoRef.current?.contains(document.activeElement) ?? false);
      clearTimeout(relogio.current);
      sobre.current = false;
      focado.current = false;
      setVisivel(false);
      if (estavaFocadoNoGrupo) {
        const destino = focoAnteriorRef.current;
        focoAnteriorRef.current = null;
        if (destino && destino.isConnected) {
          destino.focus();
        }
      }
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [visivel]);

  useEffect(() => () => clearTimeout(relogio.current), []);

  const aoDiminuir = () => {
    if (proximoNivelZoom(fator, -1) <= ZOOM_MINIMO && document.activeElement === btnDiminuirRef.current) {
      btnAumentarRef.current?.focus();
    }
    diminuirZoom();
  };

  const aoAumentar = () => {
    if (proximoNivelZoom(fator, 1) >= ZOOM_MAXIMO && document.activeElement === btnAumentarRef.current) {
      btnDiminuirRef.current?.focus();
    }
    aumentarZoom();
  };

  const aoRedefinir = () => {
    if (document.activeElement === btnRedefinirRef.current) {
      (fator >= ZOOM_MAXIMO ? btnDiminuirRef.current : btnAumentarRef.current)?.focus();
    }
    redefinirZoom();
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 top-10 z-50 flex justify-center">
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {anuncio}
      </span>
      <div
        ref={grupoRef}
        role="group"
        aria-label="Zoom da interface"
        data-visivel={visivel}
        inert={!visivel}
        style={fator === 1 ? undefined : { transform: `scale(${1 / fator})` }}
        onMouseEnter={() => {
          sobre.current = true;
          clearTimeout(relogio.current);
        }}
        onMouseLeave={() => {
          sobre.current = false;
          if (!focado.current) agendarSumico();
        }}
        onFocus={(evento) => {
          const origem = evento.relatedTarget;
          if (origem instanceof HTMLElement && !evento.currentTarget.contains(origem)) {
            focoAnteriorRef.current = origem;
          }
          focado.current = true;
          clearTimeout(relogio.current);
        }}
        onBlur={(evento) => {
          if (evento.currentTarget.contains(evento.relatedTarget)) return;
          focado.current = false;
          if (!sobre.current) agendarSumico();
        }}
        className="pointer-events-auto flex origin-top items-center gap-0.5 rounded-full border border-border-hover bg-popover/95 p-1 text-popover-foreground shadow-lg shadow-black/50 ring-1 ring-border-hover backdrop-blur transition-[opacity,translate] duration-150 data-[visivel=false]:pointer-events-none data-[visivel=false]:-translate-y-1 data-[visivel=false]:opacity-0 motion-reduce:transition-none"
      >
        <button
          ref={btnDiminuirRef}
          type="button"
          onClick={aoDiminuir}
          disabled={fator <= ZOOM_MINIMO}
          aria-label="Diminuir zoom"
          className={BOTAO}
        >
          <Minus aria-hidden="true" className="size-3.5" />
        </button>
        <span role="status" className="min-w-12 text-center font-mono text-xs text-fg tabular-nums">
          {formatarPercentualZoom(fator)}
        </span>
        <button
          ref={btnAumentarRef}
          type="button"
          onClick={aoAumentar}
          disabled={fator >= ZOOM_MAXIMO}
          aria-label="Aumentar zoom"
          className={BOTAO}
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </button>
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
        <button
          ref={btnRedefinirRef}
          type="button"
          onClick={aoRedefinir}
          disabled={fator === ZOOM_PADRAO}
          aria-label="Redefinir zoom para 100%"
          className={`${BOTAO} w-auto gap-1 px-2.5 text-xs font-medium`}
        >
          <RotateCcw aria-hidden="true" className="size-3" />
          100%
        </button>
      </div>
    </div>
  );
}
