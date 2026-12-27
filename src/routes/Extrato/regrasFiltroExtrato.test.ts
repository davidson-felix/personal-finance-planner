import { describe, expect, it } from "vitest";
import type { ContaSaida } from "@/types/domain";
import {
  ajustarFiltroParaMes,
  aplicarFiltroExtrato,
  descreverFiltro,
  filtroAtivo,
  removerFiltro,
  FILTRO_VAZIO,
  type FiltroExtrato,
} from "./regrasFiltroExtrato";

function conta(id: string, extra: Partial<ContaSaida>): ContaSaida {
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

const HOJE = new Date(2026, 9, 25);
const ids = (contas: ContaSaida[]) => contas.map((c) => c.id);

const CONTAS = [
  conta("iptu", { valorFinal: 12_100, dataPagamento: "2026-10-07", categoria: "Impostos" }),
  conta("agua", { entidadeNome: "Água e Saneamento", valorFinal: 12_978, dataPagamento: "2026-10-07", categoria: "Moradia" }),
  conta("aluguel", { valorFinal: 167_027, dataPagamento: "2026-10-15", categoria: "Moradia" }),
  conta("telecom", { valorFinal: 6_990, dataPagamento: "2026-10-10", categoria: "Serviços" }),
  conta("pendente", { valorFinal: 50_000, vencimento: "2026-10-30", categoria: "Moradia" }),
  conta("vencida", { valorFinal: 30_000, vencimento: "2026-10-20", categoria: "Serviços" }),
  conta("sem-valor", { valorFinal: null, dataPagamento: "2026-10-01" }),
];

describe("aplicarFiltroExtrato", () => {
  it("sem filtro devolve as contas como vieram", () => {
    expect(aplicarFiltroExtrato(CONTAS, FILTRO_VAZIO, HOJE)).toBe(CONTAS);
    expect(filtroAtivo(FILTRO_VAZIO)).toBe(false);
  });

  it("ordena pela data do pagamento, mais recente primeiro, e deixa as sem pagamento no fim", () => {
    const r = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, ordem: "pago-recente" }, HOJE);
    expect(ids(r)).toEqual(["aluguel", "telecom", "iptu", "agua", "sem-valor", "pendente", "vencida"]);
  });

  it("ordena pela data do pagamento, mais antiga primeiro, e deixa as sem pagamento no fim", () => {
    const r = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, ordem: "pago-antigo" }, HOJE);
    expect(ids(r)).toEqual(["sem-valor", "iptu", "agua", "telecom", "aluguel", "pendente", "vencida"]);
  });

  it("ordena por valor decrescente com as sem valor no fim", () => {
    const r = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, ordem: "valor-maior" }, HOJE);
    expect(ids(r)).toEqual(["aluguel", "pendente", "vencida", "agua", "iptu", "telecom", "sem-valor"]);
  });

  it("ordena por valor crescente com as sem valor no fim", () => {
    const r = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, ordem: "valor-menor" }, HOJE);
    expect(ids(r)).toEqual(["telecom", "iptu", "agua", "vencida", "pendente", "aluguel", "sem-valor"]);
  });

  it("filtra por intervalo de pagamento, com as duas pontas incluídas, e tira as não pagas", () => {
    const r = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, pagoDe: "2026-10-07", pagoAte: "2026-10-10" }, HOJE);
    expect(ids(r).sort()).toEqual(["agua", "iptu", "telecom"]);
  });

  it("aceita só uma ponta do intervalo", () => {
    const depois = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, pagoDe: "2026-10-10" }, HOJE);
    expect(ids(depois).sort()).toEqual(["aluguel", "telecom"]);
    const antes = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, pagoAte: "2026-10-07" }, HOJE);
    expect(ids(antes).sort()).toEqual(["agua", "iptu", "sem-valor"]);
  });

  it("filtro por intervalo inclui o último dia mesmo com data contendo hora", () => {
    const contas = [
      conta("com-hora", { dataPagamento: "2026-04-01T10:30:00" }),
    ];
    const r = aplicarFiltroExtrato(contas, { ...FILTRO_VAZIO, pagoAte: "2026-04-01" }, HOJE);
    expect(ids(r)).toEqual(["com-hora"]);
  });

  it("combina o intervalo com a ordem por valor", () => {
    const r = aplicarFiltroExtrato(
      CONTAS,
      { ...FILTRO_VAZIO, ordem: "valor-maior", pagoDe: "2026-10-07", pagoAte: "2026-10-15" },
      HOJE,
    );
    expect(ids(r)).toEqual(["aluguel", "agua", "iptu", "telecom"]);
  });

  it("busca conta pelo nome da entidade ignorando acento e maiúsculas", () => {
    const r1 = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, busca: "agua" }, HOJE);
    expect(ids(r1)).toEqual(["agua"]);

    const r2 = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, busca: "SANEAMENTO" }, HOJE);
    expect(ids(r2)).toEqual(["agua"]);

    const r3 = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, busca: "inexistente" }, HOJE);
    expect(ids(r3)).toEqual([]);
  });

  it("filtra por situação: pagas, pendentes e vencidas", () => {
    const pagas = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, situacao: "pagas" }, HOJE);
    expect(ids(pagas)).toEqual(["iptu", "agua", "aluguel", "telecom", "sem-valor"]);

    const pendentes = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, situacao: "pendentes" }, HOJE);
    expect(ids(pendentes)).toEqual(["pendente"]);

    const vencidas = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, situacao: "vencidas" }, HOJE);
    expect(ids(vencidas)).toEqual(["vencida"]);

    const todas = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, situacao: "todas" }, HOJE);
    expect(ids(todas)).toEqual(ids(CONTAS));
  });

  it("B-EX-1: contas anuladas não aparecem em 'vencidas' nem em 'pendentes', alinhando com resumirMes", () => {
    const comAnuladas = [
      ...CONTAS,
      conta("anulada-vencida", { origem: "anulada", valorFinal: 0, vencimento: "2026-10-01" }),
      conta("anulada-a-vencer", { origem: "anulada", valorFinal: 0, vencimento: "2026-10-30" }),
    ];

    const vencidas = aplicarFiltroExtrato(comAnuladas, { ...FILTRO_VAZIO, situacao: "vencidas" }, HOJE);
    expect(ids(vencidas)).toEqual(["vencida"]);

    const pendentes = aplicarFiltroExtrato(comAnuladas, { ...FILTRO_VAZIO, situacao: "pendentes" }, HOJE);
    expect(ids(pendentes)).toEqual(["pendente"]);

    const todas = aplicarFiltroExtrato(comAnuladas, { ...FILTRO_VAZIO, situacao: "todas" }, HOJE);
    expect(ids(todas)).toContain("anulada-vencida");
    expect(ids(todas)).toContain("anulada-a-vencer");
  });

  it("filtra por categoria", () => {
    const moradia = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, categoria: "Moradia" }, HOJE);
    expect(ids(moradia)).toEqual(["agua", "aluguel", "pendente"]);

    const servicos = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, categoria: "Serviços" }, HOJE);
    expect(ids(servicos)).toEqual(["telecom", "vencida"]);

    const todas = aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, categoria: "" }, HOJE);
    expect(ids(todas)).toEqual(ids(CONTAS));
  });

  it("combina múltiplos filtros simultâneos", () => {
    const r = aplicarFiltroExtrato(
      CONTAS,
      {
        ...FILTRO_VAZIO,
        busca: "aluguel",
        categoria: "Moradia",
        situacao: "pagas",
        ordem: "valor-maior",
      },
      HOJE,
    );
    expect(ids(r)).toEqual(["aluguel"]);
  });

  it("não muda a lista original", () => {
    const copia = [...CONTAS];
    aplicarFiltroExtrato(CONTAS, { ...FILTRO_VAZIO, ordem: "valor-menor" }, HOJE);
    expect(CONTAS).toEqual(copia);
  });

  it("o filtro está ativo com qualquer critério preenchido", () => {
    expect(filtroAtivo(FILTRO_VAZIO)).toBe(false);
    expect(filtroAtivo({ ...FILTRO_VAZIO, ordem: "valor-menor" })).toBe(true);
    expect(filtroAtivo({ ...FILTRO_VAZIO, pagoAte: "2026-10-07" })).toBe(true);
    expect(filtroAtivo({ ...FILTRO_VAZIO, busca: "luz" })).toBe(true);
    expect(filtroAtivo({ ...FILTRO_VAZIO, situacao: "vencidas" })).toBe(true);
    expect(filtroAtivo({ ...FILTRO_VAZIO, categoria: "Moradia" })).toBe(true);
  });
});

describe("descreverFiltro", () => {
  it("devolve array vazia quando nenhum filtro está ativo", () => {
    expect(descreverFiltro(FILTRO_VAZIO)).toEqual([]);
  });

  it("descreve cada critério ativo para exibição em chips", () => {
    const filtro: FiltroExtrato = {
      ordem: "valor-maior",
      pagoDe: "2026-10-01",
      pagoAte: "2026-10-31",
      busca: "padaria",
      situacao: "pendentes",
      categoria: "Alimentação",
    };

    const chips = descreverFiltro(filtro);
    expect(chips).toEqual([
      { chave: "busca", rotulo: 'Busca: "padaria"' },
      { chave: "pago", rotulo: "Pago: 01/10–31/10" },
      { chave: "situacao", rotulo: "Situação: Pendentes" },
      { chave: "categoria", rotulo: "Categoria: Alimentação" },
      { chave: "ordem", rotulo: "Ordem: Valor maior" },
    ]);
  });

  it("descreve intervalo de pagamento com apenas uma data", () => {
    const apenasDe = descreverFiltro({ ...FILTRO_VAZIO, pagoDe: "2026-10-05" });
    expect(apenasDe).toEqual([{ chave: "pago", rotulo: "Pago: a partir de 05/10" }]);

    const apenasAte = descreverFiltro({ ...FILTRO_VAZIO, pagoAte: "2026-10-20" });
    expect(apenasAte).toEqual([{ chave: "pago", rotulo: "Pago: até 20/10" }]);
  });
});

describe("removerFiltro", () => {
  const cheio: FiltroExtrato = {
    ordem: "valor-maior",
    pagoDe: "2026-10-01",
    pagoAte: "2026-10-31",
    busca: "padaria",
    situacao: "pendentes",
    categoria: "Alimentação",
  };

  it("remove apenas o filtro indicado", () => {
    expect(removerFiltro(cheio, "busca").busca).toBe("");
    expect(removerFiltro(cheio, "busca").categoria).toBe("Alimentação");

    const semPago = removerFiltro(cheio, "pago");
    expect(semPago.pagoDe).toBe("");
    expect(semPago.pagoAte).toBe("");

    expect(removerFiltro(cheio, "situacao").situacao).toBe("todas");
    expect(removerFiltro(cheio, "categoria").categoria).toBe("");
    expect(removerFiltro(cheio, "ordem").ordem).toBe("padrao");
  });
});

describe("ajustarFiltroParaMes", () => {
  const filtro: FiltroExtrato = {
    ordem: "valor-maior",
    pagoDe: "2026-10-01",
    pagoAte: "2026-10-31",
    busca: "aluguel",
    situacao: "pagas",
    categoria: "Moradia",
  };

  it("mantém tudo se o mês for o mesmo", () => {
    expect(ajustarFiltroParaMes(filtro, "2026-OUT", "2026-OUT")).toEqual(filtro);
  });

  it("zera apenas o intervalo de datas se o mês for diferente", () => {
    const ajustado = ajustarFiltroParaMes(filtro, "2026-OUT", "2026-NOV");
    expect(ajustado).toEqual({
      ordem: "valor-maior",
      pagoDe: "",
      pagoAte: "",
      busca: "aluguel",
      situacao: "pagas",
      categoria: "Moradia",
    });
  });
});
