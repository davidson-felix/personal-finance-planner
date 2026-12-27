import { describe, expect, it } from "vitest";
import { mensagemErroCarteira, traduzirErroCarteira } from "./mensagemErroCarteira";

describe("mensagemErroCarteira — tradução das mensagens de erro do Rust", () => {
  it("traduz as mensagens de recusa do restaurar ativo", () => {
    expect(traduzirErroCarteira("o ativo não está removido")).toBe(
      "Esse ativo não está removido. Atualize a tela.",
    );
    expect(traduzirErroCarteira("já existe um ativo com esse ticker")).toBe(
      "Já existe um ativo com esse código. Confira a carteira.",
    );
    expect(traduzirErroCarteira("o ativo está vinculado à B3")).toBe(
      "Esse ativo está ligado à B3. Para corrigir, importe a planilha da B3 de novo.",
    );
    expect(traduzirErroCarteira("a posição foi zerada por uma venda; desfaça a venda")).toBe(
      "A posição foi zerada por uma venda. Desfaça a venda.",
    );
  });

  it("traduz as mensagens de recusa do desfazer venda", () => {
    expect(traduzirErroCarteira("venda não encontrada")).toBe(
      "Venda não encontrada. Atualize a tela.",
    );
    expect(traduzirErroCarteira("venda já foi desfeita")).toBe(
      "Essa venda já foi desfeita. Atualize a tela.",
    );
    expect(traduzirErroCarteira("não é a última venda não desfeita")).toBe(
      "Só é possível desfazer a última venda do ativo. Desfaça as vendas mais recentes primeiro.",
    );
    expect(traduzirErroCarteira("posição mudou depois da venda")).toBe(
      "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
    );
  });

  it("devolve mensagem amigável via mensagemErroCarteira para as mensagens novas", () => {
    expect(mensagemErroCarteira("o ativo não está removido")).toBe(
      "Esse ativo não está removido. Atualize a tela.",
    );
    expect(mensagemErroCarteira("já existe um ativo com esse ticker")).toBe(
      "Já existe um ativo com esse código. Confira a carteira.",
    );
    expect(mensagemErroCarteira("o ativo está vinculado à B3")).toBe(
      "Esse ativo está ligado à B3. Para corrigir, importe a planilha da B3 de novo.",
    );
    expect(mensagemErroCarteira("a posição foi zerada por uma venda; desfaça a venda")).toBe(
      "A posição foi zerada por uma venda. Desfaça a venda.",
    );
    expect(mensagemErroCarteira("venda não encontrada")).toBe(
      "Venda não encontrada. Atualize a tela.",
    );
    expect(mensagemErroCarteira("venda já foi desfeita")).toBe(
      "Essa venda já foi desfeita. Atualize a tela.",
    );
    expect(mensagemErroCarteira("não é a última venda não desfeita")).toBe(
      "Só é possível desfazer a última venda do ativo. Desfaça as vendas mais recentes primeiro.",
    );
    expect(mensagemErroCarteira("posição mudou depois da venda")).toBe(
      "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
    );
  });

  it("traduz todas as mensagens de validação de metas.rs", () => {
    expect(traduzirErroCarteira("informe uma meta para cada classe")).toBe(
      "Informe uma meta para cada classe. Preencha todos os campos.",
    );
    const faixa = traduzirErroCarteira("cada meta precisa ficar entre 0% e 100%");
    expect(faixa).not.toBeNull();
    expect(faixa).toMatch(/0%.*100%/);
    expect(mensagemErroCarteira("cada meta precisa ficar entre 0% e 100%")).toBe(faixa);

    const soma = traduzirErroCarteira("as metas precisam somar 100%");
    expect(soma).not.toBeNull();
    expect(soma).toMatch(/somar 100%/);
    expect(mensagemErroCarteira("as metas precisam somar 100%")).toBe(soma);
  });

  it("cai no texto padrão quando a mensagem é desconhecida", () => {
    expect(traduzirErroCarteira("erro completamente desconhecido")).toBeNull();
    expect(mensagemErroCarteira("erro completamente desconhecido")).toBe(
      "Não foi possível salvar. Tente de novo.",
    );
  });
});
