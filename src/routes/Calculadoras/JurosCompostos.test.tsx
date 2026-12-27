import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JurosCompostosEntrada, JurosCompostosResultado, TaxasReferencia } from "@/types/calculadoras";
import { JurosCompostos } from "./JurosCompostos";
import { TAXAS, responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

const SEM_TAXAS: TaxasReferencia = { cdi: null, poupanca: null, obtidoEm: "2026-09-27T11:00:00-03:00" };

/** 5 anos (inicial 5.000, aporte 500): série anual, CDI e poupança só quando a taxa veio na entrada. */
function juros(entrada: JurosCompostosEntrada): JurosCompostosResultado {
  const comCdi = entrada.cdiAnualMicroPct !== undefined;
  const comPoupanca = entrada.poupancaMensalMicroPct !== undefined;
  const serie = [0, 12, 24, 36, 48, 60].map((mes) => ({
    mes,
    aportadoCentavos: 500_000 + mes * 50_000,
    saldoCentavos: 500_000 + mes * 60_000,
    saldoRealCentavos: 500_000 + mes * 55_000,
    cdiCentavos: comCdi ? 500_000 + mes * 65_000 : null,
    poupancaCentavos: comPoupanca ? 500_000 + mes * 57_000 : null,
  }));
  const ultimo = serie[serie.length - 1];
  return {
    saldoFinalCentavos: ultimo.saldoCentavos,
    totalAportadoCentavos: ultimo.aportadoCentavos,
    totalJurosCentavos: ultimo.saldoCentavos - ultimo.aportadoCentavos,
    jurosSobreSaldoBp: 1_700,
    mesInflexao: null,
    saldoRealCentavos: ultimo.saldoRealCentavos,
    perdaInflacaoCentavos: ultimo.saldoCentavos - ultimo.saldoRealCentavos,
    saldoFinalCdiCentavos: ultimo.cdiCentavos,
    saldoFinalPoupancaCentavos: ultimo.poupancaCentavos,
    serie,
  };
}

function responder(taxas: TaxasReferencia) {
  return (comando: string, args?: { entrada: JurosCompostosEntrada }) => {
    if (comando === "taxas_referencia") return Promise.resolve(taxas);
    if (comando === "calculadora_juros_compostos") return Promise.resolve(juros(args!.entrada));
    return responderComando(comando);
  };
}

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 640, height: 224 }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderizar(taxas: TaxasReferencia) {
  invokeMock.mockImplementation(responder(taxas));
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <JurosCompostos />
    </QueryClientProvider>,
  );
}

const botao = (nome: RegExp) => screen.getByRole("button", { name: nome });
/** Taxas + conta com pausa de 150 ms + segunda conta com as taxas: folga para a suíte cheia. */
const ESPERA = { timeout: 5_000 };

describe("Juros Compostos — poupança e CDI", () => {
  it("a conta recebe as taxas oficiais em inteiros e as séries começam desligadas, com a taxa na legenda", async () => {
    renderizar(TAXAS);
    await waitFor(() => expect(botao(/Na poupança/)).toBeEnabled(), ESPERA);
    expect(invokeMock).toHaveBeenCalledWith("calculadora_juros_compostos", {
      entrada: expect.objectContaining({ cdiAnualMicroPct: 13_650_000, poupancaMensalMicroPct: 665_400 }),
    });
    expect(botao(/Na poupança.*0,6654% a\.m\. · BC 24\/09/)).toHaveAttribute("aria-pressed", "false");
    expect(botao(/No CDI \(bruto\).*13,65% a\.a\./)).toHaveAttribute("aria-pressed", "false");
    expect(botao(/^Saldo/)).toHaveAttribute("aria-pressed", "true");
    expect(botao(/Você aportou/)).toHaveAttribute("aria-pressed", "true");
    expect(botao(/Em dinheiro de hoje/)).toHaveAttribute("aria-pressed", "false");
  });

  it("ligar a poupança mostra a diferença no resultado e a fonte auditável", async () => {
    renderizar(TAXAS);
    await waitFor(() => expect(botao(/Na poupança/)).toBeEnabled(), ESPERA);
    fireEvent.click(botao(/Na poupança/));

    // Saldo final 41.000,00 − poupança 39.200,00.
    expect(screen.getByText("R$ 1.800,00 a mais que a poupança")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Ver o dado oficial/ });
    expect(link).toHaveAttribute("href", TAXAS.poupanca!.fonteUrl);
    expect(screen.getByText(/Banco Central do Brasil — SGS nº 195/)).toBeInTheDocument();
    expect(screen.queryByText(/a mais que o CDI/)).toBeNull();
  });

  it("INT2-CALC-S6: links oficiais de Poupança e CDI têm nomes acessíveis distintos (WCAG 2.4.4)", async () => {
    renderizar(TAXAS);
    await waitFor(() => expect(botao(/Na poupança/)).toBeEnabled(), ESPERA);
    fireEvent.click(botao(/Na poupança/));
    fireEvent.click(botao(/No CDI/));

    const links = screen.getAllByRole("link", { name: /Ver o dado oficial/ });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName("Ver o dado oficial (Poupança)");
    expect(links[1]).toHaveAccessibleName("Ver o dado oficial (CDI)");
  });

  it("sem rede e sem cache: poupança e CDI indisponíveis, sem zero inventado", async () => {
    renderizar(SEM_TAXAS);
    await waitFor(() => expect(botao(/Na poupança.*sem taxa hoje/)).toBeDisabled(), ESPERA);
    expect(botao(/No CDI.*sem taxa hoje/)).toBeDisabled();
    const chamadas = invokeMock.mock.calls.filter(([c]) => c === "calculadora_juros_compostos");
    for (const [, args] of chamadas) {
      expect(args.entrada).not.toHaveProperty("cdiAnualMicroPct");
      expect(args.entrada).not.toHaveProperty("poupancaMensalMicroPct");
    }
    expect(screen.queryByText(/que a poupança/)).toBeNull();
  });

  it("taxa com mais de 5 dias úteis aparece marcada como desatualizada", async () => {
    renderizar({ ...TAXAS, cdi: { ...TAXAS.cdi!, desatualizada: true } });
    await waitFor(() => expect(botao(/No CDI.*desatualizada/)).toBeEnabled(), ESPERA);
  });

  it("eixo X de 5 anos: 0a a 5a sem pular o 2º (regressão v2.9.0)", async () => {
    const { container } = renderizar(TAXAS);
    await screen.findByText("Saldo ao final", undefined, ESPERA);
    await waitFor(() => {
      const rotulos = Array.from(container.querySelectorAll("text.recharts-cartesian-axis-tick-value[orientation=bottom]"));
      expect(rotulos.map((t) => t.textContent)).toEqual(["0a", "1a", "2a", "3a", "4a", "5a"]);
    }, ESPERA);
  });
});
