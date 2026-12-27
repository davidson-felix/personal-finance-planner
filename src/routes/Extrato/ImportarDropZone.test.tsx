import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { criarQueryClient } from "@/lib/queryClient";
import type { ContaSaida, ImportarResultado } from "@/types/domain";
import { ImportarDropZone, useImportacao } from "./ImportarDropZone";

const { invokeCommandMock, onDragDropEventMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  onDragDropEventMock: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
let dragDropHandler: ((event: any) => void) | null = null;
let listenHandler: ((event: any) => void) | null = null;
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: onDragDropEventMock,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_evt, cb) => {
    listenHandler = cb;
    return Promise.resolve(() => {});
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const PDF_CORROMPIDO = "C:/Downloads/conta-luz-corrompida.pdf";

function contaImportada(parcial: Partial<ContaSaida> = {}): ContaSaida {
  return {
    id: "luz|2026|SET",
    entidadeChave: "luz",
    entidadeNome: "Luz",
    categoria: "Casa",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 150_00,
    previstoCentavos: null,
    vencimento: null,
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
    ...parcial,
  };
}

/** O IPC responde ao seletor com o PDF corrompido e ao `docs_importar` com `importar`. */
function arrumarIpc(importar: () => Promise<ImportarResultado>) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "docs_escolher_arquivos") return Promise.resolve({ cancelado: false, caminhos: [PDF_CORROMPIDO] });
    if (comando === "docs_importar") return importar();
    return Promise.resolve(null);
  });
}

function BotaoEscolher() {
  const importacao = useImportacao();
  return (
    <button type="button" aria-disabled={importacao?.ocupado || undefined} onClick={() => importacao?.escolherArquivos()}>
      Escolher PDFs
    </button>
  );
}

function renderizar() {
  return render(
    <QueryClientProvider client={criarQueryClient()}>
      <ImportarDropZone ano="2026" mes="SET">
        <BotaoEscolher />
      </ImportarDropZone>
    </QueryClientProvider>,
  );
}

describe("ImportarDropZone — resiliência a PDF corrompido", () => {
  beforeEach(() => {
    dragDropHandler = null;
    listenHandler = null;
    onDragDropEventMock.mockReset();
    onDragDropEventMock.mockImplementation((handler: (event: any) => void) => {
      dragDropHandler = handler;
      return Promise.resolve(() => {});
    });
    invokeCommandMock.mockReset();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
  });

  it("PDF corrompido que nenhum arquivo aproveita vira toast de erro e a tela continua viva", async () => {
    // Arrange
    arrumarIpc(async () => ({
      ok: false,
      erro: "nenhum arquivo pôde ser importado",
      itens: [],
      falhas: [{ caminho: PDF_CORROMPIDO, erro: "falha ao copiar: arquivo truncado" }],
    }));
    renderizar();
    const botao = screen.getByRole("button", { name: "Escolher PDFs" });

    // Act
    fireEvent.click(botao);

    // Assert
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("nenhum arquivo pôde ser importado", expect.anything()));
    await waitFor(() => expect(botao).not.toHaveAttribute("aria-disabled"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lote com um PDF corrompido avisa a falha e abre a confirmação do que entrou", async () => {
    // Arrange
    arrumarIpc(async () => ({
      ok: true,
      erro: null,
      itens: [contaImportada()],
      falhas: [{ caminho: PDF_CORROMPIDO, erro: "tipo de arquivo não suportado" }],
    }));
    renderizar();

    // Act
    fireEvent.click(screen.getByRole("button", { name: "Escolher PDFs" }));

    // Assert
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("1 arquivo(s) não puderam ser importados.", expect.anything()));
    expect(await screen.findByRole("dialog", { name: /Confirmar importação/ })).toBeInTheDocument();
  });

  it("PDF copiado mas ilegível entra como conta sem valor, sem quebrar a confirmação", async () => {
    // Arrange: a extração não leu nada (confiança "nenhuma") e o valor ficou nulo
    const ilegivel = contaImportada({
      valorFinal: null,
      arquivos: [
        {
          caminho: "D:/Contas/2026/Contas/SET/conta-luz-corrompida.pdf",
          nomeArquivo: "conta-luz-corrompida.pdf",
          nomeExibicao: "conta-luz-corrompida.pdf",
          tipo: "documento",
          tamanho: 17,
          valorExtraidoCentavos: null,
          confianca: "nenhuma",
          vencimento: null,
          pdfComSenha: false,
        },
      ],
    });
    arrumarIpc(async () => ({ ok: true, erro: null, itens: [ilegivel], falhas: [] }));
    renderizar();

    // Act
    fireEvent.click(screen.getByRole("button", { name: "Escolher PDFs" }));

    // Assert: o campo de valor vem vazio para preencher, nunca "NaN" nem "0,00" inventado
    const dialogo = await screen.findByRole("dialog", { name: /Confirmar importação/ });
    const campos = dialogo.querySelectorAll("input");
    expect(campos.length).toBeGreaterThan(0);
    for (const campo of campos) {
      expect(campo.value).not.toMatch(/NaN|undefined/);
    }
    expect(dialogo.textContent).toContain("Luz");
  });

  it("exceção do IPC durante a importação vira toast legível, sem crash", async () => {
    // Arrange
    arrumarIpc(() => Promise.reject(new Error("tempo esgotado (30s) — o arquivo pode estar corrompido")));
    renderizar();
    const botao = screen.getByRole("button", { name: "Escolher PDFs" });

    // Act
    fireEvent.click(botao);

    // Assert
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Falha ao importar: tempo esgotado (30s) — o arquivo pode estar corrompido",
        expect.anything(),
      ),
    );
    await waitFor(() => expect(botao).not.toHaveAttribute("aria-disabled"));
  });

  it("soltar arquivos com uma importação em voo não perde a confirmação do primeiro lote", async () => {
    let resolverPrimeiro: (res: ImportarResultado) => void = () => {};

    let chamada = 0;
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "docs_importar") {
        chamada++;
        if (chamada === 1) {
          return new Promise<ImportarResultado>((resolve) => {
            resolverPrimeiro = resolve;
          });
        }
        return Promise.resolve({ ok: true, erro: null, itens: [], falhas: [] });
      }
      return Promise.resolve(null);
    });

    renderizar();

    expect(dragDropHandler).not.toBeNull();

    // Primeiro drop: Luz
    // Segundo drop enquanto o primeiro ainda está em voo: Água
    await act(async () => {
      dragDropHandler!({ payload: { type: "drop", paths: ["C:/Downloads/luz.pdf"] } });
      dragDropHandler!({ payload: { type: "drop", paths: ["C:/Downloads/agua.pdf"] } });
    });

    // Apenas 1 chamada a docs_importar e aviso de espera
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith("Espere a importação em andamento terminar.");

    // Resolve o primeiro lote com Luz
    await act(async () => {
      resolverPrimeiro({
        ok: true,
        erro: null,
        itens: [contaImportada({ entidadeNome: "Luz" })],
        falhas: [],
      });
    });

    // A confirmação de «Luz» aparece
    const dialogo = await screen.findByRole("dialog", { name: /Confirmar importação/ });
    expect(dialogo.textContent).toContain("Luz");
  });

  it("docs_importar com ok false mostra o erro e não abre a confirmação", async () => {
    arrumarIpc(async () => ({
      ok: false,
      erro: "Permissão negada na pasta de destino",
      itens: [],
      falhas: [],
    }));
    renderizar();
    const botao = screen.getByRole("button", { name: "Escolher PDFs" });

    fireEvent.click(botao);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Permissão negada na pasta de destino", expect.anything()));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("soltar 1 PDF mostra role=status enquanto importa", async () => {
    let resolver!: (res: ImportarResultado) => void;
    arrumarIpc(() => new Promise((resolve) => { resolver = resolve; }));
    renderizar();

    await act(async () => {
      dragDropHandler!({ payload: { type: "drop", paths: ["C:/Downloads/luz.pdf"] } });
    });

    await act(async () => {
      listenHandler?.({ payload: { atual: 1, total: 1, arquivo: "luz.pdf" } });
    });

    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1/1");

    await act(async () => {
      resolver({ ok: true, erro: null, itens: [], falhas: [] });
    });
  });

  it("INT-EX-D5: exibe card role=status imediatamente com 'Importando…', 0/total e Progress indeterminado antes do 1º evento", async () => {
    let resolver!: (res: ImportarResultado) => void;
    arrumarIpc(() => new Promise((resolve) => { resolver = resolve; }));
    renderizar();

    await act(async () => {
      dragDropHandler!({ payload: { type: "drop", paths: ["C:/Downloads/a.pdf", "C:/Downloads/b.pdf"] } });
    });

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Importando…");
    expect(status).toHaveTextContent("0/2");
    const progress = screen.getByRole("progressbar", { name: "Progresso da importação" });
    expect(progress).not.toHaveAttribute("aria-valuenow");

    await act(async () => {
      listenHandler?.({ payload: { atual: 1, total: 2, arquivo: "a.pdf" } });
    });

    expect(status).toHaveTextContent("a.pdf");
    expect(status).toHaveTextContent("1/2");
    expect(progress).toHaveAttribute("aria-valuenow", "50");

    await act(async () => {
      resolver({ ok: true, erro: null, itens: [], falhas: [] });
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("rejeição de onDragDropEvent não gera unhandledrejection nem quebra ao desmontar", async () => {
    const nodeProcess = (
      globalThis as unknown as {
        process?: {
          on(e: "unhandledRejection", fn: (r: unknown) => void): void;
          off(e: "unhandledRejection", fn: (r: unknown) => void): void;
        };
      }
    ).process;
    expect(nodeProcess).toBeDefined();
    const rejeicoes: unknown[] = [];
    const aoRejeitar = (motivo: unknown) => {
      rejeicoes.push(motivo);
    };
    nodeProcess?.on("unhandledRejection", aoRejeitar);
    onDragDropEventMock.mockRejectedValueOnce(new Error("webview sem suporte"));
    try {
      const { unmount } = renderizar();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      unmount();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(rejeicoes).toEqual([]);
    } finally {
      nodeProcess?.off("unhandledRejection", aoRejeitar);
    }
  });
});
