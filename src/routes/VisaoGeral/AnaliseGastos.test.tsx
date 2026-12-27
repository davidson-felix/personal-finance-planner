import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida, GastoMensal, PontoEvolucao } from "@/types/domain";
import { AnaliseGastos } from "./AnaliseGastos";
import { DockIntermediario } from "./DockIntermediario";
import * as orcamentoLib from "@/lib/orcamento";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => invokeCommandMock.mockReset());

function conta(id: string, categoria: string, valorFinal: number): ContaSaida {
  return {
    id, entidadeChave: null, entidadeNome: id, categoria, competenciaAno: "2026", competenciaMes: "OUT",
    competenciaOrigem: "pasta", parcela: null, arquivos: [], valorFinal, previstoCentavos: null, vencimento: "2026-10-05",
    descontoValor: null, descontoAte: null, origem: null, consolidado: false,
    valoresDivergentes: false, confiancaBaixa: false, observacao: null, observacaoManual: null, statusManual: null,
    naoClassificado: false, avulso: false,
  };
}

const HISTORICO: GastoMensal[] = [
  { ano: "2026", mes: "AGO", totalCentavos: 1000_00 },
  { ano: "2026", mes: "SET", totalCentavos: 1300_00 },
  { ano: "2026", mes: "OUT", totalCentavos: 900_00 },
];
const EVOLUCAO: PontoEvolucao[] = [
  { data: "2026-08-31", valorCentavosBrl: 171_100_00 },
  { data: "2026-09-30", valorCentavosBrl: 173_900_00 },
  { data: "2026-10-27", valorCentavosBrl: 184_300_00 },
];

function renderAnalise({
  historico = HISTORICO,
  evolucao = EVOLUCAO,
  aoFecharAnalise,
}: {
  historico?: GastoMensal[];
  evolucao?: PontoEvolucao[];
  aoFecharAnalise?: () => void;
} = {}) {
  invokeCommandMock.mockImplementation((comando: string) =>
    Promise.resolve(comando === "migracao_historico_gastos_mensais" ? historico : evolucao),
  );
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <AnaliseGastos
        contas={[conta("Cartão", "Cartão", 2140_00), conta("Aluguel", "Moradia", 2400_00)]}
        metas={{ Cartão: 2000_00, Moradia: 2400_00 }}
        ano="2026"
        mes="OUT"
        mediaGasto={1000_00}
        aoFecharAnalise={aoFecharAnalise}
      />
    </QueryClientProvider>,
  );
}

describe("AnaliseGastos (A2 Análise Sóbria)", { timeout: 20_000 }, () => {
  it("renderiza as três abas sublinhadas A2 com os resumos reais quando carregados", async () => {
    renderAnalise();
    const tabGasto = screen.getByRole("tab", { name: /^Gasto/ });
    const tabMetas = screen.getByRole("tab", { name: /^Metas/ });
    const tabPatrimonio = screen.getByRole("tab", { name: /^Patrimônio/ });

    expect(tabGasto).toHaveAttribute("aria-selected", "true");
    await vi.waitFor(() => expect(tabGasto).toHaveTextContent(/Gasto · R\$\s?900,00/));
    expect(tabMetas).toHaveTextContent(/Metas · 1 acima/);
    await vi.waitFor(() => expect(tabPatrimonio).toHaveTextContent(/Patrimônio · \+7,7%/));
    expect(screen.queryByText(/184\.300/)).toBeNull();
  });

  it("nas abas, assunto sem dado omite o resumo em vez de inventar número", async () => {
    renderAnalise({ historico: [], evolucao: [] });
    await vi.waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("tab", { name: "Gasto" })).toHaveTextContent("Gasto");
    expect(screen.getByRole("tab", { name: "Metas · 1 acima" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Patrimônio" })).toHaveTextContent("Patrimônio");
  });

  it("gráfico de barras sóbrio: linha de média tracejada e coral só no pico acima da média", async () => {
    renderAnalise();
    const svg = await screen.findByRole("img", { name: "Gasto mensal sóbrio" });
    const mediaLine = svg.querySelector("line[stroke-dasharray='3 3']");
    expect(mediaLine).not.toBeNull();
    expect(svg).toHaveTextContent("média");

    const rects = Array.from(svg.querySelectorAll("rect"));
    expect(rects).toHaveLength(3);
    // AGO (1000) base, SET (1300) pico acima da média (coral), OUT (900) atual
    expect(rects[0]).toHaveAttribute("fill", "rgba(255, 255, 255, 0.20)");
    expect(rects[1]).toHaveAttribute("fill", "var(--color-coral-sobria)");
    expect(rects[2]).toHaveAttribute("fill", "rgba(255, 255, 255, 0.46)");
  });

  it("réguas de metas: coral só acima de 100% e traço da meta em 76.9%", async () => {
    const user = userEvent.setup();
    renderAnalise();
    await user.click(screen.getByRole("tab", { name: /^Metas/ }));

    const painel = screen.getByRole("tabpanel", { name: /^Metas/ });
    expect(painel).toHaveTextContent("Cartão");
    expect(painel).toHaveTextContent("Moradia");

    const marcadoresMeta = Array.from(painel.querySelectorAll("[style*='left: 76.9%']"));
    expect(marcadoresMeta.length).toBe(2);

    const barras = Array.from(painel.querySelectorAll("[style*='background-color']"));
    expect(barras[0]).toHaveStyle({ backgroundColor: "var(--color-coral-sobria)" });
    expect(barras[1]).toHaveStyle({ backgroundColor: "rgba(255, 255, 255, 0.42)" });
  });

  it("gráfico de patrimônio usa --color-pos-sobria na linha e área suave, sem expor valor em R$", async () => {
    const user = userEvent.setup();
    renderAnalise();
    await user.click(screen.getByRole("tab", { name: /^Patrimônio/ }));

    const svg = await screen.findByRole("img", { name: "Evolução patrimonial" });
    const caminhos = svg.querySelectorAll("path");
    expect(caminhos[0]).toHaveAttribute("fill", "rgba(107, 184, 156, 0.08)");
    expect(caminhos[1]).toHaveAttribute("stroke", "var(--color-pos-sobria)");
    expect(svg.querySelector("circle")).toHaveAttribute("fill", "var(--color-pos-sobria)");
    expect(screen.queryByText(/184\.300/)).toBeNull();
  });

  it("botão «Detalhar tabela» abre .tabela-panel para a aba ativa e trocar aba fecha a tabela", async () => {
    const user = userEvent.setup();
    renderAnalise();

    const btnDetalhar = await screen.findByRole("button", { name: "Detalhar tabela" });
    await user.click(btnDetalhar);

    expect(btnDetalhar).toHaveAttribute("aria-expanded", "true");
    const tabelaGastos = screen.getByRole("table", { name: "Detalhamento por mês" });
    expect(within(tabelaGastos).getAllByRole("row")[1]).toHaveTextContent(/Out.*previsto.*900,00.*−10%/);

    await user.click(screen.getByRole("tab", { name: /^Metas/ }));
    expect(screen.queryByRole("table")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Detalhar tabela" }));
    expect(screen.getByRole("table", { name: "Metas por categoria" })).toHaveTextContent(/Cartão.*\+7%/);
  });

  it("Esc fecha .tabela-panel e devolve o foco ao «Detalhar tabela»; sem tabela aberta chama aoFecharAnalise", async () => {
    const user = userEvent.setup();
    const aoFecharAnalise = vi.fn();
    renderAnalise({ aoFecharAnalise });

    const btnDetalhar = await screen.findByRole("button", { name: "Detalhar tabela" });
    await user.click(btnDetalhar);
    expect(screen.getByRole("table")).toBeInTheDocument();

    const btnFechar = screen.getByRole("button", { name: /^Fechar/ });
    btnFechar.focus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("table")).toBeNull();
    expect(btnDetalhar).toHaveFocus();
    expect(aoFecharAnalise).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(aoFecharAnalise).toHaveBeenCalledTimes(1);
  });

  it("navegação por teclado nas abas (ArrowRight / ArrowLeft)", async () => {
    const user = userEvent.setup();
    renderAnalise();

    const tabGasto = screen.getByRole("tab", { name: /^Gasto/ });
    const tabMetas = screen.getByRole("tab", { name: /^Metas/ });
    const tabPatrimonio = screen.getByRole("tab", { name: /^Patrimônio/ });

    tabGasto.focus();
    await user.keyboard("{ArrowRight}");
    expect(tabMetas).toHaveFocus();
    expect(tabMetas).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowRight}");
    expect(tabPatrimonio).toHaveFocus();
    expect(tabPatrimonio).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowLeft}");
    expect(tabMetas).toHaveFocus();
  });

  it("a tabela do patrimônio esconde os valores até pedir e mantém scope=col e aria-hidden nos ícones", async () => {
    const user = userEvent.setup();
    renderAnalise();
    await user.click(await screen.findByRole("tab", { name: /^Patrimônio/ }));
    await user.click(await screen.findByRole("button", { name: "Detalhar tabela" }));

    const tabela = screen.getByRole("table", { name: "Evolução patrimonial" });
    expect(tabela).toHaveTextContent(/Out.*\+6,0%.*escondido/);
    expect(tabela).not.toHaveTextContent("184.300");

    for (const th of screen.getAllByRole("columnheader")) {
      expect(th).toHaveAttribute("scope", "col");
    }

    const btnMostrar = screen.getByRole("button", { name: "Mostrar valores" });
    expect(btnMostrar.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    await user.click(btnMostrar);
    expect(tabela).toHaveTextContent("184.300,00");

    const btnEsconder = screen.getByRole("button", { name: "Esconder valores" });
    expect(btnEsconder.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("sem histórico ou evolução, oferece ações de 1 clique em vez de tabela vazia", async () => {
    const user = userEvent.setup();
    renderAnalise({ historico: [], evolucao: [] });
    expect(await screen.findByRole("button", { name: /Materializar histórico agora/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Detalhar tabela" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: /^Patrimônio/ }));
    expect(await screen.findByRole("button", { name: /Atualizar cotações/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Detalhar tabela" })).toBeNull();
  });

  it("erro no histórico de gastos mostra aviso e Tentar de novo e recupera", async () => {
    const user = userEvent.setup();
    let falharHistorico = true;
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "migracao_historico_gastos_mensais") {
        return falharHistorico ? Promise.reject(new Error("falha historico")) : Promise.resolve(HISTORICO);
      }
      return Promise.resolve(EVOLUCAO);
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <AnaliseGastos
          contas={[conta("Cartão", "Cartão", 2140_00)]}
          metas={{ Cartão: 2000_00 }}
          totaisAno={{ OUT: { total: 900_00, contas: 1, pendentes: 0, porCategoria: {} } }}
          ano="2026"
          mes="OUT"
          mediaGasto={1000_00}
        />
      </QueryClientProvider>,
    );

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(/Não foi possível carregar o histórico de gastos/i);
    const btnTentar = screen.getByRole("button", { name: "Tentar de novo" });
    expect(alerta).not.toContainElement(btnTentar);
    expect(screen.queryByText("Sem histórico de gastos.")).toBeNull();

    falharHistorico = false;
    await user.click(btnTentar);

    expect(await screen.findByRole("img", { name: "Gasto mensal sóbrio" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("erro na evolução patrimonial mostra aviso e Tentar de novo e recupera", async () => {
    const user = userEvent.setup();
    let falharEvolucao = true;
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "portfolio_evolucao_patrimonial") {
        return falharEvolucao ? Promise.reject(new Error("falha evolucao")) : Promise.resolve(EVOLUCAO);
      }
      return Promise.resolve(HISTORICO);
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <AnaliseGastos
          contas={[conta("Cartão", "Cartão", 2140_00)]}
          metas={{ Cartão: 2000_00 }}
          ano="2026"
          mes="OUT"
          mediaGasto={1000_00}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("tab", { name: /^Patrimônio/ }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(/Não foi possível carregar a evolução patrimonial/i);
    const btnTentar = screen.getByRole("button", { name: "Tentar de novo" });
    expect(alerta).not.toContainElement(btnTentar);

    falharEvolucao = false;
    await user.click(btnTentar);

    expect(await screen.findByRole("img", { name: "Evolução patrimonial" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("(INT-VG-M5) Carregando… usa role=status e aria-busy=true e trava refetch concorrente", async () => {
    const user = userEvent.setup();
    let chamadasHist = 0;
    let resolverHist: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "migracao_historico_gastos_mensais") {
        chamadasHist++;
        if (chamadasHist === 1) return Promise.reject(new Error("falha historico"));
        return new Promise((r) => (resolverHist = r));
      }
      return Promise.resolve(EVOLUCAO);
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <AnaliseGastos
          contas={[conta("Cartão", "Cartão", 2140_00)]}
          metas={{ Cartão: 2000_00 }}
          ano="2026"
          mes="OUT"
          mediaGasto={1000_00}
        />
      </QueryClientProvider>,
    );

    const btnTentar = await screen.findByRole("button", { name: "Tentar de novo" });
    await user.click(btnTentar);

    await vi.waitFor(() => {
      expect(btnTentar).toHaveAttribute("aria-disabled", "true");
      expect(btnTentar).toHaveAttribute("aria-busy", "true");
    });
    await user.click(btnTentar);
    expect(chamadasHist).toBe(2);

    resolverHist(HISTORICO);
    expect(await screen.findByRole("img", { name: "Gasto mensal sóbrio" })).toBeInTheDocument();
  });

  it("(INT-VG-M5b) estado inicial carregando usa role=status e aria-busy=true", () => {
    invokeCommandMock.mockImplementation(() => new Promise(() => {}));
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <AnaliseGastos
          contas={[conta("Cartão", "Cartão", 2140_00)]}
          metas={{ Cartão: 2000_00 }}
          ano="2026"
          mes="OUT"
          mediaGasto={1000_00}
        />
      </QueryClientProvider>,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Carregando…");
    expect(status).toHaveAttribute("aria-busy", "true");
  });

  it("DockIntermediario calcula comparativoOrcamento uma única vez mesmo com a gaveta Análise aberta", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(orcamentoLib, "comparativoOrcamento");
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "caixa_pendentes") return Promise.resolve([]);
      if (comando === "migracao_historico_gastos_mensais") return Promise.resolve(HISTORICO);
      return Promise.resolve(EVOLUCAO);
    });
    const contas = [conta("Cartão", "Cartão", 2140_00), conta("Aluguel", "Moradia", 2400_00)];
    const metas = { Cartão: 2000_00, Moradia: 2400_00 };
    const hoje = new Date(2026, 9, 15);
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <DockIntermediario
          sobraCentavos={1000_00}
          mostrarProximas={false}
          depois={[]}
          pagas={0}
          total={2}
          hoje={hoje}
          aoPriorizar={() => {}}
          mostrarAnalise
          analises={{ contas, metas, ano: "2026", mes: "OUT", mediaGasto: 1000_00, hoje }}
        />
      </QueryClientProvider>,
    );

    const btnAnalise = screen.getByRole("button", { name: /^Análise · / });
    await user.click(btnAnalise);
    await screen.findByRole("tab", { name: /^Gasto/ });

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("AnaliseGastos reutiliza prop categorias sem chamar comparativoOrcamento", () => {
    const spy = vi.spyOn(orcamentoLib, "comparativoOrcamento");
    invokeCommandMock.mockImplementation((comando: string) =>
      Promise.resolve(comando === "migracao_historico_gastos_mensais" ? HISTORICO : EVOLUCAO),
    );
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <AnaliseGastos
          contas={[conta("Cartão", "Cartão", 2140_00)]}
          metas={{ Cartão: 2000_00 }}
          categorias={[
            { categoria: "Cartão", gastoCentavos: 2140_00, metaCentavos: 2000_00, pct: 7, acima: true, semaforo: "vermelho" },
          ]}
          ano="2026"
          mes="OUT"
          mediaGasto={1000_00}
          hoje={new Date(2026, 9, 15)}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("tab", { name: "Metas · 1 acima" })).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
