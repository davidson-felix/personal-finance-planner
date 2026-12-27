import { describe, expect, it } from "vitest";
import type { DocumentoAnotacoes, ItemAnotacao, StatusAnotacao } from "@/types/domain";
import { colunasDasAnotacoes, destinosDe, totalAnotado } from "./colunasDasAnotacoes";

function item(
  linha: number,
  status: StatusAnotacao | null = null,
  valorCentavos: number | null = 100,
  ambiguo = false,
): ItemAnotacao {
  return { linha, numero: linha, destaque: false, nome: `Item ${linha}`, dia: 10, valorCentavos, status, ambiguo, atrasado: false };
}

function doc(itens: ItemAnotacao[], ordemLeitura = itens.map((_, i) => i)): DocumentoAnotacoes {
  return { competencia: null, itens, ordemLeitura, livre: "", pendentes: 0 };
}

const linhas = (itens: ItemAnotacao[]) => itens.map((i) => i.linha);

describe("totalAnotado", () => {
  it("soma só as contas com valor, em qualquer coluna", () => {
    expect(totalAnotado(doc([item(1, null, 600_00), item(2, "ok", null), item(3, "falta", 350_00)]))).toBe(950_00);
  });

  it("devolve null quando nenhuma conta tem valor", () => {
    expect(totalAnotado(doc([item(1, null, null)]))).toBeNull();
  });
});

describe("colunasDasAnotacoes", () => {
  it("conta_sem_marca_vai_para_buscar", () => {
    const { buscar, pagar, pago } = colunasDasAnotacoes(doc([item(1, null)]));
    expect(linhas(buscar.itens)).toEqual([1]);
    expect(pagar.itens).toEqual([]);
    expect(pago.itens).toEqual([]);
  });

  it("falta_e_parcial_vao_para_pagar_e_ok_para_pago", () => {
    const { buscar, pagar, pago } = colunasDasAnotacoes(doc([item(1, "falta"), item(2, "parcial"), item(3, "ok")]));
    expect(buscar.itens).toEqual([]);
    expect(linhas(pagar.itens)).toEqual([1, 2]);
    expect(linhas(pago.itens)).toEqual([3]);
  });

  it("ordem_de_leitura_e_mantida_dentro_da_coluna", () => {
    const itens = [item(1, "falta"), item(2, "falta"), item(3, "falta")];
    expect(linhas(colunasDasAnotacoes(doc(itens, [2, 0, 1])).pagar.itens)).toEqual([3, 1, 2]);
  });

  it("soma_da_coluna_so_conta_itens_com_valor_e_e_null_sem_valor", () => {
    const { buscar, pagar, pago } = colunasDasAnotacoes(
      doc([item(1, "falta", 600_00), item(2, "parcial", null), item(3, "falta", 350_00), item(4, "ok", null)]),
    );
    expect(pagar.somaCentavos).toBe(950_00);
    expect(pago.somaCentavos).toBeNull();
    expect(buscar.somaCentavos).toBeNull();
  });

  it("coluna_vazia_vem_com_itens_vazios", () => {
    const colunas = colunasDasAnotacoes(doc([]));
    expect([colunas.buscar, colunas.pagar, colunas.pago].map((c) => c.itens)).toEqual([[], [], []]);
    expect([colunas.buscar.rotulo, colunas.pagar.rotulo, colunas.pago.rotulo]).toEqual(["Buscar", "Pagar", "Pago"]);
  });

  it("ignora_indice_de_leitura_fora_da_lista", () => {
    expect(linhas(colunasDasAnotacoes(doc([item(1)], [0, 7])).buscar.itens)).toEqual([1]);
  });
});

describe("destinosDe", () => {
  it("destinos_de_cada_estado", () => {
    expect(destinosDe(item(1, null))).toEqual({ avancar: { coluna: "pagar", status: "falta" } });
    expect(destinosDe(item(1, "falta"))).toEqual({
      avancar: { coluna: "pago", status: "ok" },
      voltar: { coluna: "buscar", status: null },
    });
    expect(destinosDe(item(1, "parcial"))).toEqual({
      avancar: { coluna: "pago", status: "ok" },
      voltar: { coluna: "buscar", status: null },
    });
    expect(destinosDe(item(1, "ok"))).toEqual({ voltar: { coluna: "pagar", status: "falta" } });
  });

  it("ambiguo_nao_tem_destino", () => {
    expect(destinosDe(item(1, "ok", 100, true))).toEqual({});
    expect(destinosDe(item(2, null, 100, true))).toEqual({});
  });
});
