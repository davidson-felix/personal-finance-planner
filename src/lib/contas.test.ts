import { describe, expect, it } from "vitest";
import type { ContaSaida, TotalMes } from "@/types/domain";
import { idDeTeste } from "@/test/ids";
import {
  dataEfetiva,
  diasAteVencimento,
  estaPaga,
  mediaMensalCentavos,
  mostrarAvisoConfiancaBaixa,
  mediaUltimos12MesesCentavos,
  ordenarContasDoMes,
  pagaPorComprovante,
  proximaAcao,
  resumirMes,
  resumoPendente,
  situacaoVencimento,
  temPdfComSenha,
  valorExibido,
} from "./contas";

function conta(overrides: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id: idDeTeste("conta"),
    entidadeChave: null,
    entidadeNome: "Conta",
    categoria: "Outros",
    competenciaAno: "2026",
    competenciaMes: "JAN",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: null,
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
    ...overrides,
  };
}

describe("estaPaga", () => {
  it("reconhece 'pago' sem diferenciar maiúscula/minúscula e ignorando espaço nas pontas", () => {
    expect(estaPaga(conta({ statusManual: "pago" }))).toBe(true);
    expect(estaPaga(conta({ statusManual: "PAGO" }))).toBe(true);
    expect(estaPaga(conta({ statusManual: "  Pago  " }))).toBe(true);
  });

  it("qualquer outro status, ou nenhum, não é pago", () => {
    expect(estaPaga(conta({ statusManual: null }))).toBe(false);
    expect(estaPaga(conta({ statusManual: "parcial" }))).toBe(false);
  });

  it("conta com dataPagamento preenchida e statusManual null é considerada paga", () => {
    expect(estaPaga(conta({ dataPagamento: "2026-04-01", statusManual: null }))).toBe(true);
  });
});

describe("pagaPorComprovante", () => {
  it("só comprovante é considerado pago por comprovante", () => {
    expect(pagaPorComprovante(conta({ dataPagamento: "2026-04-01", statusManual: null }))).toBe(true);
  });

  it("comprovante prevalece mesmo quando statusManual também está 'pago'", () => {
    expect(pagaPorComprovante(conta({ dataPagamento: "2026-04-01", statusManual: "pago" }))).toBe(true);
  });

  it("apenas status manual pago (sem comprovante) não é considerado pago por comprovante", () => {
    expect(pagaPorComprovante(conta({ dataPagamento: null, statusManual: "pago" }))).toBe(false);
  });

  it("sem comprovante nem status pago não é pago por comprovante", () => {
    expect(pagaPorComprovante(conta({ dataPagamento: null, statusManual: null }))).toBe(false);
  });
});

describe("resumoPendente", () => {
  it("sem contas devolve zero", () => {
    expect(resumoPendente([])).toEqual({ centavos: 0, quantidade: 0 });
  });

  it("conta paga não entra na soma nem na contagem", () => {
    const resumo = resumoPendente([conta({ valorFinal: 100_00, statusManual: "pago" })]);
    expect(resumo).toEqual({ centavos: 0, quantidade: 0 });
  });

  it("conta com valor e ainda não paga soma e conta", () => {
    const resumo = resumoPendente([conta({ valorFinal: 150_00, statusManual: null })]);
    expect(resumo).toEqual({ centavos: 150_00, quantidade: 1 });
  });

  it("conta sem valor lançado ainda conta como pendente, mas não soma dinheiro que não existe", () => {
    const resumo = resumoPendente([conta({ valorFinal: null })]);
    expect(resumo).toEqual({ centavos: 0, quantidade: 1 });
  });

  it("soma várias contas pendentes e ignora as já pagas", () => {
    const resumo = resumoPendente([
      conta({ valorFinal: 100_00, statusManual: null }),
      conta({ valorFinal: 200_00, statusManual: "pago" }),
      conta({ valorFinal: null }),
    ]);
    expect(resumo).toEqual({ centavos: 100_00, quantidade: 2 });
  });

  it("conta pendente soma a faixa vigente em hoje, o mesmo valor do Extrato", () => {
    const multa: ContaSaida["faixas"] = [
      { ate: "2026-05-20", valorCentavos: 8000, tipo: "normal" },
      { ate: null, valorCentavos: 10000, tipo: "encargo" },
    ];
    const resumo = resumoPendente([conta({ valorFinal: 8000, faixas: multa })], "2026-06-27");
    expect(resumo).toEqual({ centavos: 10000, quantidade: 1 });
  });
});

describe("dataEfetiva", () => {
  it("devolve a data limite da faixa de desconto quando há desconto vigente com economia", () => {
    const c = conta({
      vencimento: "2026-11-20",
      faixas: [
        { ate: "2026-11-15", valorCentavos: 100_00, tipo: "desconto" },
        { ate: null, valorCentavos: 120_00, tipo: "normal" },
      ],
    });
    expect(dataEfetiva(c, "2026-11-10")).toBe("2026-11-15");
  });

  it("devolve o vencimento quando o desconto já expirou", () => {
    const c = conta({
      vencimento: "2026-11-20",
      faixas: [
        { ate: "2026-11-15", valorCentavos: 100_00, tipo: "desconto" },
        { ate: null, valorCentavos: 120_00, tipo: "normal" },
      ],
    });
    expect(dataEfetiva(c, "2026-11-16")).toBe("2026-11-20");
  });

  it("devolve o vencimento quando a conta não tem faixas de desconto", () => {
    const c = conta({ vencimento: "2026-11-20" });
    expect(dataEfetiva(c, "2026-11-10")).toBe("2026-11-20");
  });

  it("devolve null quando não há vencimento nem desconto", () => {
    const c = conta({ vencimento: null });
    expect(dataEfetiva(c, "2026-11-10")).toBeNull();
  });

  it("conta paga devolve o vencimento, nunca o prazo de desconto", () => {
    const c = conta({
      vencimento: "2026-11-20",
      statusManual: "pago",
      faixas: [
        { ate: "2026-11-15", valorCentavos: 100_00, tipo: "desconto" },
        { ate: null, valorCentavos: 120_00, tipo: "normal" },
      ],
    });
    expect(dataEfetiva(c, "2026-11-10")).toBe("2026-11-20");
  });
});

describe("ordenarContasDoMes", () => {
  it("ordena por vencimento crescente", () => {
    const ordenado = ordenarContasDoMes([
      conta({ id: "b", vencimento: "2026-09-20" }),
      conta({ id: "a", vencimento: "2026-09-05" }),
    ]);
    expect(ordenado.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("manda contas sem vencimento pro final, sem quebrar o restante da ordem", () => {
    const ordenado = ordenarContasDoMes([
      conta({ id: "sem-data", vencimento: null }),
      conta({ id: "cedo", vencimento: "2026-09-05" }),
      conta({ id: "tarde", vencimento: "2026-09-20" }),
    ]);
    expect(ordenado.map((c) => c.id)).toEqual(["cedo", "tarde", "sem-data"]);
  });

  it("conta com desconto até 12/11 (vence 15/11) entra na posição do dia 12 empatando com conta que vence 12/11", () => {
    const hoje = "2026-11-08";
    const contaDesconto = conta({
      id: "desc",
      vencimento: "2026-11-15",
      faixas: [
        { ate: "2026-11-12", valorCentavos: 90_00, tipo: "desconto" },
        { ate: null, valorCentavos: 100_00, tipo: "normal" },
      ],
    });
    const contaDia12 = conta({ id: "venc12", vencimento: "2026-11-12" });
    const contaCedo = conta({ id: "cedo", vencimento: "2026-11-10" });
    const contaTarde = conta({ id: "tarde", vencimento: "2026-11-14" });

    // Ordem 1: contaDesconto antes de contaDia12 -> mantém ordem original no empate
    const ordem1 = ordenarContasDoMes([contaTarde, contaDesconto, contaDia12, contaCedo], hoje);
    expect(ordem1.map((c) => c.id)).toEqual(["cedo", "desc", "venc12", "tarde"]);

    // Ordem 2: contaDia12 antes de contaDesconto -> mantém ordem original no empate
    const ordem2 = ordenarContasDoMes([contaTarde, contaDia12, contaDesconto, contaCedo], hoje);
    expect(ordem2.map((c) => c.id)).toEqual(["cedo", "venc12", "desc", "tarde"]);
  });

  it("conta com desconto que já expirou usa o vencimento", () => {
    const hoje = "2026-11-10";
    const contaExpirada = conta({
      id: "expirada",
      vencimento: "2026-11-20",
      faixas: [
        { ate: "2026-11-05", valorCentavos: 90_00, tipo: "desconto" },
        { ate: null, valorCentavos: 100_00, tipo: "normal" },
      ],
    });
    const contaNormal = conta({ id: "normal", vencimento: "2026-11-15" });

    const ordem = ordenarContasDoMes([contaExpirada, contaNormal], hoje);
    expect(ordem.map((c) => c.id)).toEqual(["normal", "expirada"]);
  });

  it("sem vencimento e sem desconto vai para o fim", () => {
    const hoje = "2026-11-08";
    const semData = conta({ id: "sem-data", vencimento: null });
    const normal = conta({ id: "normal", vencimento: "2026-11-12" });
    const comDesconto = conta({
      id: "desc",
      vencimento: "2026-11-20",
      faixas: [
        { ate: "2026-11-10", valorCentavos: 80_00, tipo: "desconto" },
        { ate: null, valorCentavos: 100_00, tipo: "normal" },
      ],
    });

    const ordem = ordenarContasDoMes([semData, normal, comDesconto], hoje);
    expect(ordem.map((c) => c.id)).toEqual(["desc", "normal", "sem-data"]);
  });
});


describe("diasAteVencimento", () => {
  it("calcula a diferença de dias com base na data local", () => {
    // Arrange
    const hoje = new Date(2026, 8, 27, 22, 30); // 27/09/2026 às 22h30 local

    // Act & Assert
    expect(diasAteVencimento("2026-09-27", hoje)).toBe(0);
    expect(diasAteVencimento("2026-09-28", hoje)).toBe(1);
    expect(diasAteVencimento("2026-09-25", hoje)).toBe(-2);
  });
});

describe("situacaoVencimento", () => {
  const hoje = new Date(2026, 8, 27, 10, 0); // 27/09/2026 local

  it("devolve 'paga' quando a conta está quitada mesmo com vencimento atrasado", () => {
    // Arrange & Act
    const situacao = situacaoVencimento("2026-09-20", true, hoje);

    // Assert
    expect(situacao).toBe("paga");
  });

  it("devolve 'a-vencer' quando a conta não tem vencimento", () => {
    // Arrange & Act
    const situacao = situacaoVencimento(null, false, hoje);

    // Assert
    expect(situacao).toBe("a-vencer");
  });

  it("devolve 'vencida' quando a data de vencimento é anterior a hoje", () => {
    // Arrange & Act
    const situacaoOntem = situacaoVencimento("2026-09-26", false, hoje);
    const situacaoDiasAtras = situacaoVencimento("2026-09-15", false, hoje);

    // Assert
    expect(situacaoOntem).toBe("vencida");
    expect(situacaoDiasAtras).toBe("vencida");
  });

  it("devolve 'em-breve' quando vence hoje", () => {
    // Arrange & Act
    const situacaoHoje = situacaoVencimento("2026-09-27", false, hoje);

    // Assert
    expect(situacaoHoje).toBe("em-breve");
  });

  it("devolve 'em-breve' quando vence até 7 dias no futuro", () => {
    // Arrange & Act
    const situacaoSeteDias = situacaoVencimento("2026-10-04", false, hoje);

    // Assert
    expect(situacaoSeteDias).toBe("em-breve");
  });

  it("devolve 'a-vencer' quando vence além de 7 dias", () => {
    // Arrange & Act
    const situacaoOitoDias = situacaoVencimento("2026-10-05", false, hoje);

    // Assert
    expect(situacaoOitoDias).toBe("a-vencer");
  });

  it("compara com data local sem sofrer com hora tardia (ex: 22h BRT)", () => {
    // Arrange: 27/09/2026 às 22h BRT (em UTC seria 28/09)
    const noite = new Date(2026, 8, 27, 22, 0, 0);

    // Act
    const situacao = situacaoVencimento("2026-09-27", false, noite);

    // Assert: vence hoje, logo em-breve, não vencida
    expect(situacao).toBe("em-breve");
  });
});

describe("proximaAcao", () => {
  it("sem contas devolve null", () => {
    expect(proximaAcao([])).toBeNull();
  });

  it("todas pagas devolve null", () => {
    const contas = [conta({ id: "a", statusManual: "pago", vencimento: "2026-09-05" })];
    expect(proximaAcao(contas)).toBeNull();
  });

  it("devolve a pendente que vence primeiro, ignorando as pagas", () => {
    const contas = [
      conta({ id: "tarde", vencimento: "2026-09-20", statusManual: null }),
      conta({ id: "cedo", vencimento: "2026-09-05", statusManual: null }),
      conta({ id: "paga-antes", vencimento: "2026-09-01", statusManual: "pago" }),
    ];
    expect(proximaAcao(contas)?.id).toBe("cedo");
  });

  it("sem nenhum vencimento definido, ainda devolve alguma pendente", () => {
    const contas = [conta({ id: "sem-data", vencimento: null, statusManual: null })];
    expect(proximaAcao(contas)?.id).toBe("sem-data");
  });
});

describe("mediaMensalCentavos", () => {
  const mes = (total: number, contas: number, pendentes: number): TotalMes => ({
    total,
    contas,
    pendentes,
    porCategoria: {},
  });

  it("mês só com contas ainda sem valor fica fora da média — é dado ausente, não R$ 0", () => {
    const totais = { JAN: mes(100_000, 2, 0), FEV: mes(200_001, 3, 1), MAR: mes(0, 2, 2) };
    expect(mediaMensalCentavos(totais)).toBe(150_001); // (100000 + 200001) / 2 = 150000,5 → 150001
  });

  it("mês sem conta nenhuma também fica fora; conta anulada (0 confirmado) entra", () => {
    expect(mediaMensalCentavos({ JAN: mes(90_000, 1, 0), FEV: mes(0, 0, 0), MAR: mes(0, 1, 0) })).toBe(45_000);
  });

  it("sem nenhum mês com valor conhecido devolve null, nunca uma média 0", () => {
    expect(mediaMensalCentavos({ JAN: mes(0, 3, 3) })).toBeNull();
    expect(mediaMensalCentavos(undefined)).toBeNull();
  });
});

describe("mediaUltimos12MesesCentavos", () => {
  const mes = (total: number, contas = 1, pendentes = 0): TotalMes => ({ total, contas, pendentes, porCategoria: {} });

  it("atravessa a virada do ano: fevereiro vê de março do ano anterior até ele", () => {
    const anterior = { FEV: mes(999_999), MAR: mes(10_000), DEZ: mes(20_000) };
    const atual = { JAN: mes(30_000), FEV: mes(40_001), MAR: mes(999_999) };
    // fev/anterior e mar/atual estão fora da janela; (10000+20000+30000+40001)/4 = 25000,25
    expect(mediaUltimos12MesesCentavos("FEV", atual, anterior)).toEqual({ centavos: 25_000, meses: 4 });
  });

  it("dezembro fecha a janela no próprio ano e ignora o anterior", () => {
    const anterior = { DEZ: mes(999_999) };
    expect(mediaUltimos12MesesCentavos("DEZ", { JAN: mes(100), DEZ: mes(201) }, anterior)).toEqual({
      centavos: 151,
      meses: 2,
    });
  });

  it("mês sem valor conhecido fica fora; sem nenhum, null — nunca média 0", () => {
    const atual = { JAN: mes(0, 2, 2), FEV: mes(0, 0, 0), MAR: mes(0, 1, 0) };
    expect(mediaUltimos12MesesCentavos("MAR", atual, undefined)).toEqual({ centavos: 0, meses: 1 });
    expect(mediaUltimos12MesesCentavos("FEV", atual, undefined)).toBeNull();
    expect(mediaUltimos12MesesCentavos("XYZ", atual, undefined)).toBeNull();
  });

  // Mesmos dados de `cenario_premissas` em `migracao/views_calculadoras.rs`:
  // a tela tem de dar o `gasto_medio_12m_centavos`/`meses_na_media` da view.
  it("dá o mesmo número da vw_calculadora_premissas_mensal para os mesmos dados", () => {
    const de2024 = { JAN: mes(10_000), JUN: mes(20_201, 2), SET: mes(0, 1, 1) };
    const de2025 = { JAN: mes(30_000), FEV: mes(40_000), MAR: mes(0, 0, 0) };
    expect(mediaUltimos12MesesCentavos("JUN", de2024, undefined)).toEqual({ centavos: 15_101, meses: 2 });
    expect(mediaUltimos12MesesCentavos("JAN", de2025, de2024)).toEqual({ centavos: 25_101, meses: 2 });
    expect(mediaUltimos12MesesCentavos("FEV", de2025, de2024)).toEqual({ centavos: 30_067, meses: 3 });
    expect(mediaUltimos12MesesCentavos("MAR", de2025, de2024)).toEqual({ centavos: 30_067, meses: 3 });
  });
});

describe("resumirMes", () => {
  it("devolve todos os campos zerados quando não há contas", () => {
    // Arrange
    const contas: ContaSaida[] = [];

    // Act
    const resumo = resumirMes(contas);

    // Assert
    expect(resumo).toEqual({
      aPagar: 0,
      pago: 0,
      total: 0,
      vencidas: 0,
      emBreve: 0,
      semValor: 0,
    });
  });

  it("calcula corretamente quando tudo está pago", () => {
    // Arrange
    const hoje = new Date(2026, 4, 15); // 15 de maio de 2026
    const contas = [
      conta({ valorFinal: 100_00, statusManual: "pago", vencimento: "2026-05-10" }),
      conta({ valorFinal: 250_50, statusManual: "Pago", vencimento: "2026-05-20" }),
    ];

    // Act
    const resumo = resumirMes(contas, hoje);

    // Assert
    expect(resumo).toEqual({
      aPagar: 0,
      pago: 350_50,
      total: 350_50,
      vencidas: 0,
      emBreve: 0,
      semValor: 0,
    });
  });

  it("conta com valor null entra como semValor e não soma zero no total ou aPagar", () => {
    // Arrange
    const hoje = new Date(2026, 4, 15);
    const contas = [
      conta({ valorFinal: null, statusManual: null, vencimento: "2026-05-18" }),
      conta({ valorFinal: 80_00, statusManual: null, vencimento: "2026-05-18" }),
    ];

    // Act
    const resumo = resumirMes(contas, hoje);

    // Assert: o total e aPagar só somam os 80_00 reais; semValor registra 1
    expect(resumo.semValor).toBe(1);
    expect(resumo.aPagar).toBe(80_00);
    expect(resumo.total).toBe(80_00);
    expect(resumo.pago).toBe(0);
  });

  it("identifica contas vencidas e em breve usando a data local fornecida", () => {
    // Arrange: hoje é 15/05/2026
    const hoje = new Date(2026, 4, 15);
    const contas = [
      // Vencida: 12/05 < 15/05
      conta({ valorFinal: 120_00, vencimento: "2026-05-12", statusManual: null }),
      // Em breve: 18/05 está a 3 dias (<= 7 dias)
      conta({ valorFinal: 90_00, vencimento: "2026-05-18", statusManual: null }),
      // Futura (> 7 dias): 28/05
      conta({ valorFinal: 150_00, vencimento: "2026-05-28", statusManual: null }),
      // Vencida no calendário, mas quitada: NÃO conta como vencida
      conta({ valorFinal: 200_00, vencimento: "2026-05-01", statusManual: "pago" }),
    ];

    // Act
    const resumo = resumirMes(contas, hoje);

    // Assert
    expect(resumo.vencidas).toBe(1);
    expect(resumo.emBreve).toBe(1);
    expect(resumo.aPagar).toBe(360_00); // 120 + 90 + 150
    expect(resumo.pago).toBe(200_00);
    expect(resumo.total).toBe(560_00);
    expect(resumo.semValor).toBe(0);
  });

  it("conta com faixa de desconto vigente usa o valor devido hoje no total e aPagar", () => {
    // Arrange: conta com valor nominal 200,00 e desconto vigente de 190,00
    const hoje = new Date(2026, 3, 10); // 10 de abril de 2026
    const contas = [
      conta({
        valorFinal: 200_00,
        statusManual: null,
        vencimento: "2026-04-20",
        faixas: [
          { ate: "2026-04-15", valorCentavos: 190_00, tipo: "desconto" },
          { ate: null, valorCentavos: 200_00, tipo: "normal" },
        ],
      }),
    ];

    // Act
    const resumo = resumirMes(contas, hoje);

    // Assert: hoje (10/04) está na faixa de desconto (<= 15/04), valor devido é 190,00
    expect(resumo.total).toBe(190_00);
    expect(resumo.aPagar).toBe(190_00);
  });

  it("propriedade: total === aPagar + pago e total soma valores conhecidos com null, zero e MAX_SAFE_INTEGER", () => {
    const contas = [
      conta({ valorFinal: null, statusManual: null }),
      conta({ valorFinal: 0, statusManual: "pago" }),
      conta({ valorFinal: 100_00, statusManual: null }),
      conta({ valorFinal: 250_00, statusManual: "pago" }),
      conta({ valorFinal: Number.MAX_SAFE_INTEGER - 350_00, statusManual: null }),
    ];

    const resumo = resumirMes(contas);

    expect(resumo.total).toBe(resumo.aPagar + resumo.pago);
    expect(resumo.total).toBe(Number.MAX_SAFE_INTEGER);
    expect(resumo.aPagar).toBe(Number.MAX_SAFE_INTEGER - 250_00);
    expect(resumo.pago).toBe(250_00);
    expect(resumo.semValor).toBe(1);
  });

  it("conta com comprovante e dataPagamento põe o valor em pago e zero em aPagar", () => {
    const hoje = new Date(2026, 3, 10);
    const contas = [
      conta({
        valorFinal: 150_00,
        vencimento: "2026-03-20",
        dataPagamento: "2026-04-01",
        statusManual: null,
      }),
    ];
    const resumo = resumirMes(contas, hoje);
    expect(resumo.pago).toBe(150_00);
    expect(resumo.aPagar).toBe(0);
    expect(resumo.vencidas).toBe(0);
  });

  it("conta anulada com vencimento passado não entra em vencidas nem emBreve", () => {
    const hoje = new Date(2026, 3, 10);
    const contas = [
      conta({ valorFinal: 0, vencimento: "2026-03-20", origem: "anulada", statusManual: null }),
    ];
    const resumo = resumirMes(contas, hoje);
    expect(resumo.vencidas).toBe(0);
    expect(resumo.emBreve).toBe(0);
    expect(resumo.aPagar).toBe(0);
  });
});

describe("temPdfComSenha", () => {
  const arquivo = (pdfComSenha: boolean) => ({
    caminho: "C:/x/Fatura Claro AGO25.pdf",
    nomeArquivo: "Fatura Claro AGO25.pdf",
    nomeExibicao: "Fatura Claro",
    tipo: "documento" as const,
    tamanho: 1,
    valorExtraidoCentavos: null,
    confianca: "nenhuma" as const,
    vencimento: null,
    pdfComSenha,
  });

  it("é verdadeiro quando falta o valor e algum PDF não abriu por senha", () => {
    expect(temPdfComSenha(conta({ arquivos: [arquivo(false), arquivo(true)] }))).toBe(true);
  });

  it("é falso quando o valor já veio de outra fonte ou nenhum PDF tem senha", () => {
    expect(temPdfComSenha(conta({ valorFinal: 100, arquivos: [arquivo(true)] }))).toBe(false);
    expect(temPdfComSenha(conta({ arquivos: [arquivo(false)] }))).toBe(false);
  });
});

describe("proximaAcao", () => {
  it("devolve null quando todas as contas estão pagas ou lista vazia", () => {
    expect(proximaAcao([])).toBeNull();
    expect(proximaAcao([conta({ statusManual: "pago" })])).toBeNull();
  });

  it("segue a data efetiva: conta que vence antes do prazo de desconto de outra tem prioridade", () => {
    const hoje = "2025-12-01";
    const contaNormal = conta({
      id: "luz",
      entidadeNome: "Luz",
      vencimento: "2025-12-03", // vence antes do desconto do Clube Exemplo (05/12)
    });
    const contaClube = conta({
      id: "clube_exemplo",
      entidadeNome: "Clube Exemplo",
      vencimento: "2025-12-10",
      faixas: [
        { ate: "2025-12-05", valorCentavos: 19000, tipo: "desconto" },
        { ate: "2025-12-10", valorCentavos: 20000, tipo: "normal" },
      ],
    });

    // Luz vence 03/12; Clube Exemplo tem desconto até 05/12. A de menor data efetiva é Luz.
    const proxima = proximaAcao([contaNormal, contaClube], hoje);
    expect(proxima?.id).toBe("luz");
  });

  it("aluguel com desconto até 15/11 e vencimento 15/11 NÃO passa na frente de Água (08/11), IPTU (09/11) e Energia (09/11)", () => {
    const hoje = "2026-11-08";
    const aluguel = conta({
      id: "aluguel",
      entidadeNome: "Aluguel",
      vencimento: "2026-11-15",
      faixas: [
        { ate: "2026-11-15", valorCentavos: 1800_00, tipo: "desconto" },
        { ate: null, valorCentavos: 2000_00, tipo: "normal" },
      ],
    });
    const agua = conta({ id: "agua", entidadeNome: "Água", vencimento: "2026-11-08" });
    const iptu = conta({ id: "iptu", entidadeNome: "IPTU", vencimento: "2026-11-09" });
    const energia = conta({ id: "energia", entidadeNome: "Energia", vencimento: "2026-11-09" });

    const proxima = proximaAcao([aluguel, agua, iptu, energia], hoje);
    expect(proxima?.id).toBe("agua");
  });

  it("entre duas contas com desconto vigente, prioriza a com prazo de desconto mais próximo", () => {
    const hoje = "2025-12-01";
    const clube1 = conta({
      id: "clube1",
      entidadeNome: "Clube Exemplo 1",
      vencimento: "2025-12-15",
      faixas: [
        { ate: "2025-12-08", valorCentavos: 20000, tipo: "desconto" },
        { ate: "2025-12-15", valorCentavos: 22000, tipo: "normal" },
      ],
    });
    const clube2 = conta({
      id: "clube2",
      entidadeNome: "Clube Exemplo 2",
      vencimento: "2025-12-20",
      faixas: [
        { ate: "2025-12-04", valorCentavos: 20000, tipo: "desconto" },
        { ate: "2025-12-20", valorCentavos: 22000, tipo: "normal" },
      ],
    });

    const proxima = proximaAcao([clube1, clube2], hoje);
    expect(proxima?.id).toBe("clube2");
  });

  it("quando o desconto já expirou, volta a ordenar pelo vencimento padrão", () => {
    const hoje = "2025-12-06"; // passou do desconto de 05/12
    const contaNormal = conta({
      id: "luz",
      entidadeNome: "Luz",
      vencimento: "2025-12-08",
    });
    const contaClube = conta({
      id: "clube_exemplo",
      entidadeNome: "Clube Exemplo",
      vencimento: "2025-12-10",
      faixas: [
        { ate: "2025-12-05", valorCentavos: 19000, tipo: "desconto" },
        { ate: "2025-12-10", valorCentavos: 20000, tipo: "normal" },
      ],
    });

    const proxima = proximaAcao([contaClube, contaNormal], hoje);
    expect(proxima?.id).toBe("luz");
  });
});

describe("mostrarAvisoConfiancaBaixa", () => {
  const hoje = new Date(2026, 8, 28); // 28/09/2026, competência atual SET/2026

  it("conta pendente de mês passado mostra o aviso", () => {
    expect(mostrarAvisoConfiancaBaixa(conta({ confiancaBaixa: true, competenciaMes: "JUN" }), hoje)).toBe(true);
  });

  it("conta paga de mês passado não mostra o aviso", () => {
    const c = conta({ confiancaBaixa: true, statusManual: "pago", competenciaAno: "2026", competenciaMes: "AGO" });
    expect(mostrarAvisoConfiancaBaixa(c, hoje)).toBe(false);
  });

  it("conta paga da competência atual ainda mostra o aviso", () => {
    const c = conta({ confiancaBaixa: true, statusManual: "pago", competenciaAno: "2026", competenciaMes: "SET" });
    expect(mostrarAvisoConfiancaBaixa(c, hoje)).toBe(true);
  });

  it("mesmo mês de outro ano não conta como competência atual", () => {
    const c = conta({ confiancaBaixa: true, statusManual: "pago", competenciaAno: "2025", competenciaMes: "SET" });
    expect(mostrarAvisoConfiancaBaixa(c, hoje)).toBe(false);
  });

  it("sem confiança baixa, ou com valores divergentes (que já têm aviso próprio), nunca mostra", () => {
    expect(mostrarAvisoConfiancaBaixa(conta({ confiancaBaixa: false }), hoje)).toBe(false);
    expect(mostrarAvisoConfiancaBaixa(conta({ confiancaBaixa: true, valoresDivergentes: true }), hoje)).toBe(false);
  });
});

describe("borda cronológica — ano bissexto e virada de mês", () => {
  it("29 de fevereiro em ano bissexto vence hoje e entra no destaque", () => {
    // Arrange
    const hoje = new Date(2028, 1, 29, 23, 59); // 29/02/2028, quase meia-noite local

    // Act
    const dias = diasAteVencimento("2028-02-29", hoje);
    const situacao = situacaoVencimento("2028-02-29", false, hoje);

    // Assert
    expect(dias).toBe(0);
    expect(situacao).toBe("em-breve");
  });

  it("de 28/02 a 01/03 são 2 dias em ano bissexto e 1 em ano comum", () => {
    expect(diasAteVencimento("2028-03-01", new Date(2028, 1, 28))).toBe(2);
    expect(diasAteVencimento("2027-03-01", new Date(2027, 1, 28))).toBe(1);
  });

  it("no dia 1º de março, o vencimento de 29/02 já está vencido", () => {
    expect(situacaoVencimento("2028-02-29", false, new Date(2028, 2, 1, 0, 1))).toBe("vencida");
  });

  it("competência de fevereiro com vencimento no mês seguinte segue a data, não a competência", () => {
    // Arrange
    const hoje = new Date(2028, 1, 29);
    const vencidaEmFevereiro = conta({ id: "agua", competenciaAno: "2028", competenciaMes: "FEV", vencimento: "2028-02-27" });
    const venceEmMarco = conta({ id: "luz", competenciaAno: "2028", competenciaMes: "FEV", vencimento: "2028-03-05" });

    // Act
    const situacaoMarco = situacaoVencimento(venceEmMarco.vencimento, false, hoje);
    const proxima = proximaAcao([venceEmMarco, vencidaEmFevereiro], hoje);

    // Assert
    expect(situacaoMarco).toBe("em-breve");
    expect(proxima?.id).toBe("agua");
  });

  it("virada do ano: de 31/12 para 02/01 são 2 dias", () => {
    const hoje = new Date(2027, 11, 31, 20, 0);
    expect(diasAteVencimento("2028-01-02", hoje)).toBe(2);
    expect(situacaoVencimento("2028-01-02", false, hoje)).toBe("em-breve");
  });
});

describe("valorExibido", () => {
  const multa: ContaSaida["faixas"] = [
    { ate: "2026-05-20", valorCentavos: 8000, tipo: "normal" },
    { ate: null, valorCentavos: 10000, tipo: "encargo" },
  ];

  it("conta pendente segue a faixa de hoje", () => {
    const c = conta({ valorFinal: 8000, faixas: multa });
    expect(valorExibido(c, "2026-05-20")).toBe(8000);
    expect(valorExibido(c, "2026-06-27")).toBe(10000);
  });

  it("conta paga fica com o valor consolidado, mesmo depois da última faixa", () => {
    expect(valorExibido(conta({ valorFinal: 8000, faixas: multa, dataPagamento: "2026-06-20" }), "2026-10-09")).toBe(8000);
    expect(valorExibido(conta({ valorFinal: 8000, faixas: multa, statusManual: "pago" }), "2026-10-09")).toBe(8000);
  });

  it("valor digitado à mão vence as faixas", () => {
    expect(valorExibido(conta({ valorFinal: 9000, faixas: multa, valorManual: true }), "2026-10-09")).toBe(9000);
  });
});
