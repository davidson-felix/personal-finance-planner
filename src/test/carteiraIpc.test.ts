import { beforeEach, describe, expect, it } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import { carteiraIpc, reiniciarCarteiraIpc, responderCarteiraIpc } from "./carteiraIpc";

function posicaoBase(id: string, ticker: string, qtd = 10_000_000, pm = 2_000): PosicaoComCotacao {
  return {
    id,
    tipo: "acao",
    ticker,
    tickerGlobal: null,
    quantidadeMicros: qtd,
    precoMedioCentavos: pm,
    moeda: "BRL",
    precoAtualCentavos: pm,
    valorAtualCentavos: pm,
    valorAtualCentavosBrl: pm,
    lucroPrejuizoCentavosBrl: 0,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
  };
}

describe("carteiraIpc — Rust falso para contrato e testes", () => {
  beforeEach(() => {
    reiniciarCarteiraIpc([posicaoBase("p1", "PETR4"), posicaoBase("p2", "VALE3")]);
  });

  describe("portfolio_ativo_restaurar", () => {
    it("recusa ativo que não foi removido", async () => {
      const res = (await responderCarteiraIpc("portfolio_ativo_restaurar", { id: "p1" })) as {
        ok: boolean;
        erro: string | null;
      };
      expect(res.ok).toBe(false);
      expect(res.erro).toBe("o ativo não está removido");
    });

    it("recusa se outro ativo com o mesmo ticker já existe na carteira", async () => {
      // Remove VALE3
      await responderCarteiraIpc("portfolio_ativo_remover", { id: "p2" });
      // Cria outro ativo com o mesmo ticker VALE3
      await responderCarteiraIpc("portfolio_ativo_criar", {
        novo: {
          tipo: "acao",
          ticker: "VALE3",
          quantidadeMicros: 5_000_000,
          precoMedioCentavos: 1_500,
          moeda: "BRL",
        },
      });

      const res = (await responderCarteiraIpc("portfolio_ativo_restaurar", { id: "p2" })) as {
        ok: boolean;
        erro: string | null;
      };
      expect(res.ok).toBe(false);
      expect(res.erro).toBe("já existe um ativo com esse ticker");
    });

    it("restaura o ativo removido com sucesso", async () => {
      await responderCarteiraIpc("portfolio_ativo_remover", { id: "p2" });
      expect(carteiraIpc.posicoes.some((p) => p.id === "p2")).toBe(false);

      const res = (await responderCarteiraIpc("portfolio_ativo_restaurar", { id: "p2" })) as {
        ok: boolean;
        erro: string | null;
        posicoes: PosicaoComCotacao[];
      };
      expect(res.ok).toBe(true);
      expect(res.erro).toBeNull();
      expect(res.posicoes.some((p) => p.id === "p2")).toBe(true);
      expect(carteiraIpc.posicoes.some((p) => p.id === "p2")).toBe(true);
    });
  });

  describe("portfolio_venda_desfazer", () => {
    it("recusa venda inexistente", async () => {
      const res = (await responderCarteiraIpc("portfolio_venda_desfazer", { vendaId: 999 })) as {
        ok: boolean;
        erro: string | null;
      };
      expect(res.ok).toBe(false);
      expect(res.erro).toBe("venda não encontrada");
    });

    it("recusa venda já desfeita", async () => {
      // Venda parcial de PETR4
      const vendaRes = (await responderCarteiraIpc("portfolio_ativo_vender", {
        id: "p1",
        venda: { quantidadeMicros: 2_000_000, precoVendaCentavos: 3_000 },
      })) as { ok: boolean; venda: { id: number } };

      const vendaId = vendaRes.venda.id;
      // Primeira vez desfaz com sucesso
      const res1 = (await responderCarteiraIpc("portfolio_venda_desfazer", { vendaId })) as {
        ok: boolean;
      };
      expect(res1.ok).toBe(true);

      // Segunda vez é recusada
      const res2 = (await responderCarteiraIpc("portfolio_venda_desfazer", { vendaId })) as {
        ok: boolean;
        erro: string | null;
      };
      expect(res2.ok).toBe(false);
      expect(res2.erro).toBe("venda já foi desfeita");
    });

    it("recusa se não for a última venda não desfeita do ativo", async () => {
      const venda1 = (await responderCarteiraIpc("portfolio_ativo_vender", {
        id: "p1",
        venda: { quantidadeMicros: 1_000_000, precoVendaCentavos: 3_000 },
      })) as { ok: boolean; venda: { id: number } };

      const venda2 = (await responderCarteiraIpc("portfolio_ativo_vender", {
        id: "p1",
        venda: { quantidadeMicros: 1_000_000, precoVendaCentavos: 3_200 },
      })) as { ok: boolean; venda: { id: number } };

      // Tentar desfazer a venda1 antes da venda2
      const res = (await responderCarteiraIpc("portfolio_venda_desfazer", {
        vendaId: venda1.venda.id,
      })) as { ok: boolean; erro: string | null };
      expect(res.ok).toBe(false);
      expect(res.erro).toBe("não é a última venda não desfeita");

      // Desfazer venda2 primeiro funciona
      const resVenda2 = (await responderCarteiraIpc("portfolio_venda_desfazer", {
        vendaId: venda2.venda.id,
      })) as { ok: boolean };
      expect(resVenda2.ok).toBe(true);

      // Agora venda1 é a última e pode ser desfeita
      const resVenda1 = (await responderCarteiraIpc("portfolio_venda_desfazer", {
        vendaId: venda1.venda.id,
      })) as { ok: boolean };
      expect(resVenda1.ok).toBe(true);
    });

    it("recusa se a posição mudou depois da venda", async () => {
      const venda = (await responderCarteiraIpc("portfolio_ativo_vender", {
        id: "p1",
        venda: { quantidadeMicros: 2_000_000, precoVendaCentavos: 3_000 },
      })) as { ok: boolean; venda: { id: number } };

      // Edita a posição manualmente
      await responderCarteiraIpc("portfolio_ativo_atualizar", {
        id: "p1",
        patch: { precoMedioCentavos: 2_500 },
      });

      const res = (await responderCarteiraIpc("portfolio_venda_desfazer", {
        vendaId: venda.venda.id,
      })) as { ok: boolean; erro: string | null };
      expect(res.ok).toBe(false);
      expect(res.erro).toBe("posição mudou depois da venda");
    });

    it("desfaz venda parcial devolvendo a quantidade vendida", async () => {
      const venda = (await responderCarteiraIpc("portfolio_ativo_vender", {
        id: "p1",
        venda: { quantidadeMicros: 4_000_000, precoVendaCentavos: 3_000 },
      })) as { ok: boolean; venda: { id: number } };

      expect(carteiraIpc.posicoes.find((p) => p.id === "p1")?.quantidadeMicros).toBe(6_000_000);

      const res = (await responderCarteiraIpc("portfolio_venda_desfazer", {
        vendaId: venda.venda.id,
      })) as { ok: boolean; erro: string | null; posicoes: PosicaoComCotacao[] };
      expect(res.ok).toBe(true);
      expect(res.posicoes.find((p) => p.id === "p1")?.quantidadeMicros).toBe(10_000_000);
    });

    it("desfaz venda que zerou a posição devolvendo o ativo para a carteira", async () => {
      const venda = (await responderCarteiraIpc("portfolio_ativo_vender", {
        id: "p1",
        venda: { quantidadeMicros: 10_000_000, precoVendaCentavos: 3_000 },
      })) as { ok: boolean; venda: { id: number; zerouPosicao: boolean } };

      expect(venda.venda.zerouPosicao).toBe(true);
      expect(carteiraIpc.posicoes.some((p) => p.id === "p1")).toBe(false);

      const res = (await responderCarteiraIpc("portfolio_venda_desfazer", {
        vendaId: venda.venda.id,
      })) as { ok: boolean; erro: string | null; posicoes: PosicaoComCotacao[] };
      expect(res.ok).toBe(true);
      expect(res.posicoes.some((p) => p.id === "p1")).toBe(true);
      expect(res.posicoes.find((p) => p.id === "p1")?.quantidadeMicros).toBe(10_000_000);
    });
  });
});
