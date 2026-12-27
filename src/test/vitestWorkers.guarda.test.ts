import { describe, expect, it } from "vitest";
import configuracao from "../../vitest.config.ts?raw";

// Com todos os workers, o PC carregado estourava o limite do I5 de `Extrato.renders` (5 s sozinho,
// 20 s no teto) e o portão caía sem teste quebrado de verdade; o limite fixo evita isso.
describe("vitest.config", () => {
  it("limita os workers para o portão não depender da carga do PC", () => {
    expect(configuracao).toMatch(/^\s*maxWorkers:\s*4,/m);
  });
});
