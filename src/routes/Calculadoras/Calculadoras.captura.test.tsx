// Capturas das Calculadoras para conferência (C12): só roda com `--mode captura`,
// depois de `npx vite build` (usa o CSS do `dist/`). Edge headless, sem janela.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ABAS } from "./abas";
import { Calculadoras } from "./Calculadoras";
import { responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));
// Sem ano varrido: patrimônio e gasto do app ficam vazios e a Independência calcula com os padrões.
invokeMock.mockImplementation((comando: string, args?: { entradas?: unknown[] }) =>
  comando === "scan_list_years" || comando === "portfolio_listar" ? Promise.resolve([]) : responderComando(comando, args),
);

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

/** Mesa (sem `?aba=`) e as seis calculadoras abertas pela URL. */
const ESTADOS = [
  { nome: "mesa", rota: "/calculadoras", titulo: "Calculadoras" },
  ...ABAS.map((a) => ({ nome: a.id, rota: `/calculadoras?aba=${a.id}`, titulo: a.pergunta })),
] as const;

describe("Calculadoras — capturas", () => {
  it.skipIf(import.meta.env.MODE !== "captura")(
    "fotografa a Mesa e as seis calculadoras e afere medidas",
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

      // Os gráficos do Recharts precisam de largura; no jsdom ela é 0. 400 px cabe na coluna mais estreita.
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ width: 400, height: 200 }),
      );

      const cssFile = readdirSync(path.resolve("dist/assets")).find((f: string) => f.endsWith(".css"));
      if (!cssFile) {
        throw new Error("CSS não encontrado em dist/assets: rode `npx vite build` antes");
      }

      // Casca do app reproduzida: barra de título (h-8), barra lateral (w-14), o `main` que rola e a barra de cotações (TickerBar).
      function gerarHtml(conteudo: string, estado: string) {
        return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="assets/${cssFile}">
  <style>html, body { background: #000000; margin: 0; }</style>
</head>
<body class="bg-bg text-fg">
  <div class="flex h-screen flex-col bg-black text-fg">
    <div class="h-8 shrink-0 border-b border-border"></div>
    <div class="flex min-h-0 flex-1">
      <aside class="w-14 shrink-0 border-r border-border bg-bg-elevated"></aside>
      <main id="principal" class="relative min-w-0 flex-1 overflow-x-clip overflow-y-auto overscroll-contain fade-rolagem">${conteudo}</main>
    </div>
    <footer class="h-6.5 shrink-0 border-t border-border bg-bg"></footer>
  </div>
  <pre id="medida" hidden></pre>
  <script>
  (function() {
    const estado = ${JSON.stringify(estado)};
    const principal = document.getElementById("principal");
    const vh = document.documentElement.clientHeight;
    const problemas = [];
    if (principal.scrollWidth > principal.clientWidth + 1) {
      problemas.push("OVERFLOW-X " + principal.scrollWidth + ">" + principal.clientWidth);
    }
    for (const el of principal.querySelectorAll("*")) {
      if (el.children.length > 0 || el.closest(".sr-only, svg")) continue;
      const txt = (el.textContent || "").trim();
      if (!txt || el.closest(".truncate, [title]")) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        problemas.push("CORTADO " + el.tagName + " '" + txt.slice(0, 30) + "' " + el.scrollWidth + ">" + el.clientWidth);
      }
    }
    const naTela = (el) => !!el && el.getBoundingClientRect().bottom <= vh;
    const rolavel = principal.querySelector(".fade-rolagem:not([hidden])") || principal;
    const res = { vw: principal.clientWidth, vh, alturaConteudo: rolavel.scrollHeight, problemas };
    if (estado === "mesa") {
      const cartoes = Array.from(principal.querySelectorAll("button[data-aba]"));
      res.cartoes = cartoes.length;
      res.cartoesNaTela = cartoes.filter(naTela).length;
    } else {
      // Teste do olhar: pergunta e resposta inteiras na primeira tela, sem rolar.
      res.perguntaNaTela = naTela(principal.querySelector("h2"));
      res.respostaNaTela = naTela(principal.querySelector('[aria-live="polite"]'));
    }
    document.getElementById("medida").textContent = JSON.stringify(res);
  })();
  </script>
</body>
</html>`;
      }

      const pasta = path.resolve("docs/capturas/calculadoras/depois");
      mkdirSync(pasta, { recursive: true });
      const userDataDir = path.join(os.tmpdir(), "edge-captura-calculadoras");
      mkdirSync(userDataDir, { recursive: true });
      const medidas: Record<string, Record<string, unknown>> = {};

      for (const { nome, rota, titulo } of ESTADOS) {
        localStorage.clear();
        document.body.innerHTML = "";
        const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const tela = render(
          <QueryClientProvider client={cliente}>
            <MemoryRouter initialEntries={[rota]}>
              <Calculadoras />
            </MemoryRouter>
          </QueryClientProvider>,
        );
        await screen.findByRole("heading", { name: titulo }, { timeout: 5_000 });
        // Pausa da digitação (150 ms) + respostas do Rust falso. Fora do `act`, como no WebView: dentro
        // dele, a conta que nasce sem entrada (gasto ainda carregando) e é liberada pelo timer da pausa
        // nunca re-renderiza depois da resposta, e a Independência ficava em «Calculando…» só aqui.
        const ambiente = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        ambiente.IS_REACT_ACT_ENVIRONMENT = false;
        await new Promise((r) => setTimeout(r, 800));
        ambiente.IS_REACT_ACT_ENVIRONMENT = true;
        const html = gerarHtml(tela.container.innerHTML.replace(/src="\/bandeiras\//g, 'src="bandeiras/'), nome);
        tela.unmount();

        const caminhoHtml = path.resolve("dist", `captura-calc-${nome}.html`);
        writeFileSync(caminhoHtml, html, "utf-8");
        const url = pathToFileURL(caminhoHtml).href;
        medidas[nome] = {};

        for (const [tamanho, janela, escala] of TAMANHOS) {
          const base = [
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            `--user-data-dir=${userDataDir}`,
            `--window-size=${janela}`,
            `--force-device-scale-factor=${escala}`,
          ];
          const dom = execFileSync(EDGE, [...base, "--dump-dom", url], { encoding: "utf-8" }) as string;
          const achado = dom.match(/<pre id="medida"[^>]*>([\s\S]*?)<\/pre>/);
          if (!achado) {
            throw new Error(`<pre id="medida"> não encontrado para ${nome} ${tamanho}`);
          }
          medidas[nome][tamanho] = JSON.parse(achado[1].trim());
          execFileSync(EDGE, [...base, `--screenshot=${path.join(pasta, `${nome}-${tamanho}.png`)}`, url]);
        }
        rmSync(caminhoHtml, { force: true });
      }

      writeFileSync(path.join(pasta, "medidas.json"), JSON.stringify(medidas, null, 2), "utf-8");
      rmSync(userDataDir, { recursive: true, force: true });

      expect(readdirSync(pasta).filter((f: string) => f.endsWith(".png"))).toHaveLength(ESTADOS.length * TAMANHOS.length);
      expect(existsSync(path.join(pasta, "medidas.json"))).toBe(true);
    },
    300_000,
  );
});
