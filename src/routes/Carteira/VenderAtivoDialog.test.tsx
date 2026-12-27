import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosicaoComCotacao } from "@/types/domain";
import { mensagemVenda, VenderAtivoDialog } from "./VenderAtivoDialog";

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
});

afterEach(() => {
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
  toastMock.success.mockReset();
});

function posicao(extra: Partial<PosicaoComCotacao> = {}): PosicaoComCotacao {
  return {
    id: "ativo-1",
    tipo: "acao",
    ticker: "PETR4",
    tickerGlobal: null,
    quantidadeMicros: 10_000_000,
    precoMedioCentavos: 3_000,
    moeda: "BRL",
    precoAtualCentavos: 3_550,
    valorAtualCentavos: 35_500,
    valorAtualCentavosBrl: 35_500,
    lucroPrejuizoCentavosBrl: 5_500,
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

function renderizar(p = posicao(), onVendaZerou?: () => void) {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <VenderAtivoDialog posicao={p} open onOpenChange={onOpenChange} onVendaZerou={onVendaZerou} />
    </QueryClientProvider>,
  );
  return onOpenChange;
}

describe("VenderAtivoDialog", () => {
  it("pré-preenche a posição inteira e o preço atual em pt-BR", async () => {
    renderizar();
    expect(((await screen.findByLabelText("Quantidade vendida")) as HTMLInputElement).value).toBe("10");
    expect((screen.getByLabelText("Preço de venda por unidade (BRL)") as HTMLInputElement).value).toBe("35,50");
  });

  it("envia quantidade em micros e preço em centavos, avisa o resultado e fecha", async () => {
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { resultadoRealizadoCentavos: 2_000, resultadoRealizadoCentavosBrl: 2_000, zerouPosicao: false },
    });
    const onOpenChange = renderizar();

    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Preço de venda por unidade (BRL)"), { target: { value: "35,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_vender", {
      id: "ativo-1",
      venda: { quantidadeMicros: 4_000_000, precoVendaCentavos: 3_500 },
    });
    // .6: Venda com sucesso oferece Desfazer por 5 s (duration 5000 e action Desfazer).
    expect(toastMock.success).toHaveBeenCalledWith(
      expect.stringContaining("Venda de PETR4 registrada"),
      expect.objectContaining({
        duration: 5000,
        action: expect.objectContaining({ label: "Desfazer" }),
      }),
    );
  });

  it("venda de ativo com controladoB3 true não oferece Desfazer", async () => {
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { resultadoRealizadoCentavos: 2_000, resultadoRealizadoCentavosBrl: 2_000, zerouPosicao: false },
    });
    const onOpenChange = renderizar(posicao({ controladoB3: true }));

    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Preço de venda por unidade (BRL)"), { target: { value: "35,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const chamada = toastMock.success.mock.calls.find(
      (c: any[]) => typeof c[0] === "string" && c[0].includes("Venda de PETR4 registrada"),
    );
    expect(chamada).toBeDefined();
    expect(chamada?.[1]?.action).toBeUndefined();
  });

  it("não chama o backend para vender mais do que tem", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    expect(await screen.findByText(/não dá para vender mais que isso/)).toBeTruthy();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("sem cotação, o preço começa vazio e é exigido", async () => {
    renderizar(posicao({ precoAtualCentavos: null }));
    expect(((await screen.findByLabelText("Preço de venda por unidade (BRL)")) as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    expect(await screen.findByText("Digite o preço de venda por unidade.")).toBeTruthy();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("validação marca aria-invalid, aria-describedby e foca apenas o campo inválido", async () => {
    renderizar(posicao({ precoAtualCentavos: null }));
    const campoQtd = (await screen.findByLabelText("Quantidade vendida")) as HTMLInputElement;
    const campoPreco = screen.getByLabelText("Preço de venda por unidade (BRL)") as HTMLInputElement;

    // 1. Quantidade inválida: marca e foca apenas Quantidade
    fireEvent.change(campoQtd, { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    const erroQtd = await screen.findByText(/não dá para vender mais que isso/);
    expect(campoQtd).toHaveAttribute("aria-invalid", "true");
    expect(campoQtd).toHaveAttribute("aria-describedby", erroQtd.id);
    expect(campoQtd).toHaveFocus();
    expect(campoPreco).not.toHaveAttribute("aria-invalid", "true");
    expect(campoPreco).not.toHaveAttribute("aria-describedby", erroQtd.id);

    // 2. Quantidade válida e Preço inválido: marca e foca apenas Preço
    fireEvent.change(campoQtd, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    const erroPreco = await screen.findByText("Digite o preço de venda por unidade.");
    expect(campoPreco).toHaveAttribute("aria-invalid", "true");
    expect(campoPreco).toHaveAttribute("aria-describedby", erroPreco.id);
    expect(campoPreco).toHaveFocus();
    expect(campoQtd).not.toHaveAttribute("aria-invalid", "true");
    expect(campoQtd).not.toHaveAttribute("aria-describedby", erroPreco.id);
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("venda parcial não chama onVendaZerou", async () => {
    const onVendaZerou = vi.fn();
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { resultadoRealizadoCentavos: 1_000, resultadoRealizadoCentavosBrl: 1_000, zerouPosicao: false },
    });
    renderizar(posicao(), onVendaZerou);
    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_vender", {
        id: "ativo-1",
        venda: { quantidadeMicros: 4_000_000, precoVendaCentavos: 3_550 },
      });
    });
    expect(onVendaZerou).not.toHaveBeenCalled();
  });

  it("quantidade igual à posição conta como total e chama onVendaZerou uma vez", async () => {
    const onVendaZerou = vi.fn();
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { resultadoRealizadoCentavos: 1_000, resultadoRealizadoCentavosBrl: 1_000, zerouPosicao: true },
    });
    renderizar(posicao(), onVendaZerou);
    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    await waitFor(() => {
      expect(onVendaZerou).toHaveBeenCalledTimes(1);
    });
  });

  it("preço '0' é aceito no registro de venda", async () => {
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { resultadoRealizadoCentavos: -3_000, resultadoRealizadoCentavosBrl: -3_000, zerouPosicao: false },
    });
    renderizar();
    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Preço de venda por unidade (BRL)"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_vender", {
        id: "ativo-1",
        venda: { quantidadeMicros: 1_000_000, precoVendaCentavos: 0 },
      });
    });
  });

  it("payload é exatamente { id, venda: { quantidadeMicros, precoVendaCentavos } } sem vendidoEm", async () => {
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { resultadoRealizadoCentavos: 500, resultadoRealizadoCentavosBrl: 500, zerouPosicao: false },
    });
    renderizar();
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_ativo_vender", expect.anything());
    });
    const chamada = invokeCommandMock.mock.calls.find((c) => c[0] === "portfolio_ativo_vender");
    expect(chamada).toBeDefined();
    if (!chamada) throw new Error("chamada não encontrada");
    expect(chamada[1]).toEqual({
      id: "ativo-1",
      venda: { quantidadeMicros: 10_000_000, precoVendaCentavos: 3_550 },
    });
    expect((chamada[1] as any).venda).not.toHaveProperty("vendidoEm");
  });

  it("erro do servidor traduzido e mensagem genérica para texto desconhecido", async () => {
    // 1. Erro traduzido: quantidade vendida maior que a posição
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "quantidade vendida maior que a posição",
    });
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <VenderAtivoDialog posicao={posicao()} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));
    expect(await screen.findByText("A quantidade vendida é maior que a posição. Diminua e tente de novo.")).toBeInTheDocument();
    unmount();

    // 2. Erro genérico para código não reconhecido
    invokeCommandMock.mockResolvedValueOnce({
      ok: false,
      erro: "erro_desconhecido_x",
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <VenderAtivoDialog posicao={posicao()} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));
    expect(await screen.findByText("Não foi possível salvar. Tente de novo.")).toBeInTheDocument();
  });

  it("INT-CAR-D1: devolve foco ao gatilho ao fechar com Esc/venda parcial, e preserva foco de onVendaZerou na venda total", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    function Wrapper() {
      const [aberto, setAberto] = useState(false);
      const filtroRef = useRef<HTMLInputElement>(null);
      return (
        <QueryClientProvider client={queryClient}>
          <input ref={filtroRef} aria-label="Filtro" />
          <button type="button" onClick={() => setAberto(true)}>
            Vender PETR4
          </button>
          {aberto && (
            <VenderAtivoDialog
              posicao={posicao()}
              open
              onOpenChange={setAberto}
              onVendaZerou={() => filtroRef.current?.focus()}
            />
          )}
        </QueryClientProvider>
      );
    }
    render(<Wrapper />);
    const gatilho = screen.getByRole("button", { name: "Vender PETR4" });
    const filtro = screen.getByLabelText("Filtro");

    // 1. Fechar com Esc devolve foco ao gatilho
    gatilho.focus();
    await user.click(gatilho);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(gatilho).toHaveFocus());

    // 2. Venda parcial devolve foco ao gatilho
    invokeCommandMock.mockResolvedValueOnce({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { id: 1, resultadoRealizadoCentavos: 1_000, resultadoRealizadoCentavosBrl: 1_000, zerouPosicao: false },
    });
    await user.click(gatilho);
    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "4" } });
    await user.click(screen.getByRole("button", { name: "Registrar venda" }));
    await waitFor(() => expect(gatilho).toHaveFocus());

    // 3. Venda total respeita o foco movido por onVendaZerou
    invokeCommandMock.mockResolvedValueOnce({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { id: 2, resultadoRealizadoCentavos: 2_000, resultadoRealizadoCentavosBrl: 2_000, zerouPosicao: true },
    });
    gatilho.focus();
    await user.click(gatilho);
    await user.click(await screen.findByRole("button", { name: "Registrar venda" }));
    await waitFor(() => expect(filtro).toHaveFocus());
  });

  it("INT-CAR-D3: editar campo após erro do servidor limpa alerta e aria-describedby", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "quantidade vendida maior que a posição" });
    renderizar();
    const campoQtd = (await screen.findByLabelText("Quantidade vendida")) as HTMLInputElement;
    const campoPreco = screen.getByLabelText("Preço de venda por unidade (BRL)") as HTMLInputElement;

    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveAttribute("id", "vender-ativo-erro-servidor");
    expect(campoQtd).toHaveAttribute("aria-describedby", "vender-ativo-erro-servidor");
    expect(campoPreco).toHaveAttribute("aria-describedby", "vender-ativo-erro-servidor");

    fireEvent.change(campoQtd, { target: { value: "5" } });
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(campoQtd).not.toHaveAttribute("aria-describedby");
    expect(campoPreco).not.toHaveAttribute("aria-describedby");
  });

  it("INT-CAR-D4: bloqueia fechamento durante envio e expõe aria-busy/aria-disabled somente em voo", async () => {
    const user = userEvent.setup();
    let resolver!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((r) => {
          resolver = r;
        }),
    );
    const onOpenChange = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <VenderAtivoDialog posicao={posicao()} open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    );

    const btnEnviar = await screen.findByRole("button", { name: "Registrar venda" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });

    expect(btnEnviar).not.toHaveAttribute("aria-disabled");
    expect(btnEnviar).not.toHaveAttribute("aria-busy");
    expect(btnCancelar).not.toHaveAttribute("aria-disabled");

    await user.click(btnEnviar);
    await waitFor(() => expect(screen.getByRole("button", { name: "Vendendo…" })).toHaveAttribute("aria-busy", "true"));
    expect(screen.getByRole("button", { name: "Vendendo…" })).toHaveAttribute("aria-disabled", "true");
    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");

    await user.click(btnCancelar);
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    resolver({
      ok: true,
      erro: null,
      posicoes: [],
      venda: { id: 1, resultadoRealizadoCentavos: 500, resultadoRealizadoCentavosBrl: 500, zerouPosicao: false },
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe("mensagemVenda", () => {
  it("em dólar sem PTAX, diz o valor na moeda do ativo em vez de inventar reais", () => {
    const texto = mensagemVenda("AAPL", "USD", {
      id: 1,
      resultadoRealizadoCentavos: 10_000,
      resultadoRealizadoCentavosBrl: null,
      zerouPosicao: true,
    });
    expect(texto).toContain("US$");
    expect(texto).toContain("sem câmbio para converter");
  });

  it("resultado zero formata sem sinal no texto do toast", () => {
    const texto = mensagemVenda("PETR4", "BRL", {
      id: 1,
      resultadoRealizadoCentavos: 0,
      resultadoRealizadoCentavosBrl: 0,
      zerouPosicao: false,
    });
    expect(texto.replace(/\s/g, " ")).toBe("Venda de PETR4 registrada. Resultado realizado: R$ 0,00.");
  });

  // B-CAR-4 (14/11/2026): o Desfazer desistia se existisse outro lote do mesmo ticker.
  it("Desfazer de venda que zerou a posição funciona com outro lote do mesmo ticker lançado à mão", async () => {
    invokeCommandMock.mockResolvedValue({
      ok: true,
      erro: null,
      posicoes: [posicao({ id: "outro-lote" })],
      venda: { resultadoRealizadoCentavos: 1_000, resultadoRealizadoCentavosBrl: 1_000, zerouPosicao: true },
    });
    renderizar(posicao());
    fireEvent.change(await screen.findByLabelText("Quantidade vendida"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar venda" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    const chamadas = toastMock.success.mock.calls;
    const opcoes = chamadas[chamadas.length - 1]?.[1];
    invokeCommandMock.mockClear();

    await opcoes.action.onClick();

    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_venda_desfazer", expect.anything());
  });
});
