import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redefinirVarreduraParaTestes, useEscutaExtracaoHistorica } from "@/hooks/useHistorico";
import { SecaoImportacao } from "./SecaoImportacao";

const { invokeCommandMock, toastMock, eventosMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
  eventosMock: {} as Record<string, (evento: { payload: unknown }) => void>,
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((nome: string, cb: (evento: { payload: unknown }) => void) => {
    eventosMock[nome] = cb;
    return Promise.resolve(() => {});
  }),
}));

afterEach(() => {
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  redefinirVarreduraParaTestes();
});

function renderSecao(respostaImportacao: unknown) {
  invokeCommandMock.mockImplementation((comando: string) =>
    comando === "migracao_importar_json_legado" ? Promise.resolve(respostaImportacao) : Promise.resolve(false),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <SecaoImportacao parte="avancado" />
    </QueryClientProvider>,
  );
}

describe("SecaoImportacao", () => {
  it("não mostra aviso nenhum quando o diálogo da pasta é cancelado", async () => {
    renderSecao(null);

    fireEvent.click(screen.getByRole("button", { name: "Importar…" }));

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("migracao_importar_json_legado"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Importar…" })).toBeEnabled());
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("confirma a importação com toast de sucesso", async () => {
    renderSecao({ overridesMigrados: 2, avulsosMigrados: 1, metasOrcamentoMigradas: 3, avisos: [] });

    fireEvent.click(screen.getByRole("button", { name: "Importar…" }));

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Dados do app antigo importados.", { duration: 2000 }));
  });

  it("modo parte='avancado' renderiza controles simplificados de importação e varredura", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoImportacao parte="avancado" />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("button", { name: "Importar…" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Iniciar varredura em segundo plano" })).toBeInTheDocument();
  });

  it("falha de IPC na importação de JSON legado exibe toast de erro", async () => {
    invokeCommandMock.mockRejectedValue("falha de permissão no arquivo de migração");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoImportacao parte="avancado" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Importar…" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Não foi possível importar: falha de permissão no arquivo de migração",
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
  });

  it("trava de envio desabilita botão contra clique duplo durante a importação", async () => {
    let resolver: (val: unknown) => void = () => {};
    const promessa = new Promise((res) => {
      resolver = res;
    });
    invokeCommandMock.mockReturnValue(promessa);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoImportacao parte="avancado" />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "Importar…" });
    fireEvent.click(botao);

    await waitFor(() => {
      expect(botao).toHaveAttribute("aria-disabled", "true");
      expect(botao).toHaveAttribute("aria-busy", "true");
      expect(botao).toHaveTextContent("Importando…");
    });

    resolver(null);
    await waitFor(() => {
      expect(botao).not.toHaveAttribute("aria-disabled");
      expect(botao).not.toHaveAttribute("aria-busy");
    });
  });

  it("INT-CFG-C9/C10: varredura anuncia início e conclusão em role='status' polite e marca aria-busy no botão", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "extracao_historica_status") return Promise.resolve(false);
      if (comando === "iniciar_extracao_historica_background") return Promise.resolve(undefined);
      return Promise.resolve(null);
    });

    function ComEscuta() {
      useEscutaExtracaoHistorica();
      return <SecaoImportacao parte="avancado" />;
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ComEscuta />
      </QueryClientProvider>,
    );

    const botaoVarredura = screen.getByRole("button", { name: "Iniciar varredura em segundo plano" });
    fireEvent.click(botaoVarredura);

    await waitFor(() => {
      expect(botaoVarredura).toHaveAttribute("aria-disabled", "true");
      expect(botaoVarredura).toHaveAttribute("aria-busy", "true");
    });

    const regiaoStatus = screen.getByRole("status");
    expect(regiaoStatus).toHaveAttribute("aria-live", "polite");
    expect(regiaoStatus).toHaveTextContent("Preparando a fila…");

    act(() => {
      eventosMock["historico:progresso"]?.({
        payload: { processados: 3, total: 10, valorEncontradoCentavos: 0, arquivo: "f3.pdf" },
      });
    });
    const progressbar = screen.getByRole("progressbar", { name: "Progresso da varredura" });
    expect(progressbar.className).toContain("h-1.5");
    expect(progressbar.className).toContain("bg-surface-hover");
    const textoProgresso = screen.getByText("3/10 faturas processadas");
    expect(textoProgresso).toBeInTheDocument();
    expect(textoProgresso.parentElement?.className).toContain("flex-wrap");
    expect(regiaoStatus).not.toHaveTextContent("3/10");

    act(() => {
      eventosMock["historico:concluido"]?.({
        payload: {
          ok: true,
          arquivosProcessados: 10,
          materializacao: { contasGravadas: 4 },
        },
      });
    });

    await waitFor(() => {
      expect(regiaoStatus).toHaveTextContent("Última varredura: 10 faturas processadas (4 contas consolidadas).");
      expect(botaoVarredura).not.toHaveAttribute("aria-busy");
    });
  });
});
