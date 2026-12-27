import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useAplicarPreferenciasInterface } from "@/hooks/useSistema";
import { Outlet } from "react-router-dom";
import { Titlebar } from "@/components/layout/Titlebar";
import { CommandBarModal } from "@/components/command-palette/CommandBarModal";
import { TickerBar } from "@/components/ticker/TickerBar";
import { Toaster } from "@/components/ui/sonner";
import { BarraGravacao } from "@/components/layout/BarraGravacao";
import { AtalhosGlobais } from "@/components/layout/AtalhosGlobais";
import { useTravaGuard } from "@/hooks/useTravaGuard";
import { useProtecaoAtualizada } from "@/hooks/useProtecao";
import { useVigiaDocumentos } from "@/hooks/useScan";
import { useCaixaEvento } from "@/hooks/useCaixaEntrada";
import { useEscutaExtracaoHistorica } from "@/hooks/useHistorico";
import { useTelemetriaRota } from "@/hooks/useTelemetriaRota";
import { useEventosCarteira } from "@/hooks/usePortfolioB3";
import { iniciarArrasteSeLivre } from "@/lib/arrastarJanela";
import { atalhoPorId, casaAtalho, temDialogoAberto } from "@/lib/atalhos";
import { PeriodoVisaoGeralProvider } from "@/lib/periodoVisaoGeral";

const appWindow = getCurrentWindow();

export type AppShellContext = {
  openCommandBar: () => void;
};

export function AppShell() {
  const [commandBarOpen, setCommandBarOpen] = useState(false);
  const commandBarOpenRef = useRef(commandBarOpen);
  useLayoutEffect(() => {
    commandBarOpenRef.current = commandBarOpen;
  }, [commandBarOpen]);
  const { retendoCasca } = useTravaGuard();
  const retendoCascaRef = useRef(retendoCasca);
  useLayoutEffect(() => {
    retendoCascaRef.current = retendoCasca;
  }, [retendoCasca]);
  useProtecaoAtualizada();
  useVigiaDocumentos();
  useCaixaEvento();
  useEscutaExtracaoHistorica();
  useAplicarPreferenciasInterface();
  useTelemetriaRota();
  useEventosCarteira();

  useEffect(() => {
    function handleKeydown(event: KeyboardEvent) {
      if (retendoCascaRef.current || event.defaultPrevented) return;
      if (
        !event.shiftKey &&
        !event.altKey &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        casaAtalho(event, atalhoPorId("central-comandos").teclas)
      ) {
        if (commandBarOpenRef.current) {
          event.preventDefault();
          if (!event.repeat) setCommandBarOpen(false);
        } else if (!temDialogoAberto()) {
          event.preventDefault();
          if (!event.repeat) setCommandBarOpen(true);
        }
      }
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, []);

  const openCommandBar = useCallback(() => setCommandBarOpen(true), []);
  const outletContext = useMemo<AppShellContext>(() => ({ openCommandBar }), [openCommandBar]);

  if (retendoCasca) {
    return <div className="flex h-screen flex-col bg-black text-fg" />;
  }

  return (
    <PeriodoVisaoGeralProvider>
      <div className="relative flex h-screen flex-col bg-black text-fg">
        <BarraGravacao />
        <Titlebar aoAbrirCentral={openCommandBar} />
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            aria-hidden="true"
            data-borda-arrastar="esquerda"
            onMouseDown={(e) => {
              iniciarArrasteSeLivre(e.nativeEvent, appWindow);
            }}
            className="pointer-events-auto absolute top-0 bottom-0 left-0 z-30 w-1.5"
          />
          <div
            aria-hidden="true"
            data-borda-arrastar="direita"
            onMouseDown={(e) => {
              iniciarArrasteSeLivre(e.nativeEvent, appWindow);
            }}
            className="pointer-events-auto absolute top-0 right-0 bottom-0 z-30 w-1.5"
          />
          <div
            aria-hidden="true"
            data-borda-arrastar="base"
            onMouseDown={(e) => {
              iniciarArrasteSeLivre(e.nativeEvent, appWindow);
            }}
            className="pointer-events-auto absolute right-1.5 bottom-0 left-1.5 z-30 h-1.5"
          />
          {/* `relative`: todo `sr-only` (absoluto) das telas passa a ter o main
              como bloco de contenção e fica recortado aqui — sem isso ele
              escapava para o documento e a janela inteira rolava. */}
          <main className="relative min-h-0 min-w-0 flex-1 overflow-x-clip overflow-y-auto overscroll-contain scroll-smooth fade-rolagem">
            <Outlet context={outletContext} />
          </main>
          <TickerBar />
        </div>
        <CommandBarModal open={commandBarOpen} onOpenChange={setCommandBarOpen} />
        <AtalhosGlobais />
        <Toaster />
      </div>
    </PeriodoVisaoGeralProvider>
  );
}
