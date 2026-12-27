import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { criarQueryClient } from "@/lib/queryClient";
import { useBackupExecutar } from "@/hooks/useBackup";
import { invokeCommand } from "@/lib/tauri";
import type { ContaSaida } from "@/types/domain";
import { CommandBarModal } from "./CommandBarModal";

let resolverAvulso: ((valor: unknown) => void) | null = null;

/** Conta vencida: o boleto diz R$ 100,00, mas a faixa vigente (encargo) cobra R$ 130,16. */
const contaComEncargo: ContaSaida = {
  id: "gas|2026-SET",
  entidadeChave: "gas",
  entidadeNome: "Gás",
  categoria: "Casa",
  competenciaAno: "2026",
  competenciaMes: "SET",
  competenciaOrigem: "pasta",
  parcela: null,
  arquivos: [],
  valorFinal: 100_00,
  previstoCentavos: null,
  vencimento: "2020-01-10",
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
  faixas: [
    { ate: "2020-01-10", valorCentavos: 100_00, tipo: "normal" },
    { ate: null, valorCentavos: 130_16, tipo: "encargo" },
  ],
};

vi.mock("@/lib/tauri", () => ({
  invokeCommand: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "scan_list_years":
        return ["2026"];
      case "scan_list_months":
        return ["SET"];
      case "scan_month":
        return [contaComEncargo];
      case "avulso_criar":
        return new Promise((resolve) => {
          resolverAvulso = resolve;
        });
      default:
        return [];
    }
  }),
}));

// cmdk mede a lista e rola o item ativo: APIs de layout que o jsdom não tem.
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.mocked(invokeCommand).mockClear();
  resolverAvulso = null;
});

/** Tela com o botão que abre a central, como o "Lançar avulso" dos estados vazios. */
function Tela({ abertoInicial = false }: { abertoInicial?: boolean }) {
  const [aberto, setAberto] = useState(abertoInicial);
  return (
    <>
      <span data-testid="estado">{aberto ? "aberto" : "fechado"}</span>
      <button type="button" onClick={() => setAberto(true)}>
        Lançar avulso
      </button>
      <CommandBarModal open={aberto} onOpenChange={setAberto} />
    </>
  );
}

function renderizar(abertoInicial = false) {
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <MemoryRouter>
        <Tela abertoInicial={abertoInicial} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("CommandBarModal — busca de contas", () => {
  it("lista a conta com o valor do extrato (faixa vigente), não o valor do boleto", async () => {
    renderizar(true);
    const campo = await screen.findByRole("combobox");
    fireEvent.change(campo, { target: { value: "gás" } });

    const item = await screen.findByText("Gás");
    const linha = item.closest("[cmdk-item]") as HTMLElement;
    expect(linha).toHaveTextContent(/130,16/);
    expect(linha).not.toHaveTextContent(/100,00/);
  });
});

describe("CommandBarModal — teclado", () => {
  it("Esc fecha a central", async () => {
    renderizar(true);

    const dialogo = await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement ?? dialogo, { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("estado")).toHaveTextContent("fechado"));
  });

  it("Esc devolve o foco ao botão que abriu a central", async () => {
    renderizar();
    const abridor = screen.getByRole("button", { name: "Lançar avulso" });
    abridor.focus();
    fireEvent.click(abridor);

    const dialogo = await screen.findByRole("dialog");
    await waitFor(() => expect(dialogo).toContainElement(document.activeElement as HTMLElement));
    fireEvent.keyDown(document.activeElement ?? dialogo, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(abridor).toHaveFocus());
  });

  it("Tab e Shift+Tab não deixam o foco sair da central aberta", async () => {
    renderizar(true);
    const dialogo = await screen.findByRole("dialog");
    await waitFor(() => expect(dialogo).toContainElement(document.activeElement as HTMLElement));

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab" });
    expect(dialogo).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab", shiftKey: true });
    expect(dialogo).toContainElement(document.activeElement as HTMLElement);
  });

  it("Enter confirma o lançamento rápido; Enter repetido em voo não lança duas vezes", async () => {
    renderizar(true);
    const campo = await screen.findByRole("combobox");
    fireEvent.change(campo, { target: { value: "120 mercado" } });
    await screen.findByText(/Lançar R\$\s?120,00/);

    fireEvent.keyDown(campo, { key: "Enter" });
    fireEvent.keyDown(campo, { key: "Enter" });

    await waitFor(() => expect(resolverAvulso).not.toBeNull());
    const criacoes = vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === "avulso_criar");
    expect(criacoes).toHaveLength(1);

    await act(async () => resolverAvulso?.({ ok: true }));
    await waitFor(() => expect(screen.getByTestId("estado")).toHaveTextContent("fechado"));
  });

  it("dois cliques seguidos em exportar relatório do mês mandam um só comando relatorio_exportar_mes", async () => {
    const resolver = { executar: undefined as (() => void) | undefined };
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case "scan_list_years":
          return ["2026"];
        case "scan_list_months":
          return ["SET"];
        case "scan_month":
          return [contaComEncargo];
        case "seguranca_read":
          return { ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null };
        case "relatorio_exportar_mes":
          return new Promise((resolve) => {
            resolver.executar = () => resolve({ ok: true, cancelado: false, caminho: "C:/relatorio.txt" });
          });
        default:
          return [];
      }
    });

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <CommandBarModal open={true} onOpenChange={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const item = await screen.findByText("Exportar relatório do mês");
    fireEvent.click(item);
    fireEvent.click(item);

    await waitFor(() => {
      expect(vi.mocked(invokeCommand)).toHaveBeenCalledWith("relatorio_exportar_mes", expect.anything());
    });
    const chamadas = vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === "relatorio_exportar_mes");
    expect(chamadas).toHaveLength(1);

    resolver.executar?.();
  });

  it("abrirPastaDoMes com resultado ok: false exibe toast.error e mantém a central aberta", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "pasta_abrir_mes") return { ok: false, erro: "Pasta do mês não existe no disco.", nivel: null };
      return [];
    });

    try {
      renderizar(true);
      const item = await screen.findByText("Abrir pasta do mês");
      fireEvent.click(item);

      await waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith(
          "Pasta do mês não existe no disco.",
          expect.objectContaining({ duration: Infinity, closeButton: true }),
        ),
      );
      expect(screen.getByTestId("estado")).toHaveTextContent("aberto");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("abrirPastaDoMes quando pasta_abrir_mes rejeita exibe toast.error e mantém a central aberta", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "pasta_abrir_mes") throw new Error("falha no explorer");
      return [];
    });

    try {
      renderizar(true);
      const item = await screen.findByText("Abrir pasta do mês");
      fireEvent.click(item);

      await waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringMatching(/Não foi possível abrir a pasta do mês.*falha no explorer/),
          expect.objectContaining({ duration: Infinity, closeButton: true }),
        ),
      );
      expect(screen.getByTestId("estado")).toHaveTextContent("aberto");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("abrirPastaDoMes aguarda mutateAsync e fecha apenas no sucesso, sem duplo disparo", async () => {
    let resolverPasta!: (v: unknown) => void;
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "pasta_abrir_mes") {
        return new Promise((resolve) => {
          resolverPasta = resolve;
        });
      }
      return [];
    });

    renderizar(true);
    const item = await screen.findByText("Abrir pasta do mês");
    fireEvent.click(item);
    fireEvent.click(item);

    await waitFor(() => expect(resolverPasta).toBeDefined());
    expect(vi.mocked(invokeCommand).mock.calls.filter(([c]) => c === "pasta_abrir_mes")).toHaveLength(1);
    expect(screen.getByTestId("estado")).toHaveTextContent("aberto");

    await act(async () => {
      resolverPasta({ ok: true, erro: null, nivel: "mes" });
    });
    await waitFor(() => expect(screen.getByTestId("estado")).toHaveTextContent("fechado"));
  });

  it("fazerBackupAgora possui trava contra clique duplo rápido e envia apenas uma requisição", async () => {
    let resolverBackup!: (v: unknown) => void;
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "backup_status") return { configurado: true, pastaDestino: "/backups" };
      if (cmd === "backup_executar") {
        return new Promise((resolve) => {
          resolverBackup = resolve;
        });
      }
      return [];
    });

    renderizar(true);
    const item = await screen.findByText("Fazer backup agora");
    fireEvent.click(item);
    fireEvent.click(item);

    await waitFor(() => expect(resolverBackup).toBeDefined());
    const chamadas = vi.mocked(invokeCommand).mock.calls.filter(([c]) => c === "backup_executar");
    expect(chamadas).toHaveLength(1);

    await act(async () => {
      resolverBackup({ ok: true });
    });
  });

  it("fazerBackupAgora usa avisarErro com duration: Infinity e closeButton em caso de falha", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "backup_status") return { configurado: true, pastaDestino: "/backups" };
      if (cmd === "backup_executar") throw new Error("disco cheio");
      return [];
    });

    try {
      renderizar(true);
      const item = await screen.findByText("Fazer backup agora");
      fireEvent.click(item);

      await waitFor(() => {
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringMatching(/disco cheio/),
          expect.objectContaining({ duration: Infinity, closeButton: true }),
        );
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("(B2-CASCA-7) bloqueia «Fazer backup agora» quando outro backup já está em andamento via useBackupEmAndamento", async () => {
    let resolverExterno!: (v: unknown) => void;
    let chamadasBackup = 0;
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "backup_status") return { configurado: true, pastaDestino: "/backups" };
      if (cmd === "backup_executar") {
        chamadasBackup += 1;
        return new Promise((resolve) => {
          resolverExterno = resolve;
        });
      }
      return [];
    });

    function GatilhoExterno() {
      const executar = useBackupExecutar();
      return (
        <button type="button" onClick={() => executar.mutate()}>
          Backup externo
        </button>
      );
    }

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <GatilhoExterno />
          <Tela abertoInicial={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Backup externo" }));
    await waitFor(() => expect(chamadasBackup).toBe(1));

    fireEvent.click(screen.getByRole("button", { name: "Lançar avulso" }));
    const item = await screen.findByText("Fazer backup agora");
    fireEvent.click(item);
    await act(async () => {});

    expect(chamadasBackup).toBe(1);
    await act(async () => {
      resolverExterno({ configurado: true });
    });
  });

  it("(B2-CASCA-8) confirmarLancamento usa mensagemDeErro quando avulso_criar rejeita com Error ou objeto", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    try {
      vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
        if (cmd === "scan_list_years") return ["2026"];
        if (cmd === "scan_list_months") return ["SET"];
        if (cmd === "scan_month") return [contaComEncargo];
        if (cmd === "avulso_criar") throw new Error("banco bloqueado");
        return [];
      });

      renderizar(true);
      const campo = await screen.findByRole("combobox");
      fireEvent.change(campo, { target: { value: "120 mercado" } });
      await screen.findByText(/Lançar R\$\s?120,00/);
      fireEvent.keyDown(campo, { key: "Enter" });

      await waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith(
          "Não foi possível lançar o avulso: banco bloqueado",
          expect.objectContaining({ duration: Infinity, closeButton: true }),
        ),
      );

      errorSpy.mockClear();
      vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
        if (cmd === "scan_list_years") return ["2026"];
        if (cmd === "scan_list_months") return ["SET"];
        if (cmd === "scan_month") return [contaComEncargo];
        if (cmd === "avulso_criar") throw { mensagem: "disco cheio" };
        return [];
      });

      fireEvent.keyDown(campo, { key: "Enter" });
      await waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith(
          "Não foi possível lançar o avulso: disco cheio",
          expect.objectContaining({ duration: Infinity, closeButton: true }),
        ),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("INT-CSC-P1: digitar \"gás\" ou \"120 mercado\" não exibe \"Nenhum resultado.\"", async () => {
    renderizar(true);
    const campo = await screen.findByRole("combobox");

    fireEvent.change(campo, { target: { value: "gás" } });
    await screen.findByText("Gás");
    expect(screen.queryByText("Nenhum resultado.")).not.toBeInTheDocument();

    fireEvent.change(campo, { target: { value: "120 mercado" } });
    await screen.findByText(/Lançar R\$\s?120,00/);
    expect(screen.queryByText("Nenhum resultado.")).not.toBeInTheDocument();
  });

  it("INT-CSC-P1: com scan_month pendente anuncia \"Carregando contas…\" no role=\"status\" e em rejeição exibe role=\"alert\"", async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return new Promise(() => {});
      return [];
    });

    const { unmount } = renderizar(true);
    const campo = await screen.findByRole("combobox");
    fireEvent.change(campo, { target: { value: "gás" } });

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Carregando contas…"));
    expect(screen.queryByText("Nenhum resultado.")).not.toBeInTheDocument();
    unmount();

    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") throw new Error("erro ao ler mês");
      return [];
    });

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <Tela abertoInicial={true} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const campoErro = await screen.findByRole("combobox");
    fireEvent.change(campoErro, { target: { value: "gás" } });

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum resultado.")).not.toBeInTheDocument();
  });

  it("INT-CSC-P2: itens em voo expõem aria-disabled=\"true\" e texto de estado", async () => {
    let resolverBackup!: (v: unknown) => void;
    let resolverPasta!: (v: unknown) => void;
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "backup_status") return { configurado: true, pastaDestino: "/backups" };
      if (cmd === "backup_executar") {
        return new Promise((resolve) => {
          resolverBackup = resolve;
        });
      }
      if (cmd === "pasta_abrir_mes") {
        return new Promise((resolve) => {
          resolverPasta = resolve;
        });
      }
      if (cmd === "avulso_criar") {
        return new Promise((resolve) => {
          resolverAvulso = resolve;
        });
      }
      return [];
    });

    function GatilhoBackup() {
      const executar = useBackupExecutar();
      return (
        <button type="button" onClick={() => executar.mutate()}>
          Iniciar backup
        </button>
      );
    }

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <MemoryRouter>
          <GatilhoBackup />
          <Tela abertoInicial={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Iniciar backup" }));
    await waitFor(() => expect(resolverBackup).toBeDefined());

    fireEvent.click(screen.getByRole("button", { name: "Lançar avulso" }));
    const itemBackup = (await screen.findByText("Fazer backup agora")).closest("[cmdk-item]") as HTMLElement;
    expect(itemBackup).toHaveAttribute("aria-disabled", "true");

    const itemPasta = (await screen.findByText("Abrir pasta do mês")).closest("[cmdk-item]") as HTMLElement;
    fireEvent.click(itemPasta);
    await waitFor(() => expect(resolverPasta).toBeDefined());
    await waitFor(() => {
      const emVoo = screen.getByText("Abrindo pasta…").closest("[cmdk-item]") as HTMLElement;
      expect(emVoo).toHaveAttribute("aria-disabled", "true");
    });

    const campo = screen.getByRole("combobox");
    fireEvent.change(campo, { target: { value: "120 mercado" } });
    await screen.findByText(/Lançar R\$\s?120,00/);
    fireEvent.keyDown(campo, { key: "Enter" });
    await waitFor(() => expect(resolverAvulso).not.toBeNull());
    await waitFor(() => {
      const lancandoItem = screen.getByText("Lançando…").closest("[cmdk-item]") as HTMLElement;
      expect(lancandoItem).toHaveAttribute("aria-disabled", "true");
    });

    await act(async () => {
      resolverBackup({ ok: true });
      resolverPasta({ ok: false, erro: "cancelado", nivel: null });
      resolverAvulso?.({ ok: true });
    });
  });

  it("INT-CSC-P3: combobox e listbox têm nomes em português, ícone decorativo e Ctrl+K sem preventDefault no cmdk", async () => {
    renderizar(true);
    const combobox = await screen.findByRole("combobox", { name: "Central de Comandos" });
    expect(screen.getByRole("listbox", { name: "Comandos e contas" })).toBeInTheDocument();

    const wrapper = combobox.closest('[data-slot="command-input-wrapper"]');
    expect(wrapper?.querySelector("svg")).toHaveAttribute("aria-hidden", "true");

    const evCtrlK = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    combobox.dispatchEvent(evCtrlK);
    expect(evCtrlK.defaultPrevented).toBe(false);
  });

  it("(Proposta B) CommandBarModal oculta botão X, exibe badge ESC no input e usa max-h-96 na lista", async () => {
    renderizar(true);
    const combobox = await screen.findByRole("combobox", { name: "Central de Comandos" });
    expect(screen.queryByRole("button", { name: "Fechar janela" })).not.toBeInTheDocument();

    const wrapper = combobox.closest('[data-slot="command-input-wrapper"]');
    expect(wrapper?.querySelector("kbd")).toHaveTextContent("ESC");

    const lista = screen.getByRole("listbox", { name: "Comandos e contas" });
    expect(lista.className).toContain("max-h-96");
  });

  it("INT-CSC-P14: exportar com PIN ativo foca campo PIN sem corrida e Esc no PIN devolve foco ao abridor", async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "seguranca_read") {
        return {
          ativo: true,
          exportarPedePin: true,
          minutosAutoTrava: 10,
          limiteAtivo: true,
          recuperacaoAtiva: false,
          bloqueadoSegundos: null,
        };
      }
      return [];
    });

    renderizar(false);
    const abridor = screen.getByRole("button", { name: "Lançar avulso" });
    abridor.focus();
    fireEvent.click(abridor);

    const itemExportar = await screen.findByText("Exportar relatório do mês");
    const aoFocarAbridor = vi.fn();
    abridor.addEventListener("focus", aoFocarAbridor);
    fireEvent.click(itemExportar);

    const campoPin = await screen.findByLabelText("PIN");
    await waitFor(() => expect(campoPin).toHaveFocus());
    expect(aoFocarAbridor).not.toHaveBeenCalled();

    fireEvent.keyDown(campoPin, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("PIN")).not.toBeInTheDocument());
    await waitFor(() => expect(abridor).toHaveFocus());
    expect(aoFocarAbridor).toHaveBeenCalledTimes(1);
    abridor.removeEventListener("focus", aoFocarAbridor);
  });

  it("REV-REACT-1: sob StrictMode preserva retorno de foco ao abridor após PIN e cancela timer no unmount", async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "seguranca_read") {
        return {
          ativo: true,
          exportarPedePin: true,
          minutosAutoTrava: 10,
          limiteAtivo: true,
          recuperacaoAtiva: false,
          bloqueadoSegundos: null,
        };
      }
      return [];
    });

    function CascaStrict() {
      const [aberto, setAberto] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAberto(true)}>
            Central de Comandos
          </button>
          <CommandBarModal open={aberto} onOpenChange={setAberto} />
        </>
      );
    }

    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
    try {
      const { unmount } = render(
        <StrictMode>
          <QueryClientProvider client={criarQueryClient()}>
            <MemoryRouter>
              <CascaStrict />
            </MemoryRouter>
          </QueryClientProvider>
        </StrictMode>,
      );

      const trigger = screen.getByRole("button", { name: /Central de Comandos/i });
      trigger.focus();
      fireEvent.click(trigger);

      const itemExportar = await screen.findByText("Exportar relatório do mês");
      fireEvent.click(itemExportar);

      const campoPin = await screen.findByLabelText("PIN");
      await waitFor(() => expect(campoPin).toHaveFocus());

      setTimeoutSpy.mockClear();
      clearTimeoutSpy.mockClear();
      fireEvent.keyDown(campoPin, { key: "Escape" });
      await waitFor(() => expect(screen.queryByLabelText("PIN")).not.toBeInTheDocument());
      await waitFor(() => expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 0));

      unmount();
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
    }
  });

  it("busca de contas normaliza acentos ('gas' encontra 'Gás')", async () => {
    renderizar(true);
    const campo = await screen.findByRole("combobox");
    fireEvent.change(campo, { target: { value: "gas" } });

    expect(await screen.findByText("Gás")).toBeInTheDocument();
  });

  it("B-CSC-1: exibe 'Fazer backup agora' mesmo quando configurado === false e omite quando backup_status falha", async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "backup_status") return { configurado: false, destino: "C:/Backups", ultimoBackup: null };
      return [];
    });

    const { unmount } = renderizar(true);
    expect(await screen.findByText("Fazer backup agora")).toBeInTheDocument();
    unmount();

    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "backup_status") throw new Error("erro ao ler backup");
      return [];
    });

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <Tela abertoInicial={true} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("Abrir pasta do mês");
    expect(screen.queryByText("Fazer backup agora")).not.toBeInTheDocument();
  });

  it("B-CSC-2: inclui Carteira e Calculadoras no grupo Navegar", async () => {
    renderizar(true);
    await screen.findByRole("dialog");

    expect(screen.getByText("Carteira")).toBeInTheDocument();
    expect(screen.getByText("Calculadoras")).toBeInTheDocument();
  });

  it("K1 Spotlight: tokens visuais (max-w-container-busca, bg-bg-window, h-13), ghost text, destaque esmeralda e autocomplete por Tab", async () => {
    renderizar(true);
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo.className).toContain("max-w-container-busca");
    expect(dialogo.className).toContain("bg-bg-window");
    expect(dialogo.className).toContain("border-hairline-strong");

    const campo = screen.getByRole("combobox");
    const wrapper = campo.closest('[data-slot="command-input-wrapper"]')!;
    expect(wrapper.className).toContain("h-13");

    // Digitar prefixo sem acento encontra com acento, destaca prefixo e mostra ghost text
    fireEvent.change(campo, { target: { value: "ex" } });
    const itemExtrato = await screen.findByText((_c, el) => el?.tagName === "SPAN" && el.textContent === "Extrato");
    const destaque = itemExtrato.querySelector(".text-esmeralda-fg");
    expect(destaque).toHaveTextContent("Ex");

    // Ghost text sugere "trato" e Tab completa para "Extrato"
    const ghostLayer = wrapper.querySelector('[aria-hidden="true"].pointer-events-none');
    expect(ghostLayer).toHaveTextContent("extrato");

    fireEvent.keyDown(campo, { key: "Tab" });
    expect(campo).toHaveValue("Extrato");

    // Prioridade: quem começa com as letras digitadas vem antes de início de palavra
    fireEvent.change(campo, { target: { value: "ca" } });
    const itens = screen.getAllByRole("option");
    const rotulos = itens.map((el) => el.textContent ?? "");
    const idxCarteira = rotulos.findIndex((t) => t.startsWith("Carteira"));
    const idxCalculadoras = rotulos.findIndex((t) => t.startsWith("Calculadoras"));
    expect(idxCarteira).toBeGreaterThanOrEqual(0);
    expect(idxCalculadoras).toBeGreaterThanOrEqual(0);
  });

  it("fechado não registra focusin global nem dispara scan/backup, e reflete exportarPedePin atualizado", async () => {
    const addListenerSpy = vi.spyOn(document, "addEventListener");
    const implOriginal = vi.mocked(invokeCommand).getMockImplementation();
    const chamadas: string[] = [];
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string) => {
      chamadas.push(cmd);
      if (cmd === "scan_list_years") return ["2026"];
      if (cmd === "scan_list_months") return ["SET"];
      if (cmd === "scan_month") return [contaComEncargo];
      if (cmd === "seguranca_read") {
        return {
          ativo: true,
          exportarPedePin: false,
          minutosAutoTrava: 10,
          limiteAtivo: true,
          recuperacaoAtiva: false,
          bloqueadoSegundos: null,
        };
      }
      return [];
    });

    try {
      const qc = criarQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CommandBarModal open={false} onOpenChange={() => {}} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      expect(addListenerSpy.mock.calls.some(([tipo]) => tipo === "focusin")).toBe(false);
      expect(chamadas).not.toContain("scan_list_years");
      expect(chamadas).not.toContain("scan_month");
      expect(chamadas).not.toContain("backup_status");

      // Abre e espera carregar com exportarPedePin = false; depois atualiza o cache para true
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <CommandBarModal open={true} onOpenChange={() => {}} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const itemExportar = await screen.findByText("Exportar relatório do mês");
      act(() => {
        qc.setQueryData(["seguranca"], {
          ativo: true,
          exportarPedePin: true,
          minutosAutoTrava: 10,
          limiteAtivo: true,
          recuperacaoAtiva: false,
          bloqueadoSegundos: null,
        });
      });

      fireEvent.click(itemExportar);
      expect(await screen.findByLabelText("PIN")).toBeInTheDocument();
    } finally {
      addListenerSpy.mockRestore();
      if (implOriginal) vi.mocked(invokeCommand).mockImplementation(implOriginal);
    }
  });
});
