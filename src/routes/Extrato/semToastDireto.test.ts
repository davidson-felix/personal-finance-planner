import { describe, expect, it } from "vitest";

const modulos = import.meta.glob<string>("./**/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("Guardião de erros — Extrato", () => {
  // decisão D-EX-I-2 de 06/11: erro fica até ser fechado
  it("nenhum arquivo de src/routes/Extrato chama toast.error/toast.warning direto", () => {
    const ocorrencias: string[] = [];

    for (const [caminho, conteudo] of Object.entries(modulos)) {
      if (caminho.includes(".test.")) continue;
      const linhas = (conteudo as string).split("\n");
      for (let i = 0; i < linhas.length; i++) {
        const linha = linhas[i];
        if (/\btoast\.(error|warning)\(/.test(linha)) {
          ocorrencias.push(`${caminho}:${i + 1} -> ${linha.trim()}`);
        }
      }
    }

    expect(ocorrencias).toEqual([]);
  });
});
