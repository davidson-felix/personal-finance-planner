import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desfazerProtecao from "@/lib/desfazerProtecao";
import type { ContaDoMes, ItemVencimento, PedeVoce } from "@/lib/orcamento";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { TopoOrcamento } from "./TopoOrcamento";

/*
 * Topo da aba (plano-redesenho-orcamentos.md §3.1 N1, textos da §3.8, item 5). Porta os casos de
 * `SobraDoMes.test.tsx`; os que tratavam da fórmula (Contas/Metas) viram o número «sem destino».
 */

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const CONTA_PROTOTIPO: ContaDoMes = { metaTotal: 6_590_00, gasto: 5_213_52, fora: 1_273_52, aGastar: 2_650_00, semDestino: 1_336_48 };

function item(categoria: string, vencimento: string): ItemVencimento {
  return { linha: { categoria, orcadoCentavos: null, realizadoCentavos: 0, percentual: null, status: "sem" }, vencimento };
}

type Props = Parameters<typeof TopoOrcamento>[0];

function renderizar(props: Partial<Props> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onIrPara = vi.fn();
  const envolver = (p: Partial<Props>) => (
    <QueryClientProvider client={queryClient}>
      <TopoOrcamento
        receitaCentavos={9_200_00}
        origemReceita="prevista"
        receitaEditavel
        conta={CONTA_PROTOTIPO}
        pedem={[]}
        proxima={null}
        diasAteProxima={null}
        mes="OUT"
        onIrPara={onIrPara}
        {...p}
      />
    </QueryClientProvider>
  );
  const vista = render(envolver(props));
  return { onIrPara, rerender: (novas: Partial<Props>) => vista.rerender(envolver(novas)) };
}

describe("TopoOrcamento", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });
  afterEach(() => {
    act(() => definirOculto(false));
  });

  it("o número dominante é o valor sem destino, e a receita aparece uma vez", () => {
    renderizar();
    expect(screen.getByText("R$ 1.336,48")).toBeInTheDocument();
    expect(screen.getByText("sem destino")).toBeInTheDocument();
    expect(screen.getAllByText("R$ 9.200,00")).toHaveLength(1);
  });

  it("metas e excessos além da receita: «destinados além da receita» em vermelho, com ícone", () => {
    renderizar({ receitaCentavos: 1_200_00, conta: { metaTotal: 1_000_00, gasto: 1_500_00, fora: 500_00, aGastar: 0, semDestino: -300_00 } });
    const heroi = screen.getByText("destinados além da receita").closest("p");
    expect(heroi).toHaveTextContent("R$ 300,00 destinados além da receita");
    expect(heroi).toHaveClass("text-negative");
    expect(heroi?.querySelector("svg")).not.toBeNull();
  });

  it("receita do contracheque de pagamento mostra a origem e não oferece editar a prevista", () => {
    renderizar({ origemReceita: "do contracheque de pagamento", receitaEditavel: false });
    expect(screen.getByText(/receita do contracheque de pagamento/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar receita" })).not.toBeInTheDocument();
  });

  it("receita prevista mostra a origem e continua editável", () => {
    renderizar();
    expect(screen.getByText(/receita prevista/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Editar receita" })).toBeInTheDocument();
  });

  it("lápis abre a edição da receita com foco e Cancelar volta", () => {
    renderizar();
    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("textbox", { name: "Receita mensal prevista" })).not.toBeInTheDocument();
  });

  it("com renda extra somada, editar a receita parte da base e não grava a soma", () => {
    renderizar({ receitaCentavos: 6_000_00, receitaBaseCentavos: 5_000_00 });
    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toHaveValue("5000,00");
  });

  it("a linha da receita mostra a base e recebe a renda extra ao lado", () => {
    renderizar({
      receitaCentavos: 6_000_00,
      receitaBaseCentavos: 5_000_00,
      rendaExtra: <button type="button">trecho</button>,
    });
    const trecho = screen.getByRole("button", { name: "trecho" });
    const pai = trecho.parentElement;
    expect(pai).toHaveTextContent("5.000,00");
    expect(pai).not.toHaveTextContent("6.000,00");

    renderizar({
      receitaCentavos: null,
      conta: null,
      rendaExtra: <button type="button">trecho sem receita</button>,
    });
    expect(screen.getByRole("button", { name: "trecho sem receita" })).toBeInTheDocument();
  });

  it("sem receita pede a receita, com Salvar como ação principal, sem foco automático e sem número falso", () => {
    renderizar({ receitaCentavos: null, conta: null });
    expect(screen.getByText(/Informe sua receita mensal/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).not.toHaveFocus();
    expect(screen.getByRole("button", { name: "Salvar receita" })).toHaveClass("bg-cta");
    expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
    expect(screen.queryByText("sem destino")).not.toBeInTheDocument();
    expect(screen.queryByText("R$ 0,00")).not.toBeInTheDocument();
  });

  it("sem receita, 'Salvar receita' com o campo vazio pede o valor em vez de não fazer nada", () => {
    renderizar({ receitaCentavos: null, conta: null });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Digite a receita do mês");
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toHaveAttribute("aria-invalid", "true");
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("recusa do backend aparece como mensagem, não some", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, erro: "valor negativo", orcamento: { metas: {}, receitaMensalPrevista: null } });
    renderizar({ receitaCentavos: null, conta: null });
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("valor negativo");
  });

  it("o aviso de contas sem valor não fica no topo (está no fim da lista)", () => {
    renderizar();
    expect(screen.queryByText(/sem valor/)).not.toBeInTheDocument();
  });

  describe("próxima conta", () => {
    it("mês corrente: categoria, dia e quantos dias faltam", () => {
      renderizar({ proxima: item("Seguro", "2026-10-29"), diasAteProxima: 2 });
      expect(screen.getByText(/Próxima:/)).toHaveTextContent("Próxima: Seguro, dia 29 (em 2 dias)");
    });

    it("falta 1 dia: singular", () => {
      renderizar({ proxima: item("Seguro", "2026-10-28"), diasAteProxima: 1 });
      expect(screen.getByText(/Próxima:/)).toHaveTextContent("Próxima: Seguro, dia 28 (em 1 dia)");
    });

    it("mês futuro: sem contagem de dias", () => {
      renderizar({ proxima: item("Moradia", "2026-10-03"), diasAteProxima: null });
      expect(screen.getByText(/Próxima:/)).toHaveTextContent(/^Próxima: Moradia, dia 3$/);
    });

    it("vencimento em outro mês diz o mês", () => {
      renderizar({ proxima: item("Cartão", "2026-11-05"), diasAteProxima: 9 });
      expect(screen.getByText(/Próxima:/)).toHaveTextContent("Próxima: Cartão, 5 de novembro (em 9 dias)");
    });

    it("nada mais a vencer", () => {
      renderizar();
      expect(screen.getByText("Nada mais vence em outubro.")).toBeInTheDocument();
    });

    it("V-ORC-6: «Próxima» fica junto do valor sem destino, não na borda oposta", () => {
      renderizar({ proxima: item("Seguro", "2026-10-29"), diasAteProxima: 2 });
      const linha = screen.getByText(/^Próxima:/).parentElement;
      expect(linha).toHaveTextContent("sem destino");
      expect(linha?.className).not.toContain("justify-between");
      expect(linha?.className).toContain("gap-x-6");
    });
  });

  describe("pedem você", () => {
    it("nenhuma: diz que nada pede, sem botão", () => {
      renderizar();
      expect(screen.getByText("Nada pede você em outubro.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /pede você|pedem você/ })).not.toBeInTheDocument();
    });

    it("uma: botão de 44 px que leva à categoria (botão, não link: o roteador é por hash)", () => {
      const pedem: PedeVoce[] = [{ categoria: "Cartão", motivos: [{ tipo: "passou", centavos: 280_00 }] }];
      const { onIrPara } = renderizar({ pedem });
      const botao = screen.getByRole("button", { name: "Uma coisa pede você: Cartão" });
      expect(botao.className).toContain("min-h-11");
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      fireEvent.click(botao);
      expect(onIrPara).toHaveBeenCalledWith("Cartão");
    });

    it("várias: conta e lista os nomes, e leva à primeira", () => {
      const pedem: PedeVoce[] = ["Cartão", "Energia", "Escola", "Seguro"].map((categoria) => ({
        categoria,
        motivos: [{ tipo: "semMeta" }],
      }));
      const { onIrPara } = renderizar({ pedem });
      fireEvent.click(screen.getByRole("button", { name: "4 coisas pedem você: Cartão, Energia, Escola e Seguro" }));
      expect(onIrPara).toHaveBeenCalledWith("Cartão");
    });
  });

  it("modo privacidade mascara o número sem destino e a receita", () => {
    renderizar();
    act(() => definirOculto(true));
    expect(screen.queryByText("R$ 1.336,48")).not.toBeInTheDocument();
    expect(screen.queryByText("R$ 9.200,00")).not.toBeInTheDocument();
    expect(screen.getAllByText(MASCARA_OCULTA).length).toBeGreaterThanOrEqual(2);
  });

  it("mês passado sem contracheque não pede receita prevista que não vai valer", () => {
    renderizar({ receitaCentavos: null, conta: null, semContrachequeNoPassado: true, mes: "MAR" });
    expect(screen.getByText("Sem contracheque de pagamento de março. Sem salário conhecido, não há valor sem destino.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Receita mensal prevista" })).not.toBeInTheDocument();
  });

  it("ao falhar salvar receita com erro do banco, o alerta não contém «database» nem «Error:»", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeCommandMock.mockRejectedValueOnce(new Error("erro ao salvar renda extra: database is locked"));
    renderizar({ receitaCentavos: null, conta: null });
    const input = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    fireEvent.change(input, { target: { value: "5.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Falha ao salvar receita. Tente de novo.");
    expect(alerta.textContent).not.toContain("database");
    expect(alerta.textContent).not.toContain("Error:");
  });

  it("quando salvar receita falha com erro vazio, mostra mensagem padrão em vez de sumir em silêncio", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, erro: "", orcamento: { metas: {}, receitaMensalPrevista: null } });
    renderizar({ receitaCentavos: null, conta: null });
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível salvar a receita. Tente de novo.");
  });

  it("falha do Desfazer da receita não vira alerta de falha ao salvar receita", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const spyDesfazer = vi.spyOn(desfazerProtecao, "oferecerDesfazer");
    invokeCommandMock
      .mockResolvedValueOnce({ ok: true, erro: null, orcamento: { metas: {}, receitaMensalPrevista: 500000 } })
      .mockRejectedValueOnce(new Error("erro: database is locked"));

    renderizar({ receitaCentavos: null, conta: null });
    const input = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    fireEvent.change(input, { target: { value: "5.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));

    await waitFor(() => expect(spyDesfazer).toHaveBeenCalled());
    const voltar = spyDesfazer.mock.calls[0][1];

    await act(async () => {
      await voltar();
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("(B-ORC-7) traduz recusa ok: false com código técnico do Rust via mensagemErroOrcamento", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, erro: "valor acima do limite", orcamento: { metas: {}, receitaMensalPrevista: null } });
    renderizar({ receitaCentavos: null, conta: null });
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Valor acima do limite permitido. Confira os dígitos.");
    expect(alerta.textContent).not.toBe("valor acima do limite");
  });

  it("(B-ORC-8) sem receita prévia, rejeita 0,00 sem salvar 0 no banco nem entrar em loop sem lápis", () => {
    renderizar({ receitaCentavos: null, conta: null });
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "0,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar receita" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Digite uma receita mensal maior que zero.");
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toHaveAttribute("aria-invalid", "true");
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("(B-ORC-8) editando receita existente, rejeita 0 sem gravar 0 no banco", () => {
    renderizar({ receitaCentavos: 5_000_00 });
    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Digite uma receita mensal maior que zero.");
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("B2-ORC-1: mês numérico exibe o nome por extenso em vez do código numérico", () => {
    renderizar({ mes: "11" });
    expect(screen.getByText("Nada mais vence em novembro.")).toBeInTheDocument();
    expect(screen.getByText("Nada pede você em novembro.")).toBeInTheDocument();

    renderizar({ receitaCentavos: null, conta: null, semContrachequeNoPassado: true, mes: "03" });
    expect(screen.getByText("Sem contracheque de pagamento de março. Sem salário conhecido, não há valor sem destino.")).toBeInTheDocument();
  });

  it("(B2-ORC-6) trocar para mês de contracheque (receitaEditavel: false) fecha a edição da receita", () => {
    const { rerender } = renderizar({ mes: "OUT", receitaEditavel: true });
    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toBeInTheDocument();

    rerender({ mes: "SET", receitaEditavel: false, origemReceita: "do contracheque de pagamento" });
    expect(screen.queryByRole("textbox", { name: "Receita mensal prevista" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Editar receita" })).not.toBeInTheDocument();
  });

  it("INT-ORC-P2: erro de validação foca o input; onChange limpa erro e falha; falha conecta aria-invalid e aria-describedby", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "valor acima do limite", orcamento: { metas: {}, receitaMensalPrevista: null } });
    renderizar({ receitaCentavos: null, conta: null });

    const botaoSalvar = screen.getByRole("button", { name: "Salvar receita" });
    botaoSalvar.focus();
    fireEvent.click(botaoSalvar);
    const input = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription(/Digite a receita do mês/);

    fireEvent.change(input, { target: { value: "100" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-invalid", "true");

    fireEvent.click(botaoSalvar);
    const alertaFalha = await screen.findByRole("alert");
    expect(alertaFalha).toHaveTextContent("Valor acima do limite permitido.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Valor acima do limite permitido. Confira os dígitos.");

    fireEvent.change(input, { target: { value: "200" } });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(input).not.toHaveAttribute("aria-invalid", "true");
  });

  it("INT-ORC-P2: cancelar edição limpa falha anterior da mutation", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "valor acima do limite", orcamento: { metas: {}, receitaMensalPrevista: 9_200_00 } });
    renderizar();
    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "999999999" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("INT-ORC-P4: Esc no botão Salvar cancela com stopPropagation; IME não cancela; durante gravação Cancelar trava e botões têm estilo aria-disabled", async () => {
    let resolver: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementationOnce(() => new Promise((r) => { resolver = r; }));

    const aoEscPai = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <div onKeyDown={aoEscPai}>
        <QueryClientProvider client={queryClient}>
          <TopoOrcamento
            receitaCentavos={9_200_00}
            origemReceita="prevista"
            receitaEditavel
            conta={CONTA_PROTOTIPO}
            pedem={[]}
            proxima={null}
            diasAteProxima={null}
            mes="OUT"
            onIrPara={vi.fn()}
          />
        </QueryClientProvider>
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    const input = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    const btnSalvar = screen.getByRole("button", { name: "Salvar" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });

    expect(btnSalvar.className).toContain("aria-disabled:opacity-50");
    expect(btnSalvar.className).toContain("aria-disabled:cursor-not-allowed");
    expect(btnCancelar.className).toContain("aria-disabled:opacity-50");
    expect(btnCancelar.className).toContain("aria-disabled:cursor-not-allowed");

    // IME durante Escape não cancela
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toBeInTheDocument();

    // Esc no botão Salvar cancela e não propaga ao pai
    aoEscPai.mockClear();
    btnSalvar.focus();
    fireEvent.keyDown(btnSalvar, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Receita mensal prevista" })).not.toBeInTheDocument();
    expect(aoEscPai).not.toHaveBeenCalled();

    // Reabre e salva para testar trava durante gravação
    fireEvent.click(screen.getByRole("button", { name: "Editar receita" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Receita mensal prevista" }), { target: { value: "9500" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const btnSalvando = await screen.findByRole("button", { name: "Salvando…" });
    const btnCancelarVoo = screen.getByRole("button", { name: "Cancelar" });
    expect(btnSalvando).toHaveAttribute("aria-disabled", "true");
    expect(btnCancelarVoo).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(btnCancelarVoo);
    fireEvent.keyDown(btnCancelarVoo, { key: "Escape" });
    expect(screen.getByRole("textbox", { name: "Receita mensal prevista" })).toBeInTheDocument();

    await act(async () => {
      resolver({ ok: true, erro: null, orcamento: { metas: {}, receitaMensalPrevista: 950000 } });
    });
  });
});
