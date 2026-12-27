import { afterEach, describe, expect, it } from "vitest";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import type {
  AmortizarOuInvestirEntrada,
  FinanciamentoEntrada,
  IdadeDoMilhaoEntrada,
  IndependenciaEntrada,
  JurosCompostosEntrada,
  Resposta,
} from "@/types/calculadoras";
import { colunasCenario, lerCenarios, loteCenarios } from "./tabelaCenarios";

const MILHAO: IdadeDoMilhaoEntrada = {
  idadeAtualAnos: 30,
  patrimonioAtualCentavos: 5_000_000,
  aporteMensalCentavos: 100_000,
  taxaAnualBp: 1_000,
  metaCentavos: 100_000_000,
  inflacaoAnualBp: 450,
};
const JUROS: JurosCompostosEntrada = {
  inicialCentavos: 0,
  aporteCentavos: 50_000,
  taxaAnualBp: 1_000,
  meses: 240,
  inflacaoAnualBp: 450,
};
const SAC: FinanciamentoEntrada = { principalCentavos: 30_000_000, taxaAnualBp: 1_100, meses: 360 };
const AMORTIZAR: AmortizarOuInvestirEntrada = {
  saldoDevedorCentavos: 10_000_000,
  taxaDividaAnualBp: 1_200,
  meses: 120,
  valorExtraCentavos: 2_000_000,
  rendimentoAnualBp: 1_000,
  aliquotaIrBp: 1_500,
  modo: "prazo",
};
const INDEPENDENCIA: IndependenciaEntrada = {
  gastoMensalCentavos: 500_000,
  patrimonioAtualCentavos: 0,
  aporteMensalCentavos: 100_000,
  taxaAnualBp: 700,
  taxaRetiradaBp: 400,
};

const ok = (valor: number): Resposta => ({ estado: "ok", valor });
const NAO_ALCANCA: Resposta = { estado: "nao_alcanca", valor: null };
const INVALIDA: Resposta = { estado: "invalida", valor: null };

afterEach(() => definirOculto(false));

/** O `Intl` separa «R$» do número com espaço sem quebra: aqui vira espaço comum, para comparar com o texto legível. */
function ler(...args: Parameters<typeof lerCenarios>) {
  return JSON.parse(JSON.stringify(lerCenarios(...args)).replace(/ /g, " ")) as ReturnType<typeof lerCenarios>;
}

describe("colunasCenario", () => {
  it("dinheiro: metade (em reais inteiros), o seu número e o dobro", () => {
    expect(colunasCenario("idade-do-milhao", MILHAO)).toEqual([
      { nome: "menos", valor: 50_000 },
      { nome: "atual", valor: 100_000 },
      { nome: "mais", valor: 200_000 },
    ]);
    expect(colunasCenario("juros-compostos", { ...JUROS, aporteCentavos: 33_333 })[0]).toEqual({ nome: "menos", valor: 16_700 });
  });

  it("prazo do SAC: 10 anos a menos (nunca abaixo de 1 ano) e 5 a mais", () => {
    expect(colunasCenario("sac-price", SAC).map((c) => c.valor)).toEqual([240, 360, 420]);
    expect(colunasCenario("sac-price", { ...SAC, meses: 60 }).map((c) => c.valor)).toEqual([12, 60, 120]);
  });

  it("coluna igual ao seu número some; campo em zero ganha um «mais» de exemplo", () => {
    expect(colunasCenario("sac-price", { ...SAC, meses: 12 }).map((c) => c.nome)).toEqual(["atual", "mais"]);
    expect(colunasCenario("independencia-financeira", { ...INDEPENDENCIA, aporteMensalCentavos: 0 })).toEqual([
      { nome: "atual", valor: 0 },
      { nome: "mais", valor: 100_000 },
    ]);
  });

  it("B-CALC-6: prazo curto no SAC (< 12 meses) não cria coluna «menos» maior que o prazo atual", () => {
    expect(colunasCenario("sac-price", { ...SAC, meses: 6 }).map((c) => c.nome)).toEqual(["atual", "mais"]);
  });

  it("o lote troca só o campo do cenário, na ordem das colunas", () => {
    expect(loteCenarios("amortizar-investir", AMORTIZAR)).toEqual([
      { ...AMORTIZAR, valorExtraCentavos: 1_000_000 },
      AMORTIZAR,
      { ...AMORTIZAR, valorExtraCentavos: 4_000_000 },
    ]);
  });

  it("B-CALC-19: limita prazo do SAC a 1200 meses e valor extra ao saldo devedor", () => {
    const colunasSac = colunasCenario("sac-price", { ...SAC, meses: 1200 });
    const maisSac = colunasSac.find((c) => c.nome === "mais");
    expect(maisSac).toBeUndefined();

    const colunasSac1180 = colunasCenario("sac-price", { ...SAC, meses: 1180 });
    expect(colunasSac1180.find((c) => c.nome === "mais")?.valor).toBe(1200);

    const colunasAmortizar = colunasCenario("amortizar-investir", {
      ...AMORTIZAR,
      saldoDevedorCentavos: 10_000_000,
      valorExtraCentavos: 6_000_000,
    });
    const maisAmortizar = colunasAmortizar.find((c) => c.nome === "mais");
    expect(maisAmortizar?.valor).toBe(10_000_000);
  });

  it("B2-CALC-6: limita «mais» ao teto VALOR_MAXIMO_CENTAVOS e omite coluna «mais» quando não supera o atual", () => {
    const teto = 10_000_000_000_000;
    expect(
      colunasCenario("juros-compostos", { ...JUROS, aporteCentavos: 6_000_000_000_000 }).find((c) => c.nome === "mais")?.valor,
    ).toBe(teto);
    expect(
      colunasCenario("idade-do-milhao", { ...MILHAO, aporteMensalCentavos: 6_000_000_000_000 }).find((c) => c.nome === "mais")?.valor,
    ).toBe(teto);
    expect(
      colunasCenario("independencia-financeira", { ...INDEPENDENCIA, aporteMensalCentavos: 6_000_000_000_000 }).find(
        (c) => c.nome === "mais",
      )?.valor,
    ).toBe(teto);

    expect(colunasCenario("juros-compostos", { ...JUROS, aporteCentavos: teto }).find((c) => c.nome === "mais")).toBeUndefined();
    expect(
      colunasCenario("amortizar-investir", {
        ...AMORTIZAR,
        saldoDevedorCentavos: 10_000_000,
        valorExtraCentavos: 12_000_000,
      }).find((c) => c.nome === "mais"),
    ).toBeUndefined();
    expect(colunasCenario("sac-price", { ...SAC, meses: 1800 }).find((c) => c.nome === "mais")).toBeUndefined();
  });
});

describe("lerCenarios", () => {
  it("Milhão: idade em que chega e quanto antes ou depois do seu número", () => {
    const [menos, atual, mais] = ler("idade-do-milhao", MILHAO, [ok(320), ok(277), ok(220)]);
    expect(menos).toMatchObject({ titulo: "Menos", campo: "R$ 500,00", resposta: "aos 56 anos e 8 meses" });
    expect(menos.comparacao).toEqual({ sentido: "atrapalha", texto: "Chega 3 anos e 7 meses depois" });
    expect(atual).toMatchObject({ titulo: "Seu número", campo: "R$ 1.000,00", resposta: "aos 53 anos e 1 mês", comparacao: null });
    expect(mais.comparacao).toEqual({ sentido: "ajuda", texto: "Chega 4 anos e 9 meses antes" });
  });

  it("Milhão e Independência: passar a chegar ou deixar de chegar tem frase própria", () => {
    const [menos, , mais] = ler("idade-do-milhao", MILHAO, [NAO_ALCANCA, ok(900), ok(0)]);
    expect(menos).toMatchObject({ resposta: "Não chega em 80 anos", comparacao: { sentido: "atrapalha", texto: "Deixa de chegar" } });
    expect(mais.resposta).toBe("Meta já alcançada");
    const [, atual, maisInd] = ler("independencia-financeira", INDEPENDENCIA, [ok(10), NAO_ALCANCA, ok(0)]);
    expect(atual.resposta).toBe("Não chega em 70 anos");
    expect(maisInd).toMatchObject({ resposta: "Hoje", comparacao: { sentido: "ajuda", texto: "Passa a chegar" } });
  });

  it("Juros, SAC e Amortizar: a resposta de cada um e a diferença em dinheiro", () => {
    const juros = ler("juros-compostos", JUROS, [ok(10_000_000), ok(20_000_000), ok(40_000_000)]);
    expect(juros[0]).toMatchObject({ resposta: "R$ 100.000,00", comparacao: { sentido: "atrapalha", texto: "Termina com R$ 100.000,00 a menos" } });
    const sac = ler("sac-price", SAC, [ok(3_000_000), ok(5_000_000), ok(6_000_000)]);
    expect(sac.map((c) => c.campo)).toEqual(["20 anos", "30 anos", "35 anos"]);
    expect(sac[2]).toMatchObject({ resposta: "Economia de R$ 60.000,00", comparacao: { sentido: "muda" } });
    const amortizar = ler("amortizar-investir", AMORTIZAR, [ok(-150_000), ok(0), ok(300_000)]);
    expect(amortizar.map((c) => c.resposta)).toEqual(["Investir vence por R$ 1.500,00", "Empate", "Amortizar vence por R$ 3.000,00"]);
    expect(amortizar[2].comparacao).toEqual({ sentido: "muda", texto: "Pende R$ 3.000,00 para amortizar" });
  });

  it("mesma resposta: «não muda»; cenário fora da faixa do Rust não compara", () => {
    const [menos, , mais] = ler("juros-compostos", JUROS, [ok(5), ok(5), INVALIDA]);
    expect(menos.comparacao).toEqual({ sentido: "nao_muda", texto: "Não muda a resposta" });
    expect(mais).toMatchObject({ resposta: "Fora do que a conta aceita", comparacao: null, invalida: true });
  });

  it("lote de outro tamanho (resposta velha) não vira cenário", () => {
    expect(ler("idade-do-milhao", MILHAO, [ok(1), ok(2)])).toEqual([]);
  });

  it("com «Mostrar valores» desligado, nenhum dinheiro aparece", () => {
    definirOculto(true);
    const juros = ler("juros-compostos", JUROS, [ok(10_000_000), ok(20_000_000), ok(40_000_000)]);
    const textos = juros.flatMap((c) => [c.campo, c.resposta, c.comparacao?.texto ?? ""]).join(" ");
    expect(textos).not.toMatch(/\d/);
    expect(textos).toContain(MASCARA_OCULTA);
  });
});
