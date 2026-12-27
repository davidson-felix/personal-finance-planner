import { describe, expect, it } from "vitest";
import type { ContrachequeDoAnoDto, MesDoContrachequeDto } from "@/types/renda";
import { faixaDeMeses, pedacosDoContracheque } from "./pedacosDoContracheque";

/** Mês fictício que fecha: bruto 10.000,00 − descontos 3.000,00 = líquido 7.000,00. */
function mes(numero: string, mudancas: Partial<MesDoContrachequeDto> = {}): MesDoContrachequeDto {
  return {
    mes: numero,
    brutoCentavos: 1_000_000,
    descontosCentavos: 300_000,
    liquidoCentavos: 700_000,
    saudeCentavos: 40_000,
    emprestimoCentavos: 60_000,
    previdenciaCentavos: 100_000,
    impostoCentavos: 100_000,
    outrosCentavos: 0,
    rubricas: [{ nome: "PLANO DE SAUDE", categoria: "saude", valorCentavos: 40_000 }],
    ...mudancas,
  };
}

const dto = (meses: MesDoContrachequeDto[], mesesFora: ContrachequeDoAnoDto["mesesFora"] = []): ContrachequeDoAnoDto => ({
  meses,
  mesesFora,
});

describe("pedacosDoContracheque", () => {
  it("ano todo soma os meses e põe os pedaços na ordem fixa, sem pedaço zerado", () => {
    const { soma, cobertura } = pedacosDoContracheque(dto([mes("01"), mes("02")]), null);

    expect(soma).not.toBeNull();
    expect(soma?.brutoCentavos).toBe(2_000_000);
    expect(soma?.descontosCentavos).toBe(600_000);
    expect(soma?.liquidoCentavos).toBe(1_400_000);
    expect(soma?.pedacos.map((p) => p.chave)).toEqual(["liquido", "imposto", "previdencia", "saude", "emprestimo"]);
    expect(soma?.pedacos.find((p) => p.chave === "imposto")?.centavos).toBe(200_000);
    expect(cobertura).toEqual({ comContracheque: 2, lidos: 2, fora: [] });
  });

  it("percentuais são inteiros e somam 100", () => {
    const { soma } = pedacosDoContracheque(dto([mes("01")]), null);

    const percentuais = soma?.pedacos.map((p) => p.percentual) ?? [];
    expect(percentuais.every(Number.isInteger)).toBe(true);
    expect(percentuais.reduce((a, b) => a + b, 0)).toBe(100);
    expect(soma?.pedacos[0]?.percentual).toBe(70);
  });

  it("três pedaços iguais fecham em 100 pelo maior resto, e o empate vai para o primeiro da ordem", () => {
    const igual = mes("01", {
      brutoCentavos: 300,
      descontosCentavos: 200,
      liquidoCentavos: 100,
      saudeCentavos: 0,
      emprestimoCentavos: 0,
      previdenciaCentavos: 100,
      impostoCentavos: 100,
      outrosCentavos: 0,
      rubricas: [],
    });

    const { soma } = pedacosDoContracheque(dto([igual]), null);

    expect(soma?.pedacos.map((p) => [p.chave, p.percentual])).toEqual([
      ["liquido", 34],
      ["imposto", 33],
      ["previdencia", 33],
    ]);
  });

  it("meses escolhidos filtram a soma e a cobertura só conta o que foi escolhido", () => {
    const { soma, cobertura } = pedacosDoContracheque(
      dto([mes("01"), mes("02", { brutoCentavos: 2_000_000, liquidoCentavos: 1_474_950 })], [
        { mes: "03", motivo: "sem_leitura" },
      ]),
      ["02", "03"],
    );

    expect(soma?.brutoCentavos).toBe(2_000_000);
    expect(cobertura.comContracheque).toBe(2);
    expect(cobertura.lidos).toBe(1);
    expect(cobertura.fora).toEqual([{ mes: "03", motivo: "sem_leitura" }]);
  });

  it("período sem nenhum mês lido devolve soma nula e a lista dos que ficaram fora", () => {
    const { soma, cobertura } = pedacosDoContracheque(
      dto([mes("01")], [{ mes: "04", motivo: "nao_confere" }]),
      ["04"],
    );

    expect(soma).toBeNull();
    expect(cobertura).toEqual({ comContracheque: 1, lidos: 0, fora: [{ mes: "04", motivo: "nao_confere" }] });
  });

  it("mês escolhido sem contracheque guardado não conta como fora", () => {
    const { soma, cobertura } = pedacosDoContracheque(dto([mes("01")]), ["01", "09"]);

    expect(soma).not.toBeNull();
    expect(cobertura).toEqual({ comContracheque: 1, lidos: 1, fora: [] });
  });

  it("rubricas somam por nome em cada pedaço, contam meses e saem do maior para o menor", () => {
    const { soma } = pedacosDoContracheque(
      dto([
        mes("01", {
          rubricas: [
            { nome: "PLANO DE SAUDE", categoria: "saude", valorCentavos: 30_000 },
            { nome: "COPARTICIPACAO SAUDE", categoria: "saude", valorCentavos: 12_000 },
          ],
        }),
        mes("02", { rubricas: [{ nome: "PLANO DE SAUDE", categoria: "saude", valorCentavos: 31_000 }] }),
      ]),
      null,
    );

    expect(soma?.pedacos.find((p) => p.chave === "saude")?.rubricas).toEqual([
      { nome: "PLANO DE SAUDE", centavos: 61_000, meses: 2 },
      { nome: "COPARTICIPACAO SAUDE", centavos: 12_000, meses: 1 },
    ]);
  });

  it("rubrica de categoria desconhecida vai para Outros descontos", () => {
    const { soma } = pedacosDoContracheque(
      dto([
        mes("01", {
          descontosCentavos: 300_000,
          saudeCentavos: 30_000,
          emprestimoCentavos: 100_000,
          previdenciaCentavos: 100_000,
          impostoCentavos: 50_000,
          outrosCentavos: 100_000,
          rubricas: [{ nome: "SEGURO VIDA", categoria: "seguro", valorCentavos: 100_000 }],
        }),
      ]),
      null,
    );

    const outros = soma?.pedacos.find((p) => p.chave === "outros");
    expect(outros?.centavos).toBe(100_000);
    expect(outros?.rubricas).toEqual([{ nome: "SEGURO VIDA", centavos: 100_000, meses: 1 }]);
  });

  it("caracterização: contracheque com líquido negativo preserva as somas e inclui os pedaços", () => {
    const mesComLiquidoNegativo = mes("01", {
      brutoCentavos: 100_000,
      descontosCentavos: 150_000,
      liquidoCentavos: -50_000,
      impostoCentavos: 150_000,
      saudeCentavos: 0,
      previdenciaCentavos: 0,
      emprestimoCentavos: 0,
      outrosCentavos: 0,
    });
    const { soma } = pedacosDoContracheque(dto([mesComLiquidoNegativo]), null);
    expect(soma).not.toBeNull();
    expect(soma?.liquidoCentavos).toBe(-50_000);
    expect(soma?.brutoCentavos).toBe(100_000);
    expect(soma?.descontosCentavos).toBe(150_000);
    expect(soma?.pedacos.map((p) => p.chave)).toEqual(["liquido", "imposto"]);
  });

  it("(B-EX-17) zera todos os percentuais quando o líquido do período é zero ou negativo", () => {
    const { soma: somaNeg } = pedacosDoContracheque(
      dto([
        mes("01", {
          brutoCentavos: 100_000,
          descontosCentavos: 150_000,
          liquidoCentavos: -50_000,
          impostoCentavos: 150_000,
          saudeCentavos: 0,
          previdenciaCentavos: 0,
          emprestimoCentavos: 0,
          outrosCentavos: 0,
        }),
      ]),
      null,
    );
    expect(somaNeg?.pedacos.map((p) => p.percentual)).toEqual([0, 0]);

    const { soma: somaZero } = pedacosDoContracheque(
      dto([
        mes("01", {
          brutoCentavos: 100_000,
          descontosCentavos: 100_000,
          liquidoCentavos: 0,
          impostoCentavos: 100_000,
          saudeCentavos: 0,
          previdenciaCentavos: 0,
          emprestimoCentavos: 0,
          outrosCentavos: 0,
        }),
      ]),
      null,
    );
    expect(somaZero?.pedacos.map((p) => p.percentual)).toEqual([0, 0]);
  });

  it("(B-EX-17) faixaDeMeses devolve lista vazia quando inicio > fim sem lançar RangeError", () => {
    expect(faixaDeMeses("09", "03")).toEqual([]);
    expect(faixaDeMeses("02", "04")).toEqual(["02", "03", "04"]);
  });
});
