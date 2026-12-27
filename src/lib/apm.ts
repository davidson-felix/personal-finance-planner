import { invokeCommand } from "@/lib/tauri";

/**
 * Telemetria local de desempenho (APM). Tudo vai para o Rust por IPC e acaba
 * em `~/.planejador/logs/perf.log` — nada sai da máquina. Marcas e medidas
 * usam a User Timing API, então também aparecem no painel Performance do
 * DevTools durante `tauri dev`.
 */

/** Primeira linha de JS da página (ver `lib/apmInicio.ts`). */
export const MARCA_JS_INICIO = "apm:js-inicio";
/** UI ociosa depois do primeiro render do app — o Time to Interactive. */
export const MARCA_TTI = "apm:tti";
/** Navegação da webview → TTI. */
export const MEDIDA_BOOT = "apm:boot";
/** Primeira linha de JS → TTI (bundle + React + primeiro render). */
export const MEDIDA_JS_TTI = "apm:js-tti";

/** Numa máquina ocupada a ociosidade pode demorar; depois disso roda assim mesmo. */
export const ESPERA_OCIOSA_MAX_MS = 2000;

export type RelatorioBoot = { timeOriginMs: number; jsInicioMs: number; ttiMs: number };
export type AmostraRota = { rota: string; heapJsBytes: number | null; nosDom: number };

/** `performance.memory` só existe no Chromium (WebView2). */
type PerformanceComMemoria = { memory?: { usedJSHeapSize: number } };
type ContadorDeNos = { getElementsByTagName(tag: string): { length: number } };

/** Agenda `tarefa` para quando o main thread ficar livre; devolve o cancelamento. */
export function quandoOcioso(tarefa: () => void, esperaMaxMs = ESPERA_OCIOSA_MAX_MS): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(() => tarefa(), { timeout: esperaMaxMs });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(tarefa, 0);
  return () => clearTimeout(id);
}

async function enviar(comando: string, args: Record<string, unknown>): Promise<void> {
  try {
    await invokeCommand<void>(comando, args);
  } catch (erro) {
    // Telemetria nunca pode virar erro na tela; fica o rastro no console.
    console.warn(`[apm] ${comando} falhou`, erro);
  }
}

let ttiRegistrado = false;

/** Chamado no primeiro efeito do App; idempotente (StrictMode roda duas vezes). */
export function registrarTti(): void {
  if (ttiRegistrado) return;
  ttiRegistrado = true;
  quandoOcioso(() => {
    const tti = performance.mark(MARCA_TTI);
    const [jsInicio] = performance.getEntriesByName(MARCA_JS_INICIO, "mark");
    performance.measure(MEDIDA_BOOT, { start: 0, end: MARCA_TTI });
    if (jsInicio) performance.measure(MEDIDA_JS_TTI, MARCA_JS_INICIO, MARCA_TTI);
    const relatorio: RelatorioBoot = {
      timeOriginMs: performance.timeOrigin,
      jsInicioMs: jsInicio?.startTime ?? 0,
      ttiMs: tti.startTime,
    };
    void enviar("apm_boot", { relatorio });
  });
}

export function montarAmostraRota(
  rota: string,
  documento: ContadorDeNos = document,
  perf: PerformanceComMemoria = performance as PerformanceComMemoria,
): AmostraRota {
  return {
    rota,
    heapJsBytes: perf.memory?.usedJSHeapSize ?? null,
    nosDom: documento.getElementsByTagName("*").length,
  };
}

export function enviarAmostraRota(amostra: AmostraRota): Promise<void> {
  return enviar("apm_rota", { amostra });
}
