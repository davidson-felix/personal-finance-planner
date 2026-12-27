// Capturas da tela de carteira para conferência: só roda com `--mode captura`.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Carteira } from "./Carteira";
import { criarQueryClient } from "@/lib/queryClient";
import type { ClasseAlocacaoDetalhe, PosicaoComCotacao } from "@/types/domain";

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
      case "portfolio_titulos_tesouro":
      case "portfolio_buscar_ativos":
        return [];
      default:
        return null;
    }
  }),
}));

vi.mock("@/hooks/useCapacidadeAporte", () => ({
  useCapacidadeAporteMesAtual: () => ({
    capacidadeAporteCentavos: 150_000,
    saldoNaContaCentavos: 150_000,
    carregando: false,
  }),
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

describe("Carteira — capturas", () => {
  it.skipIf(import.meta.env.MODE !== "captura")(
    "fotografa a tela da carteira e afere medidas",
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
      if (el.tagName !== "SCRIPT" && el.tagName !== "STYLE" && el.id !== "medida") {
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

    const res = {
      vw,
      vh,
      alturaConteudo,
      problemas
    };

    if (estado === "padrao") {
      // Teste do olhar (R6.3): as três perguntas e o botão de avisos inteiros na primeira tela, sem rolar.
      const naTela = (el) => !!el && el.getBoundingClientRect().bottom <= vh;
      const rotulo = (texto) => Array.from(document.querySelectorAll("span")).find((e) => e.textContent.trim() === texto);
      res.olhar = {
        quantoTenho: naTela(rotulo("Quanto tenho")?.parentElement),
        estouNaMeta: naTela(rotulo("Estou na meta?")?.parentElement),
        oQueFacoAgora: naTela(rotulo("O que faço agora")?.parentElement),
        avisos: naTela(document.querySelector('[aria-controls="painel-avisos-carteira"]')),
      };
      const primeiraLinha = document.querySelector("tbody tr");
      if (primeiraLinha) {
        res.primeiraLinhaY = Math.round(primeiraLinha.getBoundingClientRect().top);
        const spanRetorno = primeiraLinha.querySelector("span.whitespace-nowrap");
        if (spanRetorno) {
          const rect = spanRetorno.getBoundingClientRect();
          const comp = window.getComputedStyle(spanRetorno);
          const lh = parseFloat(comp.lineHeight) || (parseFloat(comp.fontSize) * 1.2) || 16;
          res.retornoUmaLinha = rect.height <= 1.6 * lh;
        } else {
          res.retornoUmaLinha = true;
        }
      }
    }

    document.getElementById("medida").textContent = JSON.stringify(res);
  })();
  </script>
</body>
</html>`;
      }

      // 1. Estado padrao (todos os ativos, 12 posições)
      document.body.innerHTML = "";
      mockData.posicoes = POSICOES_12;
      const qcPadrao = criarQueryClient();
      const telaPadrao = render(
        <QueryClientProvider client={qcPadrao}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Carteira />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByRole("button", { name: "Todos os ativos" });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      const htmlPadrao = gerarHtml(document.body.innerHTML, "padrao");
      telaPadrao.unmount();

      // 2. Estado vazia (sem ativos)
      document.body.innerHTML = "";
      mockData.posicoes = [];
      const qcVazia = criarQueryClient();
      const telaVazia = render(
        <QueryClientProvider client={qcVazia}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Carteira />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByText("Carteira vazia.");
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      const htmlVazia = gerarHtml(document.body.innerHTML, "vazia");
      telaVazia.unmount();

      // 3. Estado novo-ativo (diálogo Novo ativo aberto)
      document.body.innerHTML = "";
      mockData.posicoes = POSICOES_12;
      const qcNovo = criarQueryClient();
      const telaNovo = render(
        <QueryClientProvider client={qcNovo}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Carteira />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByRole("button", { name: "Todos os ativos" });
      fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Novo ativo" }));
      await screen.findByRole("heading", { name: "Novo ativo" });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      const htmlNovoAtivo = gerarHtml(document.body.innerHTML, "novo-ativo");
      telaNovo.unmount();

      // 4. Estado gaveta-metas (Metas aberta)
      document.body.innerHTML = "";
      mockData.posicoes = POSICOES_12;
      const qcMetas = criarQueryClient();
      const telaMetas = render(
        <QueryClientProvider client={qcMetas}>
          <MemoryRouter initialEntries={["/carteira"]}>
            <Carteira />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByRole("button", { name: "Todos os ativos" });
      // Desde o R2, Editar metas mora no menu ⋯ do cabeçalho.
      fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Editar metas" }));
      await screen.findByRole("button", { name: "Salvar metas" });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      const htmlGavetaMetas = gerarHtml(document.body.innerHTML, "gaveta-metas");
      telaMetas.unmount();

      // Grava arquivos HTML temporários em dist/
      writeFileSync(path.resolve("dist/captura-padrao.html"), htmlPadrao, "utf-8");
      writeFileSync(path.resolve("dist/captura-vazia.html"), htmlVazia, "utf-8");
      writeFileSync(path.resolve("dist/captura-novo-ativo.html"), htmlNovoAtivo, "utf-8");
      writeFileSync(path.resolve("dist/captura-gaveta-metas.html"), htmlGavetaMetas, "utf-8");

      // Prepara pastas de saída
      const pastaDepois = path.resolve("docs/capturas/carteira/faixa-unica");
      mkdirSync(pastaDepois, { recursive: true });
      const userDataDir = path.join(os.tmpdir(), "edge-captura-carteira");
      mkdirSync(userDataDir, { recursive: true });

      const estados = ["padrao", "vazia", "novo-ativo", "gaveta-metas"] as const;
      const medidas: Record<string, Record<string, unknown>> = {
        padrao: {},
        vazia: {},
        "novo-ativo": {},
        "gaveta-metas": {},
      };

      for (const estadoNome of estados) {
        const caminhoHtml = path.resolve("dist", `captura-${estadoNome}.html`);
        const urlFile = pathToFileURL(caminhoHtml).href;

        for (const [nome, tam, escala] of TAMANHOS) {
          const saida = path.join(pastaDepois, `${estadoNome}-${nome}.png`);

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
      writeFileSync(path.join(pastaDepois, "medidas.json"), JSON.stringify(medidas, null, 2), "utf-8");

      // Limpa os arquivos HTML temporários em dist/ e pasta temporária do Edge
      rmSync(path.resolve("dist/captura-padrao.html"), { force: true });
      rmSync(path.resolve("dist/captura-vazia.html"), { force: true });
      rmSync(path.resolve("dist/captura-novo-ativo.html"), { force: true });
      rmSync(path.resolve("dist/captura-gaveta-metas.html"), { force: true });
      rmSync(userDataDir, { recursive: true, force: true });

      const arquivosDepois = readdirSync(pastaDepois).filter((f: string) => f.endsWith(".png"));
      expect(arquivosDepois).toHaveLength(8);
      expect(existsSync(path.join(pastaDepois, "medidas.json"))).toBe(true);
    },
    180_000,
  );
});
