import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Anotacoes } from "./Anotacoes";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
const { listenMock } = vi.hoisted(() => ({ listenMock: vi.fn().mockResolvedValue(() => {}) }));
const { limparDesfazerPendenteMock } = vi.hoisted(() => ({ limparDesfazerPendenteMock: vi.fn() }));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
const { avisarComDesfazerMock, avisarErroMock, avisarGravadoMock } = vi.hoisted(() => ({
  avisarComDesfazerMock: vi.fn(),
  avisarErroMock: vi.fn(),
  avisarGravadoMock: vi.fn(),
}));
vi.mock("@/lib/feedback", () => ({ avisarComDesfazer: avisarComDesfazerMock, avisarErro: avisarErroMock, avisarGravado: avisarGravadoMock }));
vi.mock("@/lib/desfazerProtecao", () => ({
  oferecerDesfazer: avisarComDesfazerMock,
  registrarDesfazer: vi.fn(),
  esquecerSePendente: vi.fn(),
  limparDesfazerPendente: limparDesfazerPendenteMock,
  desfazerUltima: vi.fn(),
  ehCtrlZ: () => false,
}));

function item(linha: number, nome: string, status: "ok" | "falta" | null) {
  return { linha, numero: linha, destaque: false, nome, dia: 10, valorCentavos: 8500, status, ambiguo: false, atrasado: false };
}

function doc(mes: string, itens: ReturnType<typeof item>[], livre = "") {
  return {
    competencia: { ano: 2026, mes },
    itens,
    ordemLeitura: itens.map((_, i) => i),
    livre,
    pendentes: itens.filter((i) => i.status !== "ok").length,
  };
}

const DOC_VIVO = doc("OUT", [item(2, "Água", "ok"), item(3, "Luz", "falta")]);
const DOC_SET = doc("SET", [item(2, "Água fechada", "ok")], "texto de setembro");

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
  listenMock.mockResolvedValue(() => {});
  invokeCommandMock.mockImplementation((cmd: string, args?: { mes?: string }) => {
    if (cmd === "anotacoes_ler") {
      if (args?.mes && args.mes.includes("09")) {
        return Promise.resolve({ ok: true, semArquivo: false, erro: null, caminho: "C:/docs/2026-09.txt", nome: "2026-09.txt", doc: DOC_SET, outros: [], mesFechado: null });
      }
      return Promise.resolve({ ok: true, semArquivo: false, erro: null, caminho: "C:/docs/anotacoes.txt", nome: "anotacoes.txt", doc: DOC_VIVO, outros: [], mesFechado: null });
    }
    if (cmd === "anotacoes_meses")
      return Promise.resolve({ vivo: { ano: 2026, mes: "OUT" }, fechados: [{ ano: 2026, mes: "AGO" }, { ano: 2026, mes: "SET" }] });
    if (cmd === "anotacoes_definir_status")
      return Promise.resolve({ ok: true, doc: DOC_SET, erro: null });
    return Promise.resolve(undefined);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
  listenMock.mockReset();
  avisarComDesfazerMock.mockReset();
  limparDesfazerPendenteMock.mockReset();
});

function renderizar(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("Anotações — seletor de mês em cápsula e navegabilidade", () => {
  it("mostra a cápsula com o mês atual e não existe combobox nem Criar mês", async () => {
    renderizar(<Anotacoes />);
    const capsula = await screen.findByRole("button", { name: /out 2026/i });
    expect(capsula).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Mês das anotações" })).toBeNull();
    expect(screen.queryByRole("button", { name: /criar mês/i })).toBeNull();
  });

  it("‹ navega para o mês anterior e busca as anotações do mês", async () => {
    const user = userEvent.setup();
    renderizar(<Anotacoes />);
    const btnAnterior = await screen.findByRole("button", { name: "Mês anterior" });
    await user.click(btnAnterior);
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_ler", { mes: "2026-09" });
    });
    expect(await screen.findByRole("button", { name: /set 2026/i })).toBeInTheDocument();
  });

  it("mês passado é totalmente editável: sem aviso de mês fechado e com ações ativas", async () => {
    const user = userEvent.setup();
    renderizar(<Anotacoes />);
    const btnAnterior = await screen.findByRole("button", { name: "Mês anterior" });
    await user.click(btnAnterior);
    await screen.findByRole("button", { name: /set 2026/i });

    expect(screen.queryByText(/mês fechado|só leitura/i)).toBeNull();
    const btnVoltar = await screen.findByRole("button", { name: /Água fechada: voltar para Pagar/i });
    expect(btnVoltar).not.toHaveAttribute("aria-disabled", "true");
    await user.click(btnVoltar);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "anotacoes_definir_status",
      expect.objectContaining({ linha: 2, status: "falta", mes: "2026-09" }),
    );
  });

  it("Alt+← e Alt+→ navegam entre meses quando ativa=true", async () => {
    renderizar(<Anotacoes />);
    await screen.findByRole("button", { name: /out 2026/i });

    const eventoEsquerda = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(eventoEsquerda);
    expect(eventoEsquerda.defaultPrevented).toBe(true);
    expect(await screen.findByRole("button", { name: /set 2026/i })).toBeInTheDocument();

    const eventoDireita = new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(eventoDireita);
    expect(eventoDireita.defaultPrevented).toBe(true);
    expect(await screen.findByRole("button", { name: /out 2026/i })).toBeInTheDocument();
  });

  it("com ativa=false ou com diálogo aberto Alt+← não navega", async () => {
    const { unmount } = renderizar(<Anotacoes ativa={false} />);
    await screen.findByRole("button", { name: /out 2026/i });

    const evento = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(evento);
    expect(evento.defaultPrevented).toBe(false);
    expect(screen.getByRole("button", { name: /out 2026/i })).toBeInTheDocument();
    unmount();

    renderizar(<Anotacoes ativa={true} />);
    await screen.findByRole("button", { name: /out 2026/i });

    const dialogo = document.createElement("div");
    dialogo.setAttribute("role", "dialog");
    document.body.appendChild(dialogo);
    try {
      const evDialogo = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(evDialogo);
      expect(screen.getByRole("button", { name: /out 2026/i })).toBeInTheDocument();
    } finally {
      dialogo.remove();
    }
  });

  it("B-EX-2: trocar de mês chama limparDesfazerPendente e callbacks de desfazer usam o mês explícito original", async () => {
    const user = userEvent.setup();
    const docVivoComStatus = (statusLuz: "ok" | "falta" | null) => ({
      ...DOC_VIVO,
      itens: [
        { ...item(2, "Água", "ok"), parcela: { atual: 1, total: 3 }, textoEditavel: "Água (1/3) 85,00" },
        item(3, "Luz", statusLuz),
      ],
    });
    let docVivoAtual = docVivoComStatus("falta");
    const docSetParcela = {
      ...DOC_SET,
      itens: [
        { ...item(2, "Água fechada", "ok"), parcela: { atual: 1, total: 3 }, textoEditavel: "Água fechada (1/3) 85,00" },
      ],
    };

    invokeCommandMock.mockImplementation((cmd: string, args?: { mes?: string; linha?: number; status?: "ok" | "falta" | null }) => {
      if (cmd === "anotacoes_ler") {
        if (args?.mes && args.mes.includes("09")) {
          return Promise.resolve({ ok: true, semArquivo: false, erro: null, caminho: "C:/docs/2026-09.txt", nome: "2026-09.txt", doc: docSetParcela, outros: [], mesFechado: null });
        }
        return Promise.resolve({ ok: true, semArquivo: false, erro: null, caminho: "C:/docs/anotacoes.txt", nome: "anotacoes.txt", doc: docVivoAtual, outros: [], mesFechado: null });
      }
      if (cmd === "anotacoes_meses") {
        return Promise.resolve({ vivo: { ano: 2026, mes: "OUT" }, fechados: [{ ano: 2026, mes: "AGO" }, { ano: 2026, mes: "SET" }] });
      }
      if (cmd === "anotacoes_definir_status") {
        if (!args?.mes) {
          docVivoAtual = docVivoComStatus(args?.status ?? null);
          return Promise.resolve({ ok: true, doc: docVivoAtual, erro: null });
        }
        return Promise.resolve({ ok: true, doc: docSetParcela, erro: null });
      }
      if (cmd === "anotacoes_definir_parcela" || cmd === "anotacoes_editar_item") {
        return Promise.resolve({
          ok: true,
          doc: args?.mes ? docSetParcela : docVivoAtual,
          textoAnterior: "ANTES",
          textoPosterior: "DEPOIS",
          erro: null,
        });
      }
      if (cmd === "anotacoes_restaurar_texto") {
        return Promise.resolve({ ok: true, doc: args?.mes ? docSetParcela : docVivoAtual, erro: null });
      }
      return Promise.resolve(undefined);
    });

    renderizar(<Anotacoes />);
    await screen.findByRole("button", { name: /out 2026/i });

    // 1) Ação no arquivo vivo (OUT, mes = null): mover, parcela, editar
    await user.click(await screen.findByRole("button", { name: "Luz: marcar como pago" }));
    const cbMoverVivo = avisarComDesfazerMock.mock.calls[avisarComDesfazerMock.mock.calls.length - 1]?.[1] as () => Promise<void>;

    await user.click(screen.getByRole("button", { name: /Avançar parcela de Água/i }));
    const cbParcelaVivo = avisarComDesfazerMock.mock.calls[avisarComDesfazerMock.mock.calls.length - 1]?.[1] as () => Promise<void>;

    // Troca para SET (2026-09) -> deve chamar limparDesfazerPendente()
    limparDesfazerPendenteMock.mockClear();
    await user.click(screen.getByRole("button", { name: "Mês anterior" }));
    await screen.findByRole("button", { name: /set 2026/i });
    expect(limparDesfazerPendenteMock).toHaveBeenCalled();

    // Mesmo já estando em SET, os callbacks capturados do vivo não devem mandar mes: "2026-09"
    invokeCommandMock.mockClear();
    await cbMoverVivo();
    expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_definir_status", { linha: 3, status: "falta" });

    await cbParcelaVivo();
    expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", { texto: "ANTES", esperado: "DEPOIS" });

    // 2) Ação em SET (2026-09): editar item e voltar para vivo (OUT)
    await user.click(screen.getByRole("button", { name: /Editar Água fechada/i }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    const cbEditarSet = avisarComDesfazerMock.mock.calls[avisarComDesfazerMock.mock.calls.length - 1]?.[1] as () => Promise<void>;

    await user.click(screen.getByRole("button", { name: "Próximo mês" }));
    await screen.findByRole("button", { name: /out 2026/i });

    invokeCommandMock.mockClear();
    await cbEditarSet();
    expect(invokeCommandMock).toHaveBeenCalledWith("anotacoes_restaurar_texto", {
      texto: "ANTES",
      esperado: "DEPOIS",
      mes: "2026-09",
    });
  });

  it("B-EX-3: trocar de mês fecha edição inline em andamento", async () => {
    const user = userEvent.setup();
    const docVivoEdit = {
      ...DOC_VIVO,
      itens: [{ ...item(2, "Água", "ok"), textoEditavel: "Água 85,00" }],
    };
    invokeCommandMock.mockImplementation((cmd: string, args?: { mes?: string }) => {
      if (cmd === "anotacoes_ler") {
        if (args?.mes && args.mes.includes("09")) {
          return Promise.resolve({ ok: true, semArquivo: false, erro: null, caminho: "C:/docs/2026-09.txt", nome: "2026-09.txt", doc: DOC_SET, outros: [], mesFechado: null });
        }
        return Promise.resolve({ ok: true, semArquivo: false, erro: null, caminho: "C:/docs/anotacoes.txt", nome: "anotacoes.txt", doc: docVivoEdit, outros: [], mesFechado: null });
      }
      if (cmd === "anotacoes_meses") {
        return Promise.resolve({ vivo: { ano: 2026, mes: "OUT" }, fechados: [{ ano: 2026, mes: "AGO" }, { ano: 2026, mes: "SET" }] });
      }
      return Promise.resolve(undefined);
    });

    renderizar(<Anotacoes />);
    await user.click(await screen.findByRole("button", { name: "Editar Água" }));
    expect(screen.getByRole("textbox", { name: "Texto da conta" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mês anterior" }));
    await screen.findByRole("button", { name: /set 2026/i });
    expect(screen.queryByRole("textbox", { name: "Texto da conta" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Próximo mês" }));
    await screen.findByRole("button", { name: /out 2026/i });
    expect(screen.queryByRole("textbox", { name: "Texto da conta" })).not.toBeInTheDocument();
  });
});
