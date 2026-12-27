import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { execSync } from "node:child_process";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
const host = process.env.TAURI_DEV_HOST;

// Identidade do build (src/lib/versao.ts). package.json é a fonte única da
// versão; commit/estado vêm do git e caem para "sem git" sem quebrar o build.
function git(comando: string): string | null {
  try {
    return execSync(`git ${comando}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
const versaoApp: string = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const statusGit = git("status --porcelain");

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(versaoApp),
    __APP_COMMIT__: JSON.stringify(git("rev-parse --short HEAD")),
    __APP_BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __APP_DIRTY__: JSON.stringify(statusGit !== null && statusGit.length > 0),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  build: {
    // App roda só em WebView2 (Chromium ≥ 120) — sem polyfills pra APIs mais antigas.
    target: "chrome120",
    // As 4 rotas não-iniciais (Extrato/Orçamentos/Carteira/Configurações)
    // já são code-split via React.lazy() em App.tsx. O que sobra no chunk
    // principal (React, router, TanStack Query, Base UI, cmdk do Central
    // de Comandos) é framework carregado no primeiro paint de qualquer
    // forma — o limite padrão de 500kB do Vite é pensado pra site
    // trafegando pela internet, não pra um app desktop que carrega do
    // disco local dentro do WebView2.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          query: ["@tanstack/react-query"],
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
