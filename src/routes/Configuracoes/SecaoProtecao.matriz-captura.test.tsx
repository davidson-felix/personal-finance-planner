// Matriz de 30 capturas da seção Proteção: só roda com `--mode captura`.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { SecaoProtecao } from "./SecaoProtecao";
import { Titlebar } from "@/components/layout/Titlebar";
import { ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar } from "@/test/protecaoRender";
import { definirOculto } from "@/lib/privacidade";

const { toastMock } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder: rustFalso } = await import("@/test/protecaoIpc");
  return {
    ...original,
    invokeCommand: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "icon_theme_read") return "silver";
      if (cmd === "janela_snap_posicionar") return null;
      return rustFalso(cmd, args);
    }),
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      rustFalso(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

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

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const COMBINACOES = [
  ["1366x768-100", "1366,768", "1"],
  ["1366x768-150", "911,512", "1.5"],
  ["1920x1080-100", "1920,1080", "1"],
  ["1920x1080-150", "1280,720", "1.5"],
  ["1366x768-zoom200", "683,384", "2"],
] as const;

describe("SecaoProtecao — matriz de capturas", () => {
  it.skipIf(import.meta.env.MODE !== "captura")(
    "fotografa os 6 estados da protecao em 5 combinacoes e afere medidas",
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
    const scrollWidth = Math.max(
      document.documentElement.scrollWidth,
      document.body.scrollWidth
    );
    const clientWidth = document.documentElement.clientWidth;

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

    const ok = scrollWidth <= clientWidth && problemas.length === 0;

    const res = {
      vw,
      vh,
      alturaConteudo,
      scrollWidth,
      clientWidth,
      problemas,
      ok
    };

    document.getElementById("medida").textContent = JSON.stringify(res);
  })();
  </script>
</body>
</html>`;
      }

      async function fotografar(
        estadoNome: string,
        configurar: () => void,
        preparar: () => Promise<void>,
      ) {
        document.body.innerHTML = "";
        definirOculto(false);
        configurar();
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const tela = render(
          <QueryClientProvider client={qc}>
            {estadoNome === "E6" && <Titlebar />}
            <div className="p-4">
              <h2 id="bloqueio-titulo" tabIndex={-1}>
                Bloqueio
              </h2>
              <SecaoProtecao parte="basico" />
              <SecaoProtecao parte="avancado" />
            </div>
          </QueryClientProvider>,
        );
        await assentar();
        await preparar();
        await assentar();
        await act(async () => {
          await new Promise((r) => setTimeout(r, 50));
        });
        const html = gerarHtml(document.body.innerHTML, estadoNome);
        tela.unmount();
        return html;
      }

      const htmls: Record<string, string> = {};

      // E1: padrão, 1 de 8, sem pendência.
      htmls["E1"] = await fotografar(
        "E1",
        () => {
          reiniciarIpc((s) => {
            s.totalCamadas = 8;
            s.camadasLigadas = 1;
            s.discoProtegido = { ativo: false, declaradoEm: null };
            s.pastasSeguras = { ativo: false, ultimaVerificacao: null, alertaSincronizacao: null, pastasAfetadas: [] };
            s.bancoCifrado = { ativo: false, ativadoEm: null, backupRecenteDisponivel: false, migracaoPendente: false };
            s.modoPrivacidade = { ativo: false, sempreAbrirOculto: false };
            s.capturaBloqueada = { ativo: false, naoAplicada: false };
            s.bloqueioInatividade = { ativo: true, minutos: 15, travarNaBandeja: false };
            s.backupCifrado = { ultimoTesteEm: null, validoParaBancoCifrado: false };
            s.resumoIA = { ativo: false, caminhoArquivo: null };
          });
          ipc.temPin = true;
        },
        async () => {
          await screen.findByText("1 de 8 ligadas");
          await screen.findByText("Nenhuma pendência.");
        },
      );

      // E2: alerta de pasta (OneDrive), com a frase do N1 e a lista de caminhos fictícios.
      htmls["E2"] = await fotografar(
        "E2",
        () => {
          reiniciarIpc((s) => {
            s.totalCamadas = 8;
            s.camadasLigadas = 2;
            s.pastasSeguras = {
              ativo: true,
              ultimaVerificacao: "2026-10-16T12:00:00.000Z",
              alertaSincronizacao: "pasta_sincronizada_onedrive",
              pastasAfetadas: [
                "C:\\Exemplo\\OneDrive\\Planejador\\planejador.db",
                "C:\\Exemplo\\OneDrive\\Backups\\diarios",
              ],
            };
            s.bloqueioInatividade = { ativo: true, minutos: 15, travarNaBandeja: false };
          });
          ipc.temPin = true;
        },
        async () => {
          await screen.findByText("O banco está dentro do OneDrive.");
          await screen.findByText("C:\\Exemplo\\OneDrive\\Planejador\\planejador.db");
        },
      );

      // E3: PIN inline aberto, com erro (role="alert"), foco no campo.
      htmls["E3"] = await fotografar(
        "E3",
        () => {
          reiniciarIpc((s) => {
            s.modoPrivacidade.ativo = true;
            s.camadasLigadas = 2;
            s.bloqueioInatividade = { ativo: true, minutos: 15, travarNaBandeja: false };
          });
          ipc.temPin = true;
        },
        async () => {
          const sw = await screen.findByRole("switch", { name: "Esconder valores" });
          fireEvent.click(sw);
          const campo = await screen.findByLabelText("PIN para desligar");
          fireEvent.change(campo, { target: { value: "0000" } });
          fireEvent.submit(campo.closest("form")!);
          await screen.findByRole("alert");
        },
      );

      // E4: grupo C aberto, banco inerte com motivo (texto do motivo e botão na mesma linha).
      htmls["E4"] = await fotografar(
        "E4",
        () => {
          reiniciarIpc((s) => {
            s.totalCamadas = 8;
            s.camadasLigadas = 1;
            s.bancoCifrado = {
              ativo: false,
              ativadoEm: null,
              backupRecenteDisponivel: false,
              migracaoPendente: false,
            };
            s.backupCifrado = {
              ultimoTesteEm: null,
              validoParaBancoCifrado: false,
            };
            s.bloqueioInatividade = { ativo: true, minutos: 15, travarNaBandeja: false };
          });
          ipc.temPin = true;
        },
        async () => {
          const summary = document.getElementById("protecao-grupo-copias");
          if (summary) {
            fireEvent.click(summary);
            const details = summary.closest("details");
            if (details) details.open = true;
          }
          await screen.findByText("Teste um backup cifrado antes.");
        },
      );

      // E5: diálogo de backup cifrado com erro de frase (foco preso, erro por campo).
      htmls["E5"] = await fotografar(
        "E5",
        () => {
          reiniciarIpc((s) => {
            s.bloqueioInatividade = { ativo: true, minutos: 15, travarNaBandeja: false };
          });
          ipc.temPin = true;
        },
        async () => {
          const summary = document.getElementById("protecao-grupo-copias");
          if (summary) {
            fireEvent.click(summary);
            const details = summary.closest("details");
            if (details) details.open = true;
          }
          const btnExportar = await screen.findByRole("button", { name: "Exportar backup…" });
          fireEvent.click(btnExportar);
          const campoFrase = await screen.findByLabelText("Frase");
          const campoRepetir = await screen.findByLabelText("Repetir a frase");
          fireEvent.change(campoFrase, { target: { value: "curta" } });
          fireEvent.change(campoRepetir, { target: { value: "curta" } });
          const btnEnviar = await screen.findByRole("button", { name: "Exportar" });
          fireEvent.click(btnEnviar);
          await screen.findByRole("alert");
        },
      );

      // E6: olho ativo na barra de título, valores escondidos («Valores escondidos» e máscara).
      htmls["E6"] = await fotografar(
        "E6",
        () => {
          reiniciarIpc((s) => {
            s.totalCamadas = 8;
            s.camadasLigadas = 2;
            s.modoPrivacidade = {
              ativo: true,
              sempreAbrirOculto: true,
            };
            s.bloqueioInatividade = { ativo: true, minutos: 15, travarNaBandeja: false };
          });
          ipc.temPin = true;
          definirOculto(true);
        },
        async () => {
          await screen.findByRole("button", { name: "Esconder valores", pressed: true });
          await screen.findByText("Escondidos");
        },
      );

      const estados = Object.keys(htmls);
      for (const estadoNome of estados) {
        writeFileSync(path.resolve("dist", `captura-${estadoNome}.html`), htmls[estadoNome], "utf-8");
      }

      const pastaSaida = path.resolve("docs/capturas/protecao");
      mkdirSync(pastaSaida, { recursive: true });
      const userDataDir = path.join(os.tmpdir(), "edge-captura-protecao");
      mkdirSync(userDataDir, { recursive: true });

      const medidas: Record<string, Record<string, unknown>> = {};
      for (const estadoNome of estados) medidas[estadoNome] = {};

      try {
        for (const estadoNome of estados) {
          const caminhoHtml = path.resolve("dist", `captura-${estadoNome}.html`);
          const urlFile = pathToFileURL(caminhoHtml).href;

          for (const [nome, tam, escala] of COMBINACOES) {
            const saida = path.join(pastaSaida, `${estadoNome}-${nome}.png`);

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

        writeFileSync(path.join(pastaSaida, "medidas.json"), JSON.stringify(medidas, null, 2), "utf-8");
      } finally {
        for (const estadoNome of estados) rmSync(path.resolve("dist", `captura-${estadoNome}.html`), { force: true });
        rmSync(userDataDir, { recursive: true, force: true });
        definirOculto(false);
      }

      const arquivosProtecao = readdirSync(pastaSaida).filter((f: string) => f.endsWith(".png"));
      expect(arquivosProtecao).toHaveLength(estados.length * COMBINACOES.length);
      expect(existsSync(path.join(pastaSaida, "medidas.json"))).toBe(true);

      for (const estadoNome of estados) {
        for (const [nome] of COMBINACOES) {
          const m = medidas[estadoNome]?.[nome] as { ok: boolean; problemas: string[] };
          expect(m, `${estadoNome} ${nome}`).toBeDefined();
          expect(m.ok, `${estadoNome} ${nome}: ${JSON.stringify(m.problemas)}`).toBe(true);
        }
      }
    },
    300_000,
  );
});
