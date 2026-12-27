import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as desfazerProtecao from "@/lib/desfazerProtecao";
import type { LinhaOrcamento } from "@/lib/orcamento";
import { idDeTeste } from "@/test/ids";
import type { ContaSaida } from "@/types/domain";
import { DetalheCategoria } from "./DetalheCategoria";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const HOJE = new Date(2026, 9, 27);

function conta(entidadeNome: string, valorFinal: number | null, extra: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id: idDeTeste(entidadeNome),
    entidadeChave: null,
    entidadeNome,
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "OUT",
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

function linha(extra: Partial<LinhaOrcamento> = {}): LinhaOrcamento {
  return { categoria: "Moradia", orcadoCentavos: null, realizadoCentavos: 0, percentual: null, status: "sem", ...extra };
}

function montar(ui: ReactNode, queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const envolver = (filho: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{filho}</MemoryRouter>
    </QueryClientProvider>
  );
  const vista = render(envolver(ui));
  return { ...vista, queryClient, rerender: (novo: ReactNode) => vista.rerender(envolver(novo)) };
}

function campo(categoria = "Moradia") {
  return screen.getByRole("textbox", { name: `Meta de ${categoria}` });
}

describe("DetalheCategoria", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("lista as contas da categoria pela data, sem vencimento por último, com valor e situação", () => {
    const contas = [
      conta("Condomínio", 80_000, { vencimento: "2026-10-20" }),
      conta("Taxa extra", 5_000),
      conta("Aluguel", 160_000, { vencimento: "2026-10-05", statusManual: "pago" }),
    ];
    montar(<DetalheCategoria linha={linha({ realizadoCentavos: 245_000 })} contas={contas} hoje={HOJE} mes="OUT" />);

    const itens = within(screen.getByRole("list", { name: "Contas de Moradia" })).getAllByRole("listitem");
    expect(itens.map((i) => i.textContent)).toEqual([
      expect.stringMatching(/dia 5.*Aluguel.*R\$\s1\.600,00.*paga/),
      expect.stringMatching(/dia 20.*Condomínio.*R\$\s800,00.*pendente/),
      expect.stringMatching(/sem vencimento.*Taxa extra.*R\$\s50,00.*pendente/),
    ]);
  });

  it("conta que vence em outro mês mostra o dia e o mês", () => {
    montar(
      <DetalheCategoria
        linha={linha()}
        contas={[conta("Cartão", 30_000, { vencimento: "2026-11-05" })]}
        hoje={HOJE}
        mes="OUT"
      />,
    );

    expect(screen.getByRole("listitem")).toHaveTextContent("5 de novembro");
  });

  it("o valor de cada conta sai de `valorExibido`: pendente vale a faixa vigente, não o `valorFinal`", () => {
    const comDesconto = conta("Escola", 100_000, {
      vencimento: "2026-10-29",
      faixas: [
        { ate: "2026-10-29", valorCentavos: 90_000, tipo: "desconto" },
        { ate: null, valorCentavos: 100_000, tipo: "normal" },
      ],
    });
    montar(<DetalheCategoria linha={linha()} contas={[comDesconto]} hoje={HOJE} mes="OUT" />);

    expect(screen.getByRole("listitem")).toHaveTextContent(/R\$\s900,00/);
  });

  it("conta sem valor aparece como «sem valor» e o detalhe leva ao Extrato para preencher", () => {
    montar(
      <DetalheCategoria
        linha={linha()}
        contas={[conta("Seguro do carro", null, { vencimento: "2026-10-29" })]}
        hoje={HOJE}
        mes="OUT"
      />,
    );

    expect(screen.getByRole("listitem")).toHaveTextContent("sem valor");
    expect(screen.getByRole("link", { name: "Preencher no Extrato" })).toHaveAttribute("href", "/extrato");
  });

  it("sem conta sem valor, não oferece ir ao Extrato", () => {
    montar(<DetalheCategoria linha={linha()} contas={[conta("Aluguel", 160_000)]} hoje={HOJE} mes="OUT" />);

    expect(screen.queryByRole("link", { name: "Preencher no Extrato" })).not.toBeInTheDocument();
  });

  it("categoria com meta e nenhuma conta no mês diz isso em vez de uma lista vazia", () => {
    montar(
      <DetalheCategoria
        linha={linha({ categoria: "Lazer", orcadoCentavos: 30_000 })}
        contas={[]}
        hoje={HOJE}
        mes="OUT"
      />,
    );

    expect(screen.getByText("Nenhuma conta de Lazer em outubro.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it.each([
    [{ orcadoCentavos: 90_000, realizadoCentavos: 64_000, status: "ok" as const }, /Ainda cabe\s*R\$\s260,00/],
    [{ orcadoCentavos: 90_000, realizadoCentavos: 118_000, status: "estourou" as const }, /Passou\s*R\$\s280,00/],
    [{ orcadoCentavos: 240_000, realizadoCentavos: 240_000, status: "limite" as const }, /No limite da meta/],
  ])("gasto contra a meta: %o", (extra, esperado) => {
    montar(<DetalheCategoria linha={linha(extra)} contas={[]} hoje={HOJE} mes="OUT" />);

    expect(screen.getByTestId("detalhe-saldo")).toHaveTextContent(esperado);
  });

  it("sem meta, não mostra saldo contra a meta", () => {
    montar(<DetalheCategoria linha={linha({ realizadoCentavos: 10_000 })} contas={[]} hoje={HOJE} mes="OUT" />);

    expect(screen.queryByTestId("detalhe-saldo")).not.toBeInTheDocument();
  });

  it("Enter duplo na meta grava uma vez e põe o orçamento devolvido no cache, sem reler", async () => {
    const orcamento = { metas: { Moradia: 90_000 }, receitaMensalPrevista: null };
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null, orcamento });
    const usuario = userEvent.setup();
    const { queryClient } = montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}{Enter}");

    await waitFor(() => expect(queryClient.getQueryData(["orcamento"])).toEqual(orcamento));
    expect(invokeCommandMock).toHaveBeenCalledExactlyOnceWith("orcamento_save", {
      categoria: "Moradia",
      valorCentavos: 90_000,
    });
  });

  it("depois de gravar, o foco continua no campo da meta", async () => {
    const orcamento = { metas: { Moradia: 90_000 }, receitaMensalPrevista: null };
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null, orcamento });
    const usuario = userEvent.setup();
    const { queryClient, rerender } = montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");
    await waitFor(() => expect(queryClient.getQueryData(["orcamento"])).toEqual(orcamento));
    // A lista recalcula a linha com a meta nova: o campo remonta pela meta gravada.
    rerender(<DetalheCategoria linha={linha({ orcadoCentavos: 90_000 })} contas={[]} hoje={HOJE} mes="OUT" />);

    await waitFor(() => expect(campo()).toHaveFocus());
    expect(campo()).toHaveValue("900,00");
  });

  it("recusa do Rust aparece embaixo do campo", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, erro: "Categoria inválida.", orcamento: { metas: {}, receitaMensalPrevista: null } });
    const usuario = userEvent.setup();
    montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("Categoria inválida.");
  });

  it("(B-ORC-7) recusa com valor acima do limite passa por mensagemErroOrcamento", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, erro: "valor acima do limite", orcamento: { metas: {}, receitaMensalPrevista: null } });
    const usuario = userEvent.setup();
    montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Valor acima do limite permitido. Confira os dígitos.");
    expect(alerta.textContent).not.toBe("valor acima do limite");
  });

  it("ao falhar com erro do banco, o alerta não contém «database» nem «Error:»", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeCommandMock.mockRejectedValue(new Error("erro ao salvar renda extra: database is locked"));
    const usuario = userEvent.setup();
    montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível salvar a meta. Tente de novo.");
    expect(alerta.textContent).not.toContain("database");
    expect(alerta.textContent).not.toContain("Error:");
  });

  it("B2-ORC-1: mês numérico exibe o nome por extenso quando não há contas", () => {
    montar(
      <DetalheCategoria
        linha={linha({ categoria: "Lazer", orcadoCentavos: 30_000 })}
        contas={[]}
        hoje={HOJE}
        mes="11"
      />,
    );

    expect(screen.getByText("Nenhuma conta de Lazer em novembro.")).toBeInTheDocument();
    expect(screen.queryByText(/em 11/)).not.toBeInTheDocument();
  });

  it("Limpar meta mantém o valor no campo se a gravação falhar e só limpa em onSuccess", async () => {
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "Falha no banco",
      orcamento: { metas: { Moradia: 50_000 }, receitaMensalPrevista: null },
    });
    const usuario = userEvent.setup();
    montar(<DetalheCategoria linha={linha({ orcadoCentavos: 50_000 })} contas={[]} hoje={HOJE} mes="OUT" />);

    expect(campo()).toHaveValue("500,00");
    await usuario.click(screen.getByRole("button", { name: "Limpar meta de Moradia" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível salvar a meta. Tente de novo.");
    expect(campo()).toHaveValue("500,00");
  });

  it("(B2-ORC-8) falha do Desfazer da meta não vira alerta de falha ao salvar meta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const spyDesfazer = vi.spyOn(desfazerProtecao, "oferecerDesfazer");
    invokeCommandMock
      .mockResolvedValueOnce({ ok: true, erro: null, orcamento: { metas: { Moradia: 90_000 }, receitaMensalPrevista: null } })
      .mockRejectedValueOnce(new Error("erro: database is locked"));

    const usuario = userEvent.setup();
    montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");

    await waitFor(() => expect(spyDesfazer).toHaveBeenCalled());
    const voltar = spyDesfazer.mock.calls[0][1];

    await act(async () => {
      await voltar();
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    spyDesfazer.mockRestore();
  });

  it("(INT-ORC-D1) Ctrl+Z no campo da meta preserva o foco no campo após remontar", async () => {
    const orcamentoComMeta = { metas: { Moradia: 90_000 }, receitaMensalPrevista: null };
    const orcamentoSemMeta = { metas: {}, receitaMensalPrevista: null };
    invokeCommandMock
      .mockResolvedValueOnce({ ok: true, erro: null, orcamento: orcamentoComMeta })
      .mockResolvedValueOnce({ ok: true, erro: null, orcamento: orcamentoSemMeta });
    const usuario = userEvent.setup();
    const { queryClient, rerender } = montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");
    await waitFor(() => expect(queryClient.getQueryData(["orcamento"])).toEqual(orcamentoComMeta));
    rerender(<DetalheCategoria linha={linha({ orcadoCentavos: 90_000 })} contas={[]} hoje={HOJE} mes="OUT" />);
    await waitFor(() => expect(campo()).toHaveFocus());

    await usuario.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    rerender(<DetalheCategoria linha={linha({ orcadoCentavos: null })} contas={[]} hoje={HOJE} mes="OUT" />);

    await waitFor(() => expect(campo()).toHaveFocus());
    expect(campo()).toHaveValue("");
  });

  it("(INT-ORC-D3) Esc após recusa do backend volta ao valor gravado e limpa o alerta de falha", async () => {
    invokeCommandMock.mockResolvedValue({
      ok: false,
      erro: "Categoria inválida.",
      orcamento: { metas: {}, receitaMensalPrevista: null },
    });
    const usuario = userEvent.setup();
    montar(<DetalheCategoria linha={linha()} contas={[]} hoje={HOJE} mes="OUT" />);

    await usuario.click(campo());
    await usuario.keyboard("900{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Categoria inválida.");
    expect(campo()).toHaveAttribute("aria-invalid", "true");

    await usuario.keyboard("{Escape}");
    expect(campo()).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(campo()).toHaveAttribute("aria-invalid", "false");
  });

  it("(INT-ORC-D7) link «Preencher no Extrato» usa variante outline neutra, sem bg-primary", () => {
    montar(
      <DetalheCategoria
        linha={linha()}
        contas={[conta("Seguro do carro", null, { vencimento: "2026-10-29" })]}
        hoje={HOJE}
        mes="OUT"
      />,
    );

    const link = screen.getByRole("link", { name: "Preencher no Extrato" });
    expect(link).toHaveClass("border-input");
    expect(link).not.toHaveClass("bg-primary");
  });
});
