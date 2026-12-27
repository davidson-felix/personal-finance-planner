import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SecaoBancoDados } from "./SecaoBancoDados";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

function criarQueryClient(segurancaSobrescrita: Record<string, unknown> = {}) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  qc.setQueryData(["seguranca"], {
    ativo: false,
    exportarPedePin: false,
    minutosAutoTrava: 10,
    limiteAtivo: true,
    recuperacaoAtiva: false,
    bloqueadoSegundos: null,
    ...segurancaSobrescrita,
  });
  return qc;
}

describe("SecaoBancoDados", () => {
  it("mostra a mensagem do backend quando não consegue abrir a pasta", async () => {
    invokeCommandMock.mockRejectedValue("não foi possível abrir a pasta do banco: acesso negado");
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <SecaoBancoDados parte="avancado" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Abrir pasta" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível abrir a pasta: não foi possível abrir a pasta do banco: acesso negado",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    expect(invokeCommandMock).toHaveBeenCalledWith("db_abrir_pasta");
  });

  it("exportar avisa quantos CSVs gravou e onde; cancelar não avisa nada", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: true, cancelado: false, pasta: "C:/dados/planejador-dados-x", arquivos: 32 });
    invokeCommandMock.mockResolvedValueOnce({ ok: false, cancelado: true, pasta: null, arquivos: 0 });
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <SecaoBancoDados parte="avancado" />
      </QueryClientProvider>,
    );
    const botao = screen.getByRole("button", { name: "Exportar CSV" });

    fireEvent.click(botao);
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("32 arquivos CSV exportados.", { duration: 2000 }),
    );
    expect(invokeCommandMock).toHaveBeenCalledWith("dados_exportar_csv", { pin: undefined });

    fireEvent.click(await screen.findByRole("button", { name: "Exportar CSV" }));
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    expect(toastMock.success).toHaveBeenCalledTimes(1);
  });

  function renderComExportacoes(...respostas: Array<() => Promise<unknown>>) {
    for (const r of respostas) invokeCommandMock.mockImplementationOnce(r);
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <SecaoBancoDados parte="avancado" />
      </QueryClientProvider>,
    );
  }

  async function exportar() {
    fireEvent.click(await screen.findByRole("button", { name: "Exportar CSV" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Exportar CSV" })).toBeEnabled());
  }

  it("exportação cancelada não mostra aviso nem 'Último export'", async () => {
    invokeCommandMock.mockReset();
    toastMock.success.mockReset();
    renderComExportacoes(() => Promise.resolve({ ok: false, cancelado: true, pasta: null, arquivos: 0 }));

    await exportar();

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("dados_exportar_csv", { pin: undefined }));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(screen.queryByText(/Último export/)).not.toBeInTheDocument();
  });

  it("exportação com erro mantém o último export válido na tela", async () => {
    invokeCommandMock.mockReset();
    toastMock.error.mockReset();
    renderComExportacoes(
      () => Promise.resolve({ ok: true, cancelado: false, pasta: "C:/dados/planejador-dados-x", arquivos: 32 }),
      () => Promise.reject("disco cheio"),
    );

    await exportar();
    const avisoExport = await screen.findByText("Último export: 32 arquivos em C:/dados/planejador-dados-x");
    expect(avisoExport).toBeInTheDocument();
    expect(avisoExport.className).toContain("wrap-anywhere");
    await exportar();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível exportar os dados: disco cheio",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    expect(screen.getByText("Último export: 32 arquivos em C:/dados/planejador-dados-x")).toBeInTheDocument();
  });

  it("exportação cancelada mantém o último export válido na tela", async () => {
    invokeCommandMock.mockReset();
    toastMock.success.mockReset();
    renderComExportacoes(
      () => Promise.resolve({ ok: true, cancelado: false, pasta: "C:/dados/planejador-dados-x", arquivos: 32 }),
      () => Promise.resolve({ ok: false, cancelado: true, pasta: null, arquivos: 0 }),
    );

    await exportar();
    const avisoExport = await screen.findByText("Último export: 32 arquivos em C:/dados/planejador-dados-x");
    expect(avisoExport).toBeInTheDocument();
    expect(avisoExport.className).toContain("wrap-anywhere");
    await exportar();

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Último export: 32 arquivos em C:/dados/planejador-dados-x")).toBeInTheDocument();
  });

  describe("com PIN ativo (exportarPedePin: true)", () => {
    it("abrir diálogo de PIN ao exportar e cancelar fecha sem chamar backend", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockReset();
      render(
        <QueryClientProvider client={criarQueryClient({ ativo: true, exportarPedePin: true })}>
          <SecaoBancoDados parte="avancado" />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Exportar CSV" }));

      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
      expect(invokeCommandMock).not.toHaveBeenCalledWith("dados_exportar_csv", expect.anything());

      await user.click(screen.getByRole("button", { name: "Cancelar" }));

      await waitFor(() => {
        expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
      });
      expect(invokeCommandMock).not.toHaveBeenCalledWith("dados_exportar_csv", expect.anything());
    });

    it("com PIN correto, envia o PIN ao backend e conclui exportação com sucesso", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockReset();
      toastMock.success.mockReset();
      invokeCommandMock.mockImplementation((comando: string) => {
        if (comando === "seguranca_read") {
          return Promise.resolve({
            ativo: true,
            exportarPedePin: true,
            minutosAutoTrava: 10,
            limiteAtivo: true,
            recuperacaoAtiva: false,
            bloqueadoSegundos: null,
          });
        }
        if (comando === "dados_exportar_csv") {
          return Promise.resolve({ ok: true, cancelado: false, pasta: "C:/dados/planejador", arquivos: 15 });
        }
        return Promise.reject(new Error(`comando inesperado: ${comando}`));
      });

      render(
        <QueryClientProvider client={criarQueryClient({ ativo: true, exportarPedePin: true })}>
          <SecaoBancoDados parte="avancado" />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

      const campoPin = screen.getByLabelText("PIN");
      await user.type(campoPin, "1234");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("dados_exportar_csv", { pin: "1234" });
      });
      await waitFor(() => {
        expect(toastMock.success).toHaveBeenCalledWith("15 arquivos CSV exportados.", { duration: 2000 });
      });
      expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
    });

    it("com PIN incorreto, exibe erro no alert e mantém diálogo aberto", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockReset();
      invokeCommandMock.mockImplementation((comando: string) => {
        if (comando === "seguranca_read") {
          return Promise.resolve({
            ativo: true,
            exportarPedePin: true,
            minutosAutoTrava: 10,
            limiteAtivo: true,
            recuperacaoAtiva: false,
            bloqueadoSegundos: null,
          });
        }
        if (comando === "dados_exportar_csv") {
          return Promise.reject(new Error("PIN incorreto. Digite de novo."));
        }
        return Promise.reject(new Error(`comando inesperado: ${comando}`));
      });

      render(
        <QueryClientProvider client={criarQueryClient({ ativo: true, exportarPedePin: true })}>
          <SecaoBancoDados parte="avancado" />
        </QueryClientProvider>,
      );

      await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

      const campoPin = screen.getByLabelText("PIN");
      await user.type(campoPin, "9999");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");
      expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
    });
  });

  it("INT-CFG-C1/C10: Exportar CSV usa o rótulo visível como nome acessível e sinaliza aria-busy em voo (assim como Abrir pasta)", async () => {
    invokeCommandMock.mockReset();
    let resolverPasta: () => void = () => {};
    let resolverCsv: (v: unknown) => void = () => {};
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "db_abrir_pasta") {
        return new Promise<void>((res) => {
          resolverPasta = res;
        });
      }
      if (comando === "dados_exportar_csv") {
        return new Promise((res) => {
          resolverCsv = res;
        });
      }
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <SecaoBancoDados parte="avancado" />
      </QueryClientProvider>,
    );

    const botaoCsv = screen.getByRole("button", { name: /^Exportar CSV$/ });
    expect(botaoCsv).not.toHaveAttribute("aria-label");
    expect(botaoCsv).not.toHaveAttribute("aria-busy");

    fireEvent.click(botaoCsv);
    await waitFor(() => {
      expect(botaoCsv).toHaveTextContent("Exportando…");
      expect(botaoCsv).toHaveAttribute("aria-disabled", "true");
      expect(botaoCsv).toHaveAttribute("aria-busy", "true");
    });
    resolverCsv({ ok: false, cancelado: true, pasta: null, arquivos: 0 });
    await waitFor(() => {
      expect(botaoCsv).toHaveTextContent("Exportar CSV");
      expect(botaoCsv).not.toHaveAttribute("aria-busy");
    });

    const botaoPasta = screen.getByRole("button", { name: "Abrir pasta" });
    fireEvent.click(botaoPasta);
    await waitFor(() => {
      expect(botaoPasta).toHaveAttribute("aria-disabled", "true");
      expect(botaoPasta).toHaveAttribute("aria-busy", "true");
    });
    resolverPasta();
    await waitFor(() => expect(botaoPasta).not.toHaveAttribute("aria-busy"));
  });
});
