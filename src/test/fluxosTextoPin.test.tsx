import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { SecaoBancoDados } from "@/routes/Configuracoes/SecaoBancoDados";
import { MaisAcoesAnotacoes, MaisAcoesContas } from "@/routes/Extrato/MenuMaisAcoes";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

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
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function criarQueryClient(seguranca = { ativo: true, exportarPedePin: true }) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  qc.setQueryData(["seguranca"], {
    ativo: seguranca.ativo,
    exportarPedePin: seguranca.exportarPedePin,
    minutosAutoTrava: 10,
    limiteAtivo: true,
    recuperacaoAtiva: false,
    bloqueadoSegundos: null,
  });
  return qc;
}

describe("P5b - Fluxos de texto com PIN ao exportar", () => {
  describe("SecaoBancoDados", () => {
    it("pede o PIN quando ativo e envia pin no comando dados_exportar_csv", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "dados_exportar_csv") {
          return Promise.resolve({ ok: true, cancelado: false, pasta: "C:/export", arquivos: 10 });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <SecaoBancoDados parte="avancado" />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

      const campo = screen.getByLabelText("PIN");
      await user.type(campo, "9999");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("dados_exportar_csv", { pin: "9999" });
      });
    });

    it("não pede o PIN quando exportarPedePin é falso", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "dados_exportar_csv") {
          return Promise.resolve({ ok: true, cancelado: false, pasta: "C:/export", arquivos: 10 });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: false });
      render(
        <QueryClientProvider client={qc}>
          <SecaoBancoDados parte="avancado" />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
      expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("dados_exportar_csv", { pin: undefined });
      });
    });

    it("se o Rust recusar por PIN incorreto, o diálogo reabre com a mensagem", async () => {
      const user = userEvent.setup();
      let chamada = 0;
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "dados_exportar_csv") {
          chamada++;
          if (chamada === 1) return Promise.reject("PIN incorreto. Digite de novo.");
          return Promise.resolve({ ok: true, cancelado: false, pasta: "C:/export", arquivos: 10 });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <SecaoBancoDados parte="avancado" />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
      const campo = await screen.findByLabelText("PIN");
      await user.type(campo, "1111");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");
    });
  });

  describe("⋯ das Contas (MaisAcoesContas)", () => {
    it("pede o PIN quando ativo e envia pin no comando relatorio_exportar_mes", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "extracao_status") return Promise.resolve({ ok: true });
        if (cmd === "relatorio_exportar_mes") {
          return Promise.resolve({ ok: true, cancelado: false, caminho: "C:/relatorio.csv" });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <MaisAcoesContas
            ano="2026"
            mes="OUT"
            contas={[]}
            hoje={new Date("2026-10-21")}
          />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      await user.click(await screen.findByRole("menuitem", { name: /^Exportar planilha \(\.csv\)/ }));

      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

      const campo = screen.getByLabelText("PIN");
      await user.type(campo, "1234");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("relatorio_exportar_mes", {
          ano: "2026",
          mes: "OUT",
          formato: "csv",
          pin: "1234",
        });
      });
    });

    it("não pede o PIN quando desativado", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "extracao_status") return Promise.resolve({ ok: true });
        if (cmd === "relatorio_exportar_mes") {
          return Promise.resolve({ ok: true, cancelado: false, caminho: "C:/relatorio.csv" });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: false });
      render(
        <QueryClientProvider client={qc}>
          <MaisAcoesContas
            ano="2026"
            mes="OUT"
            contas={[]}
            hoje={new Date("2026-10-21")}
          />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      await user.click(await screen.findByRole("menuitem", { name: /^Exportar planilha \(\.csv\)/ }));

      expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("relatorio_exportar_mes", {
          ano: "2026",
          mes: "OUT",
          formato: "csv",
          pin: undefined,
        });
      });
    });

    it("dois cliques seguidos em exportar mandam um só comando relatorio_exportar_mes", async () => {
      const user = userEvent.setup();
      const resolver = { executar: undefined as (() => void) | undefined };
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "extracao_status") return Promise.resolve({ ok: true });
        if (cmd === "relatorio_exportar_mes") {
          return new Promise((resolve) => {
            resolver.executar = () => resolve({ ok: true, cancelado: false, caminho: "C:/relatorio.csv" });
          });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: false });
      render(
        <QueryClientProvider client={qc}>
          <MaisAcoesContas
            ano="2026"
            mes="OUT"
            contas={[]}
            hoje={new Date("2026-10-21")}
          />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Mais ações" }));
      const itemExportar = await screen.findByRole("menuitem", { name: /^Exportar planilha \(\.csv\)/ });
      act(() => {
        itemExportar.click();
        itemExportar.click();
      });

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("relatorio_exportar_mes", expect.anything());
      });
      const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "relatorio_exportar_mes");
      expect(chamadas).toHaveLength(1);

      resolver.executar?.();
    });
  });

  describe("⋯ das Anotações (MaisAcoesAnotacoes)", () => {
    it("pede o PIN quando ativo e envia pin no comando anotacoes_exportar_markdown", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-10.md",
            doc: {
              competencia: { ano: "2026", mes: "10" },
              pendentes: 0,
              ordemLeitura: [],
              itens: [],
              livre: "",
            },
            outros: [],
          });
        }
        if (cmd === "anotacoes_exportar_markdown") {
          return Promise.resolve({ ok: true, cancelado: false, erro: null });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <MaisAcoesAnotacoes />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "Mais ações" }));
      await user.click(await screen.findByRole("menuitem", { name: /^Exportar \(\.md\)/ }));

      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

      const campo = screen.getByLabelText("PIN");
      await user.type(campo, "5678");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_exportar_markdown", { pin: "5678" });
      });
    });

    it("não pede o PIN quando desativado", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: false, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-10.md",
            doc: {
              competencia: { ano: "2026", mes: "10" },
              pendentes: 0,
              ordemLeitura: [],
              itens: [],
              livre: "",
            },
            outros: [],
          });
        }
        if (cmd === "anotacoes_exportar_markdown") {
          return Promise.resolve({ ok: true, cancelado: false, erro: null });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: false, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <MaisAcoesAnotacoes />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "Mais ações" }));
      await user.click(await screen.findByRole("menuitem", { name: /^Exportar \(\.md\)/ }));

      expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_exportar_markdown", { pin: undefined });
      });
    });

    it("dois cliques seguidos em exportar mandam um só comando anotacoes_exportar_markdown", async () => {
      const user = userEvent.setup();
      const resolver = { executar: undefined as (() => void) | undefined };
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "anotacoes_ler") {
          return Promise.resolve({
            ok: true,
            semArquivo: false,
            caminho: "2026-10.md",
            doc: {
              competencia: { ano: "2026", mes: "10" },
              pendentes: 0,
              ordemLeitura: [],
              itens: [],
              livre: "",
            },
            outros: [],
          });
        }
        if (cmd === "anotacoes_exportar_markdown") {
          return new Promise((resolve) => {
            resolver.executar = () => resolve({ ok: true, cancelado: false, erro: null });
          });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: false });
      render(
        <QueryClientProvider client={qc}>
          <MaisAcoesAnotacoes />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "Mais ações" }));
      const itemExportar = await screen.findByRole("menuitem", { name: /^Exportar \(\.md\)/ });
      act(() => {
        itemExportar.click();
        itemExportar.click();
      });

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_exportar_markdown", expect.anything());
      });
      const chamadas = invokeCommandMock.mock.calls.filter(([cmd]) => cmd === "anotacoes_exportar_markdown");
      expect(chamadas).toHaveLength(1);

      resolver.executar?.();
    });
  });
});
