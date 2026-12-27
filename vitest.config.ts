import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    globals: true,
    // Todos os núcleos do PC estouravam o limite dos testes de orçamento de renders sob carga.
    maxWorkers: 4,
    setupFiles: ["./src/test/setup.ts"],
    // `environmentMatchGlobs` saiu do Vitest (v4+) e passou a ser ignorado
    // em silêncio — todo arquivo subia jsdom. `projects` é o substituto:
    // lógica pura (.test.ts, sem DOM) roda em "node", só componente
    // (.test.tsx) paga o jsdom. `vmThreads` reaproveita o ambiente por
    // worker em vez de recriá-lo a cada arquivo.
    projects: [
      {
        extends: true,
        test: { name: "logica", environment: "node", include: ["src/**/*.test.ts"] },
      },
      {
        extends: true,
        test: {
          name: "componentes",
          environment: "jsdom",
          pool: "vmThreads",
          include: ["src/**/*.test.tsx"],
          // Os testes de orçamento de renders esperam a tela assentar por até
          // 10 s (`assentar`). Com o padrão de 5 s, a suíte inteira sob carga
          // cortava um teste no meio e o resto do arquivo falhava em cascata.
          testTimeout: 20_000,
        },
      },
    ],
  },
});
