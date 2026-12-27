import { createRef, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { comparativoOrcamento, porVencimento, slugCategoria } from "@/lib/orcamento";
import { definirOculto, MASCARA_OCULTA } from "@/lib/privacidade";
import { idDeTeste } from "@/test/ids";
import type { ContaSaida } from "@/types/domain";
import { ListaVencimentos, type ListaVencimentosHandle } from "./ListaVencimentos";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}));

const HOJE = new Date(2026, 9, 27);

function conta(entidadeNome: string, categoria: string, valorFinal: number | null, vencimento: string | null): ContaSaida {
  return {
    id: idDeTeste(entidadeNome),
    entidadeChave: null,
    entidadeNome,
    categoria,
    competenciaAno: "2026",
    competenciaMes: "OUT",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal,
    previstoCentavos: null,
    vencimento,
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
  };
}

const CONTAS = [
  conta("Aluguel", "Moradia", 2400_00, "2026-10-03"),
  conta("Fatura", "Cartão", 1180_00, "2026-10-12"),
  conta("Seguro do carro", "Seguro", null, "2026-10-29"),
  conta("Luz", "Energia", 250_00, "2026-10-30"),
  conta("Feira", "Mercado", 640_00, null),
];
const METAS = { Moradia: 2400_00, Cartão: 900_00, Energia: 300_00, Mercado: 900_00, Lazer: 300_00 };

function montar(mes = "OUT", hoje = HOJE, ref = createRef<ListaVencimentosHandle>()) {
  const linhas = comparativoOrcamento(CONTAS, METAS, hoje);
  const lista = porVencimento(linhas, CONTAS, hoje, "2026", mes);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const envolver = (filho: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{filho}</MemoryRouter>
    </QueryClientProvider>
  );
  render(envolver(<ListaVencimentos ref={ref} lista={lista} contas={CONTAS} hoje={hoje} mes={mes} />));
  return ref;
}

function montarComRerender(metasIniciais: Record<string, number> = METAS) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const envolver = (metasAtuais: Record<string, number>) => {
    const linhas = comparativoOrcamento(CONTAS, metasAtuais, HOJE);
    const lista = porVencimento(linhas, CONTAS, HOJE, "2026", "OUT");
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ListaVencimentos lista={lista} contas={CONTAS} hoje={HOJE} mes="OUT" />
        </MemoryRouter>
      </QueryClientProvider>
    );
  };
  const vista = render(envolver(metasIniciais));
  return { rerenderComMetas: (novasMetas: Record<string, number>) => vista.rerender(envolver(novasMetas)) };
}

function linha(categoria: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`button[data-categoria="${categoria}"]`);
  if (!el) throw new Error(`linha ${categoria} não está na tela`);
  return el;
}
function itemLinha(categoria: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-linha-categoria="${categoria}"]`);
  if (!el) throw new Error(`contêiner da linha ${categoria} não está na tela`);
  return el;
}
const nomesNaOrdem = () =>
  Array.from(document.querySelectorAll("button[data-categoria]")).map((b) => b.getAttribute("data-categoria"));

describe("ListaVencimentos", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    Element.prototype.scrollIntoView = vi.fn();
    definirOculto(false);
  });

  it("ordena pela data, põe «hoje» entre o que venceu e o que vem e agrupa o que não tem data ou conta", () => {
    montar();
    expect(nomesNaOrdem()).toEqual(["Moradia", "Cartão", "Seguro", "Energia", "Mercado", "Lazer"]);

    const texto = screen.getByRole("region", { name: "Categorias do mês" }).textContent ?? "";
    const pos = (t: string) => texto.indexOf(t);
    expect(pos("Cartão")).toBeLessThan(pos("hoje, 27 de outubro"));
    expect(pos("hoje, 27 de outubro")).toBeLessThan(pos("Seguro"));
    expect(pos("Energia")).toBeLessThan(pos("Sem data de vencimento"));
    expect(pos("Sem data de vencimento")).toBeLessThan(pos("Mercado"));
    expect(pos("Mercado")).toBeLessThan(pos("Sem conta neste mês"));
    expect(pos("Sem conta neste mês")).toBeLessThan(pos("Lazer"));
  });

  it("cada linha diz o estado em texto, não só em cor", () => {
    montar();
    expect(linha("Cartão")).toHaveTextContent("Passou da meta");
    expect(linha("Moradia")).toHaveTextContent("No limite da meta");
    expect(linha("Energia")).toHaveTextContent("Perto do limite");
    expect(linha("Mercado")).toHaveTextContent("Dentro da meta");
    expect(linha("Seguro")).toHaveTextContent("Sem meta");
    expect(linha("Seguro")).toHaveTextContent("sem valor");
  });

  it("mostra o dia, o gasto, a meta e o disponível; sem meta oferece «criar meta»", () => {
    montar();
    expect(itemLinha("Cartão")).toHaveTextContent(/^12/);
    expect(itemLinha("Cartão")).toHaveTextContent(/R\$\s1\.180,00.*de R\$\s900,00.*-R\$\s280,00/);
    expect(itemLinha("Moradia")).toHaveTextContent(/R\$\s0,00$/);
    expect(itemLinha("Seguro")).toHaveTextContent("criar meta");
    expect(itemLinha("Mercado")).toHaveTextContent(/^–/);
  });

  it("ligar a privacidade com a lista aberta esconde também a meta («de R$ …»)", () => {
    montar();
    expect(itemLinha("Cartão")).toHaveTextContent("de R$ 900,00");

    act(() => definirOculto(true));

    expect(itemLinha("Cartão")).not.toHaveTextContent("R$");
    expect(itemLinha("Cartão")).toHaveTextContent(`de ${MASCARA_OCULTA}`);
  });

  it("disponível negativo tem borda vermelha; gasto igual à meta fica cinza, sem alarme (decisão de 28/10)", () => {
    montar();
    const pilula = (categoria: string) => itemLinha(categoria).lastElementChild as HTMLElement;
    expect(pilula("Cartão")).toHaveClass("border-negative");
    expect(pilula("Moradia")).toHaveClass("border-border", "text-fg-muted");
    expect(pilula("Moradia")).not.toHaveClass("border-negative");
    expect(itemLinha("Moradia")).not.toHaveTextContent("Passou");
  });

  it("metas de duas categorias seguidas vão em fila: a segunda só sai depois da primeira responder", async () => {
    let responderPrimeira: (v: unknown) => void = () => {};
    const orcamento = { metas: {}, receitaMensalPrevista: null };
    invokeCommandMock
      .mockReturnValueOnce(new Promise((r) => (responderPrimeira = r)))
      .mockResolvedValue({ ok: true, erro: null, orcamento });
    const user = userEvent.setup();
    montar();

    await user.click(linha("Cartão"));
    await user.clear(screen.getByRole("textbox", { name: "Meta de Cartão" }));
    await user.type(screen.getByRole("textbox", { name: "Meta de Cartão" }), "1000");
    await user.click(linha("Energia")); // sair do campo grava
    await user.clear(screen.getByRole("textbox", { name: "Meta de Energia" }));
    await user.type(screen.getByRole("textbox", { name: "Meta de Energia" }), "400{Enter}");
    await new Promise((r) => setTimeout(r, 20));
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);

    await act(async () => responderPrimeira({ ok: true, erro: null, orcamento }));
    await vi.waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
  });

  it("a lista é uma parada só de Tab; ↓ e ↑ trocam de linha", async () => {
    const user = userEvent.setup();
    montar();
    const tabbaveis = screen.getAllByRole("button").filter((b) => b.getAttribute("data-categoria") && b.tabIndex === 0);
    expect(tabbaveis).toHaveLength(1);

    linha("Moradia").focus();
    await user.keyboard("{ArrowDown}");
    expect(linha("Cartão")).toHaveFocus();
    expect(linha("Cartão").tabIndex).toBe(0);
    expect(linha("Moradia").tabIndex).toBe(-1);
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(linha("Lazer")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(linha("Mercado")).toHaveFocus();
  });

  it("Enter abre o detalhe embaixo da linha; outra linha fecha a primeira; Esc fecha e devolve o foco", async () => {
    const user = userEvent.setup();
    montar();
    linha("Cartão").focus();
    await user.keyboard("{Enter}");
    expect(linha("Cartão")).toHaveAttribute("aria-expanded", "true");
    const item = document.getElementById(`orc-linha-${slugCategoria("Cartão")}`)!;
    expect(within(item).getByRole("textbox", { name: "Meta de Cartão" })).toHaveValue("900,00");

    await user.click(linha("Energia"));
    expect(linha("Cartão")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("textbox", { name: "Meta de Cartão" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("textbox", { name: "Meta de Energia" }));
    await user.keyboard("{Tab}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Meta de Energia" })).not.toBeInTheDocument();
    expect(linha("Energia")).toHaveFocus();
  });

  it("Esc dentro do campo da meta desiste do valor e não fecha o detalhe", async () => {
    const user = userEvent.setup();
    montar();
    await user.click(linha("Cartão"));
    const campo = screen.getByRole("textbox", { name: "Meta de Cartão" });
    await user.clear(campo);
    await user.type(campo, "50");
    await user.keyboard("{Escape}");
    expect(campo).toHaveValue("900,00");
    expect(campo).toHaveFocus();
    expect(linha("Cartão")).toHaveAttribute("aria-expanded", "true");
  });

  it("conta sem valor fica fora da conta e a lista leva ao Extrato", () => {
    montar();
    expect(screen.getByText("Seguro chegou sem valor e ficou fora da conta.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir no Extrato" })).toHaveAttribute("href", "/extrato");
  });

  it("conta sem valor ganha filete âmbar à esquerda e «—» no gasto, não «R$ 0,00» (escolha C de 29/10)", () => {
    montar();
    expect(itemLinha("Seguro")).toHaveClass("border-warning");
    expect(itemLinha("Seguro")).toHaveTextContent("—");
    expect(itemLinha("Seguro")).not.toHaveTextContent("R$");
    expect(itemLinha("Cartão")).not.toHaveClass("border-warning");
    expect(itemLinha("Cartão")).toHaveClass("border-transparent");
  });

  it("duas categorias sem valor: o aviso vai para o plural", () => {
    CONTAS.push(conta("Escola", "Escola", null, "2026-10-15"));
    try {
      montar();
      expect(screen.getByText("Seguro e Escola chegaram sem valor e ficaram fora da conta.")).toBeInTheDocument();
    } finally {
      CONTAS.pop();
    }
  });

  it("mês passado termina em «fim de setembro»; mês futuro começa em «o mês ainda não começou»", () => {
    montar("SET", new Date(2026, 10, 5));
    expect(screen.getByText("fim de setembro")).toBeInTheDocument();
    expect(screen.queryByText(/^hoje,/)).not.toBeInTheDocument();
  });

  it("mês futuro avisa que ainda não começou, antes de tudo", () => {
    montar("OUT", new Date(2026, 8, 20));
    const texto = screen.getByRole("region", { name: "Categorias do mês" }).textContent ?? "";
    expect(texto.indexOf("o mês ainda não começou")).toBeLessThan(texto.indexOf("Moradia"));
  });

  it("abrir(categoria) põe o foco na linha e abre o detalhe", () => {
    const ref = montar();
    act(() => ref.current?.abrir("Seguro"));
    expect(linha("Seguro")).toHaveFocus();
    expect(linha("Seguro")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Preencher no Extrato" })).toBeInTheDocument();
  });

  it("usa @container na lista e flex-wrap responsivo com @lg:grid nas linhas sem cortar categoria nem disponível", () => {
    montar();
    const secao = screen.getByRole("region", { name: "Categorias do mês" });
    const lista = secao.querySelector("ul");
    expect(lista).toHaveClass("@container");

    const row = itemLinha("Cartão");
    expect(row).toHaveClass("flex", "flex-wrap", "@lg:grid");
    const colunaCategoria = within(row).getByText("Cartão").parentElement;
    expect(colunaCategoria).toHaveClass("min-w-0", "flex-1", "basis-40");
  });

  it("B2-ORC-1: mês numérico exibe o nome por extenso no divisor em vez do número cru", () => {
    const hoje = new Date(2026, 10, 5);
    const linhas = comparativoOrcamento(CONTAS, METAS, hoje);
    const lista = porVencimento(linhas, CONTAS, hoje, "2026", "SET");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ListaVencimentos lista={lista} contas={CONTAS} hoje={hoje} mes="09" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText("fim de setembro")).toBeInTheDocument();
    expect(screen.queryByText("fim de 09")).not.toBeInTheDocument();
  });

  it("(INT-ORC-D2) ao limpar a meta de categoria sem conta no mês, o detalhe fecha e o foco vai para a linha vizinha", async () => {
    const user = userEvent.setup();
    const { rerenderComMetas } = montarComRerender();

    await user.click(linha("Lazer"));
    const input = screen.getByRole("textbox", { name: "Meta de Lazer" });
    input.focus();
    expect(input).toHaveFocus();

    const { Lazer: _removida, ...semLazer } = METAS;
    rerenderComMetas(semLazer);

    expect(screen.queryByRole("textbox", { name: "Meta de Lazer" })).not.toBeInTheDocument();
    expect(linha("Mercado")).toHaveFocus();
  });

  it("(INT-ORC-D4) 1º Esc no campo com edição reverte sem fechar; 2º Esc fecha o detalhe e devolve foco à linha", async () => {
    const user = userEvent.setup();
    montar();

    await user.click(linha("Cartão"));
    const campo = screen.getByRole("textbox", { name: "Meta de Cartão" });
    await user.clear(campo);
    await user.type(campo, "50");

    await user.keyboard("{Escape}");
    expect(campo).toHaveValue("900,00");
    expect(campo).toHaveFocus();
    expect(linha("Cartão")).toHaveAttribute("aria-expanded", "true");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Meta de Cartão" })).not.toBeInTheDocument();
    expect(linha("Cartão")).toHaveAttribute("aria-expanded", "false");
    expect(linha("Cartão")).toHaveFocus();
  });

  it("(INT-ORC-D6) separadores decorativos e selo repetido «sem meta» têm aria-hidden", () => {
    montar();

    expect(within(linha("Mercado")).getByText("–")).toHaveAttribute("aria-hidden", "true");

    const seguro = itemLinha("Seguro");
    expect(within(seguro).getByText("·")).toHaveAttribute("aria-hidden", "true");
    expect(within(seguro).getByText("—")).toHaveAttribute("aria-hidden", "true");
    expect(within(seguro).getByText("sem meta")).toHaveAttribute("aria-hidden", "true");
    expect(within(seguro).getByText("Sem meta")).not.toHaveAttribute("aria-hidden", "true");
    expect(within(seguro).getByText(/sem valor/)).not.toHaveAttribute("aria-hidden", "true");
  });

  it("(INT-ORC-D6) abrir(categoria) usa behavior auto em scrollIntoView com prefers-reduced-motion ativo", () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      const ref = montar();
      act(() => ref.current?.abrir("Seguro"));
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("clicar em «criar meta» abre edição rápida sem abrir detalhe; Enter salva e fecha; Esc cancela sem salvar", async () => {
    const orcamento = { metas: { ...METAS, Seguro: 500_00 }, receitaMensalPrevista: null };
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null, orcamento });
    const user = userEvent.setup();
    montar();

    const gatilho = document.querySelector<HTMLElement>('[data-editar-meta="Seguro"]')!;
    await user.click(gatilho);

    const campoRapido = screen.getByRole("textbox", { name: "Meta rápida de Seguro" });
    expect(campoRapido).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: "Meta de Seguro" })).not.toBeInTheDocument();

    await user.type(campoRapido, "abc{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(/Valor inválido/);
    expect(screen.getByRole("textbox", { name: "Meta rápida de Seguro" })).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();

    await user.clear(campoRapido);
    await user.type(campoRapido, "500{Enter}");

    await vi.waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("orcamento_save", { categoria: "Seguro", valorCentavos: 500_00 }),
    );
    expect(screen.queryByRole("textbox", { name: "Meta rápida de Seguro" })).not.toBeInTheDocument();
    expect(linha("Seguro")).toHaveFocus();

    await user.click(document.querySelector<HTMLElement>('[data-editar-meta="Cartão"]')!);
    const campoCartao = screen.getByRole("textbox", { name: "Meta rápida de Cartão" });
    expect(campoCartao).toHaveValue("900,00");
    await user.clear(campoCartao);
    await user.type(campoCartao, "1200{Escape}");

    expect(screen.queryByRole("textbox", { name: "Meta rápida de Cartão" })).not.toBeInTheDocument();
    expect(linha("Cartão")).toHaveFocus();
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("Tab na edição rápida salva e pula para a próxima categoria sem meta (ou fecha se não houver próxima)", async () => {
    const metasParciais = { Moradia: 2400_00, Cartão: 900_00, Energia: 300_00 };
    const linhas = comparativoOrcamento(CONTAS, metasParciais, HOJE);
    const lista = porVencimento(linhas, CONTAS, HOJE, "2026", "OUT");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    invokeCommandMock.mockResolvedValue({ ok: true, erro: null, orcamento: { metas: metasParciais, receitaMensalPrevista: null } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ListaVencimentos lista={lista} contas={CONTAS} hoje={HOJE} mes="OUT" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(document.querySelector<HTMLElement>('[data-editar-meta="Seguro"]')!);
    const campoSeguro = screen.getByRole("textbox", { name: "Meta rápida de Seguro" });
    await user.type(campoSeguro, "420");
    await user.tab();

    await vi.waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("orcamento_save", { categoria: "Seguro", valorCentavos: 420_00 }),
    );
    const campoMercado = screen.getByRole("textbox", { name: "Meta rápida de Mercado" });
    expect(campoMercado).toHaveFocus();

    await user.tab();
    expect(screen.queryByRole("textbox", { name: "Meta rápida de Mercado" })).not.toBeInTheDocument();
    expect(linha("Mercado")).toHaveFocus();
  });

  it("categoria sem meta com ano informado mostra média de 3 meses no detalhe e na edição rápida e salva ao clicar", async () => {
    const linhas = comparativoOrcamento(CONTAS, METAS, HOJE);
    const lista = porVencimento(linhas, CONTAS, HOJE, "2026", "OUT");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    invokeCommandMock.mockImplementation(async (cmd: string) => {
      if (cmd === "orcamento_medias_3m") return { Seguro: 450_00 };
      if (cmd === "orcamento_save") return { ok: true, erro: null, orcamento: { metas: { ...METAS, Seguro: 450_00 }, receitaMensalPrevista: null } };
      return null;
    });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ListaVencimentos lista={lista} contas={CONTAS} hoje={HOJE} ano="2026" mes="OUT" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(linha("Seguro"));
    const botaoMediaDetalhe = await screen.findByRole("button", { name: /Usar média 3 meses: R\$\s450,00/ });
    expect(invokeCommandMock).toHaveBeenCalledWith("orcamento_medias_3m", { ano: "2026", mes: "OUT" });

    await user.click(botaoMediaDetalhe);
    await vi.waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("orcamento_save", { categoria: "Seguro", valorCentavos: 450_00 }),
    );

    await user.click(document.querySelector<HTMLElement>('[data-editar-meta="Seguro"]')!);
    const chipRapido = await screen.findByRole("button", { name: /Média 3m: R\$\s450,00/ });
    await user.click(chipRapido);
    await vi.waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("textbox", { name: "Meta rápida de Seguro" })).not.toBeInTheDocument();
  });

  it("exibe rótulo «Metas fixas mensais», filtra por «Só sem meta» e trata lista vazia quando todas ganham meta", async () => {
    const user = userEvent.setup();
    const { rerenderComMetas } = montarComRerender();

    expect(screen.getByText(/Metas fixas mensais/)).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Só sem meta (1)" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(nomesNaOrdem()).toEqual(["Seguro"]);

    rerenderComMetas({ ...METAS, Seguro: 400_00 });
    expect(screen.getByText("Todas as categorias já têm meta.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mostrar todas" }));
    expect(nomesNaOrdem()).toEqual(["Moradia", "Cartão", "Seguro", "Energia", "Mercado", "Lazer"]);
    expect(screen.queryByRole("button", { name: /Só sem meta/ })).not.toBeInTheDocument();
  });

  it("WCAG 4.1.2: botão de meta rápida é irmão do botão da linha (nunca aninhado) e tem alvo min-h-11", () => {
    montar();
    const botaoLinha = linha("Cartão");
    const botaoMeta = document.querySelector<HTMLElement>('button[data-editar-meta="Cartão"]');
    expect(botaoMeta).not.toBeNull();
    expect(botaoMeta?.tagName).toBe("BUTTON");
    expect(botaoLinha.contains(botaoMeta!)).toBe(false);
    expect(botaoMeta).toHaveClass("min-h-11", "cursor-pointer");
    expect(botaoMeta).toHaveAttribute("aria-label", expect.stringMatching(/^Editar meta de Cartão:/));
  });

  it("navegação por teclado funciona a partir do botão data-editar-meta (onFocus e ArrowDown/ArrowUp)", async () => {
    const user = userEvent.setup();
    montar();
    const botaoMetaCartao = document.querySelector<HTMLElement>('button[data-editar-meta="Cartão"]')!;
    act(() => botaoMetaCartao.focus());
    expect(botaoMetaCartao).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(linha("Seguro")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(linha("Cartão")).toHaveFocus();
  });

  it("MetaRapidaInline avisa erro persistente quando a mutação falha com ok: false ou exceção", async () => {
    vi.mocked(toast.error).mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeCommandMock
      .mockResolvedValueOnce({ ok: false, erro: "valor acima do limite", orcamento: { metas: METAS, receitaMensalPrevista: null } })
      .mockRejectedValueOnce(new Error("database is locked"));
    const user = userEvent.setup();
    montar();

    await user.click(document.querySelector<HTMLElement>('button[data-editar-meta="Cartão"]')!);
    const campo1 = screen.getByRole("textbox", { name: "Meta rápida de Cartão" });
    await user.clear(campo1);
    await user.type(campo1, "1200{Enter}");
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Valor acima do limite permitido. Confira os dígitos.",
        expect.anything(),
      ),
    );

    vi.mocked(toast.error).mockClear();
    await user.click(document.querySelector<HTMLElement>('button[data-editar-meta="Seguro"]')!);
    const campo2 = screen.getByRole("textbox", { name: "Meta rápida de Seguro" });
    await user.type(campo2, "300{Enter}");
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Não foi possível salvar a meta de Seguro. Tente de novo.",
        expect.anything(),
      ),
    );
  });
});
