import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida } from "@/types/domain";
import { Orcamentos } from "./Orcamentos";

configure({ asyncUtilTimeout: 5_000 });

/*
 * Navegação por teclado da aba Orçamentoçamento.md). Só teclado nativo:
 * Tab, Enter e Esc. O jsdom não move o foco por Tab, então a ordem é conferida pela
 * ordem do DOM e o foco é movido com `.focus()` quando o teste precisa dele.
 */

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn().mockResolvedValue(() => {}) }),
}));

let ipc: { cmd: string; args?: Record<string, unknown> }[] = [];
let contasPorMes: Record<string, ContaSaida[]> = {};
let metas: Record<string, number> = {};
let receita: number | null = null;
let recusarMeta: string | null = null;

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    ipc.push({ cmd, args });
    const copia = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["AGO", "SET"];
      case "scan_month":
        return copia(contasPorMes[String(args?.mes)] ?? []);
      case "orcamento_read":
        return copia({ metas, receitaMensalPrevista: receita });
      case "orcamento_save":
        if (recusarMeta)
          return copia({ ok: false, erro: recusarMeta, orcamento: { metas, receitaMensalPrevista: receita } });
        if (args?.valorCentavos == null) {
          const resto = { ...metas };
          delete resto[String(args?.categoria)];
          metas = resto;
        } else metas = { ...metas, [String(args?.categoria)]: args.valorCentavos as number };
        return copia({ ok: true, erro: null, orcamento: { metas, receitaMensalPrevista: receita } });
      case "orcamento_receita_save":
        receita = args?.valorCentavos as number | null;
        return copia({ ok: true, erro: null, orcamento: { metas, receitaMensalPrevista: receita } });
      case "docs_escolher_arquivos":
        return { cancelado: true, caminhos: [] };
      case "renda_extra_listar":
        return { linhas: [], aConfirmar: [] };
      default:
        return null;
    }
  }),
}));

function conta(id: string, categoria: string, mes: string, valorFinal: number): ContaSaida {
  return {
    id,
    entidadeChave: `e-${id}`,
    entidadeNome: `Conta ${id}`,
    categoria,
    competenciaAno: "2026",
    competenciaMes: mes,
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal,
    previstoCentavos: null,
    vencimento: null,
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
  };
}

async function abrir() {
  render(
    <QueryClientProvider client={criarQueryClient()}>
      <MemoryRouter>
        <Orcamentos />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Resumo do mês" });
}

const campoMeta = (categoria: string) => screen.getByRole("textbox", { name: `Meta de ${categoria}` });
const linha = (categoria: string) => document.querySelector<HTMLElement>(`button[data-categoria="${categoria}"]`)!;
/** A meta mora no detalhe: Enter (clique) na linha abre e devolve o campo. */
function abrirMeta(categoria: string) {
  fireEvent.click(linha(categoria));
  return campoMeta(categoria);
}
const saves = () => ipc.filter((x) => x.cmd === "orcamento_save");
const lapis = () => screen.getByRole("button", { name: "Editar receita" });

function tabbaveis(): HTMLElement[] {
  const seletor = "a[href], button, input, select, textarea, summary, [tabindex]";
  return Array.from(document.body.querySelectorAll<HTMLElement>(seletor)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1",
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  ipc = [];
  recusarMeta = null;
  vi.mocked(toast.success).mockClear();
  metas = { Mercado: 100_00 };
  receita = 500_000;
  contasPorMes = {
    SET: [conta("1", "Mercado", "SET", 150_00), conta("2", "Lazer", "SET", 30_00)],
    AGO: [],
  };
});

describe("Orçamento: teclado, foco e microfeedback (sem atalhos)", () => {
  it("ordem de Tab: ‹ › → lápis da receita → «pede você» → lista (uma parada só); sem tabindex positivo", async () => {
    await abrir();
    const ordem = tabbaveis();
    const idx = (el: HTMLElement) => ordem.indexOf(el);

    const anterior = screen.getByRole("button", { name: "Mês anterior" });
    const proximo = screen.getByRole("button", { name: "Próximo mês" });
    const pedem = screen.getByRole("button", { name: /pede você|pedem você/ });

    expect(idx(anterior)).toBeLessThan(idx(proximo));
    expect(idx(proximo)).toBeLessThan(idx(lapis()));
    expect(idx(lapis())).toBeLessThan(idx(pedem));
    const linhas = ordem.filter((el) => el.hasAttribute("data-categoria"));
    expect(linhas).toEqual([linha("Mercado")]);
    expect(idx(pedem)).toBeLessThan(idx(linha("Mercado")));
    expect(ordem.some((el) => Number(el.getAttribute("tabindex")) > 0)).toBe(false);
  });

  it("não existe atalho: sem <kbd>, aria-keyshortcuts nem accesskey; teclas soltas não gravam", async () => {
    await abrir();
    expect(document.querySelector("kbd, [aria-keyshortcuts], [accesskey]")).toBeNull();
    fireEvent.keyDown(document.body, { key: "p" });
    fireEvent.keyDown(document.body, { key: "m" });
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(ipc.filter((x) => x.cmd.endsWith("_save"))).toHaveLength(0);
  });

  it("‹ ›: na ponta do período ficam aria-disabled (não disabled), o foco não se perde e o mês é anunciado", async () => {
    await abrir();
    const proximo = screen.getByRole("button", { name: "Próximo mês" });
    expect(proximo).toHaveAttribute("aria-disabled", "true");
    expect(proximo).not.toBeDisabled();
    proximo.focus();
    fireEvent.click(proximo);
    expect(proximo).toHaveFocus();
    expect(screen.getByText(/Orçamentos de/).closest("[role=status]")).toHaveTextContent("Setembro 2026");
  });

  it("Alt+← e Alt+→ trocam o mês e impedem o «voltar» do WebView (a rota não muda)", async () => {
    await abrir();
    const status = () => screen.getByText(/Orçamentos de/).closest("[role=status]");
    expect(status()).toHaveTextContent("Setembro 2026");

    // fireEvent devolve false quando o evento teve preventDefault.
    expect(fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true })).toBe(false);
    await waitFor(() => expect(status()).toHaveTextContent("Agosto 2026"));

    expect(fireEvent.keyDown(window, { key: "ArrowRight", altKey: true })).toBe(false);
    await waitFor(() => expect(status()).toHaveTextContent("Setembro 2026"));

    // Na ponta não há mês seguinte: fica onde está, e o «avançar» do WebView continua barrado.
    expect(fireEvent.keyDown(window, { key: "ArrowRight", altKey: true })).toBe(false);
    expect(status()).toHaveTextContent("Setembro 2026");
  });

  it("seta sem Alt não troca o mês (o campo de meta usa ← → para mover o cursor)", async () => {
    await abrir();
    expect(fireEvent.keyDown(abrirMeta("Mercado"), { key: "ArrowLeft" })).toBe(true);
    expect(screen.getByText(/Orçamentos de/).closest("[role=status]")).toHaveTextContent("Setembro 2026");
  });

  it("Enter grava a meta, avisa com Desfazer por 5 s e o foco continua no campo", async () => {
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "200" } });
    fireEvent.keyDown(campo, { key: "Enter" });

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/Meta de Mercado: R\$\s200,00/),
        expect.objectContaining({ duration: 5000, action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
    await waitFor(() => expect(campoMeta("Mercado")).toHaveValue("200,00"));
    expect(campoMeta("Mercado")).toHaveFocus();
  });

  it("Enter seguido de blur (Tab) grava uma vez só", async () => {
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "300" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    fireEvent.blur(campo);
    await waitFor(() => expect(saves()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(saves()).toHaveLength(1);
  });

  it("Esc desfaz o que foi digitado, não grava e não tira o foco do campo", async () => {
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "999" } });
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(campo).toHaveValue("100,00");
    expect(campo).toHaveFocus();
    expect(saves()).toHaveLength(0);
  });

  it("categoria sem meta: criar a meta no detalhe avisa e o foco continua no campo", async () => {
    await abrir();
    const campo = abrirMeta("Lazer");
    campo.focus();
    fireEvent.change(campo, { target: { value: "80" } });
    fireEvent.keyDown(campo, { key: "Enter" });

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/Meta de Lazer/), expect.objectContaining({ duration: 5000 })),
    );
    await waitFor(() => expect(campoMeta("Lazer")).toHaveFocus());
  });

  it("apagar a meta avisa 'removida'", async () => {
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Meta de Mercado removida.", expect.objectContaining({ duration: 5000 })),
    );
  });

  it("Ctrl+Z na aba desfaz a última meta: 120 → 80 volta a 120", async () => {
    metas = { Mercado: 120_00 };
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "80" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(campoMeta("Mercado")).toHaveValue("80,00"));
    linha("Mercado").focus();

    fireEvent.keyDown(linha("Mercado"), { key: "z", ctrlKey: true });

    await waitFor(() => expect(saves().map((s) => s.args?.valorCentavos)).toEqual([80_00, 120_00]));
    await waitFor(() => expect(campoMeta("Mercado")).toHaveValue("120,00"));
  });

  it("Ctrl+Z no campo da meta sem nada digitado desfaz a gravação; com texto digitado é do texto", async () => {
    metas = { Mercado: 120_00 };
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "80" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(campoMeta("Mercado")).toHaveValue("80,00"));
    await waitFor(() => expect(campoMeta("Mercado")).toHaveFocus());

    fireEvent.change(campoMeta("Mercado"), { target: { value: "85" } });
    const comTexto = fireEvent.keyDown(campoMeta("Mercado"), { key: "z", ctrlKey: true });
    expect(comTexto).toBe(true); // não houve preventDefault: o Ctrl+Z é do texto
    expect(saves()).toHaveLength(1);

    fireEvent.keyDown(campoMeta("Mercado"), { key: "Escape" });
    fireEvent.keyDown(campoMeta("Mercado"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(saves().map((s) => s.args?.valorCentavos)).toEqual([80_00, 120_00]));
  });

  it("«N coisas pedem você» leva o foco à linha da primeira e abre o detalhe dela", async () => {
    await abrir();
    const botao = screen.getByRole("button", { name: /pedem você/ });
    botao.focus();
    fireEvent.click(botao);
    expect(linha("Mercado")).toHaveFocus();
    expect(linha("Mercado")).toHaveAttribute("aria-expanded", "true");
    expect(campoMeta("Mercado")).toBeInTheDocument();
  });

  it("receita: lápis → Enter grava, avisa e devolve o foco ao lápis", async () => {
    await abrir();
    fireEvent.click(lapis());
    const campo = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    expect(campo).toHaveFocus();
    fireEvent.change(campo, { target: { value: "6000" } });
    fireEvent.keyDown(campo, { key: "Enter" });

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/Receita prevista: R\$\s6\.000,00/),
        expect.objectContaining({ duration: 5000 }),
      ),
    );
    await waitFor(() => expect(lapis()).toHaveFocus());
    expect(ipc.filter((x) => x.cmd === "orcamento_receita_save")).toHaveLength(1);
  });

  it("salvar 5.000,00 sobre 4.000,00, Ctrl+Z fora de campo desfaz com orcamento_receita_save 400000", async () => {
    receita = 4000_00;
    await abrir();
    fireEvent.click(lapis());
    const campo = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    fireEvent.change(campo, { target: { value: "5000" } });
    fireEvent.keyDown(campo, { key: "Enter" });

    await waitFor(() => expect(ipc.filter((x) => x.cmd === "orcamento_receita_save")).toHaveLength(1));
    await waitFor(() => expect(lapis()).toHaveFocus());

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });

    await waitFor(() => {
      const chamadas = ipc.filter((x) => x.cmd === "orcamento_receita_save");
      expect(chamadas).toHaveLength(2);
      expect(chamadas[1]?.args?.valorCentavos).toBe(4000_00);
    });
  });

  it("receita: Esc cancela sem gravar e devolve o foco ao lápis", async () => {
    await abrir();
    fireEvent.click(lapis());
    const campo = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    fireEvent.change(campo, { target: { value: "1" } });
    fireEvent.keyDown(campo, { key: "Escape" });

    await waitFor(() => expect(lapis()).toHaveFocus());
    expect(ipc.filter((x) => x.cmd === "orcamento_receita_save")).toHaveLength(0);
  });

  it("sem receita: Enter grava (duas vezes seguidas conta uma), avisa e o foco vai ao lápis", async () => {
    receita = null;
    await abrir();
    const campo = screen.getByRole("textbox", { name: "Receita mensal prevista" });
    campo.focus();
    fireEvent.change(campo, { target: { value: "5000" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    fireEvent.keyDown(campo, { key: "Enter" });

    await waitFor(() => expect(lapis()).toHaveFocus());
    expect(ipc.filter((x) => x.cmd === "orcamento_receita_save")).toHaveLength(1);
  });

  it("vazio 'mês sem contas': Escolher PDFs abre o seletor e o foco fica no botão", async () => {
    // Com metas, as categorias aparecem mesmo sem conta; o vazio é mês sem conta E sem meta.
    contasPorMes = { SET: [], AGO: [] };
    metas = {};
    await abrir();
    const botao = await screen.findByRole("button", { name: "Escolher PDFs" });
    botao.focus();
    fireEvent.click(botao);
    await waitFor(() => expect(ipc.some((x) => x.cmd === "docs_escolher_arquivos")).toBe(true));
    expect(botao).toHaveFocus();
  });

  it("recusa do disco aparece junto do campo da linha, sem toast de sucesso, e o foco não sai dele", async () => {
    recusarMeta = "disco cheio";
    await abrir();
    const campo = abrirMeta("Mercado");
    campo.focus();
    fireEvent.change(campo, { target: { value: "700" } });
    fireEvent.keyDown(campo, { key: "Enter" });

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível salvar a meta. Tente de novo.");
    expect(campo.closest("li")).toContainElement(alerta);
    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(campo).toHaveFocus();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("alvos de clique da aba têm 44 px ou mais (linha, campo de meta, lápis e ações de texto)", async () => {
    await abrir();
    expect(linha("Mercado").className).toContain("min-h-14");
    expect(abrirMeta("Mercado").className).toContain("h-11");
    expect(lapis().className).toContain("size-11");
    expect(screen.getByRole("button", { name: /pede você|pedem você/ }).className).toContain("min-h-11");
  });

  it("INT-ORC-P6: Escolher PDFs marca aria-busy e aria-disabled enquanto o seletor está aberto", async () => {
    const { invokeCommand } = await import("@/lib/tauri");
    let resolver: (v: unknown) => void = () => {};
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["AGO", "SET"];
      if (cmd === "scan_month") return [];
      if (cmd === "orcamento_read") return { metas: {}, receitaMensalPrevista: 500_000 };
      if (cmd === "renda_extra_listar") return { linhas: [], aConfirmar: [] };
      if (cmd === "docs_escolher_arquivos") {
        return new Promise((r) => {
          resolver = r;
        });
      }
      return null;
    });

    await abrir();
    const botao = await screen.findByRole("button", { name: "Escolher PDFs" });
    expect(botao).not.toHaveAttribute("aria-busy");
    fireEvent.click(botao);

    await waitFor(() => expect(botao).toHaveAttribute("aria-busy", "true"));
    expect(botao).toHaveAttribute("aria-disabled", "true");

    resolver({ cancelado: true, caminhos: [] });
    await waitFor(() => expect(botao).not.toHaveAttribute("aria-busy"));
  });
});
