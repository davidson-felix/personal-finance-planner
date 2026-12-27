import { describe, expect, it, vi } from "vitest";
import { mensagemErroOrcamento } from "./mensagemErroOrcamento";

describe("mensagemErroOrcamento", () => {
  it("traduz valor inválido para mensagem em português", () => {
    expect(mensagemErroOrcamento("valor inválido")).toBe("Digite um valor maior que zero.");
    expect(mensagemErroOrcamento(new Error("valor inválido"))).toBe("Digite um valor maior que zero.");
  });

  it("traduz descrição inválida para mensagem em português", () => {
    expect(mensagemErroOrcamento("descrição inválida")).toBe("Digite uma descrição de até 80 letras.");
    expect(mensagemErroOrcamento(new Error("descrição inválida"))).toBe("Digite uma descrição de até 80 letras.");
  });

  it("traduz comprovante já registrado para mensagem em português", () => {
    expect(mensagemErroOrcamento("comprovante já registrado")).toBe("Esse comprovante já está na lista.");
    expect(mensagemErroOrcamento(new Error("comprovante já registrado"))).toBe("Esse comprovante já está na lista.");
  });

  it("(B-ORC-7) traduz erros de negócio do orçamento (valor negativo, acima do limite e categoria)", () => {
    expect(mensagemErroOrcamento("valor negativo")).toBe(
      "Não é possível salvar valor negativo. Digite um valor maior que zero.",
    );
    expect(mensagemErroOrcamento("valor acima do limite")).toBe("Valor acima do limite permitido. Confira os dígitos.");
    expect(mensagemErroOrcamento("categoria ausente")).toBe("Escolha uma categoria antes de salvar.");
    expect(mensagemErroOrcamento("categoria longa demais")).toBe("Nome da categoria longo demais.");
    expect(mensagemErroOrcamento("categoria com caractere inválido")).toBe("Categoria inválida.");
    expect(mensagemErroOrcamento("Categoria inválida.")).toBe("Categoria inválida.");
  });

  it("erro cru do banco vira frase do chamador com tente de novo e loga no console.error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = new Error("erro ao salvar renda extra: database is locked");
    const msg = mensagemErroOrcamento(err, "Não deu para gravar a renda extra.");

    expect(msg).toBe("Não deu para gravar a renda extra. Tente de novo.");
    expect(msg).not.toContain("database");
    expect(msg).not.toContain("Error:");
    expect(spy).toHaveBeenCalledWith(err);
    spy.mockRestore();
  });

  it("(B2-ORC-12) fraseChamador só com espaços cai na frase padrão sem ponto solto", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(mensagemErroOrcamento(new Error("x"), "   ")).toBe("Não foi possível salvar. Tente de novo.");
    spy.mockRestore();
  });
});
