import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

import {
  MARCA_JS_INICIO,
  MARCA_TTI,
  MEDIDA_BOOT,
  enviarAmostraRota,
  montarAmostraRota,
  quandoOcioso,
  registrarTti,
} from "@/lib/apm";

describe("apm (telemetria local)", () => {
  beforeEach(() => {
    // Só os timers: o fake padrão troca também o `performance` por um que
    // não guarda marcas nem medidas.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    invokeCommandMock.mockReset().mockResolvedValue(undefined);
    performance.clearMarks();
    performance.clearMeasures();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("quandoOcioso sem requestIdleCallback cai no setTimeout e pode ser cancelado", () => {
    const tarefa = vi.fn();
    const cancelar = quandoOcioso(tarefa);
    cancelar();
    vi.runAllTimers();
    expect(tarefa).not.toHaveBeenCalled();

    quandoOcioso(tarefa);
    vi.runAllTimers();
    expect(tarefa).toHaveBeenCalledOnce();
  });

  it("registrarTti marca, mede e envia o relatório de boot uma única vez", () => {
    performance.mark(MARCA_JS_INICIO);

    registrarTti();
    registrarTti(); // StrictMode roda o efeito duas vezes
    vi.runAllTimers();

    expect(performance.getEntriesByName(MARCA_TTI, "mark")).toHaveLength(1);
    expect(performance.getEntriesByName(MEDIDA_BOOT, "measure")).toHaveLength(1);
    expect(invokeCommandMock).toHaveBeenCalledOnce();
    const [comando, { relatorio }] = invokeCommandMock.mock.calls[0];
    expect(comando).toBe("apm_boot");
    expect(relatorio.timeOriginMs).toBe(performance.timeOrigin);
    expect(relatorio.jsInicioMs).toBeLessThanOrEqual(relatorio.ttiMs);
  });

  it("montarAmostraRota conta nós do DOM e deixa o heap nulo fora do Chromium", () => {
    const documento = { getElementsByTagName: () => ({ length: 1830 }) };

    expect(montarAmostraRota("/extrato", documento, {})).toEqual({
      rota: "/extrato",
      heapJsBytes: null,
      nosDom: 1830,
    });
  });

  it("montarAmostraRota lê usedJSHeapSize quando performance.memory existe", () => {
    const documento = { getElementsByTagName: () => ({ length: 10 }) };
    const perf = { memory: { usedJSHeapSize: 41_943_040 } };

    expect(montarAmostraRota("/", documento, perf).heapJsBytes).toBe(41_943_040);
  });

  it("falha do envio vira aviso no console, nunca exceção para a tela", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    invokeCommandMock.mockRejectedValueOnce(new Error("fora do Tauri"));

    await enviarAmostraRota({ rota: "/", heapJsBytes: null, nosDom: 1 });

    expect(aviso).toHaveBeenCalledWith("[apm] apm_rota falhou", expect.any(Error));
  });
});
