import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AvisoSemContas } from "./AvisoSemContas";

const { invokeCommandMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderizar() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AvisoSemContas texto="Nenhuma conta encontrada." />
    </QueryClientProvider>,
  );
}

describe("AvisoSemContas", () => {
  afterEach(() => invokeCommandMock.mockReset());

  it("mostra o texto padrão quando a pasta existe", async () => {
    invokeCommandMock.mockResolvedValue({
      root: "D:/Casa",
      discovered: true,
      raizAusente: false,
      dados: "C:/d",
    });
    renderizar();
    expect(await screen.findByText("Nenhuma conta encontrada.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Escolher pasta" })).not.toBeInTheDocument();
  });

  it("diz que a pasta sumiu e oferece escolher outra quando ela não existe mais", async () => {
    invokeCommandMock.mockResolvedValue({
      root: "D:/Sumiu/Casa",
      discovered: true,
      raizAusente: true,
      dados: "C:/d",
    });
    renderizar();
    expect(await screen.findByText("D:/Sumiu/Casa")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Escolher pasta" }));

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("caminhos_escolher_raiz"));
  });

  it("dois cliques no mesmo tick em Escolher pasta disparam caminhos_escolher_raiz apenas uma vez", async () => {
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation((cmd: string) => {
      if (cmd === "app_get_root") {
        return Promise.resolve({
          root: "D:/Sumiu/Casa",
          discovered: true,
          raizAusente: true,
          dados: "C:/d",
        });
      }
      if (cmd === "caminhos_escolher_raiz") {
        return new Promise((resolve) => {
          resolver = resolve;
        });
      }
      return Promise.resolve(null);
    });

    renderizar();
    const botao = await screen.findByRole("button", { name: "Escolher pasta" });

    await act(async () => {
      botao.click();
      botao.click();
    });

    const chamadasEscolher = invokeCommandMock.mock.calls.filter(([c]) => c === "caminhos_escolher_raiz");
    expect(chamadasEscolher).toHaveLength(1);
    await waitFor(() => expect(botao).toHaveAttribute("aria-disabled", "true"));

    // Clique adicional após re-render com aria-disabled="true" também não dispara
    await act(async () => {
      botao.click();
    });
    expect(invokeCommandMock.mock.calls.filter(([c]) => c === "caminhos_escolher_raiz")).toHaveLength(1);

    await act(async () => {
      resolver({
        ok: true,
        erro: null,
        root: { root: "D:/Nova/Casa", discovered: true, raizAusente: false, dados: "C:/d" },
      });
    });
  });
});
