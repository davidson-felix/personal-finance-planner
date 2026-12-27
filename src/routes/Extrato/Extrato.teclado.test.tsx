import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { limparDesfazerPendente } from "@/lib/desfazerProtecao";
import type { ArquivoSaida, ContaSaida, ItemAnotacao } from "@/types/domain";
import { criarQueryClient } from "@/lib/queryClient";
import { Extrato } from "./Extrato";

configure({ asyncUtilTimeout: 5_000 });

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn().mockResolvedValue(() => {}) }),
}));

let contasMock: ContaSaida[] = [];
let itensMock: ItemAnotacao[] = [];
let chamadas: { cmd: string; args?: any }[] = [];
let escolhaMock: { cancelado: boolean; caminhos: string[] } = { cancelado: true, caminhos: [] };
let falharIds = new Set<string>();
let atrasoDataSaveMs = 0;
let segurarDataSave: Promise<void> | null = null;

function docAnotacoes() {
  return {
    competencia: { ano: "2026", mes: "SET" },
    pendentes: itensMock.filter((x) => x.status !== "ok").length,
    itens: itensMock,
    ordemLeitura: itensMock.map((_, i) => i),
    livre: "",
  };
}

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: any) => {
    chamadas.push({ cmd, args });
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["AGO", "SET"];
      case "scan_periodo_atual":
        return { ano: "2026", mes: "SET" };
      case "scan_month":
        return args?.mes === "AGO" ? [] : structuredClone(contasMock);
      case "scan_year_total":
        return { SET: { total: 100_00, pendentes: 0, contas: contasMock.length, porCategoria: {} } };
      case "extracao_status":
        return { ok: true };
      case "data_save": {
        if (segurarDataSave) await segurarDataSave;
        if (atrasoDataSaveMs > 0) await new Promise((r) => setTimeout(r, atrasoDataSaveMs));
        if (falharIds.has(args.id)) throw new Error("disco cheio");
        const conta = contasMock.find((c) => c.id === args.id);
        if (conta && args.patch.status !== undefined) conta.statusManual = args.patch.status || null;
        return null;
      }
      case "docs_escolher_arquivos":
        return escolhaMock;
      case "docs_importar":
        return { ok: true, erro: null, itens: [], falhas: [] };
      case "anotacoes_ler":
        return { ok: true, semArquivo: false, caminho: "x.txt", outros: [], doc: docAnotacoes() };
      case "anotacoes_definir_status": {
        const item = itensMock.find((x) => x.linha === args.linha);
        if (item) item.status = args.status;
        return { ok: true, doc: docAnotacoes() };
      }
      case "anotacoes_remover_item": {
        itensMock = itensMock.filter((x) => x.linha !== args.linha);
        return { ok: true, erro: null, conflito: false, doc: docAnotacoes(), textoAnterior: "texto", guardado: null, mesFechado: null };
      }
      case "anotacoes_adicionar_item": {
        itensMock = [...itensMock, { linha: 9, numero: 9, destaque: false, nome: args.nome, dia: args.dia, valorCentavos: null, status: null, ambiguo: false, atrasado: false }];
        return { ok: true, erro: null, conflito: false, doc: docAnotacoes(), textoAnterior: null, guardado: null, mesFechado: null };
      }
      default:
        return null;
    }
  }),
}));

function arquivo(nomeArquivo: string, nomeExibicao: string, extra: Partial<ArquivoSaida> = {}): ArquivoSaida {
  return {
    caminho: `C:/contas/2026/SET/${nomeArquivo}`,
    nomeArquivo,
    nomeExibicao,
    tipo: "documento",
    tamanho: 1,
    valorExtraidoCentavos: null,
    confianca: "alta",
    vencimento: null,
    pdfComSenha: false,
    ...extra,
  } as ArquivoSaida;
}

function conta(i: number, extra: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id: `conta-${i}`,
    entidadeChave: `empresa-${i}`,
    entidadeNome: `Conta ${i}`,
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 50_00,
    previstoCentavos: null,
    vencimento: `2026-09-1${i}`,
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

function renderizar(client = criarQueryClient()) {
  const router = createMemoryRouter([{ path: "/", element: <Extrato /> }]);
  return {
    ...render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    client,
  };
}

function teclar(key: string, alvo: Element | Window = document.activeElement ?? window, extra = {}) {
  fireEvent.keyDown(alvo, { key, ...extra });
}

/** Alcançáveis por Tab, na ordem do DOM (sem tabindex positivo, é a ordem do Tab). */
function tabbaveis(): HTMLElement[] {
  const seletor = "a[href], button, input, select, textarea, summary, [tabindex], [role='combobox']";
  return Array.from(document.body.querySelectorAll<HTMLElement>(seletor)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1",
  );
}

const pilulas = () => Array.from(document.querySelectorAll<HTMLElement>("[data-pilula-status]"));

describe("Extrato — teclado nativo e microfeedback", { timeout: 20_000 }, () => {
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
    contasMock = [conta(1), conta(2), conta(3)];
    itensMock = [
      { linha: 1, numero: 1, destaque: false, nome: "Luz", dia: 10, valorCentavos: null, status: null, ambiguo: false, atrasado: false },
      { linha: 2, numero: 2, destaque: false, nome: "Água", dia: 12, valorCentavos: null, status: null, ambiguo: false, atrasado: false },
    ];
    chamadas = [];
    escolhaMock = { cancelado: true, caminhos: [] };
    falharIds = new Set();
    atrasoDataSaveMs = 0;
    segurarDataSave = null;
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    limparDesfazerPendente();
  });

  afterEach(() => {
    limparDesfazerPendente();
    vi.unstubAllGlobals();
  });

  it("↑/↓ andam entre as pílulas; marcar mantém o foco na mesma posição e clicar de novo desfaz", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:.*marcar como paga/ });

    pilulas()[0].focus();
    teclar("ArrowDown");
    expect(document.activeElement).toBe(pilulas()[1]);
    teclar("ArrowUp");
    teclar("ArrowUp"); // na ponta, fica
    expect(document.activeElement).toBe(pilulas()[0]);

    fireEvent.click(pilulas()[0]);
    // Otimista: a Conta 1 vira paga e desce; o foco segue na 1ª posição (agora a Conta 2).
    const paga = await screen.findByRole("button", { name: /Conta 1:.*marcar como pendente/ });
    expect(document.activeElement).toBe(pilulas()[0]);
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/Conta 2/);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('"Conta 1" marcada como paga', expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) })));

    fireEvent.click(paga);
    await screen.findByRole("button", { name: /Conta 1:.*marcar como paga/ });
    const gravacoes = chamadas.filter((c) => c.cmd === "data_save");
    expect(gravacoes[gravacoes.length - 1]?.args).toEqual({ id: "conta-1", patch: { status: "" } });
  });

  it("cliques rápidos: a falha da 1ª gravação ainda avisa, e a 2ª confirma", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:.*marcar como paga/ });
    falharIds = new Set(["conta-1"]);
    atrasoDataSaveMs = 150;

    pilulas()[0].focus();
    fireEvent.click(pilulas()[0]);
    // Otimista: a Conta 1 desce e a 1ª posição passa a ser a Conta 2, ainda com a 1ª gravação em voo.
    await screen.findByRole("button", { name: /Conta 1:.*marcar como pendente/ });
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/Conta 2/);
    fireEvent.click(document.activeElement!);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Conta 1.*disco cheio/), expect.anything()),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/Conta 2.*marcada como paga/), expect.objectContaining({ duration: 5000 })),
    );
    await screen.findByRole("button", { name: /Conta 1:.*marcar como paga/ });
  });

  it("nenhuma tecla solta nem combinação dispara ação", async () => {
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Conta 2 — .*\. Detalhes$/ }));
    const lapis = await screen.findByRole("button", { name: "Editar Conta 2" });
    lapis.focus();
    for (const key of ["p", "n", "i", "e", "a", "1", "2", "3"]) teclar(key);
    teclar("z", window, { ctrlKey: true });
    teclar("ArrowLeft", window);
    await act(async () => {});

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(chamadas.some((c) => c.cmd === "data_save" || c.cmd === "docs_escolher_arquivos")).toBe(false);
    expect(chamadas.some((c) => c.cmd === "scan_month" && c.args?.mes === "AGO")).toBe(false);
    expect(screen.getByRole("tab", { name: "Contas" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector("kbd, [aria-keyshortcuts]")).toBeNull();
  });

  it("Lançar conta à mão abre pelo menu Adicionar (Esc fecha); Enter no Editar salva com toast de 5 s e Desfazer", async () => {
    const user = userEvent.setup();
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });

    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await user.click(await screen.findByRole("menuitem", { name: "Lançar conta à mão" }));
    const dialogo = await screen.findByRole("dialog", { name: /Novo avulso/ });
    teclar("Escape", dialogo);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^Conta 1 — .*\. Detalhes$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Editar Conta 1" }));
    const valor = await screen.findByLabelText("Valor (R$)");
    fireEvent.change(valor, { target: { value: "80,00" } });
    fireEvent.submit(valor.closest("form")!);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Conta 1 atualizada.",
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
    expect(chamadas.find((c) => c.cmd === "data_save")?.args).toEqual({ id: "conta-1", patch: { valorCentavos: 8000 } });
  });

  it("botões de mês trocam o mês; mês vazio oferece Escolher PDFs e Lançar avulso", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });

    fireEvent.click(screen.getByRole("button", { name: /Mês anterior|Período anterior/i }));
    expect(await screen.findByText(/Nenhuma conta neste mês/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lançar avulso" })).toBeInTheDocument();

    escolhaMock = { cancelado: false, caminhos: ["C:/baixados/luz.pdf"] };
    fireEvent.click(screen.getByRole("button", { name: "Escolher PDFs" }));
    await waitFor(() =>
      expect(chamadas.find((c) => c.cmd === "docs_importar")?.args).toEqual({
        caminhos: ["C:/baixados/luz.pdf"],
        ano: "2026",
        mes: "AGO",
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Arquivo importado.", { duration: 2000 }));

    fireEvent.click(screen.getByRole("button", { name: /Próximo mês|Próximo período/i }));
    await screen.findByRole("button", { name: /Conta 1:/ });
  });

  it("seta em cima da lista de abas troca a aba, não o mês", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    const aba = screen.getByRole("tab", { name: "Contas" });
    aba.focus();
    teclar("ArrowLeft", aba);
    await act(async () => {});
    expect(chamadas.some((c) => c.cmd === "scan_month" && c.args?.mes === "AGO")).toBe(false);
  });

  it("Anotações: ↓ anda entre cartões e mover grava com toast de 5 s e Desfazer", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    fireEvent.click(screen.getByRole("tab", { name: "Anotações" }));
    const luz = await screen.findByRole("button", { name: /Luz:/ });

    luz.focus();
    teclar("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Água: mover para Pagar" }));
    fireEvent.click(document.activeElement!);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '"Água" foi para Pagar.',
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
  });

  it("ordem de Tab segue a leitura e não usa tabindex positivo", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    fireEvent.click(screen.getByRole("button", { name: /^Conta 2 — .*\. Detalhes$/ }));
    const ordem = tabbaveis();
    const sequencia = [
      screen.getByRole("tab", { name: "Contas" }),
      screen.getByRole("button", { name: /Mês anterior|Período anterior/i }),
      screen.getByRole("button", { name: /set 2026|setembro 2026/i }),
      screen.getByRole("button", { name: /Próximo mês|Próximo período/i }),
      screen.getByRole("button", { name: "Adicionar" }),
      screen.getByRole("button", { name: "Mais ações" }),
      screen.getByRole("button", { name: "Filtrar contas" }),
      screen.getByRole("button", { name: /^Moradia/ }),
      pilulas()[0],
      screen.getByRole("button", { name: "Editar Conta 2" }),
    ].map((el) => {
      const i = ordem.indexOf(el);
      expect(i, el.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(0);
      return i;
    });
    expect(sequencia).toEqual([...sequencia].sort((a, b) => a - b));
    expect(ordem.filter((el) => Number(el.getAttribute("tabindex")) > 0)).toEqual([]);
  });

  it("as ações frequentes são visíveis e rotuladas: pagar a 1 clique, importar e lançar dentro do Adicionar", async () => {
    const user = userEvent.setup();
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    for (const nome of ["Adicionar", /Conta 1:.*marcar como paga/]) {
      expect(screen.getByRole("button", { name: nome })).toBeVisible();
    }
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    for (const nome of ["Importar PDFs", "Lançar conta à mão"]) {
      expect(await screen.findByRole("menuitem", { name: nome })).toBeVisible();
    }
  });

  it("mês na ponta: o botão fica inerte mas mantém o foco, e o período é anunciado", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    expect(screen.getByRole("status", { name: "" })).toBeInTheDocument();
    expect(screen.getByText("Extrato de Setembro de 2026")).toBeInTheDocument();

    const proximo = screen.getByRole("button", { name: /Próximo mês|Próximo período/i });
    proximo.focus();
    expect(proximo).toHaveAttribute("aria-disabled", "true");
    expect(proximo).not.toBeDisabled();
    fireEvent.click(proximo);
    await act(async () => {});
    expect(proximo).toHaveFocus();
    expect(screen.getByText("Extrato de Setembro de 2026")).toBeInTheDocument();
  });

  it("Esc fecha o Editar e o Avulso e devolve o foco a quem abriu", async () => {
    const user = userEvent.setup();
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Conta 2 — .*\. Detalhes$/ }));
    const lapis = await screen.findByRole("button", { name: "Editar Conta 2" });
    lapis.focus();
    fireEvent.click(lapis);
    const editar = await screen.findByRole("dialog");
    // Modal de verdade: o foco entra no diálogo e o resto da tela sai da árvore de acessibilidade.
    await waitFor(() => expect(editar).toContainElement(document.activeElement as HTMLElement));
    expect(screen.queryByRole("button", { name: "Adicionar" })).toBeNull();
    teclar("Escape", editar);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Editar Conta 2" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await user.click(await screen.findByRole("menuitem", { name: "Lançar conta à mão" }));
    const novo = await screen.findByRole("dialog", { name: /Novo avulso/ });
    teclar("Escape", novo);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Adicionar" })).toHaveFocus());
  });

  it("Anotações: remover um item leva o foco à primeira ação do cartão vizinho, sem cair no body", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    fireEvent.click(screen.getByRole("tab", { name: "Anotações" }));
    await screen.findByRole("button", { name: /Luz:/ });

    const remover = screen.getByRole("button", { name: "Remover Luz" });
    remover.focus();
    fireEvent.click(remover);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Luz:/ })).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /Água:/ })));
  });

  it("Anotações: Adicionar devolve o foco ao campo e fica inerte (não desabilitado) com o campo vazio", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Conta 1:/ });
    fireEvent.click(screen.getByRole("tab", { name: "Anotações" }));
    const campo = await screen.findByLabelText("Nova conta");
    // O «Adicionar» da moldura (menu) também se chama assim: este é o do formulário, dentro do painel.
    const adicionar = within(screen.getByRole("tabpanel")).getByRole("button", { name: "Adicionar" });
    expect(adicionar).toHaveAttribute("aria-disabled", "true");

    fireEvent.change(campo, { target: { value: "Internet" } });
    expect(adicionar).toHaveAttribute("aria-disabled", "false");
    adicionar.focus();
    fireEvent.click(adicionar);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('"Internet" adicionada.', { duration: 2000 }));
    await waitFor(() => expect(campo).toHaveFocus());
    expect(adicionar).not.toBeDisabled();
  });

  it("pagar não rouba o foco de quem já saiu da lista", async () => {
    let liberar!: () => void;
    segurarDataSave = new Promise<void>((r) => {
      liberar = r;
    });

    renderizar();
    await screen.findByRole("button", { name: /Conta 1:.*marcar como paga/ });

    pilulas()[0].focus();
    fireEvent.click(pilulas()[0]);

    const botaoFora = screen.getByRole("button", { name: "Filtrar contas" });
    botaoFora.focus();
    expect(document.activeElement).toBe(botaoFora);

    liberar();
    await screen.findByRole("button", { name: /Conta 1:.*marcar como pendente/ });

    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r));
    });

    expect(document.activeElement).toBe(botaoFora);
  });

  it("remoção que falha não recoloca o foco no refetch seguinte", async () => {
    contasMock = [
      conta(1),
      conta(2, {
        arquivos: [arquivo("conta2.pdf", "Conta 2")],
      }),
      conta(3),
    ];
    const { client } = renderizar();
    await screen.findByRole("button", { name: /Conta 1:.*marcar como paga/ });

    fireEvent.click(await screen.findByRole("button", { name: /^Conta 2 — .*\. Detalhes$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover arquivos de Conta 2" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mover para a lixeira" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Não foi possível remover os arquivos/), expect.anything()),
    );

    // O usuário moveu o foco para o botão da Conta 1 (índice 0)
    pilulas()[0].focus();
    expect(document.activeElement).toBe(pilulas()[0]);

    // Força refazer a lista por uma atualização/refetch
    contasMock = [
      conta(1),
      conta(2, {
        arquivos: [arquivo("conta2.pdf", "Conta 2")],
      }),
      conta(3),
      conta(4),
    ];
    await act(async () => {
      client.setQueryData(["scan", "month", "2026", "SET"], [...contasMock]);
      await new Promise((r) => setTimeout(r, 50));
    });

    // O foco deve permanecer no botão da Conta 1, e não pular para o índice 1 da remoção que falhou
    expect(document.activeElement).toBe(pilulas()[0]);
  });
});
