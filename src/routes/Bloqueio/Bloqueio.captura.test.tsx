// Capturas da tela de bloqueio para conferência: só roda com `--mode captura`.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Bloqueio } from "./Bloqueio";
import { criarQueryClient } from "@/lib/queryClient";

const estado = vi.hoisted(() => ({
  responder: undefined as ((correta: boolean) => void) | undefined,
}));

vi.mock("@/lib/tauri", () => ({
  invokeCommand: (cmd: string) => {
    if (cmd === "seguranca_read") {
      return Promise.resolve({ ativo: true, minutosAutoTrava: 15 });
    }
    if (cmd === "seguranca_verificar") {
      return new Promise<boolean>((resolve) => {
        estado.responder = resolve;
      });
    }
    return Promise.resolve(undefined);
  },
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
    }
  );
}

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const TAMANHOS = [
  ["1366x768-100", "1366,768", "1"],
  ["1366x768-150", "911,512", "1.5"],
  ["1920x1080-100", "1920,1080", "1"],
  ["1920x1080-150", "1280,720", "1.5"],
] as const;

describe("Bloqueio — capturas", () => {
  it.skipIf(import.meta.env.MODE !== "captura")(
    "fotografa a tela de bloqueio",
    async () => {
      const { execFileSync } = (await import("node:child_process" as string)) as {
        execFileSync: (file: string, args: readonly string[], options?: Record<string, unknown>) => unknown;
      };
      const { mkdirSync, readdirSync, rmSync, writeFileSync } = (await import("node:fs" as string)) as {
        mkdirSync: (path: string, options?: { recursive?: boolean }) => void;
        readdirSync: (path: string) => string[];
        rmSync: (path: string, options?: { force?: boolean }) => void;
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

      const queryClient = criarQueryClient();
      queryClient.setQueryData(["seguranca"], { ativo: true, minutosAutoTrava: 15 });
      queryClient.setQueryData(["icon-theme"], "ouro");

      // 1. render com cache semeado (["seguranca"] e ["icon-theme"]); grava o HTML "bloqueio"
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <Bloqueio />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });

      const htmlBloqueio = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="assets/${cssFile}">
  <style>html, body { background: #000000; margin: 0; }</style>
</head>
<body class="bg-bg text-fg">
  ${container.innerHTML}
</body>
</html>`;

      const htmlBloqueioZoom = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <style>body{margin:0;overflow:hidden;background:#000000;}</style>
</head>
<body>
  <iframe src="captura-bloqueio.html" width="320" height="240" style="border:0;transform:scale(2);transform-origin:0 0"></iframe>
</body>
</html>`;

      writeFileSync(path.resolve("dist/captura-bloqueio.html"), htmlBloqueio, "utf-8");
      writeFileSync(path.resolve("dist/captura-bloqueio-zoom200.html"), htmlBloqueioZoom, "utf-8");

      // 2. fireEvent.keyDown com modifierCapsLock, digita, submit, estado.responder(false); grava "bloqueio-erro"
      const campo = screen.getByLabelText("Senha");
      fireEvent.keyDown(campo, { key: "A", modifierCapsLock: true });
      fireEvent.change(campo, { target: { value: "0000" } });
      const form = campo.closest("form")!;
      act(() => {
        fireEvent.submit(form);
      });

      await waitFor(() => expect(estado.responder).toBeDefined());
      await act(async () => {
        estado.responder!(false);
      });
      await screen.findByRole("alert");

      const htmlBloqueioErro = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="assets/${cssFile}">
  <style>html, body { background: #000000; margin: 0; }</style>
</head>
<body class="bg-bg text-fg">
  ${container.innerHTML}
</body>
</html>`;

      const htmlBloqueioErroZoom = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <style>body{margin:0;overflow:hidden;background:#000000;}</style>
</head>
<body>
  <iframe src="captura-bloqueio-erro.html" width="320" height="240" style="border:0;transform:scale(2);transform-origin:0 0"></iframe>
</body>
</html>`;

      writeFileSync(path.resolve("dist/captura-bloqueio-erro.html"), htmlBloqueioErro, "utf-8");
      writeFileSync(path.resolve("dist/captura-bloqueio-erro-zoom200.html"), htmlBloqueioErroZoom, "utf-8");

      // 3. para cada estado e tamanho: fotografa pelo Edge
      const pastaDepois = path.resolve("docs/capturas/bloqueio/depois");
      mkdirSync(pastaDepois, { recursive: true });
      const userDataDir = path.join(os.tmpdir(), "edge-captura-bloqueio");
      mkdirSync(userDataDir, { recursive: true });

      const estados = ["bloqueio", "bloqueio-erro"] as const;

      for (const estadoNome of estados) {
        const caminhoHtml = path.resolve("dist", `captura-${estadoNome}.html`);
        const urlFile = pathToFileURL(caminhoHtml).href;

        for (const [nome, tam, escala] of TAMANHOS) {
          const saida = path.join(pastaDepois, `${estadoNome}-${nome}.png`);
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

        // Zoom 200 % (viewport 320x240 ampliado 2x)
        const saidaZoom = path.join(pastaDepois, `${estadoNome}-640x480-zoom200.png`);
        const caminhoHtmlZoom = path.resolve("dist", `captura-${estadoNome}-zoom200.html`);
        const urlFileZoom = pathToFileURL(caminhoHtmlZoom).href;
        execFileSync(EDGE, [
          "--headless=new",
          "--disable-gpu",
          "--hide-scrollbars",
          `--user-data-dir=${userDataDir}`,
          "--window-size=640,480",
          "--force-device-scale-factor=1",
          "--allow-file-access-from-files",
          `--screenshot=${saidaZoom}`,
          urlFileZoom,
        ]);
      }

      // 4. rmSync dos dist/captura-*.html; expect: os 10 PNG existem
      rmSync(path.resolve("dist/captura-bloqueio.html"), { force: true });
      rmSync(path.resolve("dist/captura-bloqueio-zoom200.html"), { force: true });
      rmSync(path.resolve("dist/captura-bloqueio-erro.html"), { force: true });
      rmSync(path.resolve("dist/captura-bloqueio-erro-zoom200.html"), { force: true });

      const arquivosDepois = readdirSync(pastaDepois).filter((f: string) => f.endsWith(".png"));
      expect(arquivosDepois).toHaveLength(10);
    },
    120_000
  );
});
