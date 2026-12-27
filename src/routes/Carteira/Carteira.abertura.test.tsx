import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatCentavos } from "@/lib/format";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida, PosicaoComCotacao } from "@/types/domain";
import { Carteira } from "./Carteira";

/*
 * Abertura a frio da Carteira com o hook REAL de capacidade de aporte (scan + orçamento),
 * a cadeia que o app percorre de verdade: anos → meses → mês, mais o orçamento.
 * Baseline em 685e48c: "Defina a receita em Orçamentos" aparece por ~70 ms com receita definida,
 * o valor errado R$ 5.000,00 (receita sem descontar as contas, que ainda carregam) aparece por
 * ~30 ms e a coluna Alocação some e volta (a query nova da capacidade não tem dado).
 */

const RECEITA = 500_000;
const CONTAS_DO_MES = 120_000;
const CAPACIDADE_CERTA = RECEITA - CONTAS_DO_MES;

let ipc: { cmd: string; args?: Record<string, unknown> }[] = [];
let receitaServidor: number | null = RECEITA;

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    ipc.push({ cmd, args });
    // Cada etapa demora um pouco, como o disco real: é a janela em que o defeito aparece.
    const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
    switch (cmd) {
      case "portfolio_listar":
        return [POSICAO];
      case "calcular_sugestao_aportes": {
        const capacidade = (args?.capacidadeAporteCentavos as number | null) ?? null;
        return {
          classes: [{ classe: "Ações BR", valorAtualCentavosBrl: 1_000, atualBp: 10_000, alvoBp: 10_000, desvioBp: 0 }],
          classePrioritaria: capacidade === null ? null : "Ações BR",
          valorSugeridoCentavos: capacidade,
        };
      }
      case "scan_list_years":
        await espera(30);
        return ["2026"];
      case "scan_list_months":
        await espera(30);
        return ["SET"];
      case "scan_month":
        await espera(60);
        return [CONTA];
      case "orcamento_read":
        await espera(40);
        return { metas: {}, receitaMensalPrevista: receitaServidor };
      case "portfolio_aportado_no_mes":
        return { totalCentavos: 0, ativosSemCambio: 0 };
      default:
        return null;
    }
  }),
}));

const POSICAO: PosicaoComCotacao = {
  id: "p1",
  tipo: "acao",
  ticker: "PETR4",
  tickerGlobal: null,
  quantidadeMicros: 1_000_000,
  precoMedioCentavos: 1_000,
  moeda: "BRL",
  precoAtualCentavos: 1_000,
  valorAtualCentavos: 1_000,
  valorAtualCentavosBrl: 1_000,
  lucroPrejuizoCentavosBrl: 0,
  cotacaoObtidaEm: null,
  cotacaoFonteNome: null,
  cotacaoFonteUrl: null,
  controladoB3: false,
  valorLiquidoCentavos: null,
  irEstimadoCentavos: null,
  custodiaEstimadaCentavos: null,
  lotesLiquido: null,
};

const CONTA: ContaSaida = {
  id: "c1",
  entidadeChave: "e-c1",
  entidadeNome: "Conta c1",
  categoria: "Moradia",
  competenciaAno: "2026",
  competenciaMes: "SET",
  competenciaOrigem: "pasta",
  parcela: null,
  arquivos: [],
  valorFinal: CONTAS_DO_MES,
  previstoCentavos: null,
  vencimento: null,
  descontoValor: null,
  descontoAte: null,
  origem: "documento",
  consolidado: false,
  valoresDivergentes: false,
  confiancaBaixa: false,
  observacao: null,
  observacaoManual: null,
  statusManual: "pago",
  naoClassificado: false,
  avulso: false,
};

const naTela = (centavos: number) => formatCentavos(centavos).replace(/ /g, " ");

/** Observa o DOM durante a abertura e devolve o que apareceu de errado. */
async function abrirVigiando() {
  const aparecidos = new Set<string>();
  let alocacaoVisivel = false;
  const obs = new MutationObserver(() => {
    if (screen.queryByText(/Defina a receita em/)) aparecidos.add("mensagem-sem-receita");
    if (screen.queryByText(/Carteira na meta, nada a aportar/)) aparecidos.add("mensagem-na-meta");
    if (screen.queryByText(naTela(RECEITA))) aparecidos.add("valor-errado-sem-descontar-contas");
    const agora = screen.queryByText(/Alocação por classe/) !== null;
    if (alocacaoVisivel && !agora) aparecidos.add("alocacao-sumiu");
    alocacaoVisivel = alocacaoVisivel || agora;
  });
  obs.observe(document.body, { subtree: true, childList: true, characterData: true });
  render(
    <QueryClientProvider client={criarQueryClient()}>
      <MemoryRouter initialEntries={["/carteira"]}>
        <Carteira />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  for (let i = 0; i < 24; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  obs.disconnect();
  return aparecidos;
}

describe("Carteira: abertura com a capacidade de aporte real", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    ipc = [];
    receitaServidor = RECEITA;
  });

  it("A1: com receita definida, nunca aparece mensagem nem valor provisório e a Alocação não some", async () => {
    const aparecidos = await abrirVigiando();
    expect([...aparecidos]).toEqual([]);
    // O valor certo aparece na faixa única em «Sobra do mês».
    expect(screen.getAllByText(naTela(CAPACIDADE_CERTA)).length).toBeGreaterThanOrEqual(1);
    const sugestoes = ipc
      .filter((x) => x.cmd === "calcular_sugestao_aportes")
      .map((x) => x.args?.capacidadeAporteCentavos);
    expect(sugestoes).toEqual([null, CAPACIDADE_CERTA]);
  });

  it("A2: sem receita definida, a mensagem 'Defina a receita' aparece quando o carregamento termina", async () => {
    receitaServidor = null;
    const aparecidos = await abrirVigiando();
    expect(screen.getByText(/Defina a receita em/)).toBeInTheDocument();
    expect(aparecidos.has("valor-errado-sem-descontar-contas")).toBe(false);
  });
});
