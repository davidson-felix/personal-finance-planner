import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NovoAvulsoDialog } from "./NovoAvulsoDialog";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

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
  invokeCommandMock.mockResolvedValue({ ok: true, erro: null, id: "avulso-1" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
});

function renderComQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("NovoAvulsoDialog — B1", () => {
  it("digita 1.234,56 e lança 123456 centavos ao backend", async () => {
    // Arrange
    const onOpenChange = vi.fn();
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={onOpenChange} />,
    );

    // Act: digita o valor em formato pt-BR
    const inputValor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(inputValor, { target: { value: "1.234,56" } });

    const botaoLancar = screen.getByRole("button", { name: "Lançar" });
    fireEvent.click(botaoLancar);

    // Assert: 123456 centavos (e não 123 centavos)
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "avulso_criar",
        expect.objectContaining({
          valorCentavos: 123456,
          ano: "2026",
          mes: "MAI",
        }),
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("rejeita valor inválido ou menor ou igual a zero sem chamar o backend", async () => {
    // Arrange
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    // Act: valor zero ou inválido
    const inputValor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(inputValor, { target: { value: "0,00" } });

    const botaoLancar = screen.getByRole("button", { name: "Lançar" });
    fireEvent.click(botaoLancar);

    // Assert: exibe mensagem de erro e não chama backend
    expect(screen.getByText("Digite um valor válido, maior que zero.")).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("exibe título contextualizado com mês por extenso e ano", () => {
    // Arrange & Act
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    // Assert
    expect(screen.getByRole("heading", { name: "Novo avulso — Maio/2026" })).toBeInTheDocument();
  });

  it("submete formulário ao pressionar Enter em um campo", async () => {
    // Arrange
    const onOpenChange = vi.fn();
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={onOpenChange} />,
    );

    // Act: digita valor e envia form com Enter
    const inputValor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(inputValor, { target: { value: "150,00" } });
    fireEvent.submit(inputValor.closest("form")!);

    // Assert
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "avulso_criar",
        expect.objectContaining({
          valorCentavos: 15000,
          ano: "2026",
          mes: "MAI",
        }),
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("alimenta datalist com as categorias sugeridas", () => {
    // Arrange & Act
    renderComQuery(
      <NovoAvulsoDialog
        ano="2026"
        mes="MAI"
        open={true}
        onOpenChange={vi.fn()}
        categoriasExistentes={["Assinaturas", "Energia", "Mercado"]}
      />,
    );

    // Assert: Portal renderiza no document.body
    const datalist = document.querySelector("datalist#categorias-sugeridas");
    expect(datalist).toBeInTheDocument();
    const options = datalist?.querySelectorAll("option");
    expect(options).toHaveLength(3);
    expect(options?.[0]).toHaveAttribute("value", "Assinaturas");
    expect(options?.[1]).toHaveAttribute("value", "Energia");
    expect(options?.[2]).toHaveAttribute("value", "Mercado");
  });

  it("avulso_criar recebe exatamente {valorCentavos, ano, mes} sem categoria/descricao quando vazias ou só espaços", async () => {
    const onOpenChange = vi.fn();
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={onOpenChange} />,
    );

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "100,00" } });
    fireEvent.change(screen.getByLabelText("Categoria"), { target: { value: "   " } });
    fireEvent.change(screen.getByLabelText("Descrição"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Lançar" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("avulso_criar", {
        valorCentavos: 10000,
        ano: "2026",
        mes: "MAI",
      });
    });
  });

  it("ok: false com erro mantém o diálogo aberto e mostra o texto", async () => {
    invokeCommandMock.mockResolvedValue({ ok: false, erro: "Falha ao gravar no banco", id: null });
    const onOpenChange = vi.fn();
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={onOpenChange} />,
    );

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Lançar" }));

    await waitFor(() => {
      expect(screen.getByText("Falha ao gravar no banco")).toBeInTheDocument();
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("'1e3' e '-5' não chamam o IPC", async () => {
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    const inputValor = screen.getByLabelText("Valor (R$)");
    const botaoLancar = screen.getByRole("button", { name: "Lançar" });

    fireEvent.change(inputValor, { target: { value: "1e3" } });
    fireEvent.click(botaoLancar);
    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(screen.getByText("Digite um valor válido, maior que zero.")).toBeInTheDocument();

    fireEvent.change(inputValor, { target: { value: "-5" } });
    fireEvent.click(botaoLancar);
    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(screen.getByText("Digite um valor válido, maior que zero.")).toBeInTheDocument();
  });

  it("dois envios antes de repintar lançam um avulso só (guarda síncrona)", async () => {
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "50,00" } });
    const botao = screen.getByRole("button", { name: "Lançar" });

    await act(async () => {
      botao.click();
      botao.click();
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("falha ao salvar aparece em role=alert", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "Falha ao salvar: banco travado", id: null });
    const onOpenChange = vi.fn();
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={onOpenChange} />,
    );

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Lançar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(/Falha ao salvar/i);
  });

  it("INT-EX-D2: editar campo após erro do servidor ou rejeição limpa o alerta (avulsoCriar.reset)", async () => {
    invokeCommandMock.mockResolvedValueOnce({ ok: false, erro: "Erro do servidor", id: null });
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    const inputValor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(inputValor, { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Lançar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Erro do servidor");

    fireEvent.change(screen.getByLabelText("Descrição"), { target: { value: "ajuste" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    invokeCommandMock.mockRejectedValueOnce(new Error("falha de rede"));
    fireEvent.click(screen.getByRole("button", { name: "Lançar" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    fireEvent.change(inputValor, { target: { value: "120,00" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("INT-EX-D3: botão Lançar exibe aria-busy enquanto envia", async () => {
    let resolver!: (val: { ok: boolean; erro: string | null; id: string | null }) => void;
    invokeCommandMock.mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; }));
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "100,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Lançar" }));

    const botao = await screen.findByRole("button", { name: "Lançando…" });
    expect(botao).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolver({ ok: true, erro: null, id: "av-1" });
    });
  });

  it("INT-EX-D4: valor inválido foca #avulso-valor e exibe role=alert apenas no parágrafo de erro", () => {
    renderComQuery(
      <NovoAvulsoDialog ano="2026" mes="MAI" open={true} onOpenChange={vi.fn()} />,
    );

    const inputValor = screen.getByLabelText("Valor (R$)");
    const botaoLancar = screen.getByRole("button", { name: "Lançar" });
    botaoLancar.focus();
    fireEvent.change(inputValor, { target: { value: "0,00" } });
    fireEvent.click(botaoLancar);

    expect(inputValor).toHaveFocus();
    const alerta = screen.getByRole("alert");
    expect(alerta.tagName).toBe("P");
    expect(alerta).toHaveTextContent("Digite um valor válido, maior que zero.");
    expect(alerta.querySelector("button")).toBeNull();
  });
});
