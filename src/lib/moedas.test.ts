import { describe, expect, it } from "vitest";
import {
  CONVERSOR_MAXIMO_CENTESIMOS,
  MOEDAS,
  NANOS_POR_REAL,
  PAISES,
  converter,
  formatar,
  formatarTaxa,
  moeda,
  paisesDaMoeda,
  serieDoPar,
  variacaoBp,
  taxaDoPar,
  taxaEmNanos,
} from "./moedas";

describe("catálogo", () => {
  it("tem exatamente 35 moedas: o real e as 34 que o Rust cota", () => {
    expect(MOEDAS).toHaveLength(35);
  });

  it("não oferece moeda que nenhuma fonte cota", () => {
    for (const codigo of ["DOP", "IDR", "ISK", "MAD", "MYR", "PAB", "QAR", "VND"]) {
      expect(moeda(codigo), codigo).toBeNull();
      expect(paisesDaMoeda(codigo), codigo).toEqual([]);
    }
  });

  it("tem exatamente 3 moedas sem casa decimal (CLP, JPY, KRW)", () => {
    const semCasas = MOEDAS.filter((m) => m.casas === 0).map((m) => m.codigo).sort();
    expect(semCasas).toEqual(["CLP", "JPY", "KRW"]);
  });

  it("todo país aponta para uma moeda que existe no catálogo", () => {
    const codigos = new Set(MOEDAS.map((m) => m.codigo));
    for (const p of PAISES) {
      expect(codigos.has(p.moeda)).toBe(true);
    }
  });

  it("onze países usam EUR", () => {
    expect(paisesDaMoeda("EUR")).toHaveLength(11);
  });

  it("moeda desconhecida devolve null, nunca um objeto vazio", () => {
    expect(moeda("XXX")).toBeNull();
  });
});

describe("formatar", () => {
  it("valor ausente vira travessão, nunca zero", () => {
    expect(formatar(null, "USD")).toBe("—");
    expect(formatar(NaN, "USD")).toBe("—");
  });

  it("respeita as casas decimais do ISO 4217 (JPY sem casa)", () => {
    expect(formatar(124_000, "JPY")).toBe("¥ 1.240");
    expect(formatar(124_050, "JPY")).toBe("¥ 1.241");
  });

  it("moeda com duas casas formata normalmente", () => {
    expect(formatar(123_450, "USD")).toBe("US$ 1.234,50");
  });

  it("zero de verdade formata como zero, não como ausente", () => {
    expect(formatar(0, "BRL")).toBe("R$ 0,00");
  });
});

describe("taxaEmNanos", () => {
  it("BRL sempre vale 10⁹", () => {
    expect(taxaEmNanos("BRL", {})).toBe(NANOS_POR_REAL);
  });

  it("taxa ausente, zero, negativa ou fracionária vira null, nunca 0/Infinity", () => {
    expect(taxaEmNanos("USD", {})).toBeNull();
    expect(taxaEmNanos("USD", { USD: 0 })).toBeNull();
    expect(taxaEmNanos("USD", { USD: -5 })).toBeNull();
    expect(taxaEmNanos("USD", { USD: 5.41 })).toBeNull();
  });

  it("taxa positiva passa direto", () => {
    expect(taxaEmNanos("usd", { USD: 5_410_000_000 })).toBe(5_410_000_000);
  });
});

describe("converter", () => {
  const TAXAS = { USD: 5_400_000_000, EUR: 6_300_000_000, KRW: 3_828_890 };

  it("converte entre duas moedas em inteiros, meio-para-cima", () => {
    // 10 USD × 5,40 / 6,30 = 8,5714… EUR → 857 centésimos.
    expect(converter(1_000, "USD", "EUR", TAXAS)).toBe(857);
  });

  it("valor grande não perde precisão (produto acima de 2⁵³)", () => {
    // R$ 1 bilhão em USD: 100_000_000_000 × 10⁹ / 5,4 × 10⁹.
    expect(converter(100_000_000_000, "BRL", "USD", TAXAS)).toBe(18_518_518_519);
  });

  it("moeda de taxa minúscula mantém dígitos significativos", () => {
    // 1 milhão de wons × R$ 0,00382889 = R$ 3.828,89.
    expect(converter(100_000_000, "KRW", "BRL", TAXAS)).toBe(382_889);
  });

  it("moeda sem taxa devolve null, nunca 1:1", () => {
    expect(converter(1_000, "GBP", "BRL", TAXAS)).toBeNull();
  });

  it("valor inválido devolve null", () => {
    expect(converter(-1, "USD", "BRL", TAXAS)).toBeNull();
    expect(converter(1.5, "USD", "BRL", TAXAS)).toBeNull();
  });

  it("BRL para BRL é identidade", () => {
    expect(converter(10_000, "BRL", "BRL", TAXAS)).toBe(10_000);
  });
});

describe("taxaDoPar e formatarTaxa", () => {
  it("1 USD em EUR pelas taxas em reais", () => {
    expect(taxaDoPar(5_400_000_000, 6_300_000_000)).toBe(857_142_857);
    expect(taxaDoPar(5_400_000_000, NANOS_POR_REAL)).toBe(5_400_000_000);
  });

  it("formata com seis dígitos significativos, grande ou minúscula", () => {
    expect(formatarTaxa(5_432_100_000)).toBe("5,4321");
    expect(formatarTaxa(3_407_810)).toBe("0,00340781");
  });
});

describe("serieDoPar", () => {
  const usd = [
    { data: "2026-09-23", taxaBrlNanos: 5_400_000_000 },
    { data: "2026-09-24", taxaBrlNanos: 5_500_000_000 },
    { data: "2026-09-25", taxaBrlNanos: 5_600_000_000 },
  ];
  const eur = [
    { data: "2026-09-24", taxaBrlNanos: 6_000_000_000 },
    { data: "2026-09-25", taxaBrlNanos: 6_300_000_000 },
  ];

  it("contra o real, repete a série da moeda", () => {
    const par = serieDoPar(usd, null);
    expect(par.map((p) => p.taxaNanos)).toEqual([5_400_000_000, 5_500_000_000, 5_600_000_000]);
    expect(par.map((p) => p.dia)).toEqual([0, 1, 2]);
  });

  it("real contra a moeda é o inverso", () => {
    expect(serieDoPar(null, usd)[0].taxaNanos).toBe(185_185_185);
  });

  it("entre duas moedas, só as datas que as duas têm", () => {
    const par = serieDoPar(usd, eur);
    expect(par.map((p) => p.data)).toEqual(["2026-09-24", "2026-09-25"]);
    expect(par[0].taxaNanos).toBe(916_666_667);
  });

  it("BRL com BRL não tem série", () => {
    expect(serieDoPar(null, null)).toEqual([]);
  });

  it("variação do primeiro ao último ponto, em pontos-base", () => {
    expect(variacaoBp(serieDoPar(usd, null))).toBe(370);
    expect(variacaoBp(serieDoPar(usd.slice(0, 1), null))).toBeNull();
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

describe("propriedades de moedas (mulberry32)", () => {
  it("ida e volta converter(converter(x, A, B), B, A) difere de x em no máximo Math.ceil(taxaB / (2 × taxaA) + 0.5)", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 300; i++) {
      const taxaA = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const taxaB = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const x = Math.floor(rng() * (1_000_000_000_000 + 1));
      const taxas = { A: taxaA, B: taxaB };
      const y = converter(x, "A", "B", taxas);
      expect(y).not.toBeNull();
      const volta = converter(y!, "B", "A", taxas);
      expect(volta).not.toBeNull();
      const margem = Math.ceil(taxaB / (2 * taxaA) + 0.5);
      expect(Math.abs(volta! - x)).toBeLessThanOrEqual(margem);
    }
  });

  it("converter não decresce quando o valor cresce (mesmo par)", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 300; i++) {
      const taxaA = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const taxaB = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const x = Math.floor(rng() * (1_000_000_000_000 + 1));
      const delta = Math.floor(rng() * 1_000_000_000) + 1;
      const taxas = { A: taxaA, B: taxaB };
      const y1 = converter(x, "A", "B", taxas);
      const y2 = converter(x + delta, "A", "B", taxas);
      expect(y1).not.toBeNull();
      expect(y2).not.toBeNull();
      expect(y2!).toBeGreaterThanOrEqual(y1!);
    }
  });

  it("taxaDoPar(a, b) × taxaDoPar(b, a) fica a no máximo 10⁻⁶ relativo de 10¹⁸ (em BigInt)", () => {
    const rng = mulberry32(42);
    const ALVO = 10n ** 18n;
    const TOLERANCIA = 2n * 10n ** 12n; // 10⁻⁶ relativo de 10¹⁸ (~1 ppm)
    for (let i = 0; i < 300; i++) {
      const a = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const b = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const tab = BigInt(taxaDoPar(a, b));
      const tba = BigInt(taxaDoPar(b, a));
      const produto = tab * tba;
      const diff = produto > ALVO ? produto - ALVO : ALVO - produto;
      expect(diff).toBeLessThanOrEqual(TOLERANCIA);
    }
  });

  it("BRL → BRL é identidade para todo valor", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 300; i++) {
      const x = Math.floor(rng() * (1_000_000_000_000 + 1));
      expect(converter(x, "BRL", "BRL", {})).toBe(x);
    }
  });

  it("variacaoBp tem o sinal de último − primeiro e trunca para zero (variação de −0,5 bp → 0, nunca −1)", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 300; i++) {
      const taxa1 = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const taxa2 = Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000;
      const pontos = [
        { dia: 0, data: "2026-09-01", taxaNanos: taxa1 },
        { dia: 1, data: "2026-09-02", taxaNanos: taxa2 },
      ];
      const v = variacaoBp(pontos)!;
      if (taxa2 > taxa1) {
        expect(v).toBeGreaterThanOrEqual(0);
      } else if (taxa2 < taxa1) {
        expect(v).toBeLessThanOrEqual(0);
      } else {
        expect(v === 0).toBe(true);
      }
    }
    // Caso de borda: variação de -0,5 bp trunca para zero (nunca -1)
    const bordaNegativa = [
      { dia: 0, data: "2026-09-01", taxaNanos: 20_000 },
      { dia: 1, data: "2026-09-02", taxaNanos: 19_999 },
    ];
    const vNeg = variacaoBp(bordaNegativa);
    expect(vNeg === 0).toBe(true);
    expect(vNeg).not.toBe(-1);

    const bordaPositiva = [
      { dia: 0, data: "2026-09-01", taxaNanos: 20_000 },
      { dia: 1, data: "2026-09-02", taxaNanos: 20_001 },
    ];
    const vPos = variacaoBp(bordaPositiva);
    expect(vPos === 0).toBe(true);
    expect(vPos).not.toBe(1);
  });

  it("serieDoPar só devolve datas das duas séries, dia = 0, 1, 2… sem buraco", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 300; i++) {
      const nDe = Math.floor(rng() * 10) + 1;
      const nPara = Math.floor(rng() * 10) + 1;
      const dePontos = Array.from({ length: nDe }, (_, idx) => ({
        data: `2026-09-${String(idx + 1).padStart(2, "0")}`,
        taxaBrlNanos: Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000,
      }));
      const deslocamento = Math.floor(rng() * 5);
      const paraPontos = Array.from({ length: nPara }, (_, idx) => ({
        data: `2026-09-${String(idx + 1 + deslocamento).padStart(2, "0")}`,
        taxaBrlNanos: Math.floor(rng() * (50_000_000_000 - 1_000 + 1)) + 1_000,
      }));
      const deNulo = rng() < 0.2;
      const paraNulo = !deNulo && rng() < 0.2;
      const serieDe = deNulo ? null : dePontos;
      const seriePara = paraNulo ? null : paraPontos;
      const resultado = serieDoPar(serieDe, seriePara);
      const deDatas = new Set((serieDe ?? []).map((p) => p.data));
      const paraDatas = new Set((seriePara ?? []).map((p) => p.data));
      resultado.forEach((p, idx) => {
        expect(p.dia).toBe(idx);
        if (serieDe !== null) expect(deDatas.has(p.data)).toBe(true);
        if (seriePara !== null) expect(paraDatas.has(p.data)).toBe(true);
      });
    }
  });
});

describe("B22: conversão grande demais para o JS", () => {
  it("B22: o teto do campo do Conversor converte exato até no par mais desigual do catálogo", () => {
    // Ordem de grandeza de 10/2026, em nanos de real: libra a mais forte, peso colombiano a mais fraca.
    const taxas = { USD: 5_400_000_000, GBP: 7_300_000_000, KRW: 3_828_890, COP: 1_300_000 };
    for (const de of ["BRL", ...Object.keys(taxas)]) {
      for (const para of ["BRL", ...Object.keys(taxas)]) {
        const resultado = converter(CONVERSOR_MAXIMO_CENTESIMOS, de, para, taxas);
        expect(Number.isSafeInteger(resultado), `${de} → ${para}: ${resultado}`).toBe(true);
      }
    }
  });

  it("B22: o teto deixa folga para a moeda de origem valer até 90 mil vezes a de destino", () => {
    const taxas = { FORTE: 90_000 * 1_000_000, FRACA: 1_000_000 };
    expect(Number.isSafeInteger(converter(CONVERSOR_MAXIMO_CENTESIMOS, "FORTE", "FRACA", taxas))).toBe(true);
  });

  it("variacaoBp não sofre perda de precisão acima de MAX_SAFE_INTEGER em pares de razão alta (GBP -> COP)", () => {
    const primeiro = taxaDoPar(7_300_000_000, 1_300_000); // 5_615_384_615_385
    const ultimo = 48_358_007_692_311;
    // (48_358_007_692_311 - 5_615_384_615_385) * 10_000 = 427_426_230_769_260_000 > MAX_SAFE_INTEGER;
    // em float64 arredonda para 76_117, em BigInt exato trunca para 76_116.
    expect(
      variacaoBp([
        { dia: 0, data: "2026-09-01", taxaNanos: primeiro },
        { dia: 1, data: "2026-09-02", taxaNanos: ultimo },
      ]),
    ).toBe(76_116);
  });
});
