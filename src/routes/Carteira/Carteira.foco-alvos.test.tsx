import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn() }));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    error: vi.fn(),
  },
}));

import type {
  ClasseAlocacaoDetalhe,
  PendenciaIncompleto,
  PendenciaSemVinculo,
  PosicaoComCotacao,
  StatusB3,
  TipoAtivo,
} from "@/types/domain";
import { BarraAlocacao } from "./BarraAlocacao";
import { PainelAvisosCarteira } from "./AvisosCarteira";
import { PendenciasB3 } from "./PendenciasB3";
import { TabelaPosicoes } from "./TabelaPosicoes";

const classe = (nome: string, atualBp: number): ClasseAlocacaoDetalhe => ({
  classe: nome,
  valorAtualCentavosBrl: atualBp > 0 ? 100_00 : 0,
  atualBp,
  alvoBp: 2_500,
  desvioBp: atualBp - 2_500,
});

const statusVazio: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [],
  incompletos: [],
  rendaFixaAberta: [],
};

const pendenciaIpca: PendenciaSemVinculo = {
  ativoChave: "TESOURO IPCA+ 2050",
  produtoB3: "Tesouro IPCA+ 2050",
  classeB3: "tesouro",
  quantidadeMicros: 2_500_000,
  custoCentavos: 27_785,
  sugestoes: [{ id: "id-1", ticker: "Tesouro IPCA+ 2050" }],
};

const incompletoSelic: PendenciaIncompleto = {
  ativoChave: "TESOURO SELIC 2029",
  ativoId: "id-selic",
  ticker: "Tesouro Selic 2029",
  faltaMicros: 500_000,
  desde: "2026-05-10",
};

function criarPosicao(
  ticker: string,
  tipo: TipoAtivo,
  valorBrl: number | null,
): PosicaoComCotacao {
  return {
    id: ticker,
    tipo,
    ticker,
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: valorBrl ?? 10_000,
    moeda: "BRL",
    precoAtualCentavos: valorBrl,
    valorAtualCentavos: valorBrl,
    valorAtualCentavosBrl: valorBrl,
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
}

describe("Carteira — foco visível e alvos de 24 px (I-CAR-6 e I-CAR-11)", () => {
  // O guardião trava os nomes das classes de foco e de altura mínima e não mede pixel nem o foco real.
  // min-h-6 em elementos que já têm h-8 é redundante de propósito (piso de 24 px se a altura fixa sair).
  // decisão I-CAR-6/I-CAR-11 de 14/11/2026: botão de legenda de uma classe com anel de foco ring-cta/60 e altura mínima de 24px (min-h-6)
  it("botão de legenda de classe tem classes de foco e altura mínima", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada={null}
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const botaoLegenda = screen.getByRole("button", { name: /Renda Fixa/ });
    expect(botaoLegenda).toHaveClass("focus-visible:ring-2");
    expect(botaoLegenda).toHaveClass("focus-visible:ring-cta/60");
    expect(botaoLegenda).toHaveClass("min-h-6");
  });

  // decisão I-CAR-6/I-CAR-11 de 14/11/2026: botão Ver todas com anel de foco ring-cta/60 e altura mínima de 24px (min-h-6)
  it("botão Ver todas tem classes de foco e altura mínima", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <BarraAlocacao
          classes={[classe("Renda Fixa", 6_000), classe("Ações BR", 4_000)]}
          carregandoAlocacao={false}
          classeSelecionada="Renda Fixa"
          onSelecionarClasse={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const botaoVerTodas = screen.getByRole("button", { name: "Ver todas" });
    expect(botaoVerTodas).toHaveClass("focus-visible:ring-2");
    expect(botaoVerTodas).toHaveClass("focus-visible:ring-cta/60");
    expect(botaoVerTodas).toHaveClass("min-h-6");
  });

  // decisão I-CAR-6/I-CAR-11 de 14/11/2026: select de vínculo B3 com anel de foco ring-cta/60 e altura mínima de 24px (min-h-6)
  it("combobox É qual destes? tem classes de foco e altura mínima", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <PendenciasB3
          status={{ ...statusVazio, semVinculo: [pendenciaIpca] }}
        />
      </QueryClientProvider>,
    );

    const combobox = screen.getByRole("combobox", { name: "É qual destes?" });
    expect(combobox).toHaveClass("focus-visible:ring-2");
    expect(combobox).toHaveClass("focus-visible:ring-cta/60");
    expect(combobox).toHaveClass("min-h-6");
  });

  // decisão I-CAR-6/I-CAR-11 de 14/11/2026: input de Quantidade de pendência B3 com anel de foco ring-cta/60 e altura mínima de 24px (min-h-6)
  it("textbox Quantidade tem classes de foco e altura mínima", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <PendenciasB3
          status={{ ...statusVazio, incompletos: [incompletoSelic] }}
        />
      </QueryClientProvider>,
    );

    const inputQtd = screen.getByRole("textbox", { name: "Quantidade" });
    expect(inputQtd).toHaveClass("focus-visible:ring-2");
    expect(inputQtd).toHaveClass("focus-visible:ring-cta/60");
    expect(inputQtd).toHaveClass("min-h-6");
  });

  // decisão I-CAR-6/I-CAR-11 de 14/11/2026: input de Valor pago de pendência B3 com anel de foco ring-cta/60 e altura mínima de 24px (min-h-6)
  it("textbox Valor pago tem classes de foco e altura mínima", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <PendenciasB3
          status={{ ...statusVazio, incompletos: [incompletoSelic] }}
        />
      </QueryClientProvider>,
    );

    const inputValor = screen.getByRole("textbox", { name: "Valor pago" });
    expect(inputValor).toHaveClass("focus-visible:ring-2");
    expect(inputValor).toHaveClass("focus-visible:ring-cta/60");
    expect(inputValor).toHaveClass("min-h-6");
  });

  // decisão I-CAR-6/I-CAR-11 de 14/11/2026: botão do ticker da tabela com anel de foco ring-cta/60 e altura mínima de 24px (min-h-6)
  it("botão do ticker tem classes de foco e altura mínima", () => {
    render(
      <TabelaPosicoes
        posicoes={[criarPosicao("PETR4", "acao", 50_000)]}
        mostrarTotal={false}
        onEditar={vi.fn()}
        onVender={vi.fn()}
      />,
    );

    const botaoTicker = screen.getByRole("button", { name: "PETR4" });
    expect(botaoTicker).toHaveClass("focus-visible:ring-2");
    expect(botaoTicker).toHaveClass("focus-visible:ring-cta/60");
    expect(botaoTicker).toHaveClass("min-h-6");
  });

  it("INT-CAR-P8 · botão do arquivo da última importação B3 tem anel de foco visível", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <PainelAvisosCarteira
          avisos={[]}
          statusB3={{
            ...statusVazio,
            ultimaImportacao: { arquivoNome: "movimentacao.xlsx", importadoEm: "2026-10-25T14:30:00Z" },
          }}
          onAtualizarCotacoes={vi.fn()}
          atualizandoCotacoes={false}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const botaoArquivo = screen.getByRole("button", { name: "movimentacao.xlsx" });
    expect(botaoArquivo).toHaveClass("rounded-xs");
    expect(botaoArquivo).toHaveClass("focus-visible:outline-none");
    expect(botaoArquivo).toHaveClass("focus-visible:ring-2");
    expect(botaoArquivo).toHaveClass("focus-visible:ring-cta/60");
  });
});
