// Capturas da Visão Geral redesenhada para conferência: só roda com `--mode captura`.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { VisaoGeral } from "./VisaoGeral";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida, TotalMes } from "@/types/domain";

const { mockData } = vi.hoisted(() => ({ mockData: { contas: [] as ContaSaida[] } }));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => {}) }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["SET"];
      case "scan_visao_geral": {
        // O gráfico de gasto do ano corrente sai destes totais (meses com alguma conta paga).
        const total = mockData.contas.reduce((soma, c) => soma + (c.valorFinal ?? 0), 0);
        const pendentes = mockData.contas.filter((c) => c.statusManual !== "pago").length;
        const totais: Record<string, TotalMes> = { SET: { total, pendentes, contas: mockData.contas.length, porCategoria: {} } };
        ["MAR", "ABR", "MAI", "JUN", "JUL", "AGO"].forEach((m, i) => {
          totais[m] = { total: [2_310_00, 2_680_00, 2_150_00, 2_410_00, 2_900_00, 2_380_00][i], pendentes: 0, contas: 7, porCategoria: {} };
        });
        return JSON.parse(JSON.stringify({ contasDoMes: mockData.contas, totais }));
      }
      case "orcamento_read":
        return { receitaMensalPrevista: 9_500_00, metas: { Moradia: 2_400_00, Serviços: 900_00, Saúde: 600_00 } };
      case "caixa_pendentes":
      case "caixa_organizados":
        return [];
      case "portfolio_evolucao_patrimonial":
        return ["2026-04-30", "2026-05-31", "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-10"].map((data, i) => ({
          data,
          valorCentavosBrl: 100_000_00 + i * 2_100_00 - (i === 3 ? 1_800_00 : 0),
        }));
      case "migracao_historico_gastos_mensais":
        return [];
      default:
        return null;
    }
  }),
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
  ["1920x1080-100", "1920,1080", "1"],
  ["1920x1080-150", "1280,720", "1.5"],
] as const;

const NOMES = ["Condomínio", "Energia", "Internet", "Plano de saúde", "Água", "Telefone", "Seguro do carro"];
const CATEGORIAS = ["Moradia", "Moradia", "Serviços", "Saúde", "Moradia", "Serviços", "Serviços"];

function contasDoMes(todasPagas: boolean): ContaSaida[] {
  return NOMES.map((nome, i) => ({
    id: `conta-${i + 1}`,
    entidadeChave: `entidade-${i + 1}`,
    entidadeNome: nome,
    categoria: CATEGORIAS[i],
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: [1_180_00, 312_47, 119_90, 498_00, 96_35, 59_99, 214_50][i],
    previstoCentavos: null,
    vencimento: `2026-09-${String(10 + i * 3).padStart(2, "0")}`,
    descontoValor: i === 0 ? 1_120_00 : null,
    descontoAte: i === 0 ? "2026-09-12" : null,
    origem: "documento",
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: todasPagas || i >= 5 ? "pago" : null,
    naoClassificado: false,
    avulso: false,
  }));
}

function Shell() {
  return <Outlet context={{ openCommandBar: () => {} }} />;
}

async function montar(contas: ContaSaida[]) {
  document.body.innerHTML = "";
  mockData.contas = contas;
  const router = createMemoryRouter([{ path: "/", element: <Shell />, children: [{ index: true, element: <VisaoGeral /> }] }], {
    initialEntries: ["/"],
  });
  const tela = render(
    <QueryClientProvider client={criarQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("region", { name: "Resumo e análises" });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 150));
  });
  return tela;
}

describe("Visão Geral — capturas", () => {
  it.skipIf(import.meta.env.MODE !== "captura")(
    "fotografa a visão geral redesenhada e afere medidas",
    async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 11, 10, 0) });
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
      const { pathToFileURL } = (await import("node:url" as string)) as { pathToFileURL: (path: string) => URL };

      const cssFile = readdirSync(path.resolve("dist/assets")).find((f: string) => f.endsWith(".css"));
      if (!cssFile) throw new Error("CSS não encontrado em dist/assets");

      // Mesma aferição da Carteira: rolagem horizontal e texto cortado sem `truncate`/`title`.
      function gerarHtml(bodyContent: string) {
        return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="assets/${cssFile}">
  <style>html, body { background: #000000; margin: 0; } #medida { display: none; }</style>
</head>
<body class="bg-bg text-fg">
  <main class="p-6">${bodyContent}</main>
  <pre id="medida"></pre>
  <script>
  (function() {
    const problemas = [];
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) problemas.push("OVERFLOW-X");
    for (const el of document.body.querySelectorAll("*")) {
      if (el.children.length || el.id === "medida" || el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
      const txt = (el.textContent || "").trim();
      if (!txt || el.closest(".truncate") || el.closest("[title]") || el.closest(".sr-only")) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        problemas.push("CORTADO " + el.tagName + " '" + txt.slice(0, 30) + "' " + el.scrollWidth + ">" + el.clientWidth);
      }
    }
    const quadros = document.querySelectorAll('[aria-labelledby^="quadro-"]');
    document.getElementById("medida").textContent = JSON.stringify({
      vw: document.documentElement.clientWidth,
      vh: document.documentElement.clientHeight,
      alturaConteudo: document.documentElement.scrollHeight,
      quadrosNaMesmaLinha: quadros.length === 3 && new Set([...quadros].map((q) => Math.round(q.getBoundingClientRect().top))).size === 1,
      // Fração da largura útil do quadro que cada minigráfico ocupa (1 = estica até a borda).
      graficoNoQuadro: [...quadros].flatMap((q) => {
        const svg = q.querySelector("svg[viewBox]");
        if (!svg) return [];
        const estilo = getComputedStyle(q);
        const util = q.clientWidth - parseFloat(estilo.paddingLeft) - parseFloat(estilo.paddingRight);
        return [Math.round((svg.getBoundingClientRect().width / util) * 100) / 100];
      }),
      problemas,
    });
  })();
  </script>
</body>
</html>`;
      }

      const htmls: Record<string, string> = {};

      const padrao = await montar(contasDoMes(false));
      await screen.findByRole("button", { name: /^Pagar / });
      htmls.padrao = gerarHtml(document.body.innerHTML);
      padrao.unmount();

      const tabela = await montar(contasDoMes(false));
      // A análise A2 abre pelo Dock 5; depois «Detalhar tabela» abre o painel.
      fireEvent.click(await screen.findByRole("button", { name: /^Análise · / }));
      fireEvent.click(await screen.findByRole("button", { name: "Detalhar tabela" }));
      await screen.findByRole("button", { name: /^Fechar/ });
      htmls["tabela-aberta"] = gerarHtml(document.body.innerHTML);
      tabela.unmount();

      const vazia = await montar(contasDoMes(true));
      await screen.findByText(/Nada para pagar agora/);
      htmls.vazia = gerarHtml(document.body.innerHTML);
      vazia.unmount();
      vi.useRealTimers();

      const pasta = path.resolve("docs/capturas/visao-geral/depois");
      mkdirSync(pasta, { recursive: true });
      const userDataDir = path.join(os.tmpdir(), "edge-captura-visao-geral");
      mkdirSync(userDataDir, { recursive: true });
      const medidas: Record<string, Record<string, unknown>> = {};

      for (const [estado, html] of Object.entries(htmls)) {
        const caminhoHtml = path.resolve("dist", `captura-vg-${estado}.html`);
        writeFileSync(caminhoHtml, html, "utf-8");
        const url = pathToFileURL(caminhoHtml).href;
        medidas[estado] = {};
        for (const [nome, tam, escala] of TAMANHOS) {
          const base = ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${userDataDir}`, `--window-size=${tam}`, `--force-device-scale-factor=${escala}`];
          const dom = execFileSync(EDGE, [...base, "--dump-dom", url], { encoding: "utf-8" }) as string;
          const achado = dom.match(/<pre id="medida"[^>]*>([\s\S]*?)<\/pre>/);
          if (!achado) throw new Error(`<pre id="medida"> ausente em ${estado} ${nome}`);
          medidas[estado][nome] = JSON.parse(achado[1].trim());
          execFileSync(EDGE, [...base, `--screenshot=${path.join(pasta, `${estado}-${nome}.png`)}`, url]);
        }
        rmSync(caminhoHtml, { force: true });
      }

      writeFileSync(path.join(pasta, "medidas.json"), JSON.stringify(medidas, null, 2), "utf-8");
      rmSync(userDataDir, { recursive: true, force: true });

      expect(readdirSync(pasta).filter((f: string) => f.endsWith(".png"))).toHaveLength(12);
      expect(existsSync(path.join(pasta, "medidas.json"))).toBe(true);
    },
    180_000,
  );
});
