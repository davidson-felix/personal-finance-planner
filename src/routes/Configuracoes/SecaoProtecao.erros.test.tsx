import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CODIGOS_ERRO_PROTECAO, type CodigoErroProtecao } from "@/types/protecao";
import { chamadasDe, copiasClarasExemplo, ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { ativarComTeclado, assentar, montarSecaoProtecao } from "@/test/protecaoRender";
import { SecaoProtecao } from "./SecaoProtecao";

/* Erro da §6.3 do: fica na linha, com o botão certo, até ser fechado (T-UX15, T-UX16). */

const { toastMock } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder } = await import("@/test/protecaoIpc");
  return {
    ...original,
    invokeCommand: responder,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      responder(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

beforeEach(() => {
  reiniciarIpc();
  toastMock.error.mockReset();
});

const BOTAO_DO_CODIGO: Partial<Record<CodigoErroProtecao, string>> = {
  PIN_NAO_CONFIGURADO: "Definir PIN",
  SEM_BACKUP_RECENTE: "Ir para Backup cifrado",
  PASTA_SINCRONIZADA_ALERTA: "Verificar agora",
};

async function ligarCamadaComErro(codigo: CodigoErroProtecao) {
  ipc.falharCom = { codigo, mensagem: `Mensagem pronta de ${codigo}.` };
  montarSecaoProtecao("basico");
  await assentar();
  const chave = screen.getByRole("switch", { name: "Esconder valores" });
  act(() => chave.focus());
  await act(async () => ativarComTeclado(chave));
  await assentar();
}

describe("SecaoProtecao: erros na linha", () => {
  it.each(CODIGOS_ERRO_PROTECAO.filter((c) => c !== "OPERACAO_EM_ANDAMENTO"))(
    "T-UX15 · %s: mensagem do Rust no alerta da linha, botão certo e Fechar",
    async (codigo) => {
      await ligarCamadaComErro(codigo);

      const alerta = screen.getByRole("alert");
      expect(alerta).toHaveTextContent(`Mensagem pronta de ${codigo}.`);
      const linhaErro = alerta.parentElement as HTMLElement;
      const botoes = Array.from(linhaErro.querySelectorAll("button")).map((b) => b.textContent);
      const esperado = BOTAO_DO_CODIGO[codigo];
      expect(botoes).toEqual(esperado ? [esperado, "Fechar"] : ["Fechar"]);
      expect(screen.getByRole("switch", { name: "Esconder valores" })).toHaveAttribute("aria-checked", "false");
      expect(toastMock.error).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("switch", { name: "Esconder valores" }));
    },
  );

  it("T-UX15: «Definir PIN» leva o foco ao título de Bloqueio", async () => {
    await ligarCamadaComErro("PIN_NAO_CONFIGURADO");

    fireEvent.click(screen.getByRole("button", { name: "Definir PIN" }));

    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Bloqueio" }));
  });

  it("T-UX16: operação em andamento é aviso neutro: status, sem alerta", async () => {
    await ligarCamadaComErro("OPERACAO_EM_ANDAMENTO");

    expect(screen.queryByRole("alert")).toBeNull();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Mensagem pronta de OPERACAO_EM_ANDAMENTO.");
    expect(status.className).not.toContain("text-negative");
  });

  it("o erro some quando a pessoa tenta de novo e dá certo", async () => {
    await ligarCamadaComErro("ERRO_INTERNO");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    ipc.falharCom = null;

    await act(async () => ativarComTeclado(screen.getByRole("switch", { name: "Esconder valores" })));
    await assentar();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("switch", { name: "Esconder valores" })).toHaveAttribute("aria-checked", "true");
  });

  it("clique duplo em ligar camada manda apenas uma chamada", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = false;
    });
    montarSecaoProtecao("basico");
    await assentar();

    const chave = screen.getByRole("switch", { name: "Esconder valores" });
    ipc.segurarProximo = true;
    fireEvent.click(chave);
    fireEvent.click(chave);
    await act(async () => ipc.soltar?.());
    await assentar();

    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(1);
  });

  it("rejeicao do Rust ao ligar camada mostra o erro na linha", async () => {
    reiniciarIpc((s) => {
      s.modoPrivacidade.ativo = false;
    });
    ipc.falharCom = { codigo: "ERRO_INTERNO", mensagem: "Falha ao ligar camada." };
    montarSecaoProtecao("basico");
    await assentar();

    const chave = screen.getByRole("switch", { name: "Esconder valores" });
    await act(async () => fireEvent.click(chave));
    await assentar();

    expect(screen.getByRole("alert")).toHaveTextContent("Falha ao ligar camada.");
  });

  it("B-CFG-1: parte basico oferece apenas os minutos aceitos pelo Rust (1, 5, 15)", async () => {
    reiniciarIpc((s) => {
      s.bloqueioInatividade.ativo = true;
      s.bloqueioInatividade.minutos = 5;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoProtecao parte="basico" />
      </QueryClientProvider>,
    );
    await assentar();

    const select = screen.getByLabelText("Minutos até trancar") as HTMLSelectElement;
    const opcoes = Array.from(select.options).map((o) => o.value);
    expect(opcoes).toEqual(["1", "5", "15"]);
  });

  it("B-CFG-5: parte basico exibe FalhaLeitura quando protecao_status falha", async () => {
    ipc.falharStatus = { codigo: "ERRO_INTERNO", mensagem: "Falha ao ler." };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoProtecao parte="basico" />
      </QueryClientProvider>,
    );
    await assentar();

    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("B-CFG-5 + D-CFG-5: parte avancado não inventa 5 cópias em erro e abre ModalApagarCopiasClaras ao clicar", async () => {
    reiniciarIpc();
    ipc.copiasClaras = { ...copiasClarasExemplo(), totalArquivos: 2 };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoProtecao parte="avancado" />
      </QueryClientProvider>,
    );
    await assentar();

    expect(screen.queryByText("Apagar 5 cópias")).toBeNull();
    const botao = screen.getByRole("button", { name: /Apagar 2 cópias/i });
    fireEvent.click(botao);
    await assentar();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("B2-CFG-10: parte avancado exibe FalhaLeitura e Tentar de novo quando protecao_copias_claras_listar falha", async () => {
    reiniciarIpc();
    ipc.falharCom = { codigo: "ERRO_INTERNO", mensagem: "Falha ao listar cópias." };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SecaoProtecao parte="avancado" />
      </QueryClientProvider>,
    );
    await assentar();

    const linha = screen.getByText("Cópias sem cifra").closest(".row") as HTMLElement;
    expect(within(linha).getByRole("alert")).toBeInTheDocument();
    const tentar = within(linha).getByRole("button", { name: "Tentar de novo" });

    ipc.falharCom = null;
    ipc.copiasClaras = { ...copiasClarasExemplo(), totalArquivos: 3 };
    fireEvent.click(tentar);
    await assentar();

    expect(within(linha).queryByRole("alert")).toBeNull();
    expect(within(linha).getByRole("button", { name: "Apagar 3 cópias" })).toBeEnabled();
  });
});
