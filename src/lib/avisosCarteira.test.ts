import { describe, expect, it } from "vitest";
import { listarAvisosCarteira } from "./avisosCarteira";
import type { StatusB3 } from "@/types/domain";

const STATUS_LIMPO: StatusB3 = {
  pastaConfigurada: true,
  ultimaImportacao: null,
  avisoMensal: false,
  semVinculo: [],
  incompletos: [],
  rendaFixaAberta: [],
};

describe("listarAvisosCarteira", () => {
  it("devolve lista vazia quando não há nada pendente", () => {
    const avisos = listarAvisosCarteira({
      statusB3: STATUS_LIMPO,
      resumo: { semCotacao: 0, semCambio: 0, semValor: 0 },
      cotacaoAntigaIso: null,
    });
    expect(avisos).toEqual([]);
  });

  it("aviso mensal da B3 sozinho", () => {
    const avisos = listarAvisosCarteira({
      statusB3: { ...STATUS_LIMPO, avisoMensal: true },
    });
    expect(avisos).toEqual([
      {
        id: "b3-aviso-mensal",
        texto: "Baixe a Movimentação da B3 do mês",
        detalhe: "período: dia 1º do mês passado até hoje",
        acao: "abrir-area-investidor",
      },
    ]);
  });

  describe("pendências de ativos da B3 e pluralização", () => {
    it("1 ativo da B3 para resolver (sem vínculo)", () => {
      const avisos = listarAvisosCarteira({
        statusB3: {
          ...STATUS_LIMPO,
          semVinculo: [
            {
              ativoChave: "k1",
              produtoB3: "Ativo 1",
              classeB3: "Ações",
              quantidadeMicros: 1000,
              custoCentavos: 1000,
              sugestoes: [],
            },
          ],
        },
      });
      expect(avisos).toEqual([
        {
          id: "b3-pendencias",
          texto: "1 ativo da B3 para resolver",
          acao: "resolver-b3",
        },
      ]);
    });

    it("2 ativos da B3 para resolver (1 sem vínculo + 1 incompleto)", () => {
      const avisos = listarAvisosCarteira({
        statusB3: {
          ...STATUS_LIMPO,
          semVinculo: [
            {
              ativoChave: "k1",
              produtoB3: "Ativo 1",
              classeB3: "Ações",
              quantidadeMicros: 1000,
              custoCentavos: 1000,
              sugestoes: [],
            },
          ],
          incompletos: [
            {
              ativoChave: "k2",
              ativoId: "a1",
              ticker: "ATIV2",
              faltaMicros: 500,
              desde: "2026-01-01",
            },
          ],
        },
      });
      expect(avisos).toEqual([
        {
          id: "b3-pendencias",
          texto: "2 ativos da B3 para resolver",
          acao: "resolver-b3",
        },
      ]);
    });
  });

  describe("renda fixa aberta e pluralização", () => {
    it("1 investimento de renda fixa ainda não aparece aqui", () => {
      const avisos = listarAvisosCarteira({
        statusB3: {
          ...STATUS_LIMPO,
          rendaFixaAberta: [{ ativoChave: "rf1", produtoB3: "CDB 1", custoCentavos: 1000 }],
        },
      });
      expect(avisos).toEqual([
        {
          id: "b3-renda-fixa",
          texto: "1 investimento de renda fixa ainda não aparece aqui",
          acao: "resolver-b3",
        },
      ]);
    });

    it("2 investimentos de renda fixa ainda não aparecem aqui", () => {
      const avisos = listarAvisosCarteira({
        statusB3: {
          ...STATUS_LIMPO,
          rendaFixaAberta: [
            { ativoChave: "rf1", produtoB3: "CDB 1", custoCentavos: 1000 },
            { ativoChave: "rf2", produtoB3: "LCI 2", custoCentavos: 2000 },
          ],
        },
      });
      expect(avisos).toEqual([
        {
          id: "b3-renda-fixa",
          texto: "2 investimentos de renda fixa ainda não aparecem aqui",
          acao: "resolver-b3",
        },
      ]);
    });
  });

  describe("sem cotação e sem câmbio com pluralização", () => {
    it("1 sem cotação, fora do total", () => {
      const avisos = listarAvisosCarteira({
        resumo: { semCotacao: 1, semCambio: 0, semValor: 1 },
      });
      expect(avisos).toEqual([
        {
          id: "sem-cotacao",
          texto: "1 sem cotação, fora do total",
          acao: "atualizar-cotacoes",
        },
      ]);
    });

    it("2 sem cotação, fora do total", () => {
      const avisos = listarAvisosCarteira({
        resumo: { semCotacao: 2, semCambio: 0, semValor: 2 },
      });
      expect(avisos).toEqual([
        {
          id: "sem-cotacao",
          texto: "2 sem cotação, fora do total",
          acao: "atualizar-cotacoes",
        },
      ]);
    });

    it("1 sem câmbio, fora do total", () => {
      const avisos = listarAvisosCarteira({
        resumo: { semCotacao: 0, semCambio: 1, semValor: 1 },
      });
      expect(avisos).toEqual([
        {
          id: "sem-cambio",
          texto: "1 sem câmbio, fora do total",
          acao: "atualizar-cotacoes",
        },
      ]);
    });

    it("2 sem câmbio, fora do total", () => {
      const avisos = listarAvisosCarteira({
        resumo: { semCotacao: 0, semCambio: 2, semValor: 2 },
      });
      expect(avisos).toEqual([
        {
          id: "sem-cambio",
          texto: "2 sem câmbio, fora do total",
          acao: "atualizar-cotacoes",
        },
      ]);
    });
  });

  describe("cotações antigas (> 24 h)", () => {
    const agora = new Date("2026-10-27T12:00:00Z");

    it("cotação de 23 h atrás não avisa", () => {
      const iso23h = new Date(agora.getTime() - 23 * 3600_000).toISOString();
      const avisos = listarAvisosCarteira({
        cotacaoAntigaIso: iso23h,
        agora,
      });
      expect(avisos).toEqual([]);
    });

    it("cotação de 25 h atrás gera aviso", () => {
      const iso25h = new Date(agora.getTime() - 25 * 3600_000).toISOString();
      const avisos = listarAvisosCarteira({
        cotacaoAntigaIso: iso25h,
        agora,
      });
      expect(avisos).toEqual([
        {
          id: "cotacoes-antigas",
          texto: "Cotações de mais de um dia",
          acao: "atualizar-cotacoes",
        },
      ]);
    });
  });

  it("ordem estável quando múltiplos avisos ocorrem juntos", () => {
    const agora = new Date("2026-10-27T12:00:00Z");
    const iso2D = new Date(agora.getTime() - 48 * 3600_000).toISOString();

    const avisos = listarAvisosCarteira({
      statusB3: {
        ...STATUS_LIMPO,
        avisoMensal: true,
        semVinculo: [
          {
            ativoChave: "k1",
            produtoB3: "Ativo 1",
            classeB3: "Ações",
            quantidadeMicros: 1000,
            custoCentavos: 1000,
            sugestoes: [],
          },
        ],
        rendaFixaAberta: [{ ativoChave: "rf1", produtoB3: "CDB 1", custoCentavos: 1000 }],
      },
      resumo: { semCotacao: 1, semCambio: 1, semValor: 2 },
      cotacaoAntigaIso: iso2D,
      agora,
    });

    expect(avisos.map((a) => a.id)).toEqual([
      "b3-aviso-mensal",
      "b3-pendencias",
      "b3-renda-fixa",
      "sem-cotacao",
      "sem-cambio",
      "cotacoes-antigas",
    ]);
  });
});
