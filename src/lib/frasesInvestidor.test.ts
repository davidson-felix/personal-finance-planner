import { describe, expect, test } from "vitest";
import { FRASES_INVESTIDORES, linkBuscaTrecho, sortearFraseInvestidor } from "./frasesInvestidor";

describe("frasesInvestidor — uma por dia, todas verificáveis", () => {
  test("toda frase tem texto, autor, fonte e ano", () => {
    FRASES_INVESTIDORES.forEach((f, i) => {
      expect(f.texto.length, `frase ${i} sem texto`).toBeGreaterThan(10);
      expect(f.autor, `frase ${i} sem autor`).toBeTruthy();
      expect(f.fonte, `${f.autor}: sem obra — a regra é só citação verificável`).toBeTruthy();
      expect(Number.isInteger(f.ano), `${f.autor}: ano precisa ser número`).toBe(true);
    });
  });

  test("toda frase traz o trecho original, para conferir na obra", () => {
    FRASES_INVESTIDORES.forEach((f) => {
      expect(f.original?.length ?? 0, `${f.id}: sem trecho original`).toBeGreaterThan(10);
      expect(f.original, `${f.id}: o original não pode ser a própria tradução`).not.toBe(f.texto);
    });
  });

  test("fonte primária, quando existe, é um endereço https", () => {
    FRASES_INVESTIDORES.filter((f) => f.url).forEach((f) => {
      expect(f.url, `${f.id}: url precisa ser https`).toMatch(/^https:\/\/[^\s]+$/);
    });
  });

  test("nenhum ano impossível", () => {
    FRASES_INVESTIDORES.forEach((f) => {
      expect(f.ano, `${f.autor} (${f.ano}): ano fora de faixa plausível`).toBeGreaterThanOrEqual(1700);
      expect(f.ano).toBeLessThanOrEqual(new Date().getFullYear());
    });
  });

  test("ids únicos — o sorteio depende disso", () => {
    const ids = FRASES_INVESTIDORES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("nenhum trecho original repetido", () => {
    const originais = FRASES_INVESTIDORES.map((f) => f.original.trim());
    expect(new Set(originais).size).toBe(originais.length);
  });

  test("a MESMA frase o dia inteiro", () => {
    const manha = sortearFraseInvestidor(new Date("2026-08-24T00:30:00"));
    const noite = sortearFraseInvestidor(new Date("2026-08-24T23:30:00"));
    expect(manha?.id).toBe(noite?.id);
  });

  test("muda na virada do dia", () => {
    const hoje = sortearFraseInvestidor(new Date("2026-08-24T12:00:00"));
    const amanha = sortearFraseInvestidor(new Date("2026-08-25T12:00:00"));
    expect(hoje?.id).not.toBe(amanha?.id);
  });

  test("percorre TODAS antes de repetir qualquer uma", () => {
    const base = new Date("2026-01-01T12:00:00").getTime();
    const vistos = new Set<string>();
    for (let i = 0; i < FRASES_INVESTIDORES.length; i++) {
      const f = sortearFraseInvestidor(new Date(base + i * 86400000));
      if (f) vistos.add(f.id);
    }
    expect(vistos.size, `repetiu antes de fechar o ciclo: ${vistos.size} de ${FRASES_INVESTIDORES.length}`).toBe(
      FRASES_INVESTIDORES.length,
    );
  });

  test("busca do trecho usa o original entre aspas, sem a pontuação final", () => {
    const url = new URL(linkBuscaTrecho("Price is what you pay; value is what you get."));
    expect(url.origin + url.pathname).toBe("https://www.google.com/search");
    expect(url.searchParams.get("tbm")).toBe("bks");
    expect(url.searchParams.get("q")).toBe('"Price is what you pay; value is what you get"');
  });

  test("busca do trecho corta frase longa nas primeiras palavras — basta um trecho distintivo", () => {
    const longa =
      "Your goal as an investor should simply be to purchase, at a rational price, a part interest in an easily-understandable business.";
    const q = new URL(linkBuscaTrecho(longa)).searchParams.get("q")!;
    expect(q).toBe('"Your goal as an investor should simply be to purchase, at a"');
  });

  test("busca do trecho tira aspas internas e reticências, que quebrariam a frase exata", () => {
    const q = new URL(linkBuscaTrecho("Graham said “Price is what you pay; … value is what you get.”")).searchParams.get("q");
    expect(q).toBe('"Graham said Price is what you pay; value is what you get"');
  });

  test("a ordem não é a do arquivo", () => {
    const base = new Date("2026-01-01T12:00:00").getTime();
    const seq = [0, 1, 2].map((i) => sortearFraseInvestidor(new Date(base + i * 86400000))?.id);
    const ordemArquivo = FRASES_INVESTIDORES.slice(0, 3).map((f) => f.id);
    expect(seq).not.toEqual(ordemArquivo);
  });
});
