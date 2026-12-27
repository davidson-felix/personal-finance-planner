import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppRoot, EscolherRaizResultado } from "@/types/configuracoes";
import { BOTAO_SECUNDARIO } from "./SecaoConfig";
import { SecaoPastaDocumentos } from "./SecaoPastaDocumentos";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

afterEach(() => {
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

function raiz(root: string | null): AppRoot {
  return { root, discovered: root !== null, raizAusente: false, dados: "C:/dados" };
}

function renderSecao(atual: AppRoot, escolha: EscolherRaizResultado) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "app_get_root") return Promise.resolve(atual);
    if (comando === "caminhos_escolher_raiz") return Promise.resolve(escolha);
    return Promise.reject(new Error(`comando inesperado: ${comando}`));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <SecaoPastaDocumentos parte="basico" />
    </QueryClientProvider>,
  );
}

async function escolher() {
  fireEvent.click(await screen.findByRole("button", { name: "Trocar pasta…" }));
  await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("caminhos_escolher_raiz"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Trocar pasta…" })).toBeEnabled());
}

describe("SecaoPastaDocumentos", () => {
  it("pasta recusada mostra o erro do backend, sem aviso de sucesso, e a anterior continua", async () => {
    const erro = "A pasta escolhida não tem a estrutura AAAA/Contas.";
    renderSecao(raiz("D:/Documentos"), { ok: false, erro, root: raiz("D:/Documentos") });
    await screen.findByText("D:/Documentos");

    await escolher();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        erro,
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(screen.getByText("D:/Documentos")).toBeInTheDocument();
  });

  it("(B2-CFG-6) erro inesperado ao abrir diálogo de pasta usa toast persistente", async () => {
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "app_get_root") return Promise.resolve(raiz("D:/Documentos"));
      if (comando === "caminhos_escolher_raiz") return Promise.reject(new Error("diálogo indisponível"));
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoPastaDocumentos parte="basico" />
      </QueryClientProvider>,
    );
    await screen.findByText("D:/Documentos");

    await escolher();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining("Não foi possível abrir o diálogo de pasta"),
        expect.objectContaining({ duration: Infinity, closeButton: true }),
      ),
    );
  });

  it("escolher a mesma pasta não avisa nada", async () => {
    renderSecao(raiz("D:/Documentos"), { ok: true, erro: null, root: raiz("D:/Documentos") });
    await screen.findByText("D:/Documentos");

    await escolher();

    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("escolher outra pasta confirma a troca", async () => {
    renderSecao(raiz("D:/Documentos"), { ok: true, erro: null, root: raiz("E:/Faturas") });
    await screen.findByText("D:/Documentos");

    await escolher();

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Pasta de documentos atualizada.", { duration: 2000 }),
    );
    expect(screen.getByText("E:/Faturas")).toBeInTheDocument();
  });

  it("sem pasta, trocar usa botão secundário (preservando 1 único bg-cta) e mostra exemplo de caminho", async () => {
    renderSecao(raiz(null), { ok: false, erro: null, root: raiz(null) });

    expect(await screen.findByText("D:\\Contas\\AAAA\\Contas\\MÊS")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Trocar pasta…" }).className).toBe(BOTAO_SECUNDARIO);
  });

  it("com pasta, o botão não é o primário e mostra a pasta configurada", async () => {
    renderSecao(raiz("D:/Documentos"), { ok: true, erro: null, root: raiz("D:/Documentos") });

    await screen.findByText("D:/Documentos");
    expect(screen.queryByText("D:\\Contas\\AAAA\\Contas\\MÊS")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Trocar pasta…" }).className).toBe(BOTAO_SECUNDARIO);
  });

  it("INT-CFG-C10: durante escolherRaiz.isPending expõe aria-busy='true' junto a aria-disabled='true'", async () => {
    let resolver: (v: EscolherRaizResultado) => void = () => {};
    invokeCommandMock.mockImplementation((comando: string) => {
      if (comando === "app_get_root") return Promise.resolve(raiz("D:/Documentos"));
      if (comando === "caminhos_escolher_raiz") {
        return new Promise<EscolherRaizResultado>((res) => {
          resolver = res;
        });
      }
      return Promise.reject(new Error(`comando inesperado: ${comando}`));
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SecaoPastaDocumentos parte="basico" />
      </QueryClientProvider>,
    );
    await screen.findByText("D:/Documentos");

    const botao = screen.getByRole("button", { name: "Trocar pasta…" });
    fireEvent.click(botao);

    await waitFor(() => {
      expect(botao).toHaveAttribute("aria-disabled", "true");
      expect(botao).toHaveAttribute("aria-busy", "true");
    });

    resolver({ ok: true, erro: null, root: raiz("D:/Documentos") });
    await waitFor(() => expect(botao).not.toHaveAttribute("aria-busy"));
  });
});
