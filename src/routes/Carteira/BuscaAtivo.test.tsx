import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATRASO_BUSCA_MS } from "@/hooks/usePortfolio";
import type { PosicaoComCotacao } from "@/types/domain";
import { BuscaAtivo, type EscolhaAtivo } from "./BuscaAtivo";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));

const PETR4_NA_CARTEIRA = {
  id: "1",
  tipo: "acao",
  ticker: "PETR4",
  moeda: "BRL",
} as PosicaoComCotacao;

function Controlado({ onEscolher }: { onEscolher: (e: EscolhaAtivo) => void }) {
  const [valor, setValor] = useState("");
  return (
    <BuscaAtivo valor={valor} onValorChange={setValor} onEscolher={onEscolher} posicoes={[PETR4_NA_CARTEIRA]} />
  );
}

function renderizar(onEscolher = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <Controlado onEscolher={onEscolher} />
    </QueryClientProvider>,
  );
  return { onEscolher, campo: screen.getByLabelText("Buscar ativo") };
}

async function passarAtraso() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ATRASO_BUSCA_MS);
  });
}

describe("BuscaAtivo", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    invokeCommandMock.mockReset();
    // `cmdk` mede a lista e rola até o item ativo; o jsdom não tem nenhum dos dois.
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
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("usa borda de campo (border-field-border) para contraste WCAG 1.4.11", () => {
    const { campo } = renderizar();
    const raiz = campo.closest("[data-slot='command']");
    expect(raiz?.className).toContain("border-field-border");
    expect(raiz?.className).not.toContain("border-input");
  });

  it("ativo da carteira aparece na hora, sem ir à rede", () => {
    renderizar();
    fireEvent.change(screen.getByLabelText("Buscar ativo"), { target: { value: "P" } });

    expect(screen.getByText("Na carteira")).toBeInTheDocument();
    expect(screen.getByText("PETR4")).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("só busca depois da pausa na digitação, uma vez por termo", async () => {
    invokeCommandMock.mockResolvedValue([
      { simbolo: "BTC-USD", nome: "Bitcoin USD", tipo: "cripto", moeda: "USD", bolsa: "Cripto" },
    ]);
    const { campo } = renderizar();

    fireEvent.change(campo, { target: { value: "bt" } });
    fireEvent.change(campo, { target: { value: "btc" } });
    expect(invokeCommandMock).not.toHaveBeenCalled();
    await passarAtraso();

    expect(await screen.findByText("Bitcoin USD")).toBeInTheDocument();
    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
    expect(invokeCommandMock).toHaveBeenCalledWith("portfolio_buscar_ativos", { termo: "BTC" });
  });

  it("escolher um resultado preenche código, tipo e moeda", async () => {
    invokeCommandMock.mockResolvedValue([
      { simbolo: "AAPL", nome: "Apple Inc.", tipo: "acao_us", moeda: "USD", bolsa: "EUA" },
    ]);
    const { campo, onEscolher } = renderizar();

    fireEvent.change(campo, { target: { value: "apple" } });
    await passarAtraso();
    fireEvent.click(await screen.findByText("Apple Inc."));

    expect(onEscolher).toHaveBeenCalledWith({ ticker: "AAPL", tipo: "acao_us", moeda: "USD", nome: "Apple Inc." });
    expect(campo).toHaveValue("AAPL");
    expect(screen.queryByText("Resultados")).not.toBeInTheDocument();
  });

  it("busca fora do ar não trava: oferece usar o código digitado", async () => {
    invokeCommandMock.mockRejectedValue("sem rede");
    const { campo, onEscolher } = renderizar();

    fireEvent.change(campo, { target: { value: "xpto3" } });
    await passarAtraso();

    expect(await screen.findByText("Busca indisponível agora. Use o código digitado.")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Usar “XPTO3” como digitado"));
    expect(onEscolher).toHaveBeenCalledWith({ ticker: "XPTO3" });
  });

  it("INT-CAR-D2: Esc durante composição IME não fecha a lista", () => {
    const { campo } = renderizar();
    fireEvent.change(campo, { target: { value: "P" } });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "Escape", isComposing: true });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "Escape", keyCode: 229 });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();
  });

  it("INT-CAR-D2: Esc fecha a lista e ArrowDown/ArrowUp reabre quando há texto digitado", () => {
    const { campo } = renderizar();
    fireEvent.change(campo, { target: { value: "P" } });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.queryByText("Na carteira")).not.toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "ArrowDown" });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.queryByText("Na carteira")).not.toBeInTheDocument();

    fireEvent.keyDown(campo, { key: "ArrowUp" });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();
  });

  it("INT-CAR-D2: sair do campo com Tab fecha a lista", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <Controlado onEscolher={vi.fn()} />
        <button type="button">Próximo campo</button>
      </QueryClientProvider>,
    );
    const campo = screen.getByLabelText("Buscar ativo");
    await user.click(campo);
    await user.type(campo, "P");
    expect(screen.getByText("Na carteira")).toBeInTheDocument();

    await user.tab();
    expect(screen.getByRole("button", { name: "Próximo campo" })).toHaveFocus();
    expect(screen.queryByText("Na carteira")).not.toBeInTheDocument();
  });

  it("INT-CAR-D9: região status aria-live=polite sempre montada anuncia carregamento, erro e vazio e lista expõe aria-busy", async () => {
    let resolverBusca!: (v: unknown[]) => void;
    invokeCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolverBusca = resolve;
        }),
    );
    const { campo } = renderizar();

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");

    fireEvent.change(campo, { target: { value: "zzzz" } });
    await passarAtraso();

    const lista = document.querySelector("[data-slot='command-list']");
    expect(lista).toHaveAttribute("aria-busy", "true");
    expect(status.textContent).toMatch(/Buscando/i);

    await act(async () => {
      resolverBusca([]);
    });
    await waitFor(() => expect(lista).not.toHaveAttribute("aria-busy", "true"));
    expect(status.textContent).toMatch(/Nenhum resultado/i);

    invokeCommandMock.mockRejectedValueOnce("sem rede");
    fireEvent.change(campo, { target: { value: "yyyy" } });
    await passarAtraso();
    await waitFor(() => expect(status.textContent).toMatch(/Busca indisponível/i));
  });

  it("revisor · onBlur com relatedTarget não-Node fecha lista sem lançar TypeError", () => {
    const { campo } = renderizar();
    fireEvent.change(campo, { target: { value: "P" } });
    expect(screen.getByText("Na carteira")).toBeInTheDocument();

    expect(() => {
      fireEvent.blur(campo, { relatedTarget: window as unknown as EventTarget });
    }).not.toThrow();
    expect(screen.queryByText("Na carteira")).not.toBeInTheDocument();
  });
});
