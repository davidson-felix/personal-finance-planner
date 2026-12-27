import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaSaida } from "@/types/domain";
import { criarQueryClient } from "@/lib/queryClient";
import { Extrato } from "./Extrato";

/**
 * Moldura do Extrato (F1 do redesenho,: sub-abas
 * Contas · Ano · Contracheque · Anotações, o período num controle só, o menu Adicionar e o ⋯ de
 * cada sub-aba. Cada ação da moldura antiga continua alcançável, agora no lugar novo.
 */

configure({ asyncUtilTimeout: 5_000 });

let toastLoadingEl: HTMLElement | null = null;
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn((_msg, _opts) => {
      toastLoadingEl?.remove();
      toastLoadingEl = null;
    }),
    error: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn((msg) => {
      toastLoadingEl = document.createElement("div");
      toastLoadingEl.setAttribute("role", "status");
      toastLoadingEl.textContent = String(msg);
      document.body.appendChild(toastLoadingEl);
      return "toast-loading";
    }),
    dismiss: vi.fn(() => {
      toastLoadingEl?.remove();
      toastLoadingEl = null;
    }),
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn().mockResolvedValue(() => {}) }),
}));

let chamadas: { cmd: string; args?: any }[] = [];
let extracaoOk = true;
let segurarCaixaPuxarAgora: Promise<void> | null = null;
let segurarPdfExtract: Promise<void> | null = null;
let resultadoPdfExtract = { ok: true, novos: 0, total: 0, erro: null as string | null };

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string, args?: any) => {
    chamadas.push({ cmd, args });
    switch (cmd) {
      case "scan_list_years":
        return ["2025", "2026"];
      case "scan_list_months":
        return args?.ano === "2025" ? ["DEZ"] : ["AGO", "SET"];
      case "scan_periodo_atual":
        return { ano: "2026", mes: "SET" };
      case "scan_month":
        return args?.ano === "2026" && args?.mes === "SET" ? [conta(1), conta(2)] : [];
      case "scan_year_total":
        return args?.ano === "2026" ? { SET: { contas: 2, pendentes: 0, total: 20000, porCategoria: {} } } : {};
      case "extracao_status":
        return { ok: extracaoOk };
      case "seguranca_read":
        return { ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null };
      case "docs_escolher_arquivos":
        return { cancelado: true, caminhos: [] };
      case "pdf_extract_values":
        if (segurarPdfExtract) await segurarPdfExtract;
        return resultadoPdfExtract;
      case "caixa_puxar_agora":
        if (segurarCaixaPuxarAgora) await segurarCaixaPuxarAgora;
        return { totalArquivos: 0, movidos: 0, lixeira: 0, duplicados: 0, falhas: [] };
      case "pasta_abrir_mes":
        return { ok: true, erro: null, nivel: "mes" };
      case "pasta_abrir_ano":
        return { ok: true, erro: null, nivel: "ano" };
      case "relatorio_exportar_mes":
      case "anotacoes_exportar_markdown":
        return { ok: true, cancelado: false, erro: null };
      case "anotacoes_abrir":
        return { ok: true, erro: null };
      case "anotacoes_escolher":
        return { ok: false, cancelado: true, erro: null };
      case "anotacoes_ler":
        return {
          ok: true,
          semArquivo: false,
          caminho: "2026-SET.md",
          outros: [],
          doc: { competencia: { ano: "2026", mes: "SET" }, pendentes: 0, itens: [], ordemLeitura: [], livre: "" },
        };
      case "renda_do_ano":
        return Array.from({ length: 12 }, (_, i) => ({
          ano: args?.ano ?? "2026",
          mes: String(i + 1).padStart(2, "0"),
          contrachequeCentavos: null,
          extrasCentavos: 0,
          previstaCentavos: null,
          base: "nenhuma",
          totalCentavos: null,
        }));
      case "contracheque_do_ano":
        // Só 2026 tem contracheque lido: 2025 cai no vazio com «Ir para Contas».
        return args?.ano === "2026"
          ? {
              meses: [
                {
                  mes: "01",
                  brutoCentavos: 10_000_00,
                  descontosCentavos: 3_000_00,
                  liquidoCentavos: 7_000_00,
                  saudeCentavos: 400_00,
                  emprestimoCentavos: 0,
                  previdenciaCentavos: 800_00,
                  impostoCentavos: 1_500_00,
                  outrosCentavos: 300_00,
                  rubricas: [],
                },
              ],
              mesesFora: [],
            }
          : { meses: [], mesesFora: [] };
      default:
        return null;
    }
  }),
}));

function conta(i: number): ContaSaida {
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
  } as ContaSaida;
}

function renderizar() {
  const router = createMemoryRouter([{ path: "/", element: <Extrato /> }]);
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const chamou = (cmd: string) => chamadas.filter((c) => c.cmd === cmd);

async function abrirContas() {
  renderizar();
  await screen.findByRole("button", { name: /Conta 1:/ });
}

type Usuario = ReturnType<typeof userEvent.setup>;

async function adicionar(user: Usuario, item: string) {
  await user.click(screen.getByRole("button", { name: "Adicionar" }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

async function maisAcoes(user: Usuario, item: string | RegExp) {
  await user.click(screen.getByRole("button", { name: "Mais ações" }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

async function irParaAba(nome: string) {
  fireEvent.click(screen.getByRole("tab", { name: nome }));
  await waitFor(() => expect(screen.getByRole("tab", { name: nome })).toHaveAttribute("aria-selected", "true"));
}

describe("Extrato — moldura nova", { timeout: 20_000 }, () => {
  beforeEach(() => {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    chamadas = [];
    extracaoOk = true;
    segurarCaixaPuxarAgora = null;
    segurarPdfExtract = null;
    resultadoPdfExtract = { ok: true, novos: 0, total: 0, erro: null };
    toastLoadingEl?.remove();
    toastLoadingEl = null;
  });

  afterEach(() => {
    toastLoadingEl?.remove();
    toastLoadingEl = null;
    segurarCaixaPuxarAgora = null;
    segurarPdfExtract = null;
    vi.unstubAllGlobals();
  });

  describe("sub-abas", () => {
    it("na ordem Contas · Ano · Contracheque · Anotações, abrindo em Contas", async () => {
      await abrirContas();
      const abas = screen.getAllByRole("tab").map((t) => t.textContent);
      expect(abas).toEqual(["Contas", "Ano", "Contracheque", "Anotações"]);
      expect(screen.getByRole("tab", { name: "Contas" })).toHaveAttribute("aria-selected", "true");
    });
  });

  describe("sub-aba Contracheque (L6)", () => {
    it("só consulta o contracheque depois de aberta e mostra o líquido do ano", async () => {
      await abrirContas();
      expect(chamou("contracheque_do_ano")).toHaveLength(0);
      await irParaAba("Contracheque");
      expect(await screen.findByLabelText("Líquido recebido")).toBeInTheDocument();
      expect(chamou("contracheque_do_ano")[0]?.args).toEqual({ ano: "2026" });
    });

    it("o período anda por ano, como na aba Ano, e não tem o ⋯ de outra sub-aba", async () => {
      await abrirContas();
      await irParaAba("Contracheque");
      expect(screen.getByRole("button", { name: "2026" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Mais ações" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Ano anterior|Período anterior/i }));
      expect(await screen.findByRole("button", { name: "2025" })).toBeInTheDocument();
      await waitFor(() => expect(chamou("contracheque_do_ano").some((c) => c.args?.ano === "2025")).toBe(true));
    });

    it("sem contracheque lido, «Ir para Contas» troca de sub-aba", async () => {
      await abrirContas();
      await irParaAba("Contracheque");
      fireEvent.click(screen.getByRole("button", { name: /Ano anterior|Período anterior/i }));
      fireEvent.click(await screen.findByRole("button", { name: "Ir para Contas" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "Contas" })).toHaveAttribute("aria-selected", "true"));
    });

    it("Alt+← e Alt+→ trocam o ano só com o Contracheque aberto", async () => {
      await abrirContas();
      // Em Contas a tecla não troca o ano nem o mês.
      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
      await act(async () => {});
      expect(screen.getByRole("button", { name: /set 2026|setembro 2026/i })).toBeInTheDocument();

      await irParaAba("Contracheque");
      await screen.findByLabelText("Líquido recebido");
      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
      expect(await screen.findByRole("button", { name: "2025" })).toBeInTheDocument();
      await waitFor(() => expect(chamou("contracheque_do_ano").some((c) => c.args?.ano === "2025")).toBe(true));
      fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
      expect(await screen.findByRole("button", { name: "2026" })).toBeInTheDocument();
    });

    it("com um diálogo aberto o Alt+← não troca o ano do Contracheque", async () => {
      await abrirContas();
      await irParaAba("Contracheque");
      await screen.findByLabelText("Líquido recebido");
      const dialogo = document.createElement("div");
      dialogo.setAttribute("role", "dialog");
      document.body.appendChild(dialogo);
      try {
        fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
        await act(async () => {});
        expect(screen.getByRole("button", { name: "2026" })).toBeInTheDocument();
      } finally {
        dialogo.remove();
      }
    });

    it("o menu Adicionar não marca nenhum grupo na sub-aba Contracheque", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Contracheque");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      for (const grupo of ["Contas", "Anotações"]) {
        expect(await screen.findByRole("group", { name: grupo })).not.toHaveAttribute("aria-current");
      }
    });
  });

  describe("período num controle só", () => {
    it("Contas: ◀ e ▶ trocam o mês e o rótulo diz «Mês Ano»", async () => {
      await abrirContas();
      expect(screen.getByRole("button", { name: /set 2026|setembro 2026/i })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Mês anterior|Período anterior/i }));
      expect(await screen.findByText("Extrato de Agosto de 2026")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /ago 2026|agosto 2026/i })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Próximo mês|Próximo período/i }));
      expect(await screen.findByText("Extrato de Setembro de 2026")).toBeInTheDocument();
    });

    it("Contas: o rótulo abre os seletores de Mês e Ano, que trocam o período", async () => {
      await abrirContas();
      fireEvent.click(screen.getByRole("button", { name: /set 2026|setembro 2026/i }));
      fireEvent.click(screen.getByRole("button", { name: "ago" }));
      expect(await screen.findByText("Extrato de Agosto de 2026")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /ago 2026|agosto 2026/i }));
      fireEvent.click(screen.getByRole("button", { name: "Ano anterior" }));
      fireEvent.click(screen.getByRole("button", { name: "dez" }));
      expect(await screen.findByText("Extrato de Dezembro de 2025")).toBeInTheDocument();
      await waitFor(() =>
        expect(chamou("scan_month").some((c) => c.args?.ano === "2025" && c.args?.mes === "DEZ")).toBe(true),
      );
    });

    it("Esc fecha o seletor e devolve o foco ao rótulo", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await user.click(screen.getByRole("button", { name: /set 2026|setembro 2026/i }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole("button", { name: /set 2026|setembro 2026/i })).toHaveFocus());
    });

    it("Ano: o rótulo é o ano, as setas andam pelos anos e ficam inertes na ponta", async () => {
      await abrirContas();
      await irParaAba("Ano");
      expect(screen.getByRole("button", { name: "2026" })).toBeInTheDocument();
      const proximo = screen.getByRole("button", { name: /Próximo ano|Próximo período/i });
      expect(proximo).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(proximo);
      expect(screen.getByRole("button", { name: "2026" })).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Ano anterior|Período anterior/i }));
      expect(await screen.findByRole("button", { name: "2025" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Ano anterior|Período anterior/i })).toHaveAttribute("aria-disabled", "true");
    });

    it("Anotações: o seletor de período não aparece", async () => {
      await abrirContas();
      await irParaAba("Anotações");
      expect(screen.queryByRole("button", { name: /Mês anterior|Período anterior/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Próximo mês|Próximo período/i })).not.toBeInTheDocument();
    });
  });

  describe("menu Adicionar", () => {
    it("tem os grupos Contas e Anotações, com o da sub-aba aberta marcado", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      const contas = await screen.findByRole("group", { name: "Contas" });
      expect(contas).toHaveAttribute("aria-current", "true");
      expect(screen.getByRole("group", { name: "Anotações" })).not.toHaveAttribute("aria-current");
      expect(within(contas).getByRole("menuitem", { name: "Importar PDFs" })).toHaveAccessibleDescription(
        "Contas, contracheque ou informe. Ou arraste para a janela",
      );
      await user.keyboard("{Escape}");

      await irParaAba("Anotações");
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      expect(await screen.findByRole("group", { name: "Anotações" })).toHaveAttribute("aria-current", "true");
    });

    it("Importar PDFs abre o seletor de arquivos", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await adicionar(user, "Importar PDFs");
      await waitFor(() => expect(chamou("docs_escolher_arquivos")).toHaveLength(1));
    });

    it("Lançar conta à mão leva a Contas, abre o novo avulso e o Esc devolve o foco ao Adicionar", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Ano");
      await adicionar(user, "Lançar conta à mão");
      const dialogo = await screen.findByRole("dialog", { name: /Novo avulso — Setembro\/2026/ });
      expect(screen.getByRole("tab", { name: "Contas", hidden: true })).toHaveAttribute("aria-selected", "true");
      fireEvent.keyDown(dialogo, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole("button", { name: "Adicionar" })).toHaveFocus());
    });

    it("Nova anotação leva a Anotações e foca o campo da nova conta", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await adicionar(user, "Nova anotação");
      await waitFor(() => expect(screen.getByLabelText("Nova conta")).toHaveFocus());
      expect(screen.getByRole("tab", { name: "Anotações" })).toHaveAttribute("aria-selected", "true");
    });

    it("menu Adicionar não oferece Lembrete fixo", async () => {
      // decisão B-EXL-1 de 06/11/2026: o lembrete fixo saiu do programa
      const user = userEvent.setup();
      await abrirContas();
      await user.click(screen.getByRole("button", { name: "Adicionar" }));
      await screen.findByRole("menuitem", { name: "Nova anotação" });
      expect(screen.queryByRole("menuitem", { name: /Lembrete fixo/ })).not.toBeInTheDocument();
    });
  });

  describe("menu ⋯ (Mais ações)", () => {
    it("Contas: Ler valores dos PDFs de novo lê os valores do mês", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));
      await maisAcoes(user, "Ler valores dos PDFs de novo");
      await waitFor(() => expect(chamou("pdf_extract_values")[0]?.args).toEqual({ ano: "2026", mes: "SET" }));
    });

    it("Contas: Ler valores com novos === 0 e total > 0 exibe 'Nenhum valor novo.'", async () => {
      const { toast } = await import("sonner");
      vi.mocked(toast.success).mockClear();
      resultadoPdfExtract = { ok: true, novos: 0, total: 10, erro: null };
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));
      await maisAcoes(user, "Ler valores dos PDFs de novo");
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith("Nenhum valor novo.", expect.objectContaining({ duration: 2000 })),
      );
    });

    it("Organizar pelo ⋯ mostra «Organizando…» no rodapé", async () => {
      let liberar!: () => void;
      segurarCaixaPuxarAgora = new Promise<void>((r) => {
        liberar = r;
      });
      const user = userEvent.setup();
      await abrirContas();
      await maisAcoes(user, "Organizar comprovantes");
      expect(await screen.findByText("Organizando…")).toBeInTheDocument();
      liberar();
      await waitFor(() => expect(screen.queryByText("Organizando…")).not.toBeInTheDocument());
    });

    it("Organizar pelo ⋯ e pelo rodapé em seguida chama caixa_puxar_agora uma vez", async () => {
      let liberar!: () => void;
      segurarCaixaPuxarAgora = new Promise<void>((r) => {
        liberar = r;
      });
      const user = userEvent.setup();
      await abrirContas();
      await maisAcoes(user, "Organizar comprovantes");
      await screen.findByText("Organizando…");

      const btnRodape = screen.getByRole("button", { name: "Organizar" });
      fireEvent.click(btnRodape);

      liberar();
      await waitFor(() => expect(chamou("caixa_puxar_agora")).toHaveLength(1));
    });

    it("Ler valores dos PDFs mostra um status enquanto lê", async () => {
      let liberar!: () => void;
      segurarPdfExtract = new Promise<void>((r) => {
        liberar = r;
      });
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));
      await maisAcoes(user, "Ler valores dos PDFs de novo");

      expect(await screen.findByText("Lendo os valores…")).toBeInTheDocument();
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      liberar();
      await waitFor(() => expect(screen.queryByText("Lendo os valores…")).not.toBeInTheDocument());
    });

    it("duplo clique em Ler valores dos PDFs mostra um só status e ele some no fim", async () => {
      let liberar!: () => void;
      segurarPdfExtract = new Promise<void>((r) => {
        liberar = r;
      });
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));
      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const item = await screen.findByRole("menuitem", { name: "Ler valores dos PDFs de novo" });
      act(() => {
        item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });

      await waitFor(() => expect(screen.getAllByText("Lendo os valores…")).toHaveLength(1));

      liberar();
      await waitFor(() => expect(screen.queryByText("Lendo os valores…")).not.toBeInTheDocument());
      expect(chamou("pdf_extract_values")).toHaveLength(1);
    });

    it("Contas: sem extrator o item fica desabilitado com «Extrator não encontrado», sem aviso solto", async () => {
      extracaoOk = false;
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));
      expect(screen.queryByText(/Extração de valores indisponível/)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const item = await screen.findByRole("menuitem", { name: "Ler valores dos PDFs de novo" });
      await waitFor(() => expect(item).toHaveAttribute("aria-disabled", "true"));
      expect(within(item).getByText("Extrator não encontrado")).toBeInTheDocument();
    });

    it("Contas: Abrir pasta do mês abre a pasta do mês", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await maisAcoes(user, "Abrir pasta do mês");
      await waitFor(() => expect(chamou("pasta_abrir_mes")[0]?.args).toEqual({ ano: "2026", mes: "SET" }));
    });

    it.each([
      [/^Exportar texto \(\.txt\)/, "txt"],
      [/^Exportar planilha \(\.csv\)/, "csv"],
    ])("Contas: %s tem cadeado, pede o PIN e exporta", async (rotulo, formato) => {
      const user = userEvent.setup();
      await abrirContas();
      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const item = await screen.findByRole("menuitem", { name: rotulo });
      expect(within(item).getByRole("img", { name: "pede o PIN" })).toBeInTheDocument();
      await user.click(item);
      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
      await user.type(screen.getByLabelText("PIN"), "1234");
      await user.click(screen.getByRole("button", { name: "Exportar" }));
      await waitFor(() =>
        expect(chamou("relatorio_exportar_mes")[0]?.args).toEqual({ ano: "2026", mes: "SET", formato, pin: "1234" }),
      );
    });

    it("Contas: Imprimir relatório abre o relatório do mês", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await maisAcoes(user, "Imprimir relatório");
      expect(await screen.findByRole("dialog", { name: /Imprimir — Setembro\/2026/ })).toBeInTheDocument();
    });

    it("Contas: o ⋯ tem as seções «Este mês» e «Levar para fora»", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      expect(await screen.findByRole("group", { name: "Este mês" })).toBeInTheDocument();
      expect(screen.getByRole("group", { name: "Levar para fora" })).toBeInTheDocument();
    });

    it("Ano: o ⋯ tem «Este ano» e «Levar para fora»", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Ano");
      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const menu = await screen.findByRole("menu");
      expect(within(within(menu).getByRole("group", { name: "Este ano" })).getByRole("menuitem")).toHaveAccessibleName(
        "Abrir pasta do ano",
      );
      expect(
        within(within(menu).getByRole("group", { name: "Levar para fora" })).getByRole("menuitem"),
      ).toHaveAccessibleName("Imprimir resumo do ano");
    });

    it("Ano: Abrir pasta do ano abre a pasta do ano do período", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Ano");
      fireEvent.click(screen.getByRole("button", { name: /Ano anterior|Período anterior/i }));
      expect(await screen.findByRole("button", { name: "2025" })).toBeInTheDocument();
      await maisAcoes(user, "Abrir pasta do ano");
      await waitFor(() => expect(chamou("pasta_abrir_ano")[0]?.args).toEqual({ ano: "2025" }));
    });

    it("Ano: Imprimir resumo do ano abre o resumo e o Esc devolve o foco ao ⋯", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Ano");
      await maisAcoes(user, "Imprimir resumo do ano");
      const dialogo = await screen.findByRole("dialog", { name: "Imprimir — 2026" });
      expect(within(dialogo).getByRole("heading", { name: "Resumo de 2026" })).toBeInTheDocument();
      await waitFor(() => expect(within(dialogo).getByRole("button", { name: "Imprimir" })).toHaveFocus());
      fireEvent.keyDown(dialogo, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole("button", { name: "Mais ações" })).toHaveFocus());
    });

    it("Anotações: Abrir o arquivo das anotações abre o arquivo", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Anotações");
      await screen.findByRole("heading", { name: /Anotações de Setembro\/2026/ });
      expect(screen.getAllByRole("button", { name: "Mais ações" })).toHaveLength(1);
      await maisAcoes(user, "Abrir o arquivo das anotações");
      await waitFor(() => expect(chamou("anotacoes_abrir")).toHaveLength(1));
    });

    it("Anotações: Usar outro arquivo abre o seletor do arquivo", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Anotações");
      await screen.findByRole("heading", { name: /Anotações de Setembro\/2026/ });
      await maisAcoes(user, "Usar outro arquivo");
      await waitFor(() => expect(chamou("anotacoes_escolher")).toHaveLength(1));
    });

    it("Anotações: Não esquecer e Versões e histórico abrem as janelas", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Anotações");
      await screen.findByRole("heading", { name: /Anotações de Setembro\/2026/ });
      await maisAcoes(user, "Não esquecer");
      await waitFor(() => expect(screen.getByRole("dialog", { name: "Não esquecer" })).toBeInTheDocument());
      await user.keyboard("{Escape}");
      await maisAcoes(user, "Versões e histórico");
      await waitFor(() => expect(screen.getByRole("dialog", { name: "Versões e histórico" })).toBeInTheDocument());
    });

    it("Anotações: Exportar (.md) pede o PIN e exporta", async () => {
      const user = userEvent.setup();
      await abrirContas();
      await irParaAba("Anotações");
      await screen.findByRole("heading", { name: /Anotações de Setembro\/2026/ });
      await maisAcoes(user, /^Exportar \(\.md\)/);
      await user.type(await screen.findByLabelText("PIN"), "5678");
      await user.click(screen.getByRole("button", { name: "Exportar" }));
      await waitFor(() => expect(chamou("anotacoes_exportar_markdown")[0]?.args).toEqual({ pin: "5678" }));
    });
  });

  describe("atalho Ctrl+F", () => {
    it("abre os filtros na aba Contas", async () => {
      await abrirContas();
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      expect(await screen.findByLabelText("Buscar conta")).toBeInTheDocument();
    });

    it("é ignorado com um diálogo aberto e fora da aba Contas", async () => {
      await abrirContas();
      const dialogo = document.createElement("div");
      dialogo.setAttribute("role", "dialog");
      document.body.appendChild(dialogo);
      try {
        fireEvent.keyDown(window, { key: "f", ctrlKey: true });
        await act(async () => {});
        expect(screen.queryByLabelText("Buscar conta")).not.toBeInTheDocument();
      } finally {
        dialogo.remove();
      }

      await irParaAba("Ano");
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      await irParaAba("Contas");
      await screen.findByRole("button", { name: /Conta 1:/ });
      expect(screen.queryByLabelText("Buscar conta")).not.toBeInTheDocument();
    });

    it("abrir um mês pela Visão do Ano deixa o foco no rótulo do período", async () => {
      await abrirContas();
      await irParaAba("Ano");

      const verMeses = await screen.findByRole("button", { name: "Ver mês a mês" });
      fireEvent.click(verMeses);

      const btnAbrir = await screen.findByRole("button", { name: /Setembro/ });
      fireEvent.click(btnAbrir);

      await waitFor(() => expect(screen.getByRole("tab", { name: "Contas" })).toHaveAttribute("aria-selected", "true"));
      const rotulo = screen.getByRole("button", { name: /set 2026|setembro 2026/i });
      await waitFor(() => expect(rotulo).toHaveFocus());
    });
  });

  describe("acessibilidade MenuMaisAcoes (INT-EX-P4 e INT-EX-P6)", () => {
    it("INT-EX-P4: vincula 'Extrator não encontrado' por aria-describedby e sincroniza aria-label com isPending", async () => {
      extracaoOk = false;
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));

      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const itemIndisp = await screen.findByRole("menuitem", { name: "Ler valores dos PDFs de novo" });
      expect(itemIndisp).toHaveAccessibleDescription("Extrator não encontrado");
    });

    it("INT-EX-P4: atualiza aria-label para 'Lendo os valores…' enquanto pdfExtractValues está pendente", async () => {
      let liberar!: () => void;
      segurarPdfExtract = new Promise<void>((r) => {
        liberar = r;
      });
      const user = userEvent.setup();
      await abrirContas();
      await waitFor(() => expect(chamou("extracao_status")).not.toHaveLength(0));
      await maisAcoes(user, "Ler valores dos PDFs de novo");

      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      expect(await screen.findByRole("menuitem", { name: "Lendo os valores…" })).toBeInTheDocument();

      liberar();
      await waitFor(() => expect(screen.queryByText("Lendo os valores…")).not.toBeInTheDocument());
    });

    it("INT-EX-P6: Organizar comprovantes tem estilos aria-disabled:opacity-50 e aria-disabled:pointer-events-none", async () => {
      let liberar!: () => void;
      segurarCaixaPuxarAgora = new Promise<void>((r) => {
        liberar = r;
      });
      const user = userEvent.setup();
      await abrirContas();
      await maisAcoes(user, "Organizar comprovantes");
      await screen.findByText("Organizando…");

      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const item = await screen.findByRole("menuitem", { name: "Organizando…" });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item.className).toContain("aria-disabled:opacity-50");
      expect(item.className).toContain("aria-disabled:pointer-events-none");

      liberar();
      await waitFor(() => expect(screen.queryByText("Organizando…")).not.toBeInTheDocument());
    });
  });
});
