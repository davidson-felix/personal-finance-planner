import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import { DetalheFonte } from "@/components/AuditoriaFonte";
import { Carteira } from "./Carteira";

const { readFileSync } = (await import("node:fs" as string)) as {
  readFileSync(caminho: URL, codificacao: "utf8"): string;
};
const lerFonte = (relativo: string) => readFileSync(new URL(relativo, import.meta.url), "utf8");

const { invokeCommandMock, capacidadeAporteMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  capacidadeAporteMock: vi.fn(() => ({ capacidadeAporteCentavos: 50_000, carregando: false })),
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => capacidadeAporteMock(),
}));

if (typeof ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

const CLASSES = [
  { classe: "Renda Fixa", valorAtualCentavosBrl: 100, atualBp: 2000, alvoBp: 2000, desvioBp: 0 },
  { classe: "Ações BR", valorAtualCentavosBrl: 100, atualBp: 3000, alvoBp: 3000, desvioBp: 0 },
];
const SUGESTAO = { classes: CLASSES, classePrioritaria: "Ações BR", valorSugeridoCentavos: 50_000 };

function posicao(ticker: string, extra: Partial<PosicaoComCotacao> = {}): PosicaoComCotacao {
  return {
    id: ticker,
    tipo: "acao",
    ticker,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: 1_000,
    moeda: "BRL",
    precoAtualCentavos: 1_000,
    valorAtualCentavos: 1_000,
    valorAtualCentavosBrl: 1_000,
    lucroPrejuizoCentavosBrl: 100,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
    ...extra,
  };
}

function renderizar(posicoes: PosicaoComCotacao[], rota = "/carteira") {
  invokeCommandMock.mockImplementation(async (cmd: string) => {
    if (cmd === "portfolio_listar") return posicoes;
    if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
    return null;
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(["portfolio"], posicoes);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[rota]}>
        <Carteira />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Carteira — layout, enxugamento e tokens de contraste (U7 e U8)", () => {
  beforeEach(() => {
    localStorage.clear();
    capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 50_000, carregando: false });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "portfolio_listar") return [posicao("PETR4")];
      if (cmd === "calcular_sugestao_aportes") return SUGESTAO;
      return null;
    });
  });

  // 1. U7 · Aba Geral sem linha Total no rodapé, classe filtrada com rodapé de subtotal e fatia
  it("(a) U7 · todos os ativos sem linha Total no rodapé e classe com subtotal e fatia", async () => {
    // Todos os ativos (sem filtro)
    const { unmount } = renderizar([posicao("PETR4")]);
    await screen.findByText("PETR4");
    expect(screen.queryByText("Total")).not.toBeInTheDocument();
    unmount();

    // Classe Ações BR filtrada
    renderizar([posicao("PETR4")], "/carteira?classe=acoes-br");
    await screen.findByText("PETR4");
    expect(screen.getByText("Total")).toBeInTheDocument();
  });

  // 2. U7 · Retorno com whitespace-nowrap
  it("(b) U7 · Retorno tem whitespace-nowrap para não quebrar a 150%", () => {
    const fonteTabela = lerFonte("./TabelaPosicoes.tsx");
    expect(fonteTabela).toMatch(/Retorno[\s\S]*?whitespace-nowrap/);
  });

  // 3. U7 · Cabeçalho da coluna Ações sem w-28
  it("(c) U7 · cabeçalho da coluna Ações não ocupa w-28 desnecessária", () => {
    const fonteTabela = lerFonte("./TabelaPosicoes.tsx");
    expect(fonteTabela).not.toMatch(/TableHead[^>]*w-28/);
  });

  // 5. U8 · TabelaPosicoes sem @max-[56rem] e com @max-tabela:
  it("(e) U8 · TabelaPosicoes substitui @max-[56rem] solto por token @max-tabela:", () => {
    const fonteTabela = lerFonte("./TabelaPosicoes.tsx");
    expect(fonteTabela).not.toContain("@max-[56rem]");
    expect(fonteTabela).toContain("@max-tabela:");
  });

  // 6. U8 · "—" sem valor com text-fg-muted e sr-only sem cotação
  it("(f) U8 · traço sem cotação tem text-fg-muted e sr-only explicativo", async () => {
    renderizar([posicao("PETR4", { precoAtualCentavos: null })]);
    await screen.findByText("Quanto tenho");
    await screen.findByText("PETR4");
    // Abre o detalhe para inspecionar preço atual e líquido
    const btnTicker = screen.getByRole("button", { name: "PETR4" });
    fireEvent.click(btnTicker);
    // O detalhe aberto também escreve «sem cotação» à vista (B-CAR-1); o do traço continua só para leitor de tela.
    const avisos = screen.getAllByText("sem cotação");
    expect(avisos.filter((aviso) => aviso.classList.contains("sr-only"))).toHaveLength(1);
    expect(avisos.filter((aviso) => !aviso.classList.contains("sr-only"))).toHaveLength(1);
    // preço atual e líquido (B3) mostram traço na tabela: os dois seguem a regra de contraste
    const tracos = within(screen.getByRole("table")).getAllByText("—");
    expect(tracos.length).toBeGreaterThanOrEqual(1);
    for (const traco of tracos) {
      expect(traco.className).toContain("text-fg-muted");
      expect(traco.className).not.toContain("text-fg-subtle");
    }
  });

  // 7. U8 · AuditoriaFonte sem text-fg-subtle no "Consultado em"
  it("(g) U8 · AuditoriaFonte usa text-fg-muted no Consultado em", () => {
    render(
      <DetalheFonte
        fonteNome="B3"
        fonteUrl="https://b3.com.br"
        obtidoEm="2026-10-12T12:00:00Z"
      />,
    );
    const consultado = screen.getByText(/Consultado em/);
    expect(consultado.className).toContain("text-fg-muted");
    expect(consultado.className).not.toContain("text-fg-subtle");
  });

  describe("faixa de cima enxuta (U7, meta y ≤ 260)", () => {
    // (f) R7 · Cabeçalho vem antes da faixa de resumo (decisão de 14/11/2026: modelo 2 em faixa única substitui os 3 cartões de TresPerguntas)
    it("(f) R7 · Cabeçalho vem antes da faixa de resumo", async () => {
      renderizar([posicao("PETR4")]);
      const cabecalho = await screen.findByRole("heading", { name: "Carteira" });
      const cartaoQuantoTenho = screen.getByText("Quanto tenho");

      expect(cabecalho.compareDocumentPosition(cartaoQuantoTenho) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe("modelo 2 · faixa única (decisão de 14/11/2026)", () => {
    // decisão V-CAR-1 de 14/11/2026: um único elemento com a classe text-3xl na tela
    it("V-CAR-1 · um único elemento com a classe text-3xl na tela", async () => {
      const { container } = renderizar([posicao("PETR4")]);
      await screen.findByText("Quanto tenho");
      const elementos3xl = container.querySelectorAll(".text-3xl");
      expect(elementos3xl).toHaveLength(1);
    });

    // decisão V-CAR-3 de 14/11/2026: exatamente 1 botão cta com sobra maior que zero e 0 sem sobra
    it("V-CAR-3 · exatamente 1 botão cta com sobra maior que zero e 0 sem sobra", async () => {
      // com sobra > 0 (capacidade padrão do mock: 50_000 centavos)
      const { container, unmount } = renderizar([posicao("PETR4")]);
      await screen.findByText("Quanto tenho");
      await screen.findByRole("button", { name: /Registrar aporte/ });
      const botoesCtaComSobra = container.querySelectorAll(".bg-cta");
      expect(botoesCtaComSobra).toHaveLength(1);
      unmount();

      // sem sobra (capacidade zero)
      capacidadeAporteMock.mockReturnValue({ capacidadeAporteCentavos: 0, carregando: false });
      const { container: containerSemSobra } = renderizar([posicao("PETR4")]);
      await screen.findByText("Quanto tenho");
      const botoesCtaSemSobra = containerSemSobra.querySelectorAll(".bg-cta");
      expect(botoesCtaSemSobra).toHaveLength(0);
    });

    // decisão V-CAR-12 de 14/11/2026: a faixa contém Quanto tenho e Sobra do mês nessa ordem
    it("V-CAR-12 · a faixa contém Quanto tenho e Sobra do mês nessa ordem", async () => {
      renderizar([posicao("PETR4")]);
      const quantoTenho = await screen.findByText("Quanto tenho");
      const sobraDoMes = screen.getByText("Sobra do mês");
      expect(quantoTenho.compareDocumentPosition(sobraDoMes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    // decisão V-CAR-8 de 14/11/2026: não existe o cartão Estou na meta
    it("V-CAR-8 · não existe o cartão Estou na meta", async () => {
      renderizar([posicao("PETR4")]);
      await screen.findByText("Quanto tenho");
      expect(screen.queryByText(/Estou na meta/)).not.toBeInTheDocument();
    });

    // decisão V-CAR-4 e V-CAR-6 de 14/11/2026: nenhum hex (#) nem valor entre colchetes em px nos arquivos FaixaResumo.tsx, AvisosCarteira.tsx, BarraAlocacao.tsx e TabelaPosicoes.tsx
    it("V-CAR-4/6 · nenhum hex nem px solto nos arquivos FaixaResumo.tsx, AvisosCarteira.tsx, BarraAlocacao.tsx e TabelaPosicoes.tsx", () => {
      const fonteFaixa = lerFonte("./FaixaResumo.tsx");
      const fonteAvisos = lerFonte("./AvisosCarteira.tsx");
      const fonteBarra = lerFonte("./BarraAlocacao.tsx");
      const fonteTabela = lerFonte("./TabelaPosicoes.tsx");
      expect(fonteFaixa).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(fonteAvisos).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(fonteBarra).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(fonteTabela).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(fonteFaixa).not.toMatch(/\[\d+px\]/);
      expect(fonteAvisos).not.toMatch(/\[\d+px\]/);
      expect(fonteBarra).not.toMatch(/\[\d+px\]/);
      expect(fonteTabela).not.toMatch(/\[\d+px\]/);
    });

    // decisão V-CAR-4/5/6/11 de 14/11/2026: sem rounded-lg, text-destructive nem gap-[2px] nos arquivos da carteira
    it("V-CAR-4/5/6/11 · sem rounded-lg, text-destructive nem gap-[2px] nos arquivos da carteira", () => {
      const arquivos = [
        lerFonte("./AvisosCarteira.tsx"),
        lerFonte("./BarraAlocacao.tsx"),
        lerFonte("./TabelaPosicoes.tsx"),
        lerFonte("./FaixaResumo.tsx"),
      ];
      for (const fonte of arquivos) {
        expect(fonte).not.toContain("rounded-lg");
        expect(fonte).not.toContain("text-destructive");
        expect(fonte).not.toContain("gap-[2px]");
      }
    });
  });
});
