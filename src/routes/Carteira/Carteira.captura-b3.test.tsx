// Capturas das três áreas da B3 na Carteira para conferência: só roda com `--mode captura`.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Carteira } from "./Carteira";
import { criarQueryClient } from "@/lib/queryClient";
import type {
  ClasseAlocacaoDetalhe,
  PosicaoComCotacao,
  StatusB3,
} from "@/types/domain";

const { mockData } = vi.hoisted(() => {
  const CLASSES: ClasseAlocacaoDetalhe[] = [
    { classe: "Renda Fixa", valorAtualCentavosBrl: 900_000, atualBp: 4000, alvoBp: 4000, desvioBp: 0 },
    { classe: "Ações BR", valorAtualCentavosBrl: 1_008_000, atualBp: 2500, alvoBp: 2500, desvioBp: 0 },
    { classe: "FIIs", valorAtualCentavosBrl: 126_000, atualBp: 1500, alvoBp: 1500, desvioBp: 0 },
    { classe: "Internacional", valorAtualCentavosBrl: 234_000, atualBp: 1500, alvoBp: 1500, desvioBp: 0 },
    { classe: "Cripto", valorAtualCentavosBrl: 18_000, atualBp: 500, alvoBp: 500, desvioBp: 0 },
  ];
  return {
    mockData: {
      posicoes: [] as PosicaoComCotacao[],
      sugestao: {
        classes: CLASSES,
        classePrioritaria: "Renda Fixa",
        valorSugeridoCentavos: 150_000,
      },
      statusB3: null as StatusB3 | null,
    },
  };
});

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "portfolio_listar":
        return mockData.posicoes;
      case "calcular_sugestao_aportes":
        return mockData.sugestao;
      case "portfolio_status_b3":
        return mockData.statusB3;
      case "portfolio_titulos_tesouro":
      case "portfolio_buscar_ativos":
        return [];
      default:
        return null;
    }
  }),
}));

vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => ({ capacidadeAporteCentavos: 150_000, carregando: false }),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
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

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const TAMANHOS = [
  ["1366x768-100", "1366,768", "1"],
  ["1366x768-150", "911,512", "1.5"],
] as const;

const POSICOES_12: PosicaoComCotacao[] = [
  {
    id: "p1",
    tipo: "acao",
    ticker: "ATIVO01",
    tickerGlobal: null,
    quantidadeMicros: 12_345_678,
    precoMedioCentavos: 2_155_007,
    moeda: "BRL",
    precoAtualCentavos: 2_160_007,
    valorAtualCentavos: 2_160_007,
    valorAtualCentavosBrl: 2_160_007,
    lucroPrejuizoCentavosBrl: -24_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p2",
    tipo: "acao",
    ticker: "ATIVO02",
    tickerGlobal: null,
    quantidadeMicros: 11_345_678,
    precoMedioCentavos: 1_975_007,
    moeda: "BRL",
    precoAtualCentavos: 1_980_007,
    valorAtualCentavos: 1_980_007,
    valorAtualCentavosBrl: 1_980_007,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p3",
    tipo: "acao",
    ticker: "ATIVO03",
    tickerGlobal: null,
    quantidadeMicros: 10_345_678,
    precoMedioCentavos: 1_795_007,
    moeda: "BRL",
    precoAtualCentavos: 1_800_007,
    valorAtualCentavos: 1_800_007,
    valorAtualCentavosBrl: 1_800_007,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p4",
    tipo: "acao",
    ticker: "ATIVO04",
    tickerGlobal: null,
    quantidadeMicros: 9_345_678,
    precoMedioCentavos: 1_615_007,
    moeda: "BRL",
    precoAtualCentavos: 1_620_007,
    valorAtualCentavos: 1_620_007,
    valorAtualCentavosBrl: 1_620_007,
    lucroPrejuizoCentavosBrl: -24_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p5",
    tipo: "acao",
    ticker: "ATIVO05",
    tickerGlobal: null,
    quantidadeMicros: 8_345_678,
    precoMedioCentavos: 1_435_007,
    moeda: "BRL",
    precoAtualCentavos: 1_440_007,
    valorAtualCentavos: 1_440_007,
    valorAtualCentavosBrl: 1_440_007,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p6",
    tipo: "etf_us",
    ticker: "VOO",
    tickerGlobal: null,
    quantidadeMicros: 7_345_678,
    precoMedioCentavos: 1_255_007,
    moeda: "USD",
    precoAtualCentavos: 1_260_007,
    valorAtualCentavos: 1_260_007,
    valorAtualCentavosBrl: 1_260_007,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p7",
    tipo: "bdr",
    ticker: "ATIVO07",
    tickerGlobal: "AAPL",
    quantidadeMicros: 6_345_678,
    precoMedioCentavos: 1_075_007,
    moeda: "BRL",
    precoAtualCentavos: 1_080_007,
    valorAtualCentavos: 1_080_007,
    valorAtualCentavosBrl: 1_080_007,
    lucroPrejuizoCentavosBrl: -24_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p8",
    tipo: "tesouro_direto",
    ticker: "Tesouro IPCA+ 2035",
    tickerGlobal: null,
    quantidadeMicros: 5_345_678,
    precoMedioCentavos: 895_007,
    moeda: "BRL",
    precoAtualCentavos: 900_007,
    valorAtualCentavos: 900_007,
    valorAtualCentavosBrl: 900_007,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p9",
    tipo: "fii",
    ticker: "ATIVO09",
    tickerGlobal: null,
    quantidadeMicros: 4_345_678,
    precoMedioCentavos: 715_007,
    moeda: "BRL",
    precoAtualCentavos: 720_007,
    valorAtualCentavos: 720_007,
    valorAtualCentavosBrl: 720_007,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p10",
    tipo: "etf_global",
    ticker: "ATIVO10",
    tickerGlobal: null,
    quantidadeMicros: 3_345_678,
    precoMedioCentavos: 535_007,
    moeda: "BRL",
    precoAtualCentavos: 540_007,
    valorAtualCentavos: 540_007,
    valorAtualCentavosBrl: 540_007,
    lucroPrejuizoCentavosBrl: -24_000,
    cotacaoObtidaEm: new Date(Date.now() - 4 * 60_000).toISOString(),
    cotacaoFonteNome: "Fonte de teste",
    cotacaoFonteUrl: "https://exemplo.test",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p11",
    tipo: "tesouro_direto",
    ticker: "ATIVO11",
    tickerGlobal: null,
    quantidadeMicros: 2_345_678,
    precoMedioCentavos: 355_007,
    moeda: "BRL",
    precoAtualCentavos: null,
    valorAtualCentavos: null,
    valorAtualCentavosBrl: null,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
  {
    id: "p12",
    tipo: "cripto",
    ticker: "ATIVO12",
    tickerGlobal: null,
    quantidadeMicros: 1_345_678,
    precoMedioCentavos: 175_007,
    moeda: "USD",
    precoAtualCentavos: null,
    valorAtualCentavos: null,
    valorAtualCentavosBrl: null,
    lucroPrejuizoCentavosBrl: 31_000,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  },
];

const STATUS_B3_0: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: {
    arquivoNome: "movimentacao-2026-09.xlsx",
    importadoEm: "2026-10-01T12:00:00Z",
  },
  avisoMensal: true,
  semVinculo: [],
  incompletos: [],
  rendaFixaAberta: [],
};

const STATUS_B3_1: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [
    {
      ativoChave: "sv-1",
      produtoB3: "FII TESTE",
      classeB3: "FII",
      quantidadeMicros: 100_000_000,
      custoCentavos: 10_000_00,
      sugestoes: [
        { id: "p1", ticker: "ATIVO01" },
        { id: "p2", ticker: "ATIVO02" },
      ],
    },
  ],
  incompletos: [],
  rendaFixaAberta: [],
};

const STATUS_B3_7: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [
    {
      ativoChave: "sv-1",
      produtoB3: "FII TESTE 1",
      classeB3: "FII",
      quantidadeMicros: 100_000_000,
      custoCentavos: 10_000_00,
      sugestoes: [
        { id: "p1", ticker: "ATIVO01" },
        { id: "p2", ticker: "ATIVO02" },
      ],
    },
    {
      ativoChave: "sv-2",
      produtoB3: "ACAO TESTE 2",
      classeB3: "Ação",
      quantidadeMicros: 200_000_000,
      custoCentavos: 20_000_00,
      sugestoes: [
        { id: "p2", ticker: "ATIVO02" },
        { id: "p3", ticker: "ATIVO03" },
      ],
    },
    {
      ativoChave: "sv-3",
      produtoB3: "BDR TESTE 3",
      classeB3: "BDR",
      quantidadeMicros: 50_000_000,
      custoCentavos: 5_000_00,
      sugestoes: [
        { id: "p7", ticker: "ATIVO07" },
      ],
    },
  ],
  incompletos: [
    {
      ativoChave: "inc-1",
      ativoId: "p1",
      ticker: "ATIVO01",
      faltaMicros: 500_000,
      desde: "2024-01-01",
    },
    {
      ativoChave: "inc-2",
      ativoId: "p2",
      ticker: "ATIVO02",
      faltaMicros: 1_000_000,
      desde: "2024-02-01",
    },
  ],
  rendaFixaAberta: [
    {
      ativoChave: "rf-1",
      produtoB3: "CDB BANCO ALFA 110% CDI",
      custoCentavos: 500_000,
    },
    {
      ativoChave: "rf-2",
      produtoB3: "LCI BANCO BETA 95% CDI",
      custoCentavos: 1_000_000,
    },
  ],
};

const STATUS_B3_INCOMPLETO: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [],
  incompletos: [
    {
      ativoChave: "inc-1",
      ativoId: "p1",
      ticker: "ATIVO01",
      faltaMicros: 500_000,
      desde: "2024-01-01",
    },
  ],
  rendaFixaAberta: [],
};

describe("Carteira — capturas B3", () => {
  it.skipIf(import.meta.env.MODE !== "captura")(
    "fotografa as áreas da B3 na carteira e afere medidas",
    async () => {
      const { execFileSync } = (await import("node:child_process" as string)) as {
        execFileSync: (file: string, args: readonly string[], options?: Record<string, unknown>) => unknown;
      };
      const { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } = (await import("node:fs" as string)) as {
        existsSync: (path: string) => boolean;
        mkdirSync: (path: string, options?: { recursive?: boolean }) => void;
        readdirSync: (path: string) => string[];
        rmSync: (path: string, options?: { force?: boolean; recursive?: boolean }) => void;
        writeFileSync: (path: string, data: string, encoding: string) => void;
      };
      const os = (await import("node:os" as string)) as { tmpdir: () => string };
      const path = (await import("node:path" as string)) as {
        resolve: (...paths: string[]) => string;
        join: (...paths: string[]) => string;
      };
      const { pathToFileURL } = (await import("node:url" as string)) as {
        pathToFileURL: (path: string) => URL;
      };

      const arquivosAssets = readdirSync(path.resolve("dist/assets"));
      const cssFile = arquivosAssets.find((f: string) => f.endsWith(".css"));
      if (!cssFile) {
        throw new Error("CSS não encontrado em dist/assets");
      }

      function gerarHtml(bodyContent: string, estadoNome: string) {
        return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="assets/${cssFile}">
  <style>html, body { background: #000000; margin: 0; }</style>
</head>
<body class="bg-bg text-fg">
  ${bodyContent}
  <pre id="medida"></pre>
  <script>
  (function() {
    const estado = ${JSON.stringify(estadoNome)};
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const alturaConteudo = Math.max(
      document.documentElement.scrollHeight,
      document.body.scrollHeight
    );

    const problemas = [];
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth || document.body.scrollWidth > document.body.clientWidth) {
      problemas.push("OVERFLOW-X");
    }

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let el = walker.currentNode;
    while (el) {
      if (el.tagName !== "SCRIPT" && el.tagName !== "STYLE" && el.id !== "medida" && !el.classList.contains("sr-only")) {
        if (el.children.length === 0) {
          const txt = (el.textContent || "").trim();
          if (txt.length > 0) {
            const temTruncate = el.classList.contains("truncate") || el.closest(".truncate");
            const temTitle = el.hasAttribute("title") || el.closest("[title]");
            if (!temTruncate && !temTitle) {
              if (el.scrollWidth > el.clientWidth + 1) {
                const textoCurto = txt.slice(0, 30);
                problemas.push("CORTADO " + el.tagName + " '" + textoCurto + "' " + Math.round(el.scrollWidth) + ">" + Math.round(el.clientWidth));
              }
            }
          }
        }
      }
      el = walker.nextNode();
    }

    const secao = document.querySelector('section[aria-label="Pendências da B3"]');
    let secaoPendenciasTop = null;
    let secaoPendenciasBottom = null;
    let itensDaLista = null;
    if (secao) {
      const rect = secao.getBoundingClientRect();
      secaoPendenciasTop = Math.round(rect.top);
      secaoPendenciasBottom = Math.round(rect.bottom);
      itensDaLista = secao.querySelectorAll("li").length;
    }

    const primeiraLinha = document.querySelector("tbody tr");
    const primeiraLinhaTabelaY = primeiraLinha ? Math.round(primeiraLinha.getBoundingClientRect().top) : null;

    const res = {
      vw,
      vh,
      alturaConteudo,
      problemas,
      secaoPendenciasTop,
      secaoPendenciasBottom,
      primeiraLinhaTabelaY,
      itensDaLista
    };

    document.getElementById("medida").textContent = JSON.stringify(res);
  })();
  </script>
</body>
</html>`;
      }

      // Cada estado monta a Carteira com o status da B3 dado e prepara a tela (clicar em «Resolver», abrir o diálogo...).
      async function fotografar(estadoNome: string, status: StatusB3, preparar: () => Promise<void>) {
        document.body.innerHTML = "";
        mockData.posicoes = POSICOES_12;
        mockData.statusB3 = status;
        const qc = criarQueryClient();
        const tela = render(
          <QueryClientProvider client={qc}>
            <MemoryRouter initialEntries={["/carteira"]}>
              <Carteira />
            </MemoryRouter>
          </QueryClientProvider>,
        );
        await screen.findByRole("tab", { name: /Geral/ });
        const botaoAvisos = screen.queryByRole("button", { name: /\d+ aviso/ });
        if (botaoAvisos) {
          fireEvent.click(botaoAvisos);
        }
        await preparar();
        await act(async () => {
          await new Promise((r) => setTimeout(r, 50));
        });
        const html = gerarHtml(document.body.innerHTML, estadoNome);
        tela.unmount();
        return html;
      }

      const htmls: Record<string, string> = {};
      // b3-0: sem pendência, aviso mensal e «Última importação».
      htmls["b3-0"] = await fotografar("b3-0", STATUS_B3_0, async () => {
        await screen.findByText(/Baixe a Movimentação da B3/);
      });
      // b3-1: 1 pendência, como abre (recolhida).
      htmls["b3-1"] = await fotografar("b3-1", STATUS_B3_1, async () => {
        await screen.findByText("1 ativo da B3 para resolver");
      });
      // b3-1-resolvendo: a mesma pendência depois de «Resolver».
      htmls["b3-1-resolvendo"] = await fotografar("b3-1-resolvendo", STATUS_B3_1, async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Resolver" }));
        await screen.findByText(/Achei FII TESTE na B3/);
      });
      // b3-7: 7 pendências, como abre (recolhida).
      htmls["b3-7"] = await fotografar("b3-7", STATUS_B3_7, async () => {
        await screen.findByRole("button", { name: "Resolver" });
      });
      // b3-7-resolvendo: depois de «Resolver» (3 itens e «Ver mais 4»).
      htmls["b3-7-resolvendo"] = await fotografar("b3-7-resolvendo", STATUS_B3_7, async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Resolver" }));
        await screen.findByRole("button", { name: "Ver mais 4" });
      });
      // b3-7-expandido: pior caso, tudo aberto.
      htmls["b3-7-expandido"] = await fotografar("b3-7-expandido", STATUS_B3_7, async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Resolver" }));
        fireEvent.click(await screen.findByRole("button", { name: "Ver mais 4" }));
        await screen.findByRole("button", { name: "Ver menos" });
      });
      // b3-saldo-dialogo: saldo de abertura com o alertdialog aberto.
      htmls["b3-saldo-dialogo"] = await fotografar("b3-saldo-dialogo", STATUS_B3_INCOMPLETO, async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Resolver" }));
        fireEvent.change(await screen.findByRole("textbox", { name: "Quantidade" }), { target: { value: "0,5" } });
        fireEvent.change(screen.getByRole("textbox", { name: "Valor pago" }), { target: { value: "450,00" } });
        fireEvent.click(screen.getByRole("button", { name: "Salvar saldo" }));
        await screen.findByRole("alertdialog");
      });

      const estados = Object.keys(htmls);
      // Grava arquivos HTML temporários em dist/
      for (const estadoNome of estados) {
        writeFileSync(path.resolve("dist", `captura-${estadoNome}.html`), htmls[estadoNome], "utf-8");
      }

      // Prepara pastas de saída
      const pastaSaida = path.resolve("docs/capturas/carteira/b3-depois");
      mkdirSync(pastaSaida, { recursive: true });
      const userDataDir = path.join(os.tmpdir(), "edge-captura-carteira-b3");
      mkdirSync(userDataDir, { recursive: true });

      const medidas: Record<string, Record<string, unknown>> = {};
      for (const estadoNome of estados) medidas[estadoNome] = {};

      try {
        for (const estadoNome of estados) {
          const caminhoHtml = path.resolve("dist", `captura-${estadoNome}.html`);
          const urlFile = pathToFileURL(caminhoHtml).href;

          for (const [nome, tam, escala] of TAMANHOS) {
            const saida = path.join(pastaSaida, `${estadoNome}-${nome}.png`);

            // 1. Obtém dump-dom para ler <pre id="medida">
            const dom = execFileSync(
              EDGE,
              [
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                `--user-data-dir=${userDataDir}`,
                `--window-size=${tam}`,
                `--force-device-scale-factor=${escala}`,
                "--dump-dom",
                urlFile,
              ],
              { encoding: "utf-8" },
            ) as string;

            const match = dom.match(/<pre id="medida"[^>]*>([\s\S]*?)<\/pre>/);
            if (!match) {
              throw new Error(`Tag <pre id="medida"> não encontrada no dump-dom para ${estadoNome} ${nome}`);
            }
            medidas[estadoNome][nome] = JSON.parse(match[1].trim());

            // 2. Tira o screenshot em PNG
            execFileSync(EDGE, [
              "--headless=new",
              "--disable-gpu",
              "--hide-scrollbars",
              `--user-data-dir=${userDataDir}`,
              `--window-size=${tam}`,
              `--force-device-scale-factor=${escala}`,
              `--screenshot=${saida}`,
              urlFile,
            ]);
          }
        }

        // Grava medidas.json
        writeFileSync(path.join(pastaSaida, "medidas.json"), JSON.stringify(medidas, null, 2), "utf-8");
      } finally {
        // Limpa os arquivos HTML temporários em dist/ e pasta temporária do Edge
        for (const estadoNome of estados) rmSync(path.resolve("dist", `captura-${estadoNome}.html`), { force: true });
        rmSync(userDataDir, { recursive: true, force: true });
      }

      const arquivosB3 = readdirSync(pastaSaida).filter((f: string) => f.endsWith(".png"));
      expect(arquivosB3).toHaveLength(estados.length * TAMANHOS.length);
      expect(existsSync(path.join(pastaSaida, "medidas.json"))).toBe(true);
    },
    300_000,
  );
});
