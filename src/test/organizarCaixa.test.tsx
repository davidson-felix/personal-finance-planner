import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { estadoDaCaixa, mensagemOrganizar } from "@/lib/caixaOrganizar";
import { EstadoDaCaixa } from "@/routes/Extrato/EstadoDaCaixa";
import { MaisAcoesContas } from "@/routes/Extrato/MenuMaisAcoes";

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
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

function Raiz({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  qc.setQueryData(["seguranca"], { ativo: false, exportarPedePin: false, minutosAutoTrava: 10, limiteAtivo: true, recuperacaoAtiva: false, bloqueadoSegundos: null });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

function responder(
  organizar: () => Promise<unknown>,
  ultima = 0,
  pendentes: unknown[] = [],
  sincronia?: "rodando" | "parado" | "semSyncthing",
) {
  invokeCommandMock.mockImplementation((cmd: string) => {
    if (cmd === "caixa_puxar_agora") return organizar();
    if (cmd === "caixa_ultima_triagem") return Promise.resolve(ultima);
    if (cmd === "caixa_pendentes") return Promise.resolve(pendentes);
    if (cmd === "caixa_estado_sincronia") return Promise.resolve(sincronia);
    if (cmd === "extracao_status") return Promise.resolve({ ok: true });
    return Promise.resolve(null);
  });
}

describe("mensagens e estado", () => {
  it("caixa vazia diz que não há o que organizar", () => {
    expect(mensagemOrganizar({ movidos: 0, pendentes: 0, aRetomar: 0 })).toBe("Caixa vazia. Nada para organizar.");
  });
  it("junta organizados e para confirmar", () => {
    expect(mensagemOrganizar({ movidos: 2, pendentes: 3, aRetomar: 0 })).toBe("2 comprovantes organizados · 3 para confirmar");
    expect(mensagemOrganizar({ movidos: 1, pendentes: 0, aRetomar: 0 })).toBe("1 comprovante organizado");
  });
  it("mais de 1 h sem verificar é caixa parada", () => {
    expect(estadoDaCaixa(0, 5000)).toBe("sem-dado");
    expect(estadoDaCaixa(1000, 1000 + 600)).toBe("em-dia");
    expect(estadoDaCaixa(1000, 1000 + 3601)).toBe("parada");
  });
});

describe("Organizar comprovantes", () => {
  it("clique duplo no menu chama a triagem uma vez só e avisa o resultado", async () => {
    let liberar: (v: unknown) => void = () => {};
    responder(() => new Promise((r) => (liberar = r)));
    const user = userEvent.setup();
    render(<Raiz><MaisAcoesContas ano="2026" mes="NOV" contas={[]} hoje={new Date(2026, 10, 2)} /></Raiz>);
    await user.click(screen.getByRole("button", { name: "Mais ações" }));
    const item = await screen.findByRole("menuitem", { name: /Organizar comprovantes/ });
    await user.click(item);
    await user.click(screen.getByRole("button", { name: "Mais ações" }));
    const outro = await screen.findByRole("menuitem", { name: /Organizando/ });
    await user.click(outro);
    liberar({ movidos: 2, pendentes: 1, aRetomar: 0 });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(invokeCommandMock.mock.calls.filter(([c]) => c === "caixa_puxar_agora")).toHaveLength(1);
    expect(toastMock.success.mock.calls[0][0]).toBe("2 comprovantes organizados · 1 para confirmar");
  });

  it("pelo teclado: Enter no item organiza", async () => {
    responder(() => Promise.resolve({ movidos: 0, pendentes: 0, aRetomar: 0 }));
    const user = userEvent.setup();
    render(<Raiz><MaisAcoesContas ano="2026" mes="NOV" contas={[]} hoje={new Date(2026, 10, 2)} /></Raiz>);
    screen.getByRole("button", { name: "Mais ações" }).focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: /Organizar comprovantes/ });
    item.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Caixa vazia. Nada para organizar.", expect.anything()));
  });

  it("erro vira frase simples com o que fazer", async () => {
    responder(() => Promise.reject(new Error("pasta de documentos não configurada")));
    const user = userEvent.setup();
    render(<Raiz><EstadoDaCaixa /></Raiz>);
    await user.click(screen.getByRole("button", { name: "Organizar" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(toastMock.error.mock.calls[0][0]).toContain("Não foi possível organizar a Caixa");
    expect(toastMock.error.mock.calls[0][0]).toContain("Configurações");
  });

  it("rodapé mostra quantos esperam confirmação e a hora da última verificação", async () => {
    const agora = Math.floor(Date.now() / 1000);
    responder(() => Promise.resolve({ movidos: 0, pendentes: 0, aRetomar: 0 }), agora, [{}, {}]);
    render(<Raiz><EstadoDaCaixa /></Raiz>);
    expect(await screen.findByText("2 para confirmar")).toBeTruthy();
    expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain("Caixa em dia");
  });

  it("rodapé avisa quando a ronda parou", async () => {
    responder(() => Promise.resolve(null), Math.floor(Date.now() / 1000) - 7200);
    render(<Raiz><EstadoDaCaixa /></Raiz>);
    await waitFor(() => expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain("Sem verificar desde"));
  });

  it("rodapé avisa quando o Syncthing está fechado (prioridade sobre em dia e parada)", async () => {
    const agora = Math.floor(Date.now() / 1000);
    responder(() => Promise.resolve(null), agora, [], "parado");
    render(<Raiz><EstadoDaCaixa /></Raiz>);
    await waitFor(() =>
      expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain(
        "Celular desconectado · Syncthing fechado",
      ),
    );
    expect(document.querySelector("[data-estado-caixa]")?.getAttribute("title")).toContain("Syncthing");
  });

  it("rodapé mantém Caixa em dia quando o Syncthing está rodando", async () => {
    const agora = Math.floor(Date.now() / 1000);
    responder(() => Promise.resolve(null), agora, [], "rodando");
    render(<Raiz><EstadoDaCaixa /></Raiz>);
    await waitFor(() =>
      expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain("Caixa em dia"),
    );
  });

  it("rodapé não mostra aviso de Syncthing quando a leitura ainda não retornou (undefined)", async () => {
    const agora = Math.floor(Date.now() / 1000);
    responder(() => Promise.resolve(null), agora, [], undefined);
    render(<Raiz><EstadoDaCaixa /></Raiz>);
    await waitFor(() =>
      expect(document.querySelector("[data-estado-caixa]")?.textContent).toContain("Caixa em dia"),
    );
    expect(document.querySelector("[data-estado-caixa]")?.textContent).not.toContain("Syncthing");
  });
});
