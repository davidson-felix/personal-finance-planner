import { describe, expect, it } from "vitest";
import type { ClasseAlocacaoDetalhe, PosicaoComCotacao } from "@/types/domain";
import { idDeTeste } from "@/test/ids";
import {
  CLASSE_POR_TIPO,
  TIPO_PADRAO_POR_CLASSE,
  agruparPorClasse,
  cotacaoMaisAntiga,
  desvioMaximo,
  ordenarPosicoes,
  resolverClasseDaUrl,
  respostaMeta,
  resumoPatrimonioAlocado,
  retornoPosicaoBp,
  tipoPadraoDaClasse,
  valorPosicaoCentavos,
} from "./alocacao";

function posicao(extra: Partial<PosicaoComCotacao> = {}): PosicaoComCotacao {
  return {
    id: idDeTeste("pos"),
    tipo: "acao",
    ticker: "TESTE3",
    tickerGlobal: null,
    quantidadeMicros: 1_000_000,
    precoMedioCentavos: 1_000,
    moeda: "BRL",
    precoAtualCentavos: 1_200,
    valorAtualCentavos: 1_200,
    valorAtualCentavosBrl: 1_200,
    lucroPrejuizoCentavosBrl: 200,
    cotacaoObtidaEm: "2026-01-01T00:00:00Z",
    cotacaoFonteNome: "teste",
    cotacaoFonteUrl: "https://x",
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
    ...extra,
  };
}

function classe(extra: Partial<ClasseAlocacaoDetalhe> = {}): ClasseAlocacaoDetalhe {
  return {
    classe: "Renda Fixa",
    valorAtualCentavosBrl: 0,
    atualBp: 0,
    alvoBp: 4000,
    desvioBp: 0,
    ...extra,
  };
}

describe("resumoPatrimonioAlocado", () => {
  it("soma valorAtualCentavosBrl e lucroPrejuizoCentavosBrl de todas as posições, ignorando null como zero", () => {
    const r = resumoPatrimonioAlocado([
      posicao({ valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: 100 }),
      posicao({ valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: null }),
      posicao({ valorAtualCentavosBrl: 2_000, lucroPrejuizoCentavosBrl: -50 }),
    ]);

    expect(r.totalCentavos).toBe(3_000);
    expect(r.lucroCentavosBrl).toBe(50);
    expect(r.semValor).toBe(1);
  });

  it("custo total é derivado de valor - lucro, nunca recalculado a partir do preço médio", () => {
    const r = resumoPatrimonioAlocado([posicao({ valorAtualCentavosBrl: 1_500, lucroPrejuizoCentavosBrl: 300 })]);
    expect(r.custoTotalCentavos).toBe(1_200);
    expect(r.semValor).toBe(0);
  });

  it("sem posições devolve tudo zerado, semValor zero e retornoBp null", () => {
    const r = resumoPatrimonioAlocado([]);
    expect(r).toEqual({
      totalCentavos: 0,
      custoTotalCentavos: 0,
      lucroCentavosBrl: 0,
      retornoBp: null,
      semValor: 0,
      semCotacao: 0,
      semCambio: 0,
      liquidoCentavos: 0,
      impostosCustodiaCentavos: 0,
    });
  });

  it("retornoBp null quando custo total é zero ou negativo", () => {
    const r = resumoPatrimonioAlocado([posicao({ valorAtualCentavosBrl: 100, lucroPrejuizoCentavosBrl: 100 })]);
    expect(r.custoTotalCentavos).toBe(0);
    expect(r.retornoBp).toBeNull();
  });

  it("posições com valorAtualCentavosBrl null contam em semValor e não alteram o total", () => {
    const r = resumoPatrimonioAlocado([
      posicao({ valorAtualCentavosBrl: 5_000, lucroPrejuizoCentavosBrl: 500 }),
      posicao({ valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: null }),
      posicao({ valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: 0 }),
    ]);
    expect(r.totalCentavos).toBe(5_000);
    expect(r.semValor).toBe(2);
  });

  it("posição em USD sem PTAX (valorAtualCentavosBrl null) conta em semValor", () => {
    const r = resumoPatrimonioAlocado([
      posicao({
        moeda: "USD",
        valorAtualCentavos: 10_000,
        valorAtualCentavosBrl: null,
        lucroPrejuizoCentavosBrl: null,
      }),
      posicao({
        moeda: "BRL",
        valorAtualCentavosBrl: 20_000,
        lucroPrejuizoCentavosBrl: 1_000,
      }),
    ]);
    expect(r.totalCentavos).toBe(20_000);
    expect(r.semValor).toBe(1);
  });

  it("líquido soma o líquido de quem tem e o bruto de quem não tem", () => {
    const r = resumoPatrimonioAlocado([
      posicao({ valorAtualCentavosBrl: 95_000, valorLiquidoCentavos: 91_673 }),
      posicao({ valorAtualCentavosBrl: 10_000, valorLiquidoCentavos: null }),
    ]);
    expect(r.liquidoCentavos).toBe(101_673);
    expect(r.impostosCustodiaCentavos).toBe(3_327);
  });
});

describe("desvioMaximo", () => {
  it("lista vazia devolve null", () => {
    expect(desvioMaximo([])).toBeNull();
  });

  it("escolhe a classe com maior desvio em módulo, não o mais negativo nem o mais positivo", () => {
    const r = desvioMaximo([
      classe({ classe: "Renda Fixa", desvioBp: -800 }),
      classe({ classe: "Ações BR", desvioBp: 300 }),
      classe({ classe: "FIIs", desvioBp: -2000 }),
      classe({ classe: "Internacional", desvioBp: 1500 }),
    ]);
    expect(r).toEqual({ classe: "FIIs", desvioBp: -2000 });
  });

  it("preserva o sinal do desvio da classe escolhida", () => {
    const r = desvioMaximo([classe({ classe: "Ações BR", desvioBp: 2500 }), classe({ classe: "FIIs", desvioBp: -500 })]);
    expect(r?.desvioBp).toBe(2500);
  });

  it("empate exato entre duas classes escolhe a primeira da lista recebida", () => {
    const r = desvioMaximo([
      classe({ classe: "Renda Fixa", desvioBp: 1000 }),
      classe({ classe: "Ações BR", desvioBp: -1000 }),
    ]);
    expect(r?.classe).toBe("Renda Fixa");
  });
});

describe("respostaMeta", () => {
  it("lista vazia devolve nível 'sim', classe null e desvio 0", () => {
    const r = respostaMeta([]);
    expect(r).toEqual({ nivel: "sim", classe: null, desvioBp: 0 });
  });

  // decisão V-CAR-8 de 14/11/2026: lista vazia devolve nível sim, classe null e desvio 0
  it("decisão V-CAR-8 de 14/11/2026: lista vazia devolve nível sim, classe null e desvio 0", () => {
    const r = respostaMeta([]);
    expect(r).toEqual({ nivel: "sim", classe: null, desvioBp: 0 });
  });

  // decisão V-CAR-8 de 14/11/2026: empate entre duas classes com mesmo desvio absoluto seleciona a primeira da ordem da lista
  it("decisão V-CAR-8 de 14/11/2026: empate entre duas classes com mesmo desvio absoluto seleciona a primeira da ordem da lista", () => {
    const r = respostaMeta([
      classe({ classe: "FIIs", desvioBp: -700 }),
      classe({ classe: "Internacional", desvioBp: 700 }),
    ]);
    expect(r.classe).toBe("FIIs");
    expect(r.nivel).toBe("quase");
    expect(r.desvioBp).toBe(-700);
  });

  it("cada nível: sim, quase, nao", () => {
    const sim = respostaMeta([
      classe({ classe: "Renda Fixa", desvioBp: 300 }),
      classe({ classe: "Ações BR", desvioBp: -200 }),
    ]);
    expect(sim).toEqual({ nivel: "sim", classe: "Renda Fixa", desvioBp: 300 });

    const quase = respostaMeta([
      classe({ classe: "Renda Fixa", desvioBp: 300 }),
      classe({ classe: "Ações BR", desvioBp: -700 }),
    ]);
    expect(quase).toEqual({ nivel: "quase", classe: "Ações BR", desvioBp: -700 });

    const nao = respostaMeta([
      classe({ classe: "FIIs", desvioBp: 1500 }),
      classe({ classe: "Ações BR", desvioBp: -700 }),
    ]);
    expect(nao).toEqual({ nivel: "nao", classe: "FIIs", desvioBp: 1500 });
  });

  it("limites exatos de 500 e 1000 bp", () => {
    expect(respostaMeta([classe({ classe: "RF", desvioBp: 500 })]).nivel).toBe("sim");
    expect(respostaMeta([classe({ classe: "RF", desvioBp: -500 })]).nivel).toBe("sim");
    expect(respostaMeta([classe({ classe: "RF", desvioBp: 501 })]).nivel).toBe("quase");
    expect(respostaMeta([classe({ classe: "RF", desvioBp: -501 })]).nivel).toBe("quase");

    expect(respostaMeta([classe({ classe: "RF", desvioBp: 1000 })]).nivel).toBe("quase");
    expect(respostaMeta([classe({ classe: "RF", desvioBp: -1000 })]).nivel).toBe("quase");
    expect(respostaMeta([classe({ classe: "RF", desvioBp: 1001 })]).nivel).toBe("nao");
    expect(respostaMeta([classe({ classe: "RF", desvioBp: -1001 })]).nivel).toBe("nao");
  });
});

describe("CLASSE_POR_TIPO", () => {
  it("TIPO_PADRAO_POR_CLASSE mapeia os tipos iniciais para cada classe", () => {
    expect(TIPO_PADRAO_POR_CLASSE["Renda Fixa"]).toBe("tesouro_direto");
    expect(TIPO_PADRAO_POR_CLASSE["Ações BR"]).toBe("acao");
    expect(TIPO_PADRAO_POR_CLASSE.FIIs).toBe("fii");
    expect(TIPO_PADRAO_POR_CLASSE.Internacional).toBe("bdr");
    expect(TIPO_PADRAO_POR_CLASSE.Cripto).toBe("cripto");
  });
});

describe("tipoPadraoDaClasse", () => {
  it("classes conhecidas devolvem o tipo da tabela e strings herdadas ou inexistentes devolvem acao", () => {
    expect(tipoPadraoDaClasse("Renda Fixa")).toBe("tesouro_direto");
    expect(tipoPadraoDaClasse("Ações BR")).toBe("acao");
    expect(tipoPadraoDaClasse("FIIs")).toBe("fii");
    expect(tipoPadraoDaClasse("Internacional")).toBe("bdr");
    expect(tipoPadraoDaClasse("Cripto")).toBe("cripto");

    expect(tipoPadraoDaClasse("constructor")).toBe("acao");
    expect(tipoPadraoDaClasse("toString")).toBe("acao");
    expect(tipoPadraoDaClasse("Inexistente")).toBe("acao");
  });
});

describe("agruparPorClasse", () => {
  it("agrupa cada posição em sua classe e separa Ações BR de FIIs", () => {
    const grupos = agruparPorClasse([
      posicao({ id: "a", tipo: "acao" }),
      posicao({ id: "f", tipo: "fii" }),
      posicao({ id: "b", tipo: "bdr" }),
      posicao({ id: "u", tipo: "etf_us" }),
      posicao({ id: "t", tipo: "tesouro_direto" }),
      posicao({ id: "c", tipo: "cripto" }),
    ]);
    const ids = (lista: PosicaoComCotacao[]) => lista.map((p) => p.id);
    expect(ids(grupos["Ações BR"])).toEqual(["a"]);
    expect(ids(grupos.FIIs)).toEqual(["f"]);
    expect(ids(grupos.Internacional)).toEqual(["b", "u"]);
    expect(ids(grupos["Renda Fixa"])).toEqual(["t"]);
    expect(ids(grupos.Cripto)).toEqual(["c"]);
  });
});

describe("resolverClasseDaUrl", () => {
  it("aceita ?classe= com os slugs oficiais", () => {
    expect(resolverClasseDaUrl(new URLSearchParams("classe=renda-fixa"))).toBe("Renda Fixa");
    expect(resolverClasseDaUrl(new URLSearchParams("classe=acoes-br"))).toBe("Ações BR");
    expect(resolverClasseDaUrl(new URLSearchParams("classe=fiis"))).toBe("FIIs");
    expect(resolverClasseDaUrl(new URLSearchParams("classe=internacional"))).toBe("Internacional");
    expect(resolverClasseDaUrl(new URLSearchParams("classe=cripto"))).toBe("Cripto");
  });

  it("traduz ?aba= legado mantendo compatibilidade", () => {
    expect(resolverClasseDaUrl(new URLSearchParams("aba=renda-fixa"))).toBe("Renda Fixa");
    expect(resolverClasseDaUrl(new URLSearchParams("aba=internacional"))).toBe("Internacional");
    expect(resolverClasseDaUrl(new URLSearchParams("aba=cripto"))).toBe("Cripto");
    expect(resolverClasseDaUrl(new URLSearchParams("aba=brasil"))).toBeNull();
    expect(resolverClasseDaUrl(new URLSearchParams("aba=geral"))).toBeNull();
  });

  it("ignora parâmetros desconhecidos e devolve null", () => {
    expect(resolverClasseDaUrl(new URLSearchParams(""))).toBeNull();
    expect(resolverClasseDaUrl(new URLSearchParams("classe=desconhecido"))).toBeNull();
  });

  it("ignora chaves de Object.prototype em ?classe= e devolve null", () => {
    expect(resolverClasseDaUrl(new URLSearchParams("classe=toString"))).toBeNull();
    expect(resolverClasseDaUrl(new URLSearchParams("classe=constructor"))).toBeNull();
    expect(resolverClasseDaUrl(new URLSearchParams("classe=__proto__"))).toBeNull();
    expect(resolverClasseDaUrl(new URLSearchParams("classe=valueOf"))).toBeNull();
  });
});

describe("cotacaoMaisAntiga", () => {
  it("lista vazia devolve null", () => {
    expect(cotacaoMaisAntiga([])).toBeNull();
  });

  it("posições todas sem cotação devolve null", () => {
    expect(
      cotacaoMaisAntiga([
        posicao({ cotacaoObtidaEm: null }),
        posicao({ cotacaoObtidaEm: null }),
      ]),
    ).toBeNull();
  });

  it("devolve a data ISO da cotação mais antiga", () => {
    const r = cotacaoMaisAntiga([
      posicao({ cotacaoObtidaEm: "2026-03-20T15:00:00Z" }),
      posicao({ cotacaoObtidaEm: "2026-01-10T10:00:00Z" }),
      posicao({ cotacaoObtidaEm: "2026-02-15T12:00:00Z" }),
      posicao({ cotacaoObtidaEm: null }),
    ]);
    expect(r).toBe("2026-01-10T10:00:00Z");
  });
});

describe("valorPosicaoCentavos", () => {
  it("prioriza valorLiquidoCentavos sobre valorAtualCentavosBrl", () => {
    expect(valorPosicaoCentavos(posicao({ valorAtualCentavosBrl: 10_000, valorLiquidoCentavos: 8_500 }))).toBe(8_500);
    expect(valorPosicaoCentavos(posicao({ valorAtualCentavosBrl: 10_000, valorLiquidoCentavos: null }))).toBe(10_000);
    expect(valorPosicaoCentavos(posicao({ valorAtualCentavosBrl: null, valorLiquidoCentavos: null }))).toBeNull();
  });
});

describe("retornoPosicaoBp", () => {
  it("calcula retorno em pontos-base baseado em lucro e custo", () => {
    // valor 12.000, lucro 2.000 -> custo 10.000 -> 2.000 / 10.000 = 20% = 2.000 bp
    const p = posicao({ valorAtualCentavosBrl: 12_000, lucroPrejuizoCentavosBrl: 2_000 });
    expect(retornoPosicaoBp(p)).toBe(2_000);
  });

  it("devolve null quando lucro ou valorAtualCentavosBrl é null", () => {
    expect(retornoPosicaoBp(posicao({ valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: 100 }))).toBeNull();
    expect(retornoPosicaoBp(posicao({ valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: null }))).toBeNull();
  });

  it("devolve null quando custo de aquisição é zero ou negativo", () => {
    // custo = 1.000 - 1.000 = 0
    expect(retornoPosicaoBp(posicao({ valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: 1_000 }))).toBeNull();
    // custo = 1.000 - 1.500 = -500
    expect(retornoPosicaoBp(posicao({ valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: 1_500 }))).toBeNull();
  });
});

describe("ordenarPosicoes", () => {
  it("ordena por ativo asc (A-Z) e desc (Z-A)", () => {
    const p1 = posicao({ id: "1", ticker: "VALE3" });
    const p2 = posicao({ id: "2", ticker: "BBAS3" });
    const p3 = posicao({ id: "3", ticker: "PETR4" });

    const asc = ordenarPosicoes([p1, p2, p3], { coluna: "ativo", direcao: "asc" });
    expect(asc.map((p) => p.ticker)).toEqual(["BBAS3", "PETR4", "VALE3"]);

    const desc = ordenarPosicoes([p1, p2, p3], { coluna: "ativo", direcao: "desc" });
    expect(desc.map((p) => p.ticker)).toEqual(["VALE3", "PETR4", "BBAS3"]);
  });

  it("ordena por valor asc (menor para maior) com nulos no fim", () => {
    const p1 = posicao({ id: "1", valorAtualCentavosBrl: 5_000 });
    const p2 = posicao({ id: "2", valorAtualCentavosBrl: null });
    const p3 = posicao({ id: "3", valorAtualCentavosBrl: 1_000 });

    const asc = ordenarPosicoes([p1, p2, p3], { coluna: "valor", direcao: "asc" });
    expect(asc.map((p) => p.id)).toEqual(["3", "1", "2"]);
  });

  it("ordena por valor desc (maior para menor) com nulos no fim", () => {
    const p1 = posicao({ id: "1", valorAtualCentavosBrl: 5_000 });
    const p2 = posicao({ id: "2", valorAtualCentavosBrl: null });
    const p3 = posicao({ id: "3", valorAtualCentavosBrl: 1_000 });

    const desc = ordenarPosicoes([p1, p2, p3], { coluna: "valor", direcao: "desc" });
    expect(desc.map((p) => p.id)).toEqual(["1", "3", "2"]);
  });

  it("ordena por retorno asc com nulos no fim", () => {
    const p1 = posicao({ id: "1", valorAtualCentavosBrl: 11_000, lucroPrejuizoCentavosBrl: 1_000 });
    const p2 = posicao({ id: "2", valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: null });
    const p3 = posicao({ id: "3", valorAtualCentavosBrl: 9_500, lucroPrejuizoCentavosBrl: -500 });
    const p4 = posicao({ id: "4", valorAtualCentavosBrl: 12_500, lucroPrejuizoCentavosBrl: 2_500 });

    const asc = ordenarPosicoes([p1, p2, p3, p4], { coluna: "retorno", direcao: "asc" });
    expect(asc.map((p) => p.id)).toEqual(["3", "1", "4", "2"]);
  });

  it("ordena por retorno desc com nulos no fim", () => {
    const p1 = posicao({ id: "1", valorAtualCentavosBrl: 11_000, lucroPrejuizoCentavosBrl: 1_000 });
    const p2 = posicao({ id: "2", valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: null });
    const p3 = posicao({ id: "3", valorAtualCentavosBrl: 9_500, lucroPrejuizoCentavosBrl: -500 });
    const p4 = posicao({ id: "4", valorAtualCentavosBrl: 12_500, lucroPrejuizoCentavosBrl: 2_500 });

    const desc = ordenarPosicoes([p1, p2, p3, p4], { coluna: "retorno", direcao: "desc" });
    expect(desc.map((p) => p.id)).toEqual(["4", "1", "3", "2"]);
  });

  it("estabilidade: mantém ordem relativa de entrada em empate de valor, retorno e nulos", () => {
    const p1 = posicao({ id: "a", valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: 100 });
    const p2 = posicao({ id: "b", valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: 100 });
    const p3 = posicao({ id: "c", valorAtualCentavosBrl: 1_000, lucroPrejuizoCentavosBrl: 100 });

    expect(ordenarPosicoes([p1, p2, p3], { coluna: "valor", direcao: "asc" }).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(ordenarPosicoes([p1, p2, p3], { coluna: "retorno", direcao: "desc" }).map((p) => p.id)).toEqual(["a", "b", "c"]);

    const n1 = posicao({ id: "n1", valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: null });
    const n2 = posicao({ id: "n2", valorAtualCentavosBrl: null, lucroPrejuizoCentavosBrl: null });
    expect(ordenarPosicoes([n1, n2], { coluna: "retorno", direcao: "asc" }).map((p) => p.id)).toEqual(["n1", "n2"]);
    expect(ordenarPosicoes([n1, n2], { coluna: "retorno", direcao: "desc" }).map((p) => p.id)).toEqual(["n1", "n2"]);
  });
});

function mulberry32(a: number) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("propriedades do resumo e da alocação", () => {
  const SEMENTE = 0x506f7274; // "Port"
  const TIPOS_POSSIVEIS = [
    "acao",
    "fii",
    "bdr",
    "etf_global",
    "acao_us",
    "etf_us",
    "tesouro_direto",
    "cripto",
  ] as const;

  it(`resumoPatrimonioAlocado: custo = total - lucro e semValor = contagem de null (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    for (let c = 0; c < 100; c++) {
      const qtd = Math.floor(rng() * 20);
      const carteira: PosicaoComCotacao[] = [];
      for (let i = 0; i < qtd; i++) {
        const temValor = rng() > 0.3;
        const valor = temValor ? Math.floor(rng() * 1_000_000) : null;
        const lucro = temValor ? Math.floor(rng() * 200_000) - 100_000 : null;
        carteira.push(
          posicao({
            id: `p-${c}-${i}`,
            valorAtualCentavosBrl: valor,
            lucroPrejuizoCentavosBrl: lucro,
          }),
        );
      }

      const r = resumoPatrimonioAlocado(carteira);
      expect(r.custoTotalCentavos).toBe(r.totalCentavos - r.lucroCentavosBrl);
      expect(r.semValor).toBe(carteira.filter((p) => p.valorAtualCentavosBrl === null).length);
    }
  });

  it(`agruparPorClasse é partição: soma dos grupos = total da entrada e cada tipo na sua classe (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    for (let c = 0; c < 100; c++) {
      const qtd = Math.floor(rng() * 30);
      const carteira: PosicaoComCotacao[] = [];
      for (let i = 0; i < qtd; i++) {
        const tipoIdx = Math.floor(rng() * TIPOS_POSSIVEIS.length);
        carteira.push(
          posicao({
            id: `p-${c}-${i}`,
            tipo: TIPOS_POSSIVEIS[tipoIdx],
          }),
        );
      }

      const grupos = agruparPorClasse(carteira);
      const somaGrupos = Object.values(grupos).reduce((soma, lista) => soma + lista.length, 0);
      expect(somaGrupos).toBe(carteira.length);

      for (const p of carteira) {
        expect(grupos[CLASSE_POR_TIPO[p.tipo]]).toContainEqual(p);
      }
    }
  });
});

describe("B3: resumoPatrimonioAlocado distingue sem cotação de sem câmbio", () => {
  it("ativo USD com cotação e sem PTAX devolve semCambio: 1 e semCotacao: 0", () => {
    const r = resumoPatrimonioAlocado([
      posicao({
        moeda: "USD",
        precoAtualCentavos: 15_000,
        valorAtualCentavos: 150_000,
        valorAtualCentavosBrl: null,
      }),
    ]);
    expect(r.semCambio).toBe(1);
    expect(r.semCotacao).toBe(0);
  });
});
