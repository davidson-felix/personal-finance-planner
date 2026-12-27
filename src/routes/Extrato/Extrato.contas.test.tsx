import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArquivoSaida as ArquivoConta, ContaSaida } from "@/types/domain";
import { invokeCommand } from "@/lib/tauri";
import { criarQueryClient } from "@/lib/queryClient";
import { toast } from "sonner";
import { limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { definirOculto } from "@/lib/privacidade";
import { Extrato } from "./Extrato";

/**
 * Sub-aba Contas do Extrato (F2 do redesenho,.
 * Herói «Falta pagar», cartões por categoria e a lista da categoria com o detalhe sob
 * demanda; cada dado da tabela antiga continua alcançável: alertas, filtros,
 * teclado, drop de PDF e privacidade.
 */

configure({ asyncUtilTimeout: 5_000 });

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

type EventoArrastar = { payload: { type: string; paths?: string[] } };
let aoArrastar: ((evento: EventoArrastar) => void) | null = null;
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async (fn: (evento: EventoArrastar) => void) => {
      aoArrastar = fn;
      return () => {};
    }),
  }),
}));

vi.mock("@/hooks/useHoje", () => ({ useHoje: () => new Date(2026, 9, 20) }));

let contasMock: ContaSaida[] = [];
let chamadas: { cmd: string; args?: any }[] = [];
let respostaRemoverArquivos: any = null;

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: any) => {
    chamadas.push({ cmd, args });
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["OUT"];
      case "scan_periodo_atual":
        return { ano: "2026", mes: "OUT" };
      case "scan_month":
        return structuredClone(contasMock);
      case "scan_year_total":
        return {};
      case "extracao_status":
        return { ok: true };
      case "data_save": {
        const c = contasMock.find((x) => x.id === args.id);
        if (c && args.patch.status !== undefined) c.statusManual = args.patch.status || null;
        return null;
      }
      case "docs_importar":
        return { ok: true, erro: null, itens: [], falhas: [] };
      case "conta_remover_arquivos":
        return respostaRemoverArquivos ?? { ok: true, erro: null, removidos: args?.caminhos ?? [], falhas: [] };
      case "anotacoes_ler":
        return {
          ok: true,
          semArquivo: false,
          caminho: "2026-10.md",
          doc: {
            competencia: { ano: "2026", mes: "10" },
            pendentes: 1,
            itens: [
              { linha: 1, numero: 1, status: null, nome: "Luz", dia: 10, valorCentavos: 18000, destaque: false, atrasado: false, ambiguo: false },
            ],
            ordemLeitura: [0],
            livre: "",
          },
          outros: [],
          mesFechado: null,
          erro: null,
        };
      case "anotacoes_definir_status":
        return {
          ok: true,
          doc: {
            competencia: { ano: "2026", mes: "10" },
            pendentes: 1,
            itens: [
              { linha: 1, numero: 1, status: args?.status ?? null, nome: "Luz", dia: 10, valorCentavos: 18000, destaque: false, atrasado: false, ambiguo: false },
            ],
            ordemLeitura: [0],
            livre: "",
          },
          erro: null,
        };
      default:
        return null;
    }
  }),
}));

function arquivo(nomeArquivo: string, nomeExibicao: string, extra: Partial<ArquivoConta> = {}): ArquivoConta {
  return {
    caminho: `C:/contas/2026/OUT/${nomeArquivo}`,
    nomeArquivo,
    nomeExibicao,
    tipo: "documento",
    tamanho: 1,
    valorExtraidoCentavos: null,
    confianca: "alta",
    vencimento: null,
    pdfComSenha: false,
    ...extra,
  } as ArquivoConta;
}

function conta(id: string, nome: string, extra: Partial<ContaSaida>): ContaSaida {
  return {
    id,
    entidadeChave: id,
    entidadeNome: nome,
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "OUT",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 100_00,
    previstoCentavos: null,
    vencimento: "2026-10-30",
    descontoValor: null,
    descontoAte: null,
    origem: "documento",
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
    ...extra,
  } as ContaSaida;
}

/** Hoje é 20/10/2026. Abertas com valor: 620 + 220 (faixa vigente) + 1.420,75 + 512,30 + 80 = 2.853,05. */
function contasDoMes(): ContaSaida[] {
  return [
    conta("aluguel", "Aluguel", { valorFinal: 1800_00, vencimento: "2026-10-05", statusManual: "pago" }),
    conta("condominio", "Condomínio", { valorFinal: 620_00, vencimento: "2026-10-10" }),
    conta("energia", "Energia", {
      valorFinal: 231_40,
      vencimento: "2026-10-25",
      arquivos: [arquivo("Fatura Light OUT26.pdf", "Fatura Light")],
      faixas: [
        { ate: "2026-10-22", valorCentavos: 220_00, tipo: "desconto" },
        { ate: "2026-10-25", valorCentavos: 231_40, tipo: "normal" },
      ],
    }),
    conta("agua", "Água", { valorFinal: null, vencimento: "2026-10-26" }),
    conta("cartao", "Cartão Nubank", {
      categoria: "Cartões",
      valorFinal: 1420_75,
      vencimento: "2026-10-18",
      valoresDivergentes: true,
    }),
    conta("seguro", "Seguro do carro", {
      categoria: "Transporte",
      valorFinal: null,
      vencimento: "2026-10-31",
      arquivos: [arquivo("Seguro OUT26.pdf", "Seguro OUT26", { pdfComSenha: true, confianca: "nenhuma" })],
    }),
    conta("plano", "Plano de saúde", {
      categoria: "Saúde",
      valorFinal: 512_30,
      vencimento: "2026-10-28",
      confiancaBaixa: true,
    }),
    conta("feira", "Feira", { categoria: "", valorFinal: 80_00, vencimento: "2026-10-30", origem: "manual" }),
  ];
}

function renderizar(qc = criarQueryClient()) {
  const router = createMemoryRouter([{ path: "/", element: <Extrato /> }]);
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const pilulas = () => Array.from(document.querySelectorAll<HTMLElement>("[data-pilula-status]"));
const painel = () => screen.getByRole("tabpanel");
const cartao = (nome: string) => screen.getByRole("button", { name: new RegExp(`^${nome}`) });

/** A linha da conta na lista da categoria aberta. */
function linhaDe(nome: string): HTMLElement {
  const linha = screen.getByText(nome).closest<HTMLElement>("[data-conta-id]");
  if (!linha) throw new Error(`linha de ${nome} não achada`);
  return linha;
}

/** Categoria, documento, faixas, miniaturas, Editar e Remover moram no detalhe, sob demanda. */
function abrirDetalhe(nome: string) {
  const nomeEscapado = nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${nomeEscapado}(?: \\(\\d+x\\))? — .*\\. Detalhes$`) }));
}

function abrirCategoria(nome: string) {
  const alvo = cartao(nome);
  if (alvo.getAttribute("aria-pressed") !== "true") fireEvent.click(alvo);
}

async function contasCarregadas() {
  renderizar();
  await screen.findByRole("button", { name: /Condomínio:.*marcar como paga/ });
}

const PADRAO_DINHEIRO = /R\$\s?\d|\d{1,3}(\.\d{3})*,\d{2}/;

describe("Extrato — sub-aba Contas", { timeout: 20_000 }, () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    contasMock = contasDoMes();
    chamadas = [];
    aoArrastar = null;
    respostaRemoverArquivos = null;
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    limparDesfazerPendente();
  });

  afterEach(() => {
    limparDesfazerPendente();
    act(() => definirOculto(false));
    vi.unstubAllGlobals();
  });

  it("o herói diz quanto falta pagar no mês, soma o valor exibido das abertas e conta as sem valor", async () => {
    await contasCarregadas();
    expect(screen.getByText("Falta pagar em outubro")).toBeInTheDocument();
    expect(screen.getByText("R$ 2.853,05")).toBeInTheDocument();
    expect(screen.getByText("1 de 8 pagas")).toBeInTheDocument();
    expect(screen.getByText("2 sem valor")).toBeInTheDocument();
  });

  it("conta sem valor mostra «—», nunca R$ 0,00", async () => {
    await contasCarregadas();
    expect(within(linhaDe("Água")).getAllByText("—").length).toBeGreaterThan(0);
    expect(painel().textContent).not.toMatch(/R\$\s?0,00/);
  });

  it("a linha da conta usa o valor da faixa vigente", async () => {
    await contasCarregadas();
    expect(within(linhaDe("Energia")).getAllByText("R$ 220,00").length).toBeGreaterThan(0);
  });

  it("o detalhe tem categoria, documento, faixa, miniatura, Editar e Remover arquivos", async () => {
    await contasCarregadas();
    expect(screen.queryByRole("button", { name: "Editar Energia" })).not.toBeInTheDocument();
    abrirDetalhe("Energia");
    const linha = linhaDe("Energia");
    expect(within(linha).getByRole("button", { name: /^Energia — .*\. Detalhes$/ })).toHaveAttribute("aria-expanded", "true");
    expect(within(linha).getByText("Moradia")).toBeInTheDocument();
    expect(within(linha).getByText("Fatura Light")).toBeInTheDocument();
    expect(within(linha).getByText(/até 22\/10 R\$\s*220,00/)).toBeInTheDocument();
    expect(within(linha).getByText(/depois R\$\s*231,40/)).toBeInTheDocument();
    expect(within(linha).getByRole("button", { name: "Fatura Light OUT26.pdf" })).toBeInTheDocument();
    expect(within(linha).getByRole("button", { name: "Editar Energia" })).toBeInTheDocument();
    expect(within(linha).getByRole("button", { name: "Remover arquivos de Energia" })).toBeInTheDocument();
  });

  it("os quatro alertas têm um estilo só: ⚠ âmbar na linha e a frase no detalhe", async () => {
    await contasCarregadas();
    const casos: [string, string, RegExp][] = [
      ["Cartões", "Cartão Nubank", /Os arquivos trazem valores diferentes/],
      ["Saúde", "Plano de saúde", /Leitura do valor com confiança baixa/],
      ["Transporte", "Seguro do carro", /PDF com senha/],
      ["Moradia", "Água", /Sem valor: edite a conta para lançar/],
    ];
    for (const [categoria, nome, frase] of casos) {
      abrirCategoria(categoria);
      const icone = within(linhaDe(nome)).getByRole("img", { name: /^Atenção:/ });
      expect(icone.getAttribute("aria-label")).toMatch(frase);
      expect(icone.getAttribute("class")).toContain("text-warning");
      abrirDetalhe(nome);
      expect(within(linhaDe(nome)).getByText(frase).closest("p")?.className).toContain("text-warning");
    }
    expect(screen.queryByText("Divergente")).not.toBeInTheDocument();
    expect(screen.queryByText("manual")).not.toBeInTheDocument();
  });

  it("conta sem categoria cai no cartão «Sem categoria»", async () => {
    await contasCarregadas();
    expect(screen.queryByRole("button", { name: /Feira:/ })).not.toBeInTheDocument();
    abrirCategoria("Sem categoria");
    expect(screen.getByRole("button", { name: /Feira:.*marcar como paga/ })).toBeInTheDocument();
  });

  it("os cartões mostram falta pagar, «N de M pagas» e vencidas; a categoria mais urgente já vem aberta", async () => {
    await contasCarregadas();
    const moradia = cartao("Moradia");
    expect(moradia).toHaveAttribute("aria-pressed", "true");
    expect(within(moradia).getByText("R$ 840,00")).toBeInTheDocument();
    expect(within(moradia).getByText("1 de 4 pagas")).toBeInTheDocument();
    expect(within(moradia).getByText("1 vencida")).toBeInTheDocument();
    expect(within(moradia).getByText("1 sem valor")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Contas de Moradia" })).toBeInTheDocument();
    // Todas as abertas sem valor: «—», nunca R$ 0,00.
    expect(within(cartao("Transporte")).getByText("—")).toBeInTheDocument();
    expect(within(linhaDe("Condomínio")).getByText("venceu há 10 dias")).toBeInTheDocument();
    expect(within(linhaDe("Energia")).getByText("vence em 5 dias")).toBeInTheDocument();

    fireEvent.click(moradia);
    expect(moradia).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("region", { name: "Contas de Moradia" })).not.toBeInTheDocument();
  });

  it("Ctrl+F abre a busca, a busca filtra a lista de todas as categorias e «Limpar tudo» devolve os cartões", async () => {
    await contasCarregadas();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    fireEvent.change(await screen.findByLabelText("Buscar conta"), { target: { value: "ar" } });
    await waitFor(() => expect(screen.queryByText("Condomínio")).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Contas com esses filtros" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Cartão Nubank:/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Seguro do carro:/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Moradia/ })).not.toBeInTheDocument();
    expect(screen.getByText('Busca: "ar"')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Limpar tudo" })[0]);
    expect(await screen.findByRole("button", { name: /Condomínio:/ })).toBeInTheDocument();
    expect(cartao("Moradia")).toBeInTheDocument();
  });

  it("↑/↓ andam entre as contas; quitar mantém o foco na posição e clicar de novo volta a pendente", async () => {
    await contasCarregadas();
    pilulas()[0].focus();
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/Condomínio/);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(pilulas()[1]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(pilulas()[0]);

    fireEvent.click(pilulas()[0]);
    const paga = await screen.findByRole("button", { name: /Condomínio:.*marcar como pendente/ });
    expect(document.activeElement).toBe(pilulas()[0]);
    expect(document.activeElement?.getAttribute("aria-label")).not.toMatch(/Condomínio/);

    fireEvent.click(paga);
    await screen.findByRole("button", { name: /Condomínio:.*marcar como paga/ });
    const gravacoes = chamadas.filter((c) => c.cmd === "data_save");
    expect(gravacoes.map((c) => c.args)).toEqual([
      { id: "condominio", patch: { status: "pago" } },
      { id: "condominio", patch: { status: "" } },
    ]);
  });

  it("pagar oferece Desfazer por 5 s, que volta a conta a pendente; clique duplo grava uma vez", async () => {
    await contasCarregadas();
    const caixa = screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ });
    fireEvent.click(caixa);
    fireEvent.click(caixa);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '"Condomínio" marcada como paga',
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
    expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1);

    const [, opcoes] = vi.mocked(toast.success).mock.calls.find(([m]) => m === '"Condomínio" marcada como paga')!;
    await act(async () => {
      (opcoes as unknown as { action: { onClick: () => void } }).action.onClick();
    });
    await waitFor(() =>
      expect(chamadas.filter((c) => c.cmd === "data_save").slice(-1)[0]?.args).toEqual({
        id: "condominio",
        patch: { status: "" },
      }),
    );
    expect(await screen.findByRole("button", { name: /Condomínio:.*marcar como paga/ })).toBeInTheDocument();
  });

  it("Ctrl+Z desfaz o último pagamento dentro de 5 s", async () => {
    const user = userEvent.setup();
    await contasCarregadas();
    const caixa = screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ });
    fireEvent.click(caixa);
    await waitFor(() => expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1));

    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() =>
      expect(chamadas.filter((c) => c.cmd === "data_save").slice(-1)[0]?.args).toEqual({
        id: "condominio",
        patch: { status: "" },
      }),
    );
    expect(await screen.findByRole("button", { name: /Condomínio:.*marcar como paga/ })).toBeInTheDocument();

    // Marcar como paga de novo e esperar 5 s
    fireEvent.click(screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ }));
    await waitFor(() => expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(3));

    const totalAntes = chamadas.filter((c) => c.cmd === "data_save").length;
    await new Promise((r) => setTimeout(r, 5100));
    await user.keyboard("{Control>}z{/Control}");
    expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(totalAntes);
  });

  it("Ctrl+Z depois de mover um cartão nas Anotações não desfaz o pagamento feito antes em Contas", async () => {
    const user = userEvent.setup();
    await contasCarregadas();
    const caixa = screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ });
    fireEvent.click(caixa);
    await waitFor(() => expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1));

    // Trocar para a sub-aba Anotações e mover o cartão Luz
    fireEvent.click(screen.getByRole("tab", { name: "Anotações" }));
    const botaoLuz = await screen.findByRole("button", { name: "Luz: mover para Pagar" });
    fireEvent.click(botaoLuz);
    await waitFor(() => expect(chamadas.filter((c) => c.cmd === "anotacoes_definir_status")).toHaveLength(1));

    // Ctrl+Z não pode desfazer o pagamento de Condomínio
    await user.keyboard("{Control>}z{/Control}");
    const chamadasDesfazerPagamento = chamadas.filter((c) => c.cmd === "data_save" && c.args?.patch?.status === "");
    expect(chamadasDesfazerPagamento).toHaveLength(0);
  });

  it("soltar um PDF na janela importa para o mês da tela", async () => {
    await contasCarregadas();
    await waitFor(() => expect(aoArrastar).not.toBeNull());
    act(() => aoArrastar!({ payload: { type: "drop", paths: ["C:/baixados/luz.pdf"] } }));
    await waitFor(() =>
      expect(chamadas.find((c) => c.cmd === "docs_importar")?.args).toEqual({
        caminhos: ["C:/baixados/luz.pdf"],
        ano: "2026",
        mes: "OUT",
      }),
    );
  });

  // Na tabela antiga a faixa «até … / depois …» vazava com a privacidade ligada (a linha
  // era memo e a coluna não assinava a privacidade); o detalhe novo assina.
  it("com a privacidade ligada nenhum texto da sub-aba mostra dinheiro, nem a faixa do detalhe", async () => {
    await contasCarregadas();
    abrirDetalhe("Energia");
    expect(painel().textContent).toMatch(PADRAO_DINHEIRO);
    act(() => definirOculto(true));
    expect(painel().textContent).not.toMatch(PADRAO_DINHEIRO);
    expect(painel().textContent).toContain("••••");
  });

  it("falha ao marcar como paga desfaz o otimista e mostra o erro", async () => {
    await contasCarregadas();
    expect(screen.getByText("R$ 2.853,05")).toBeInTheDocument();

    const caixa = screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ });

    vi.mocked(invokeCommand).mockImplementationOnce(async (cmd: string) => {
      if (cmd === "data_save") {
        throw new Error("falha no banco");
      }
      return null;
    });

    fireEvent.click(caixa);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('Não foi possível atualizar "Condomínio"'),
        expect.anything(),
      ),
    );

    expect(screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ })).toBeInTheDocument();
    expect(screen.getByText("R$ 2.853,05")).toBeInTheDocument();
  });

  it("desfazer o pagamento quando a conta já voltou a pendente avisa e não grava", async () => {
    await contasCarregadas();
    const caixa = screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ });
    fireEvent.click(caixa);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '"Condomínio" marcada como paga',
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );

    const [, opcoes] = vi.mocked(toast.success).mock.calls.find(([m]) => m === '"Condomínio" marcada como paga')!;
    const onClickDesfazer = (opcoes as unknown as { action: { onClick: () => Promise<void> } }).action.onClick;

    // Volta a conta a pendente por outro clique
    const paga = await screen.findByRole("button", { name: /Condomínio:.*marcar como pendente/ });
    fireEvent.click(paga);
    await screen.findByRole("button", { name: /Condomínio:.*marcar como paga/ });

    const gravacoesAntes = chamadas.filter((c) => c.cmd === "data_save").length;

    await act(async () => {
      await onClickDesfazer();
    });

    expect(toast.success).toHaveBeenCalledWith('"Condomínio" já está pendente.', { duration: 2000 });
    expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(gravacoesAntes);
  });

  it("falha ao desfazer o pagamento avisa o erro", async () => {
    await contasCarregadas();
    const caixa = screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ });
    fireEvent.click(caixa);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '"Condomínio" marcada como paga',
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );

    const [, opcoes] = vi.mocked(toast.success).mock.calls.find(([m]) => m === '"Condomínio" marcada como paga')!;
    const onClickDesfazer = (opcoes as unknown as { action: { onClick: () => Promise<void> } }).action.onClick;

    vi.mocked(invokeCommand).mockImplementationOnce(async (cmd: string) => {
      if (cmd === "data_save") {
        throw new Error("falha ao desfazer no banco");
      }
      return null;
    });

    await act(async () => {
      await onClickDesfazer();
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Não foi possível desfazer "Condomínio": falha ao desfazer no banco',
        expect.anything(),
      ),
    );
  });

  it("remover arquivos pede confirmação e chama conta_remover_arquivos uma vez", async () => {
    await contasCarregadas();
    abrirDetalhe("Energia");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Energia" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Remover arquivos" })).toBeInTheDocument();
    expect(screen.getByText(/Mover 1 arquivo\(s\) de "Energia" para a Lixeira\?/)).toBeInTheDocument();
    expect(chamadas.filter((c) => c.cmd === "conta_remover_arquivos")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() =>
      expect(chamadas.filter((c) => c.cmd === "conta_remover_arquivos")).toHaveLength(1),
    );
    expect(chamadas.find((c) => c.cmd === "conta_remover_arquivos")?.args).toEqual({
      caminhos: ["C:/contas/2026/OUT/Fatura Light OUT26.pdf"],
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Arquivos de "Energia" movidos para a Lixeira do Windows.', { duration: 2000 }),
    );
  });

  it("resultado parcial mostra quais arquivos falharam", async () => {
    await contasCarregadas();
    abrirDetalhe("Energia");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Energia" }));

    respostaRemoverArquivos = {
      ok: false,
      erro: null,
      removidos: [],
      falhas: [{ caminho: "C:/contas/2026/OUT/Fatura Light OUT26.pdf", erro: "Arquivo em uso" }],
    };

    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('1 arquivo(s) de "Energia" não foram removidos.', expect.anything()),
    );
  });

  it("depois de remover a lista do mês é refeita", async () => {
    await contasCarregadas();
    const scanMonthAntes = chamadas.filter((c) => c.cmd === "scan_month").length;

    abrirDetalhe("Energia");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Energia" }));
    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() =>
      expect(chamadas.filter((c) => c.cmd === "scan_month").length).toBeGreaterThan(scanMonthAntes),
    );
  });

  it("depois de mover os arquivos para a Lixeira o foco vai à pílula vizinha", async () => {
    await contasCarregadas();
    abrirDetalhe("Energia");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Energia" }));

    contasMock = contasMock.filter((c) => c.entidadeNome !== "Energia");

    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() => {
      const ativa = document.activeElement;
      expect(ativa).not.toBe(document.body);
      expect(ativa?.hasAttribute("data-pilula-status")).toBe(true);
    });
  });

  // [REGRESSAO B2-EX-4] se chegar comprovante antes de clicar em Desfazer, não chama data_save nem mente que voltou a pendente.
  it("desfazer pagamento quando chega comprovante dentro dos 5 s não chama data_save nem diz voltou a pendente", async () => {
    const qc = criarQueryClient();
    renderizar(qc);
    const caixa = await screen.findByRole("button", { name: /Condomínio:.*marcar como paga/ });
    fireEvent.click(caixa);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '"Condomínio" marcada como paga',
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );

    const [, opcoes] = vi.mocked(toast.success).mock.calls.find(([m]) => m === '"Condomínio" marcada como paga')!;
    const onClickDesfazer = (opcoes as unknown as { action: { onClick: () => Promise<void> } }).action.onClick;

    // Simula chegada de comprovante no cache antes de clicar em Desfazer
    qc.setQueryData<ContaSaida[]>(["scan", "month", "2026", "OUT"], (atual) =>
      atual?.map((c) => (c.id === "condominio" ? { ...c, dataPagamento: "2026-10-20" } : c)),
    );

    const gravacoesAntes = chamadas.filter((c) => c.cmd === "data_save").length;
    vi.mocked(toast.success).mockClear();

    await act(async () => {
      await onClickDesfazer();
    });

    expect(toast.success).toHaveBeenCalledWith('"Condomínio" já tem comprovante de pagamento.', { duration: 2000 });
    expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(gravacoesAntes);
  });

  // [REGRESSAO B2-EX-7] conta não paga de valor zero não marca o mês como quitado nem mistura "quitadas" com "vencida".
  it("conta não paga de valor zero não marca o mês como quitado nem mistura 'quitadas' com 'vencida'", async () => {
    contasMock = [
      conta("paga", "Aluguel", { valorFinal: 100_00, statusManual: "pago", vencimento: "2026-10-05" }),
      conta("zerada", "Luz", { valorFinal: 0, statusManual: null, vencimento: "2026-10-10", origem: "manual" }),
    ];
    renderizar();

    expect(await screen.findByText("Falta pagar em outubro")).toBeInTheDocument();
    expect(screen.queryByText(/Pago em/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/contas quitadas/i)).not.toBeInTheDocument();
    expect(screen.getAllByText("1 de 2 pagas").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("1 vencida").length).toBeGreaterThanOrEqual(1);
  });

  // [REGRESSAO B2-EX-7] fatura anulada vencida no calendário não entra em vencidas nem aparece na pílula como vencida.
  it("conta com origem anulada vencida no calendário não entra em vencidas nem aparece na pílula como vencida", async () => {
    contasMock = [
      conta("paga", "Aluguel", { valorFinal: 100_00, statusManual: "pago", vencimento: "2026-10-05" }),
      conta("anulada", "GasExemplo", { valorFinal: 0, statusManual: null, vencimento: "2026-10-01", origem: "anulada" }),
    ];
    renderizar();

    expect(await screen.findByText("Pago em outubro")).toBeInTheDocument();
    expect(screen.queryByText(/vencida/i)).not.toBeInTheDocument();
    expect(screen.queryByText("2 contas quitadas")).not.toBeInTheDocument();

    abrirCategoria("Moradia");
    const pilulaGasExemplo = screen.getByRole("button", { name: /GasExemplo:/i });
    expect(pilulaGasExemplo.getAttribute("aria-label")).not.toMatch(/vencida/i);
    expect(pilulaGasExemplo.getAttribute("aria-label")).toMatch(/cancelada/i);
    expect(within(linhaDe("GasExemplo")).getByText("cancelada")).toBeInTheDocument();
  });

  // INT-EX-: Ctrl+Z isolado quando ConfirmDialog ou menu Mais ações está aberto
  it("INT-EX-P1: Ctrl+Z com ConfirmDialog aberto não chama data_save", async () => {
    await contasCarregadas();
    fireEvent.click(screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ }));
    await waitFor(() => expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1));

    abrirDetalhe("Energia");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Energia" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await act(async () => {});
    expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1);
  });

  it("INT-EX-P1: Ctrl+Z com menu Mais ações aberto não chama data_save", async () => {
    const user = userEvent.setup();
    await contasCarregadas();
    fireEvent.click(screen.getByRole("button", { name: /Condomínio:.*marcar como paga/ }));
    await waitFor(() => expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: "Mais ações" }));
    expect(await screen.findByRole("menu")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await act(async () => {});
    expect(chamadas.filter((c) => c.cmd === "data_save")).toHaveLength(1);
  });

  // INT-EX-: foco após remoção quando a lista fica vazia
  it("INT-EX-P2: ao remover a última conta da categoria sem filtro, foca o 1º cartão restante", async () => {
    await contasCarregadas();
    abrirCategoria("Transporte");
    abrirDetalhe("Seguro do carro");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Seguro do carro" }));

    contasMock = contasMock.filter((c) => c.entidadeNome !== "Seguro do carro");
    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: /^Transporte/ })).not.toBeInTheDocument());
    await waitFor(() => expect(cartao("Moradia")).toHaveFocus());
  });

  it("INT-EX-P2: ao remover a última conta do resultado filtrado, foca Filtrar contas", async () => {
    await contasCarregadas();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    fireEvent.change(await screen.findByLabelText("Buscar conta"), { target: { value: "Seguro" } });
    await waitFor(() => expect(screen.queryByText("Condomínio")).not.toBeInTheDocument());

    abrirDetalhe("Seguro do carro");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Seguro do carro" }));
    contasMock = contasMock.filter((c) => c.entidadeNome !== "Seguro do carro");
    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() => expect(screen.queryByText("Seguro do carro")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Filtrar contas" })).toHaveFocus());
  });

  it("INT-EX-P2: ao remover a última conta do mês, foca o 1º botão de MesVazio", async () => {
    contasMock = [
      conta("energia", "Energia", {
        valorFinal: 231_40,
        vencimento: "2026-10-25",
        arquivos: [arquivo("Fatura Light OUT26.pdf", "Fatura Light")],
      }),
    ];
    renderizar();
    await screen.findByRole("button", { name: /Energia:/ });

    abrirDetalhe("Energia");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Energia" }));
    contasMock = [];
    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    const escolher = await screen.findByRole("button", { name: "Escolher PDFs" });
    await waitFor(() => expect(escolher).toHaveFocus());
  });

  it("INT-EX-P2: ao remover a última conta e o usuário já ter focado outro controle, não rouba o foco", async () => {
    let liberarRemover!: () => void;
    const promessaRemover = new Promise<void>((r) => {
      liberarRemover = r;
    });
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: { caminhos?: string[] }) => {
      chamadas.push({ cmd, args });
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["OUT"];
      if (cmd === "scan_periodo_atual") return { ano: "2026", mes: "OUT" };
      if (cmd === "scan_month") return structuredClone(contasMock);
      if (cmd === "extracao_status") return { ok: true };
      if (cmd === "conta_remover_arquivos") {
        await promessaRemover;
        return { ok: true, erro: null, removidos: args?.caminhos ?? [], falhas: [] };
      }
      return null;
    });

    await contasCarregadas();
    abrirCategoria("Transporte");
    abrirDetalhe("Seguro do carro");
    fireEvent.click(screen.getByRole("button", { name: "Remover arquivos de Seguro do carro" }));
    contasMock = contasMock.filter((c) => c.entidadeNome !== "Seguro do carro");
    fireEvent.click(screen.getByRole("button", { name: "Mover para a lixeira" }));

    const btnAdicionar = screen.getByRole("button", { name: "Adicionar" });
    btnAdicionar.focus();
    expect(document.activeElement).toBe(btnAdicionar);

    await act(async () => {
      liberarRemover();
    });

    await waitFor(() => expect(screen.queryByRole("button", { name: /^Transporte/ })).not.toBeInTheDocument());
    expect(document.activeElement).toBe(btnAdicionar);
  });

  // INT-EX-: ResumoMes com Check role="img" e separadores aria-hidden="true"
  it("INT-EX-P9: mês quitado marca Check com role=img e separadores com aria-hidden=true", async () => {
    contasMock = [
      conta("paga", "Aluguel", { valorFinal: 100_00, statusManual: "pago", vencimento: "2026-10-05" }),
      conta("anulada", "GasExemplo", { valorFinal: 0, statusManual: null, vencimento: "2026-10-01", origem: "anulada" }),
    ];
    renderizar();

    expect(await screen.findByText("Pago em outubro")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "mês quitado" })).toBeInTheDocument();
    const separadores = Array.from(document.querySelectorAll("span")).filter((el) => el.textContent === "·");
    expect(separadores.length).toBeGreaterThan(0);
    for (const sep of separadores) {
      expect(sep).toHaveAttribute("aria-hidden", "true");
    }
  });
});
