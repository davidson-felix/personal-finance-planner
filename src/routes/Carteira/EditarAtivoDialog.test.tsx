import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import { EditarAtivoDialog } from "./EditarAtivoDialog";

const { invokeCommandMock, toastMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({ toast: toastMock }));

// Stubs de jsdom que os primitivos Base UI exigem (Dialog Base UI com portal).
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
  invokeCommandMock.mockResolvedValue({ ok: true, erro: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  toastMock.dismiss.mockReset();
});

function posicao(extra: Partial<PosicaoComCotacao> = {}): PosicaoComCotacao {
  return {
    id: "ativo-1",
    tipo: "acao",
    ticker: "PETR4",
    tickerGlobal: null,
    quantidadeMicros: 1_500_250_000,
    precoMedioCentavos: 3_550,
    moeda: "BRL",
    precoAtualCentavos: null,
    valorAtualCentavos: null,
    valorAtualCentavosBrl: null,
    lucroPrejuizoCentavosBrl: null,
    cotacaoObtidaEm: null,
    cotacaoFonteNome: null,
    cotacaoFonteUrl: null,
    controladoB3: false,
    valorLiquidoCentavos: null,
    irEstimadoCentavos: null,
    custodiaEstimadaCentavos: null,
    lotesLiquido: null,
    ...extra,
  };
}

function renderizar() {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <EditarAtivoDialog posicao={posicao()} open onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
  return onOpenChange;
}

describe("EditarAtivoDialog", () => {
  it("pré-preenche preço médio e quantidade em formato pt-BR", async () => {
    renderizar();
    const preco = (await screen.findByLabelText("Preço médio (BRL)")) as HTMLInputElement;
    const quantidade = screen.getByLabelText("Quantidade") as HTMLInputElement;
    expect(preco.value).toBe("35,50");
    expect(quantidade.value).toBe("1.500,25");
  });

  it("salvar sem editar fecha o diálogo sem chamar o backend (nunca multiplica o preço por 100)", async () => {
    const onOpenChange = renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("preço editado é enviado em centavos corretos", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Preço médio (BRL)"), { target: { value: "40,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_atualizar", {
        id: "ativo-1",
        patch: { quantidadeMicros: 1_500_250_000, precoMedioCentavos: 4_000 },
      }),
    );
  });

  it("clique em 'Remover lançamento errado' chama onRemover e fecha o diálogo", async () => {
    const onOpenChange = vi.fn();
    const onRemover = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarAtivoDialog posicao={posicao()} open onOpenChange={onOpenChange} onRemover={onRemover} />
      </QueryClientProvider>,
    );

    const linkRemover = await screen.findByRole("button", { name: "Remover lançamento errado" });
    fireEvent.click(linkRemover);

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRemover).toHaveBeenCalledTimes(1);
  });

  it("validação marca aria-invalid, aria-describedby e foca apenas o campo inválido", async () => {
    renderizar();
    const campoQtd = (await screen.findByLabelText("Quantidade")) as HTMLInputElement;
    const campoPreco = screen.getByLabelText("Preço médio (BRL)") as HTMLInputElement;

    // 1. Quantidade inválida: marca e foca apenas Quantidade
    fireEvent.change(campoQtd, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const erroQtd = await screen.findByText("Digite uma quantidade válida, maior que zero.");
    expect(campoQtd).toHaveAttribute("aria-invalid", "true");
    expect(campoQtd).toHaveAttribute("aria-describedby", erroQtd.id);
    expect(campoQtd).toHaveFocus();
    expect(campoPreco).not.toHaveAttribute("aria-invalid", "true");
    expect(campoPreco).not.toHaveAttribute("aria-describedby", erroQtd.id);

    // 2. Quantidade válida e Preço inválido: marca e foca apenas Preço médio
    fireEvent.change(campoQtd, { target: { value: "10" } });
    fireEvent.change(campoPreco, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const erroPreco = await screen.findByText("Digite um preço médio válido.");
    expect(campoPreco).toHaveAttribute("aria-invalid", "true");
    expect(campoPreco).toHaveAttribute("aria-describedby", erroPreco.id);
    expect(campoPreco).toHaveFocus();
    expect(campoQtd).not.toHaveAttribute("aria-invalid", "true");
    expect(campoQtd).not.toHaveAttribute("aria-describedby", erroPreco.id);
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("INT-CAR-D1: devolve o foco ao botão gatilho ao fechar com Cancelar ou Esc", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    function Wrapper() {
      const [aberto, setAberto] = useState(false);
      return (
        <QueryClientProvider client={queryClient}>
          <button type="button" onClick={() => setAberto(true)}>
            Editar PETR4
          </button>
          {aberto && <EditarAtivoDialog posicao={posicao()} open onOpenChange={setAberto} />}
        </QueryClientProvider>
      );
    }
    render(<Wrapper />);
    const gatilho = screen.getByRole("button", { name: "Editar PETR4" });
    gatilho.focus();
    await user.click(gatilho);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(gatilho).toHaveFocus());

    await user.click(gatilho);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(gatilho).toHaveFocus());
  });

  it("INT-CAR-D3: editar campo após erro do servidor limpa alerta e aria-describedby", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "ativo não encontrado" });
    renderizar();
    const campoQtd = (await screen.findByLabelText("Quantidade")) as HTMLInputElement;
    const campoPreco = screen.getByLabelText("Preço médio (BRL)") as HTMLInputElement;

    fireEvent.change(campoPreco, { target: { value: "40,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveAttribute("id", "editar-ativo-erro-servidor");
    expect(campoQtd).toHaveAttribute("aria-describedby", "editar-ativo-erro-servidor");
    expect(campoPreco).toHaveAttribute("aria-describedby", "editar-ativo-erro-servidor");

    fireEvent.change(campoQtd, { target: { value: "100" } });
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(campoQtd).not.toHaveAttribute("aria-describedby");
    expect(campoPreco).not.toHaveAttribute("aria-describedby");
  });

  it("INT-CAR-D4: bloqueia fechamento e remoção durante envio e expõe aria-busy/aria-disabled somente em voo", async () => {
    const user = userEvent.setup();
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((r) => {
          resolver = r;
        }),
    );
    const onOpenChange = vi.fn();
    const onRemover = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarAtivoDialog posicao={posicao()} open onOpenChange={onOpenChange} onRemover={onRemover} />
      </QueryClientProvider>,
    );

    const btnSalvar = await screen.findByRole("button", { name: "Salvar" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    const btnRemover = screen.getByRole("button", { name: "Remover lançamento errado" });

    expect(btnSalvar).not.toHaveAttribute("aria-disabled");
    expect(btnSalvar).not.toHaveAttribute("aria-busy");
    expect(btnCancelar).not.toHaveAttribute("aria-disabled");
    expect(btnRemover).not.toHaveAttribute("aria-disabled");

    fireEvent.change(screen.getByLabelText("Preço médio (BRL)"), { target: { value: "42,00" } });
    await user.click(btnSalvar);

    await waitFor(() => expect(screen.getByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-busy", "true"));
    expect(screen.getByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-disabled", "true");
    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");
    expect(btnRemover).toHaveAttribute("aria-disabled", "true");

    await user.click(btnCancelar);
    await user.click(btnRemover);
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(onRemover).not.toHaveBeenCalled();

    resolver({ ok: true, erro: null, posicoes: [] });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("INT-CAR-D13: botão 'Remover lançamento errado' garante alvo mínimo WCAG 2.5.8 (min-h-6)", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarAtivoDialog posicao={posicao()} open onOpenChange={vi.fn()} onRemover={vi.fn()} />
      </QueryClientProvider>,
    );
    const btnRemover = await screen.findByRole("button", { name: "Remover lançamento errado" });
    expect(btnRemover.className).toContain("min-h-6");
  });

  it("INT-CAR-D14: Desfazer edição bloqueia reentrada em voo e confirma com avisarGravado", async () => {
    let resolverDesfazer!: (v: unknown) => void;
    const pOriginal = posicao();
    const pEditado = posicao({ precoMedioCentavos: 4_000 });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    queryClient.setQueryData(["portfolio"], [pOriginal]);

    invokeCommandMock
      .mockResolvedValueOnce({ ok: true, erro: null, posicoes: [pEditado] })
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolverDesfazer = r;
          }),
      );

    render(
      <QueryClientProvider client={queryClient}>
        <EditarAtivoDialog posicao={pOriginal} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByLabelText("Preço médio (BRL)"), { target: { value: "40,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        "PETR4 atualizado.",
        expect.objectContaining({ action: expect.objectContaining({ label: "Desfazer" }) }),
      ),
    );
    const chamada = toastMock.success.mock.calls.find((c: unknown[]) => c[0] === "PETR4 atualizado.");
    const aoDesfazer = (chamada?.[1] as { action: { onClick: () => Promise<void> } }).action.onClick;

    invokeCommandMock.mockClear();
    aoDesfazer();
    aoDesfazer();

    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledTimes(1));
    resolverDesfazer({ ok: true, erro: null, posicoes: [pOriginal] });

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Edição desfeita.", expect.anything()));
  });
});
