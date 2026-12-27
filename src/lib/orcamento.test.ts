import { describe, expect, it } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { idDeTeste } from "@/test/ids";
import {
  calcularCapacidadeAporte,
  comparativoOrcamento,
  contaDoMes,
  pedemVoce,
  porVencimento,
  slugCategoria,
  somarRealizado,
} from "./orcamento";


function conta(categoria: string, valorFinal: number | null, extra: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id: idDeTeste(categoria),
    entidadeChave: null,
    entidadeNome: categoria,
    categoria,
    competenciaAno: "2026",
    competenciaMes: "JAN",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal,
    previstoCentavos: null,
    vencimento: null,
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
    ...extra,
  };
}

describe("comparativoOrcamento", () => {
  it("categoria sem meta definida entra com frac null e status 'sem'", () => {
    const linhas = comparativoOrcamento([conta("Mercado", 10_000)], {});

    expect(linhas).toEqual([
      { categoria: "Mercado", orcadoCentavos: null, realizadoCentavos: 10_000, percentual: null, status: "sem" },
    ]);
  });

  it("categoria com meta e sem nenhum gasto no mês ainda aparece, realizado zero", () => {
    const linhas = comparativoOrcamento([], { Lazer: 30_000 });

    expect(linhas).toEqual([
      { categoria: "Lazer", orcadoCentavos: 30_000, realizadoCentavos: 0, percentual: 0, status: "ok" },
    ]);
  });

  it("abaixo de 80% da meta é 'ok'", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", 70_00)], { Mercado: 100_00 });
    expect(linha.status).toBe("ok");
    expect(linha.percentual).toBe(70);
  });

  it("entre 80% e 100% da meta é 'alerta'", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", 85_00)], { Mercado: 100_00 });
    expect(linha.status).toBe("alerta");
  });

  it("acima da meta é 'estourou', e o percentual passa de 100", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", 250_00)], { Mercado: 100_00 });
    expect(linha.status).toBe("estourou");
    expect(linha.percentual).toBe(250);
    expect(linha.realizadoCentavos).toBe(250_00);
  });

  it("meta zerada com algum gasto estoura na hora (nunca divide por zero)", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", 100)], { Mercado: 0 });
    expect(linha.status).toBe("estourou");
    expect(linha.percentual).toBeNull();
  });

  it("meta zerada sem nenhum gasto fica 'ok'", () => {
    const [linha] = comparativoOrcamento([], { Mercado: 0 });
    expect(linha.status).toBe("ok");
    expect(linha.percentual).toBeNull();
  });

  it("soma múltiplas contas da mesma categoria, mas nunca conta as com valor ainda não extraído", () => {
    const [linha] = comparativoOrcamento(
      [conta("Mercado", 10_00), conta("Mercado", 20_00), conta("Mercado", null)],
      { Mercado: 100_00 },
    );
    expect(linha.realizadoCentavos).toBe(30_00);
  });

  it("exatamente 80% é 'alerta' e um centavo abaixo é 'ok' — comparação em inteiros, sem float", () => {
    expect(comparativoOrcamento([conta("Mercado", 80_00)], { Mercado: 100_00 })[0].status).toBe("alerta");
    expect(comparativoOrcamento([conta("Mercado", 79_99)], { Mercado: 100_00 })[0].status).toBe("ok");
    // 0,1 + 0,2 ≠ 0,3 em float: 3 de 10 centavos é 30%, 24 de 30 é 80% cravado.
    expect(comparativoOrcamento([conta("Mercado", 24)], { Mercado: 30 })[0].status).toBe("alerta");
  });

  it("percentual é inteiro truncado, para o texto nunca dizer 80% numa linha 'ok'", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", 79_99)], { Mercado: 100_00 });
    expect(linha.percentual).toBe(79);
    expect(Number.isInteger(linha.percentual)).toBe(true);
  });

  it("entre duas estouradas, a mais estourada vem primeiro", () => {
    const linhas = comparativoOrcamento(
      [conta("Pouco", 110_00), conta("Muito", 300_00)],
      { Pouco: 100_00, Muito: 100_00 },
    );
    expect(linhas.map((l) => l.categoria)).toEqual(["Muito", "Pouco"]);
  });

  it("ordena por percentual decrescente (mais estourada primeiro), sem-meta sempre por último", () => {
    const linhas = comparativoOrcamento(
      [conta("Estourada", 200_00), conta("Sem meta", 50_00), conta("Ok", 10_00)],
      { Estourada: 100_00, Ok: 100_00 },
    );

    expect(linhas.map((l) => l.categoria)).toEqual(["Estourada", "Ok", "Sem meta"]);
  });

  it("categoria vazia cai em 'Outros'", () => {
    const linhas = comparativoOrcamento([conta("", 10_00)], {});
    expect(linhas[0].categoria).toBe("Outros");
  });
});

describe("calcularCapacidadeAporte", () => {
  it("sem receita configurada devolve null, nunca assume receita zero", () => {
    expect(calcularCapacidadeAporte(null, 100_00)).toBeNull();
  });

  it("receita maior que o gasto do mês devolve capacidade positiva", () => {
    expect(calcularCapacidadeAporte(500_000, 300_000)).toBe(200_000);
  });

  it("gasto do mês maior que a receita devolve capacidade negativa", () => {
    expect(calcularCapacidadeAporte(300_000, 500_000)).toBe(-200_000);
  });

  it("receita igual ao gasto do mês devolve zero", () => {
    expect(calcularCapacidadeAporte(300_000, 300_000)).toBe(0);
  });
});

describe("somarRealizado", () => {
  it("soma valorFinal de todas as contas, ignorando as sem valor", () => {
    expect(somarRealizado([conta("Mercado", 100_00), conta("Lazer", 50_00), conta("Luz", null)])).toBe(150_00);
  });

  it("lista vazia soma zero", () => {
    expect(somarRealizado([])).toBe(0);
  });

  it("bate com a soma de realizadoCentavos do comparativoOrcamento", () => {
    const contas = [conta("Mercado", 100_00), conta("", 30_00), conta("Mercado", 20_00), conta("Luz", null)];
    const viaLinhas = comparativoOrcamento(contas, { Lazer: 500_00 }).reduce((s, l) => s + l.realizadoCentavos, 0);
    expect(somarRealizado(contas)).toBe(viaLinhas);
  });

  it("conta pendente soma a faixa vigente em hoje no total e na categoria, o mesmo valor do Extrato", () => {
    const multa: ContaSaida["faixas"] = [
      { ate: "2026-05-20", valorCentavos: 8000, tipo: "normal" },
      { ate: null, valorCentavos: 10000, tipo: "encargo" },
    ];
    const contas = [conta("Carro", 8000, { faixas: multa })];
    expect(somarRealizado(contas, "2026-06-27")).toBe(10000);
    expect(comparativoOrcamento(contas, {}, "2026-06-27")[0].realizadoCentavos).toBe(10000);
  });
});


describe("slugCategoria", () => {
  it("começa pela forma legível: minúsculas, sem acento, espaços viram hífen", () => {
    expect(slugCategoria("Casa e Lazer")).toMatch(/^casa-e-lazer-[a-z0-9]+$/);
    expect(slugCategoria("Saúde")).toMatch(/^saude-[a-z0-9]+$/);
    expect(slugCategoria("")).toMatch(/^categoria-[a-z0-9]+$/);
  });

  it("só tem caracteres seguros para id e seletor CSS", () => {
    for (const c of ["Alimentação & Mercado", "A.B", "🍕 Lanche", "a/b\\c", "  "]) {
      expect(slugCategoria(c)).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("é o mesmo para a mesma categoria (Orçamentos e a tabela acham a mesma linha)", () => {
    expect(slugCategoria("Água")).toBe(slugCategoria("Água"));
  });

  it("categorias que só diferem em acento, caixa ou pontuação não dividem o mesmo id", () => {
    const parecidas = ["Água", "agua", "Agua", "A  B", "A.B", "a-b", "", "categoria"];
    expect(new Set(parecidas.map(slugCategoria)).size).toBe(parecidas.length);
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

describe("propriedade: somas do comparativo fecham em qualquer mês", () => {
  const SEMENTE = 0x0c4a2026;
  // "" cai em "Outros" — entra no conjunto para a propriedade cobrir a troca de nome.
  const CATEGORIAS = ["Mercado", "Saúde", "Água", "Educação", "Lazer", ""];

  function gerarMes(rng: () => number) {
    const contas: ContaSaida[] = [];
    const n = Math.floor(rng() * 31);
    for (let i = 0; i < n; i++) {
      const categoria = CATEGORIAS[Math.floor(rng() * CATEGORIAS.length)];
      // 1 em 10 é estorno (valor negativo), para a conta do mês fechar com ele também.
      const valor = rng() < 0.1 ? null : Math.floor(rng() * 1_000_000_000) * (rng() < 0.1 ? -1 : 1);
      contas.push(conta(categoria, valor));
    }
    const metas: Record<string, number> = {};
    for (const categoria of CATEGORIAS.filter(Boolean)) {
      if (rng() < 0.5) metas[categoria] = rng() < 0.1 ? 0 : Math.floor(rng() * 1_000_000_000);
    }
    return { contas, metas };
  }

  it(`500 meses gerados (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    for (let mes = 0; mes < 500; mes++) {
      const { contas, metas } = gerarMes(rng);
      const linhas = comparativoOrcamento(contas, metas, "2026-10-15");
      const contexto = JSON.stringify({ mes, metas, valores: contas.map((c) => [c.categoria, c.valorFinal]) });

      const somaLinhas = linhas.reduce((s, l) => s + l.realizadoCentavos, 0);
      expect(somarRealizado(contas, "2026-10-15"), contexto).toBe(somaLinhas);

      const realizadoSemMeta = linhas
        .filter((l) => l.orcadoCentavos == null)
        .reduce((s, l) => s + l.realizadoCentavos, 0);

      const receita = Math.floor(rng() * 2_000_000_000) - 200_000_000;
      const fecho = contaDoMes(linhas, receita);
      expect(fecho, contexto).not.toBeNull();
      if (fecho) {
        expect(fecho.gasto + fecho.aGastar + fecho.semDestino, contexto).toBe(receita);
        expect(fecho.gasto, contexto).toBe(somaLinhas);
        expect(fecho.fora, contexto).toBeGreaterThanOrEqual(realizadoSemMeta);
        expect(fecho.aGastar, contexto).toBeGreaterThanOrEqual(0);
      }

      const statusValidos = new Set(["ok", "alerta", "limite", "estourou", "sem"]);
      expect(linhas.every((l) => statusValidos.has(l.status)), contexto).toBe(true);
      expect(linhas.every((l) => (l.orcadoCentavos == null) === (l.status === "sem")), contexto).toBe(true);

      const esperadas = new Set([
        ...Object.keys(metas),
        ...contas.filter((c) => c.valorFinal != null).map((c) => c.categoria || "Outros"),
      ]);
      const vistas = linhas.map((l) => l.categoria);
      expect(vistas.length, contexto).toBe(new Set(vistas).size);
      expect(new Set(vistas), contexto).toEqual(esperadas);

      const primeiraSemMeta = linhas.findIndex((l) => l.orcadoCentavos == null);
      if (primeiraSemMeta >= 0) {
        expect(linhas.slice(primeiraSemMeta).every((l) => l.orcadoCentavos == null), contexto).toBe(true);
      }
    }
  });
});

describe("ordem por razão com valores grandes", () => {
  // Razões 1 + 1/3e9 (A) e 1 + 1/(3e9+1) (B): A está mais estourada. O produto
  // cruzado passa de 2⁵³ e, em float, vira empate — o desempate pelo realizado
  // põe B na frente.
  it("B16: a mais estourada vem primeiro mesmo com valores perto de R$ 30 milhões", () => {
    const linhas = comparativoOrcamento(
      [conta("B", 3_000_000_002), conta("A", 3_000_000_001)],
      { A: 3_000_000_000, B: 3_000_000_001 },
    );
    expect(linhas.map((l) => l.categoria)).toEqual(["A", "B"]);
  });

  it("no teto (R$ 100 bilhões) a ordem segue a razão exata", () => {
    const linhas = comparativoOrcamento(
      [conta("B", 10_000_000_000_000), conta("A", 9_999_999_999_999)],
      { A: 9_999_999_999_998, B: 9_999_999_999_999 },
    );
    expect(linhas.map((l) => l.categoria)).toEqual(["A", "B"]);
  });
});

describe("bordas de dinheiro no comparativo", () => {
  const TETO = 10_000_000_000_000;

  it("meta e gasto no teto: 100 %, 'limite' (decisão de 28/10) e realizado exato", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", TETO)], { Mercado: TETO });
    expect(linha).toEqual({
      categoria: "Mercado",
      orcadoCentavos: TETO,
      realizadoCentavos: TETO,
      percentual: 100,
      status: "limite",
    });
  });

  it("um centavo abaixo da meta no teto é 'alerta' com 99 %", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", TETO - 1)], { Mercado: TETO });
    expect(linha.status).toBe("alerta");
    expect(linha.percentual).toBe(99);
    expect(linha.realizadoCentavos).toBe(TETO - 1);
  });

  it("D1: estorno (valor negativo) fica 'ok' com percentual em 0, e o realizado segue negativo", () => {
    const [linha] = comparativoOrcamento([conta("Mercado", -5_000)], { Mercado: 100_000 });
    expect(linha.status).toBe("ok");
    expect(linha.percentual).toBe(0);
    expect(linha.realizadoCentavos).toBe(-5_000);
  });

  it("estorno que zera a categoria deixa realizado 0 e 'ok'", () => {
    const [linha] = comparativoOrcamento(
      [conta("Mercado", 5_000), conta("Mercado", -5_000)],
      { Mercado: 100_000 },
    );
    expect(linha.realizadoCentavos).toBe(0);
    expect(linha.percentual).toBe(0);
    expect(linha.status).toBe("ok");
  });

  it("mês só com contas sem valor: nenhuma linha sem meta e realizado zero", () => {
    const contas = [conta("Mercado", null), conta("Lazer", null), conta("", null)];
    const linhas = comparativoOrcamento(contas, { Mercado: 100_000 });
    expect(linhas.map((l) => [l.categoria, l.realizadoCentavos])).toEqual([["Mercado", 0]]);
    expect(somarRealizado(contas)).toBe(0);
  });
});

// Caracterização antes do redesenho (plano-redesenho-orcamentos.md, item 0): fixa o que a
// regra faz nos pontos que o redesenho toca. O item 1 mudou de propósito o primeiro bloco:
// decisão de produto de 28/10, gasto igual à meta é «no limite», em cinza, não «passou».
describe("gasto igual à meta é «no limite» (decisão de 28/10)", () => {
  it("gasto exatamente igual à meta é 'limite' com 100 %", () => {
    const [linha] = comparativoOrcamento([conta("Moradia", 2_400_00)], { Moradia: 2_400_00 });
    expect(linha.status).toBe("limite");
    expect(linha.percentual).toBe(100);
  });

  it("um centavo acima da meta também é 'estourou' e o percentual truncado fica em 100", () => {
    const [linha] = comparativoOrcamento([conta("Moradia", 2_400_01)], { Moradia: 2_400_00 });
    expect(linha.status).toBe("estourou");
    expect(linha.percentual).toBe(100);
  });

  it("meta zero com gasto continua 'estourou': não há limite a atingir", () => {
    const [linha] = comparativoOrcamento([conta("Moradia", 1)], { Moradia: 0 });
    expect(linha.status).toBe("estourou");
  });

  it("meta zero sem gasto fica 'ok', nunca 'limite'", () => {
    const [linha] = comparativoOrcamento([], { Moradia: 0 });
    expect(linha.status).toBe("ok");
  });
});

// Item 2 (plano-redesenho-orcamentos.md §1): fora = gasto sem meta + o que passou das metas;
// sem destino = receita − metas − fora. Exemplo do protótipo da rodada 4.
describe("contaDoMes", () => {
  it("fecha o exemplo do protótipo: 9.200 − 6.590 − 1.273,52 = 1.336,48 sem destino", () => {
    const contas = [conta("Moradia", 2_400_00), conta("Cartão", 1_180_00), conta("Mercado", 640_00), conta("Farmácia", 993_52)];
    const metas = { Moradia: 2_400_00, Cartão: 900_00, Mercado: 900_00, Escola: 2_390_00 };
    expect(contaDoMes(comparativoOrcamento(contas, metas), 9_200_00)).toEqual({
      metaTotal: 6_590_00,
      gasto: 5_213_52,
      fora: 1_273_52,
      aGastar: 2_650_00,
      semDestino: 1_336_48,
    });
  });

  it("sem receita devolve null, nunca assume receita zero", () => {
    expect(contaDoMes(comparativoOrcamento([conta("Mercado", 10_00)], { Mercado: 100_00 }), null)).toBeNull();
  });

  it("gasto no limite não entra em fora nem em a gastar", () => {
    const r = contaDoMes(comparativoOrcamento([conta("Moradia", 2_400_00)], { Moradia: 2_400_00 }), 3_000_00);
    expect(r).toMatchObject({ fora: 0, aGastar: 0, semDestino: 600_00 });
  });

  it("metas e o que passou além da receita deixam o sem destino negativo", () => {
    const r = contaDoMes(comparativoOrcamento([conta("Cartão", 1_500_00)], { Cartão: 1_000_00 }), 1_200_00);
    expect(r).toMatchObject({ fora: 500_00, aGastar: 0, semDestino: -300_00 });
  });

  it("meta zero com gasto: o gasto inteiro passou e vai para fora", () => {
    const r = contaDoMes(comparativoOrcamento([conta("Lazer", 80_00)], { Lazer: 0 }), 1_000_00);
    expect(r).toMatchObject({ metaTotal: 0, fora: 80_00, aGastar: 0, semDestino: 920_00 });
  });

  it("estorno na categoria com meta aumenta o que ainda cabe e não vira fora", () => {
    const r = contaDoMes(comparativoOrcamento([conta("Mercado", -50_00)], { Mercado: 100_00 }), 1_000_00);
    expect(r).toMatchObject({ gasto: -50_00, fora: 0, aGastar: 150_00, semDestino: 900_00 });
  });
});

describe("pedemVoce", () => {
  it("passou da meta, conta sem valor e gasto sem meta pedem você; limite e alerta não", () => {
    const contas = [
      conta("Cartão", 1_180_00),
      conta("Moradia", 2_400_00),
      conta("Escola", 950_00),
      conta("Energia", null),
      conta("Energia", 120_00),
      conta("Farmácia", 99_00),
      conta("Seguro", null),
    ];
    const metas = { Cartão: 900_00, Moradia: 2_400_00, Escola: 1_000_00, Energia: 300_00 };
    const linhas = comparativoOrcamento(contas, metas);
    expect(pedemVoce(linhas, contas)).toEqual([
      { categoria: "Cartão", motivos: [{ tipo: "passou", centavos: 280_00 }] },
      { categoria: "Energia", motivos: [{ tipo: "semValor", contas: 1 }] },
      { categoria: "Farmácia", motivos: [{ tipo: "semMeta" }] },
      { categoria: "Seguro", motivos: [{ tipo: "semValor", contas: 1 }] },
    ]);
  });

  it("junta os motivos da mesma categoria e conta as contas sem valor", () => {
    const contas = [conta("Lazer", 50_00), conta("Lazer", null), conta("Lazer", null)];
    const linhas = comparativoOrcamento(contas, { Lazer: 0 });
    expect(pedemVoce(linhas, contas)).toEqual([
      { categoria: "Lazer", motivos: [{ tipo: "passou", centavos: 50_00 }, { tipo: "semValor", contas: 2 }] },
    ]);
  });

  it("conta com faixa vigente tem valor e não pede você; categoria vazia vira 'Outros'", () => {
    const faixas: ContaSaida["faixas"] = [{ ate: null, valorCentavos: 100_00, tipo: "normal" }];
    const contas = [conta("Luz", null, { faixas }), conta("", null)];
    const linhas = comparativoOrcamento(contas, { Luz: 200_00 }, "2026-10-15");
    expect(pedemVoce(linhas, contas, "2026-10-15")).toEqual([{ categoria: "Outros", motivos: [{ tipo: "semValor", contas: 1 }] }]);
  });

  it("sem gasto e sem meta, ou estorno sem meta, não pede você", () => {
    const contas = [conta("Mercado", -10_00)];
    expect(pedemVoce(comparativoOrcamento(contas, {}), contas)).toEqual([]);
  });
});

// Item 3 (plano-redesenho-orcamentos.md §3.2): a lista da aba pela data de vencimento.
describe("porVencimento", () => {
  const HOJE = new Date(2026, 9, 27); // 27/10/2026, data local
  const nomes = (itens: { linha: { categoria: string } }[]) => itens.map((i) => i.linha.categoria);

  function cenario() {
    const contas = [
      conta("Moradia", 2_400_00, { vencimento: "2026-10-03" }),
      conta("Cartão", 300_00, { vencimento: "2026-10-25" }),
      conta("Cartão", 880_00, { vencimento: "2026-10-12" }),
      conta("Seguro", null, { vencimento: "2026-10-29" }),
      conta("Escola", 950_00, { vencimento: "2026-10-27" }),
      conta("Água", 90_00, { vencimento: "2026-10-30" }),
      conta("Mercado", 640_00),
    ];
    const metas = { Moradia: 2_400_00, Cartão: 900_00, Escola: 1_000_00, Mercado: 900_00, Lazer: 300_00, Água: 100_00 };
    return { contas, linhas: comparativoOrcamento(contas, metas, HOJE) };
  }

  it("mês corrente: antes até hoje (inclusive), depois o que vem, pelo menor vencimento da categoria", () => {
    const { contas, linhas } = cenario();
    const r = porVencimento(linhas, contas, HOJE, "2026", "OUT");
    expect(nomes(r.antes)).toEqual(["Moradia", "Cartão", "Escola"]);
    expect(r.antes.map((i) => i.vencimento)).toEqual(["2026-10-03", "2026-10-12", "2026-10-27"]);
    expect(nomes(r.depois)).toEqual(["Seguro", "Água"]);
    expect(r.divisor).toBe("hoje");
    expect(r.proxima?.linha.categoria).toBe("Seguro");
    expect(r.diasAteProxima).toBe(2);
  });

  it("separa as categorias sem data de vencimento e as com meta sem conta no mês", () => {
    const { contas, linhas } = cenario();
    const r = porVencimento(linhas, contas, HOJE, "2026", "OUT");
    expect(nomes(r.semData)).toEqual(["Mercado"]);
    expect(nomes(r.semConta)).toEqual(["Lazer"]);
  });

  it("categoria só com conta sem valor e sem meta entra na lista como 'sem', com realizado zero", () => {
    const { contas, linhas } = cenario();
    const seguro = porVencimento(linhas, contas, HOJE, "2026", "OUT").depois[0].linha;
    expect(seguro).toEqual({ categoria: "Seguro", orcadoCentavos: null, realizadoCentavos: 0, percentual: null, status: "sem" });
  });

  it("toda categoria aparece uma vez só", () => {
    const { contas, linhas } = cenario();
    const r = porVencimento(linhas, contas, HOJE, "2026", "OUT");
    const todas = [...r.antes, ...r.depois, ...r.semData, ...r.semConta].map((i) => i.linha.categoria);
    expect(todas).toHaveLength(new Set(todas).size);
    expect(new Set(todas)).toEqual(new Set([...linhas.map((l) => l.categoria), "Seguro"]));
  });

  it("mesmo dia: desempate pelo nome, em português", () => {
    const contas = [conta("Saúde", 10_00, { vencimento: "2026-10-10" }), conta("Água", 10_00, { vencimento: "2026-10-10" })];
    const r = porVencimento(comparativoOrcamento(contas, {}, HOJE), contas, HOJE, "2026", "OUT");
    expect(nomes(r.antes)).toEqual(["Água", "Saúde"]);
  });

  it("mês passado: tudo antes, divisor no fim e sem próxima", () => {
    const { contas, linhas } = cenario();
    const r = porVencimento(linhas, contas, new Date(2026, 10, 5), "2026", "OUT");
    expect(nomes(r.antes)).toEqual(["Moradia", "Cartão", "Escola", "Seguro", "Água"]);
    expect(r.depois).toEqual([]);
    expect(r.divisor).toBe("fim");
    expect(r.proxima).toBeNull();
    expect(r.diasAteProxima).toBeNull();
  });

  it("mês futuro: tudo depois, divisor no início, próxima é a primeira e sem contagem de dias", () => {
    const { contas, linhas } = cenario();
    const r = porVencimento(linhas, contas, new Date(2026, 8, 20), "2026", "OUT");
    expect(r.antes).toEqual([]);
    expect(nomes(r.depois)).toEqual(["Moradia", "Cartão", "Escola", "Seguro", "Água"]);
    expect(r.divisor).toBe("inicio");
    expect(r.proxima?.linha.categoria).toBe("Moradia");
    expect(r.diasAteProxima).toBeNull();
  });

  it("mês corrente sem nada mais a vencer: próxima null", () => {
    const contas = [conta("Moradia", 10_00, { vencimento: "2026-10-03" })];
    const r = porVencimento(comparativoOrcamento(contas, {}, HOJE), contas, HOJE, "2026", "OUT");
    expect(r.proxima).toBeNull();
    expect(r.diasAteProxima).toBeNull();
  });

  it("vencimento fora do mês da competência ordena pela data inteira, depois do fim do mês", () => {
    const contas = [conta("Cartão", 10_00, { vencimento: "2026-11-05" }), conta("Luz", 10_00, { vencimento: "2026-10-30" })];
    const r = porVencimento(comparativoOrcamento(contas, {}, HOJE), contas, HOJE, "2026", "OUT");
    expect(nomes(r.depois)).toEqual(["Luz", "Cartão"]);
    expect(r.depois[1].vencimento).toBe("2026-11-05");
  });

  it("virada de ano: dezembro corrente conta os dias até o vencimento de janeiro", () => {
    const hoje = new Date(2026, 11, 30);
    const contas = [conta("Escola", 10_00, { vencimento: "2027-01-02" }), conta("Luz", 10_00, { vencimento: "2026-12-10" })];
    const r = porVencimento(comparativoOrcamento(contas, {}, hoje), contas, hoje, "2026", "DEZ");
    expect(nomes(r.antes)).toEqual(["Luz"]);
    expect(r.proxima?.linha.categoria).toBe("Escola");
    expect(r.diasAteProxima).toBe(3);
  });

  it("janeiro do ano seguinte já é mês futuro em dezembro", () => {
    const contas = [conta("Luz", 10_00, { vencimento: "2027-01-10" })];
    const r = porVencimento(comparativoOrcamento(contas, {}, new Date(2026, 11, 30)), contas, new Date(2026, 11, 30), "2027", "JAN");
    expect(r.divisor).toBe("inicio");
  });
});

describe("caracterização: ordem das linhas", () => {
  it("razões iguais: a de maior gasto vem primeiro", () => {
    const linhas = comparativoOrcamento(
      [conta("Pequena", 50_00), conta("Grande", 100_00)],
      { Pequena: 100_00, Grande: 200_00 },
    );
    expect(linhas.map((l) => l.categoria)).toEqual(["Grande", "Pequena"]);
  });

  it("meta zero com gasto vem antes de qualquer razão finita", () => {
    const linhas = comparativoOrcamento(
      [conta("Muito", 900_00), conta("Zero", 1)],
      { Muito: 100_00, Zero: 0 },
    );
    expect(linhas.map((l) => l.categoria)).toEqual(["Zero", "Muito"]);
  });

  it("entre as sem meta, a de maior gasto vem primeiro", () => {
    const linhas = comparativoOrcamento([conta("Pouco", 10_00), conta("Muito", 90_00)], {});
    expect(linhas.map((l) => l.categoria)).toEqual(["Muito", "Pouco"]);
  });

  it("a linha no limite (100 %) vem antes da em alerta e depois da que passou", () => {
    const linhas = comparativoOrcamento(
      [conta("Alerta", 90_00), conta("Limite", 100_00), conta("Passou", 120_00)],
      { Alerta: 100_00, Limite: 100_00, Passou: 100_00 },
    );
    expect(linhas.map((l) => l.categoria)).toEqual(["Passou", "Limite", "Alerta"]);
  });
});

describe("caracterização: vencimento não entra no comparativo", () => {
  it("contas da mesma categoria com vencimentos diferentes viram uma linha só", () => {
    const linhas = comparativoOrcamento(
      [
        conta("Cartão", 300_00, { vencimento: "2026-10-05" }),
        conta("Cartão", 200_00, { vencimento: "2026-10-25" }),
        conta("Cartão", 100_00, { vencimento: null }),
      ],
      { Cartão: 900_00 },
    );
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toEqual({
      categoria: "Cartão",
      orcadoCentavos: 900_00,
      realizadoCentavos: 600_00,
      percentual: 66,
      status: "ok",
    });
  });
});

describe("faixa vigente no comparativo nas viradas de dia, mês e ano", () => {
  const DESCONTO = 9_000;
  const CHEIO = 10_000;
  const MULTA = 10_500;
  const MERCADO = 1_000;

  /** Conta pendente de 3 faixas: desconto até `descontoAte`, cheio até `vencimento`, multa depois. */
  function pendente(descontoAte: string, vencimento: string): ContaSaida {
    return conta("Luz", CHEIO, {
      vencimento,
      faixas: [
        { ate: descontoAte, valorCentavos: DESCONTO, tipo: "desconto" },
        { ate: vencimento, valorCentavos: CHEIO, tipo: "normal" },
        { ate: null, valorCentavos: MULTA, tipo: "encargo" },
      ],
    });
  }

  function realizadoEm(contas: ContaSaida[], hoje: Date | string) {
    const linhas = comparativoOrcamento(contas, { Luz: 50_000 }, hoje);
    const luz = linhas.find((l) => l.categoria === "Luz")?.realizadoCentavos;
    return { luz, somado: somarRealizado(contas, hoje) };
  }

  it.each([
    ["2026-10-10", DESCONTO, "último dia do desconto"],
    ["2026-10-11", CHEIO, "dia seguinte ao desconto"],
    ["2026-10-20", CHEIO, "dia do vencimento"],
    ["2026-10-21", MULTA, "dia seguinte ao vencimento"],
  ])("hoje %s vale %i (%s) na categoria e no total juntos", (hoje, esperado) => {
    const contas = [pendente("2026-10-10", "2026-10-20"), conta("Mercado", MERCADO)];
    expect(realizadoEm(contas, hoje)).toEqual({ luz: esperado, somado: esperado + MERCADO });
  });

  it("desconto até 29/02 de ano bissexto: vale no dia 29 e cai em 01/03", () => {
    const contas = [pendente("2028-02-29", "2028-03-10")];
    expect(realizadoEm(contas, "2028-02-29").luz).toBe(DESCONTO);
    expect(realizadoEm(contas, "2028-03-01").luz).toBe(CHEIO);
  });

  it("vencimento em 31/12: cheio no dia 31 e multa em 01/01 do ano seguinte", () => {
    const contas = [pendente("2026-12-20", "2026-12-31")];
    expect(realizadoEm(contas, "2026-12-31").luz).toBe(CHEIO);
    expect(realizadoEm(contas, "2027-01-01").luz).toBe(MULTA);
  });

  it("23h30 local do último dia do desconto ainda é desconto, igual à data em texto", () => {
    // `normalizarHojeIso` lê a data pelos getters locais, então o fuso da máquina não muda o dia.
    const contas = [pendente("2026-10-15", "2026-10-20")];
    const meiaNoiteMenos = realizadoEm(contas, new Date(2026, 9, 15, 23, 30));
    expect(meiaNoiteMenos).toEqual(realizadoEm(contas, "2026-10-15"));
    expect(meiaNoiteMenos.luz).toBe(DESCONTO);
  });
});
