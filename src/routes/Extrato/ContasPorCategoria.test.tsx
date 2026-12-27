import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { ContasPorCategoria } from "./ContasPorCategoria";

const { invokeCommandMock, avisarGravadoMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  avisarGravadoMock: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/lib/feedback", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/feedback")>();
  return {
    ...actual,
    avisarGravado: avisarGravadoMock,
  };
});

beforeEach(() => {
  invokeCommandMock.mockResolvedValue(undefined);
});

afterEach(() => {
  invokeCommandMock.mockReset();
  avisarGravadoMock.mockReset();
});

function conta(extra: Partial<ContaSaida>): ContaSaida {
  return {
    id: "conta-1",
    entidadeChave: null,
    entidadeNome: "Luz",
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 13_284,
    previstoCentavos: null,
    vencimento: "2026-09-09",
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

function renderizar(contas: ContaSaida[], hoje = new Date()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ContasPorCategoria contas={contas} hoje={hoje} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Abre o detalhe da conta (categoria, vencimento, faixas, arquivos, Editar). */
function abrirDetalhe(nome: string) {
  const nomeEscapado = nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${nomeEscapado}(?: \\(\\d+x\\))? — .*\\. Detalhes$`) }));
}

/** Com tudo pago nada abre sozinho: o cartão da categoria abre a lista. */
function abrirCategoria(nome: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${nome}`), pressed: false }));
}

const cartao = (nome: string) => screen.getByRole("button", { name: new RegExp(`^${nome}`) });

describe("ContasPorCategoria", () => {
  it("mostra o vencimento em dia/mês, não no ISO do banco", () => {
    renderizar([conta({})]);
    abrirDetalhe("Luz");

    expect(screen.getByText("09/09")).toBeTruthy();
    expect(screen.queryByText("2026-09-09")).toBeNull();
  });

  it("clicar em Pendente marca a conta como paga", async () => {
    renderizar([conta({ statusManual: null, vencimento: null })]);

    fireEvent.click(screen.getByRole("button", { name: /Luz: pendente/i }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", { id: "conta-1", patch: { status: "pago" } }),
    );
  });

  it("conta vencida exibe rótulo Vencida e clicar nela também marca como paga", async () => {
    // Vencimento no passado em relação a hoje
    renderizar([conta({ statusManual: null, vencimento: "2026-05-10" })]);

    expect(screen.getByRole("button", { name: /Luz: vencida/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Luz: vencida/i }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", { id: "conta-1", patch: { status: "pago" } }),
    );
  });

  it("clicar em Pago devolve a conta para pendente", async () => {
    renderizar([conta({ statusManual: "Pago" })]);
    abrirCategoria("Moradia");

    fireEvent.click(screen.getByRole("button", { name: /Luz: pago/i }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", { id: "conta-1", patch: { status: "" } }),
    );
  });

  it("conta paga por comprovante não promete voltar a pendente", async () => {
    renderizar([conta({ dataPagamento: "2026-04-01", statusManual: null })]);
    abrirCategoria("Moradia");

    const bolinha = screen.getByRole("button", { name: "Luz: paga pelo comprovante." });
    expect(bolinha).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(bolinha);

    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(avisarGravadoMock).not.toHaveBeenCalled();
  });

  // [REGRESSAO B2-EX-4] statusManual "pago" + dataPagamento coexistentes também são quitados por comprovante.
  it("conta com statusManual pago e dataPagamento de comprovante não promete voltar a pendente", async () => {
    renderizar([conta({ dataPagamento: "2026-04-01", statusManual: "pago" })]);
    abrirCategoria("Moradia");

    const bolinha = screen.getByRole("button", { name: "Luz: paga pelo comprovante." });
    expect(bolinha).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(bolinha);

    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(avisarGravadoMock).not.toHaveBeenCalled();
  });

  it("o cartão da categoria soma o que falta pagar", () => {
    renderizar([
      conta({ id: "c1", valorFinal: 100_00 }),
      conta({ id: "c2", valorFinal: 50_50 }),
    ]);

    expect(within(cartao("Moradia")).getByText("R$ 150,50")).toBeInTheDocument();
    expect(within(cartao("Moradia")).getByText("0 de 2 pagas")).toBeInTheDocument();
  });

  it("soma das linhas fecha com o cartão da categoria quando há conta em faixa de desconto e outra sem faixa", () => {
    const hoje = new Date(2026, 3, 10);
    renderizar(
      [
        conta({
          id: "c1",
          entidadeNome: "Internet",
          valorFinal: 200_00,
          vencimento: "2026-04-20",
          faixas: [
            { ate: "2026-04-15", valorCentavos: 190_00, tipo: "desconto" },
            { ate: null, valorCentavos: 200_00, tipo: "normal" },
          ],
        }),
        conta({
          id: "c2",
          entidadeNome: "Luz",
          valorFinal: 100_00,
          vencimento: "2026-04-12",
          faixas: null,
        }),
      ],
      hoje,
    );

    // Linha 1 exibe o valor com desconto (R$ 190,00)
    expect(screen.getByText("R$ 190,00")).toBeInTheDocument();
    // Linha 2 exibe o valor nominal (R$ 100,00)
    expect(screen.getByText("R$ 100,00")).toBeInTheDocument();
    // O cartão soma exatamente as duas linhas: 190,00 + 100,00 = 290,00
    expect(within(cartao("Moradia")).getByText("R$ 290,00")).toBeInTheDocument();
  });

  it("conta agrupada por entidade mostra o nome do documento no detalhe (Light em Energia)", () => {
    const arquivo = {
      caminho: "C:/r/Fatura Light AGO24.pdf",
      nomeArquivo: "Fatura Light AGO24.pdf",
      nomeExibicao: "Fatura Light",
      tipo: "documento" as const,
      tamanho: 1,
      valorExtraidoCentavos: 26_625,
      confianca: "alta" as const,
      vencimento: null,
      pdfComSenha: false,
    };
    renderizar([
      conta({ entidadeChave: "energia", entidadeNome: "Energia", arquivos: [arquivo] }),
      conta({ id: "conta-2", entidadeNome: "Saúde Exemplo", naoClassificado: true, arquivos: [{ ...arquivo, nomeExibicao: "Saúde Exemplo" }] }),
    ]);
    abrirDetalhe("Energia");
    abrirDetalhe("Saúde Exemplo");
    expect(screen.getByText("Energia")).toBeInTheDocument();
    expect(screen.getByText("Fatura Light")).toBeInTheDocument();
    expect(screen.getAllByText("Saúde Exemplo")).toHaveLength(1);
  });

  it("conta sem valor por PDF com senha mostra o aviso e leva à seção de senhas", () => {
    function Destino() {
      const { state } = useLocation();
      return <p>Configurações: {(state as { secao?: string } | null)?.secao}</p>;
    }
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/extrato"]}>
          <Routes>
            <Route
              path="/extrato"
              element={
                <ContasPorCategoria
                  contas={[
                    conta({
                      valorFinal: null,
                      vencimento: null,
                      arquivos: [
                        {
                          caminho: "C:/r/Fatura Claro AGO25.pdf",
                          nomeArquivo: "Fatura Claro AGO25.pdf",
                          nomeExibicao: "Fatura Claro",
                          tipo: "documento",
                          tamanho: 1,
                          valorExtraidoCentavos: null,
                          confianca: "nenhuma",
                          vencimento: null,
                          pdfComSenha: true,
                        },
                      ],
                    }),
                  ]}
                  hoje={new Date()}
                />
              }
            />
            <Route path="/configuracoes" element={<Destino />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("img", { name: /Atenção: PDF com senha/ })).toBeInTheDocument();
    abrirDetalhe("Luz");
    const aviso = screen.getByRole("button", { name: /PDF com senha/i });
    expect(aviso.className).toContain("text-warning");
    fireEvent.click(aviso);
    expect(screen.getByText("Configurações: senhas-pdf")).toBeInTheDocument();
  });

  it("mostra a faixa vigente e a próxima para conta com faixas de desconto", () => {
    renderizar([
      conta({
        entidadeNome: "Clube Exemplo",
        vencimento: "2099-09-10",
        valorFinal: 200_00,
        faixas: [
          { ate: "2099-09-05", valorCentavos: 190_00, tipo: "desconto" },
          { ate: "2099-09-10", valorCentavos: 200_00, tipo: "normal" },
        ],
      }),
    ]);
    abrirDetalhe("Clube Exemplo");

    expect(screen.getByText(/até 05\/09 R\$\s*190,00/)).toBeInTheDocument();
    expect(screen.getByText(/depois R\$\s*200,00/)).toBeInTheDocument();
  });

  it("mostra juros por dia depois do vencimento quando o documento imprime", () => {
    renderizar([
      conta({
        entidadeNome: "Saúde Exemplo",
        vencimento: "2099-02-15",
        valorFinal: 500_00,
        faixas: [
          { ate: "2099-02-15", valorCentavos: 500_00, tipo: "normal" },
          { ate: "2099-04-16", valorCentavos: 961_73, tipo: "encargo", regra: { multaBp: 200, jurosDiaCentavos: 31 } },
        ],
      }),
    ]);
    abrirDetalhe("Saúde Exemplo");

    expect(screen.getByText(/depois\s*R\$\s*961,73\s*\+\s*R\$\s*0,31\/dia/)).toBeInTheDocument();
  });

  it("mostra 'pago em dd/mm' para comprovante", () => {
    renderizar([
      conta({
        entidadeNome: "Aluguel",
        origem: "comprovante",
        dataPagamento: "2026-04-01",
        vencimento: null,
      }),
    ]);
    abrirCategoria("Moradia");
    abrirDetalhe("Aluguel");

    expect(screen.getByText("pago em 01/04")).toBeInTheDocument();
  });

  it("linha com comprovante e vencimento passado não mostra Vencida", () => {
    const hoje = new Date(2026, 3, 10);
    renderizar(
      [
        conta({
          entidadeNome: "Aluguel",
          origem: "comprovante",
          dataPagamento: "2026-04-01",
          vencimento: "2026-03-20",
          statusManual: null,
        }),
      ],
      hoje,
    );
    abrirCategoria("Moradia");
    abrirDetalhe("Aluguel");

    expect(screen.getByText("pago em 01/04")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Aluguel: vencida/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Aluguel: paga/i })).toBeInTheDocument();
  });

  it("diz no detalhe que o valor foi editado à mão quando a conta tiver origem manual", () => {
    renderizar([
      conta({
        entidadeNome: "Luz",
        origem: "manual",
        valorFinal: 150_00,
      }),
    ]);
    abrirDetalhe("Luz");

    expect(screen.getByText("editado à mão")).toBeInTheDocument();
  });

  describe("aviso de confiança baixa", () => {
    const MESES = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];
    const agora = new Date();
    const competenciaAtual = { competenciaAno: String(agora.getFullYear()), competenciaMes: MESES[agora.getMonth()] };
    const competenciaPassada = { competenciaAno: String(agora.getFullYear() - 1), competenciaMes: "JAN" };
    const AVISO = /Atenção: Leitura do valor com confiança baixa/;

    it("aparece em conta pendente de mês passado", () => {
      renderizar([conta({ confiancaBaixa: true, statusManual: null, ...competenciaPassada })]);
      expect(screen.getByRole("img", { name: AVISO })).toBeInTheDocument();
      abrirDetalhe("Luz");
      expect(screen.getByText("Leitura do valor com confiança baixa").closest("p")?.className).toContain("text-warning");
    });

    it("não aparece em conta paga de mês passado", () => {
      renderizar([conta({ confiancaBaixa: true, statusManual: "pago", ...competenciaPassada })]);
      abrirCategoria("Moradia");
      expect(screen.getByRole("button", { name: /Luz: pago/i })).toBeInTheDocument();
      expect(screen.queryByRole("img", { name: AVISO })).toBeNull();
    });

    it("conta sem categoria cai no cartão «Sem categoria»", () => {
      renderizar([conta({ categoria: "" })]);
      expect(cartao("Sem categoria")).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("region", { name: "Contas de Sem categoria" })).toBeInTheDocument();
    });

    it("aparece em conta paga da competência atual", () => {
      renderizar([conta({ confiancaBaixa: true, statusManual: "pago", ...competenciaAtual })]);
      abrirCategoria("Moradia");
      expect(screen.getByRole("img", { name: AVISO })).toBeInTheDocument();
    });
  });

  it("avulso tem Remover com confirmação; conta de pasta não tem", async () => {
    renderizar([
      conta({ id: "avulso-1", entidadeNome: "Chaveiro", avulso: true }),
      conta({ id: "pasta-1", entidadeNome: "Condomínio", avulso: false }),
    ]);
    abrirDetalhe("Condomínio");
    expect(screen.queryByRole("button", { name: "Remover Condomínio" })).toBeNull();

    abrirDetalhe("Chaveiro");
    const botaoRemover = screen.getByRole("button", { name: "Remover Chaveiro" });
    expect(botaoRemover).toBeInTheDocument();

    fireEvent.click(botaoRemover);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText('Remover o lançamento "Chaveiro"? Não dá para desfazer.')).toBeInTheDocument();
  });

  it("remover chama avulso_remover uma vez e refaz a lista", async () => {
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "avulso_remover") return { ok: true, erro: null };
      return null;
    });
    renderizar([conta({ id: "avulso-1", entidadeNome: "Chaveiro", avulso: true })]);
    abrirDetalhe("Chaveiro");
    fireEvent.click(screen.getByRole("button", { name: "Remover Chaveiro" }));
    const confirmar = await screen.findByRole("button", { name: "Remover" });
    fireEvent.click(confirmar);

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("avulso_remover", { id: "avulso-1" }),
    );
  });

  it("remoções de arquivos em sequência não perdem o aviso de sucesso", async () => {
    let resolverA: (val: any) => void = () => {};
    let resolverB: (val: any) => void = () => {};
    const promessaA = new Promise((resolve) => {
      resolverA = resolve;
    });
    const promessaB = new Promise((resolve) => {
      resolverB = resolve;
    });

    invokeCommandMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "conta_remover_arquivos") {
        if (args.caminhos[0].includes("luz")) return promessaA;
        if (args.caminhos[0].includes("gas")) return promessaB;
      }
      return null;
    });

    renderizar([
      conta({
        id: "conta-luz",
        entidadeNome: "Luz",
        arquivos: [
          {
            caminho: "C:/contas/2026/SET/luz.pdf",
            nomeArquivo: "luz.pdf",
            nomeExibicao: "luz.pdf",
            tipo: "documento",
            tamanho: 100,
            valorExtraidoCentavos: null,
            confianca: "alta",
            vencimento: null,
            pdfComSenha: false,
          },
        ],
      }),
      conta({
        id: "conta-gas",
        entidadeNome: "Gás",
        arquivos: [
          {
            caminho: "C:/contas/2026/SET/gas.pdf",
            nomeArquivo: "gas.pdf",
            nomeExibicao: "gas.pdf",
            tipo: "documento",
            tamanho: 100,
            valorExtraidoCentavos: null,
            confianca: "alta",
            vencimento: null,
            pdfComSenha: false,
          },
        ],
      }),
    ]);

    // Abre detalhes de Luz e clica em remover arquivos
    abrirDetalhe("Luz");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Luz" }));
    const confirmarA = await screen.findByRole("button", { name: "Mover para a lixeira" });
    fireEvent.click(confirmarA);

    // Com A em voo, abre detalhes de Gás e clica em remover arquivos
    abrirDetalhe("Gás");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Gás" }));
    const confirmarB = await screen.findByRole("button", { name: "Mover para a lixeira" });
    fireEvent.click(confirmarB);

    // Resolve A e B
    await act(async () => {
      resolverA({ ok: true, erro: null, removidos: ["C:/contas/2026/SET/luz.pdf"], falhas: [] });
      resolverB({ ok: true, erro: null, removidos: ["C:/contas/2026/SET/gas.pdf"], falhas: [] });
    });

    // Os dois avisos têm que ter sido disparados
    expect(avisarGravadoMock).toHaveBeenCalledWith('Arquivos de "Luz" movidos para a Lixeira do Windows.');
    expect(avisarGravadoMock).toHaveBeenCalledWith('Arquivos de "Gás" movidos para a Lixeira do Windows.');
  });

  // INT-EX-: WCAG 2.5.3 — aria-label do botão de detalhe começa pelo rótulo visível
  it("INT-EX-P5: aria-label do botão de detalhes começa pelo rótulo visível (nome, parcela e vencimento)", () => {
    const hoje = new Date(2026, 8, 1);
    renderizar(
      [
        conta({ id: "c1", entidadeNome: "Luz", parcela: null, vencimento: "2026-09-09" }),
        conta({ id: "c2", entidadeNome: "Notebook", parcela: 3, vencimento: "2026-09-05" }),
      ],
      hoje,
    );

    expect(screen.getByRole("button", { name: "Luz — vence em 8 dias. Detalhes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Notebook (3x) — vence em 4 dias. Detalhes" })).toBeInTheDocument();
  });

  // INT-EX-: trava por conta.id nas remoções sem bloquear outras contas
  it("INT-EX-P6: remoção de arquivos em voo trava só a conta em remoção via aria-disabled", async () => {
    let resolverLuz!: (val: unknown) => void;
    const promessaLuz = new Promise((resolve) => {
      resolverLuz = resolve;
    });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "conta_remover_arquivos") return promessaLuz;
      return null;
    });

    const arquivoTeste = (nome: string) => ({
      caminho: `C:/contas/2026/SET/${nome}`,
      nomeArquivo: nome,
      nomeExibicao: nome,
      tipo: "documento" as const,
      tamanho: 100,
      valorExtraidoCentavos: null,
      confianca: "alta" as const,
      vencimento: null,
      pdfComSenha: false,
    });

    renderizar([
      conta({ id: "conta-luz", entidadeNome: "Luz", arquivos: [arquivoTeste("luz.pdf")] }),
      conta({ id: "conta-gas", entidadeNome: "Gás", arquivos: [arquivoTeste("gas.pdf")] }),
    ]);

    abrirDetalhe("Luz");
    abrirDetalhe("Gás");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Luz" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mover para a lixeira" }));

    const btnLuz = screen.getByRole("button", { name: "Remover arquivos de Luz" });
    const btnGas = screen.getByRole("button", { name: "Remover arquivos de Gás" });
    expect(btnLuz).toHaveAttribute("aria-disabled", "true");
    expect(btnGas).not.toHaveAttribute("aria-disabled", "true");

    fireEvent.click(btnLuz);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await act(async () => {
      resolverLuz({ ok: true, erro: null, removidos: ["C:/contas/2026/SET/luz.pdf"], falhas: [] });
    });
    await waitFor(() => expect(btnLuz).not.toHaveAttribute("aria-disabled", "true"));
  });

  it("INT-EX-P6: remoção de avulso em voo trava só o avulso em remoção via aria-disabled", async () => {
    let resolverChaveiro!: (val: unknown) => void;
    const promessaChaveiro = new Promise((resolve) => {
      resolverChaveiro = resolve;
    });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "avulso_remover") return promessaChaveiro;
      return null;
    });

    renderizar([
      conta({ id: "avulso-1", entidadeNome: "Chaveiro", avulso: true }),
      conta({ id: "avulso-2", entidadeNome: "Padaria", avulso: true }),
    ]);

    abrirDetalhe("Chaveiro");
    abrirDetalhe("Padaria");
    fireEvent.click(screen.getByRole("button", { name: "Remover Chaveiro" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover" }));

    const btnChaveiro = screen.getByRole("button", { name: "Remover Chaveiro" });
    const btnPadaria = screen.getByRole("button", { name: "Remover Padaria" });
    expect(btnChaveiro).toHaveAttribute("aria-disabled", "true");
    expect(btnPadaria).not.toHaveAttribute("aria-disabled", "true");

    fireEvent.click(btnChaveiro);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await act(async () => {
      resolverChaveiro({ ok: true, erro: null });
    });
    await waitFor(() => expect(btnChaveiro).not.toHaveAttribute("aria-disabled", "true"));
  });

  it("abre a categoria mais urgente ao trocar de período sem setState síncrono no render", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const spyErro = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const contasSet = [conta({ id: "c-set", categoria: "Moradia", statusManual: null, vencimento: "2026-09-09" })];
      const contasOut = [conta({ id: "c-out", entidadeNome: "Internet", categoria: "Assinaturas", statusManual: null, vencimento: "2026-10-05" })];
      const hoje = new Date(2026, 8, 1);

      const { rerender } = render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ContasPorCategoria contas={contasSet} hoje={hoje} chavePeriodo="2026-SET" />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(within(cartao("Moradia")).getByText("0 de 1 paga")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Luz: pendente/i })).toBeInTheDocument();

      rerender(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ContasPorCategoria contas={contasOut} hoje={hoje} chavePeriodo="2026-OUT" />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(within(cartao("Assinaturas")).getByText("0 de 1 paga")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Internet: pendente/i })).toBeInTheDocument();
      expect(spyErro).not.toHaveBeenCalled();
    } finally {
      spyErro.mockRestore();
    }
  });
});
