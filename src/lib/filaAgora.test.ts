import { describe, expect, it } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { filaAgora } from "./filaAgora";

const HOJE = new Date(2026, 9, 27);

function conta(id: string, vencimento: string | null, paga = false): ContaSaida {
  return {
    id,
    entidadeChave: null,
    entidadeNome: id,
    categoria: "Outros",
    competenciaAno: "2026",
    competenciaMes: "OUT",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 1000,
    previstoCentavos: null,
    vencimento,
    descontoValor: null,
    descontoAte: null,
    dataPagamento: paga ? "2026-10-05" : null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
  };
}

const CONTAS = [
  conta("aluguel", "2026-10-05", true),
  conta("cartao", "2026-10-31"),
  conta("agua", "2026-10-25"),
  conta("luz", "2026-10-27"),
  conta("internet", "2026-10-30"),
  conta("curso", "2026-10-29"),
];

describe("filaAgora", () => {
  it("põe a atrasada na vez e as três seguintes por vencimento em Depois desta", () => {
    const fila = filaAgora(CONTAS, HOJE, new Set());
    expect(fila.foco?.id).toBe("agua");
    expect(fila.depois.map((c) => c.id)).toEqual(["luz", "curso", "internet"]);
    expect(fila.pagas).toBe(1);
    expect(fila.total).toBe(6);
  });

  it("Pular por agora manda a conta para o fim da fila, sem tirá-la", () => {
    const fila = filaAgora(CONTAS, HOJE, new Set(["agua"]));
    expect(fila.foco?.id).toBe("luz");
    expect(fila.depois.map((c) => c.id)).toEqual(["curso", "internet", "cartao"]);
  });

  it("com todas puladas, a vez volta para a mais urgente em vez de esvaziar", () => {
    const pendentes = CONTAS.filter((c) => !c.dataPagamento).map((c) => c.id);
    const fila = filaAgora(CONTAS, HOJE, new Set(pendentes));
    expect(fila.foco?.id).toBe("agua");
  });

  it("sem nada pendente, não há conta da vez nem fila", () => {
    const fila = filaAgora([conta("aluguel", "2026-10-05", true)], HOJE, new Set());
    expect(fila.foco).toBeNull();
    expect(fila.depois).toEqual([]);
    expect(fila.pagas).toBe(1);
  });

  it("aluguel com desconto até 15/11 e vencimento 15/11 NÃO passa na frente de Água (08/11), IPTU (09/11) e Energia (09/11)", () => {
    const hoje = new Date(2026, 10, 8); // 08/11/2026
    const aluguel: ContaSaida = {
      ...conta("aluguel", "2026-11-15"),
      faixas: [
        { ate: "2026-11-15", valorCentavos: 1800_00, tipo: "desconto" },
        { ate: null, valorCentavos: 2000_00, tipo: "normal" },
      ],
    };
    const agua = conta("agua", "2026-11-08");
    const iptu = conta("iptu", "2026-11-09");
    const energia = conta("energia", "2026-11-09");

    const fila = filaAgora([aluguel, agua, iptu, energia], hoje, new Set());
    expect(fila.foco?.id).toBe("agua");
    expect(fila.depois.map((c) => c.id)).toEqual(["iptu", "energia", "aluguel"]);
  });

  it("B-VG-1: conta anulada não entra em depois, não infla total/pagas e não conta como pulável", () => {
    const pendente = conta("luz", "2026-10-27");
    const paga = conta("aluguel", "2026-10-05", true);
    const anulada: ContaSaida = {
      ...conta("claro", "2026-10-20"),
      origem: "anulada",
      valorFinal: 0,
    };

    const fila = filaAgora([pendente, paga, anulada], HOJE, new Set());
    expect(fila.foco?.id).toBe("luz");
    expect(fila.depois).toEqual([]);
    expect(fila.pagas).toBe(1);
    expect(fila.total).toBe(2);
  });
});
