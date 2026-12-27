import { describe, expect, it } from "vitest";
import { mensagemDeErro } from "./erros";

describe("mensagemDeErro", () => {
  it("mensagem do Rust (string) passa como veio", () => {
    expect(mensagemDeErro("Taxa: informe entre 0% e 100% ao ano.")).toBe("Taxa: informe entre 0% e 100% ao ano.");
  });

  it("Error do JS perde o prefixo 'Error: '", () => {
    expect(mensagemDeErro(new Error("falhou"))).toBe("falhou");
  });

  it("null vira 'null'", () => {
    expect(mensagemDeErro(null)).toBe("null");
  });

  it("undefined vira 'undefined'", () => {
    expect(mensagemDeErro(undefined)).toBe("undefined");
  });

  it("número vira sua representação em string", () => {
    expect(mensagemDeErro(42)).toBe("42");
  });

  it("string vazia continua vazia", () => {
    expect(mensagemDeErro("")).toBe("");
  });

  it("Error sem mensagem devolve string vazia", () => {
    expect(mensagemDeErro(new Error())).toBe("");
  });

  it("objeto sem mensagem vira [object Object]", () => {
    expect(mensagemDeErro({ codigo: "x" })).toBe("[object Object]");
  });

  it("B1: objeto { codigo, mensagem } mostra a mensagem, nao [object Object]", () => {
    expect(
      mensagemDeErro({ codigo: "valor_invalido", mensagem: "Valor: informe um numero." }),
    ).toBe("Valor: informe um numero.");
  });

  it("objeto { codigo, mensagem } devolve a mensagem", () => {
    expect(
      mensagemDeErro({ codigo: "destino_invalido", mensagem: "Escolha um destino da lista." }),
    ).toBe("Escolha um destino da lista.");
  });

  it("objeto com mensagem que não é string continua [object Object]", () => {
    expect(mensagemDeErro({ mensagem: 123 })).toBe("[object Object]");
  });
});
