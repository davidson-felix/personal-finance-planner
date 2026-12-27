import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { ModalResumoIA } from "@/routes/Configuracoes/ModalResumoIA";
import { ModalBackupCifrado } from "@/routes/Configuracoes/ModalBackupCifrado";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  return {
    ...original,
    invokeCommand: invokeCommandMock,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      invokeCommandMock(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});
vi.mock("sonner", () => ({ toast: toastMock }));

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

describe("P5c - Fluxos da Proteção com PIN ao exportar", () => {
  describe("ModalResumoIA", () => {
    it("com exportarPedePin ativo, pede o PIN e envia no comando protecao_resumo_ia_gravar", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "protecao_resumo_ia_previa") {
          return Promise.resolve({
            geradoEm: "2026-10-21T00:00:00Z",
            patrimonioTotalCentavosBrl: 100000,
            porClasse: [{ classe: "Ações", totalCentavosBrl: 100000, percentualBp: 10000 }],
            porDestino: [],
            metasProgresso: [],
          });
        }
        if (cmd === "protecao_resumo_ia_gravar") {
          return Promise.resolve({ sucesso: true, caminhoArquivo: "resumo.json", tamanhoBytes: 120 });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <ModalResumoIA
            aberto={true}
            jaLigada={false}
            idDoGatilho="gatilho"
            aoAbrirCarteira={vi.fn()}
            aoFechar={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "Ligar e gravar" }));
      expect(await screen.findByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

      const campoPin = screen.getByLabelText("PIN");
      await user.type(campoPin, "1234");
      await user.click(screen.getByRole("button", { name: "Exportar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("protecao_resumo_ia_gravar", { pin: "1234" });
      });
    });

    it("com exportarPedePin desativado, não abre diálogo de PIN e envia pin undefined", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "protecao_resumo_ia_previa") {
          return Promise.resolve({
            geradoEm: "2026-10-21T00:00:00Z",
            patrimonioTotalCentavosBrl: 100000,
            porClasse: [{ classe: "Ações", totalCentavosBrl: 100000, percentualBp: 10000 }],
            porDestino: [],
            metasProgresso: [],
          });
        }
        if (cmd === "protecao_resumo_ia_gravar") {
          return Promise.resolve({ sucesso: true, caminhoArquivo: "resumo.json", tamanhoBytes: 120 });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: false });
      render(
        <QueryClientProvider client={qc}>
          <ModalResumoIA
            aberto={true}
            jaLigada={false}
            idDoGatilho="gatilho"
            aoAbrirCarteira={vi.fn()}
            aoFechar={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "Ligar e gravar" }));
      expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("protecao_resumo_ia_gravar", { pin: undefined });
      });
    });
  });

  describe("ModalBackupCifrado", () => {
    it("com exportarPedePin ativo, exibe o campo PIN no próprio formulário e o envia", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "protecao_backup_cifrado_exportar") {
          return Promise.resolve({ nome: "backup.planbak", tamanhoBytes: 1000 });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <ModalBackupCifrado
            modo="exportar"
            idDoGatilho="gatilho"
            aoFechar={vi.fn()}
          />
        </QueryClientProvider>,
      );

      const campoFrase = await screen.findByLabelText("Frase");
      const campoRepetir = screen.getByLabelText("Repetir a frase");
      const campoPin = screen.getByLabelText("PIN");

      await user.type(campoFrase, "frase-longa-segura-1234");
      await user.type(campoRepetir, "frase-longa-segura-1234");
      await user.type(campoPin, "4321");

      await user.click(screen.getByRole("button", { name: "Exportar" }));

      await waitFor(() => {
        expect(invokeCommandMock).toHaveBeenCalledWith("protecao_backup_cifrado_exportar", {
          dados: {
            fraseSenha: "frase-longa-segura-1234",
            pin: "4321",
          },
        });
      });
    });

    it("com exportarPedePin desativado, o campo PIN não aparece no formulário", async () => {
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: false });
      render(
        <QueryClientProvider client={qc}>
          <ModalBackupCifrado
            modo="exportar"
            idDoGatilho="gatilho"
            aoFechar={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await screen.findByLabelText("Frase");
      expect(screen.queryByLabelText("PIN")).not.toBeInTheDocument();
    });

    it("exibe o erro PIN_INCORRETO no campo do PIN", async () => {
      const user = userEvent.setup();
      invokeCommandMock.mockImplementation((cmd) => {
        if (cmd === "seguranca_read") {
          return Promise.resolve({ ativo: true, exportarPedePin: true, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
        }
        if (cmd === "protecao_backup_cifrado_exportar") {
          return Promise.reject({ codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." });
        }
        return Promise.resolve();
      });

      const qc = criarQueryClient({ ativo: true, exportarPedePin: true });
      render(
        <QueryClientProvider client={qc}>
          <ModalBackupCifrado
            modo="exportar"
            idDoGatilho="gatilho"
            aoFechar={vi.fn()}
          />
        </QueryClientProvider>,
      );

      const campoFrase = await screen.findByLabelText("Frase");
      const campoRepetir = screen.getByLabelText("Repetir a frase");
      const campoPin = screen.getByLabelText("PIN");

      await user.type(campoFrase, "frase-longa-segura-1234");
      await user.type(campoRepetir, "frase-longa-segura-1234");
      await user.type(campoPin, "0000");

      await user.click(screen.getByRole("button", { name: "Exportar" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");
    });
  });
});
