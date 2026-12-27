import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Calculadoras } from "./Calculadoras";
import { responderComando } from "./respostasDeTeste";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

// Stubs de jsdom que os primitivos Base UI e o Recharts exigem.
beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(responderComando);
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
});

function renderizar(rota = "/calculadoras") {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <MemoryRouter initialEntries={[rota]}>
        <Calculadoras />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Sem `?aba=` a rota abre a Mesa; os testes de uma calculadora abrem direto por ela. */
const JUROS = "/calculadoras?aba=juros-compostos";

function campoAporteMensal(): HTMLInputElement {
  return screen.getByRole("textbox", { name: /Aporte mensal/ }) as HTMLInputElement;
}

describe("Calculadoras", () => {
  it("renderiza o heading de nível 1 'Calculadoras'", () => {
    renderizar();
    expect(screen.getByRole("heading", { level: 1, name: "Calculadoras" })).toBeTruthy();
  });

  it("abrir Juros Compostos pela URL: nenhuma outra calculadora nem o câmbio são pedidos", async () => {
    renderizar(JUROS);
    expect(await screen.findByText("Saldo ao final")).toBeTruthy();
    // Juros Compostos pede só a conta principal e as taxas do dia (sem lote extra de alavancas).
    const comandos = new Set(invokeMock.mock.calls.map(([comando]) => comando));
    expect([...comandos].sort()).toEqual(["calculadora_juros_compostos", "taxas_referencia"]);
  });

  it("a conta chega ao Rust em inteiros: centavos, pontos-base e meses", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    expect(invokeMock).toHaveBeenCalledWith("calculadora_juros_compostos", {
      entrada: { inicialCentavos: 0, aporteCentavos: 50_000, taxaAnualBp: 1_000, meses: 240, inflacaoAnualBp: 450 },
    });
  });

  it("valor digitado sobrevive à troca de calculadora pela Mesa", async () => {
    renderizar(JUROS);
    fireEvent.change(campoAporteMensal(), { target: { value: "900" } });
    fireEvent.click(screen.getByRole("button", { name: "Voltar à Mesa" }));
    fireEvent.click(screen.getByRole("button", { name: /Qual financiamento sai mais barato\?/ }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar à Mesa" }));
    fireEvent.click(screen.getByRole("button", { name: /Quanto meu dinheiro vira\?/ }));
    expect(campoAporteMensal().value).toBe("900");
  });

  it("troca direta pelo Rail preserva o valor digitado e não dispara IPC extra na abertura", async () => {
    renderizar(JUROS);
    await screen.findByText("Saldo ao final");
    expect(screen.getAllByRole("button", { name: "Voltar à Mesa" })).toHaveLength(1);
    const comandosIniciais = new Set(invokeMock.mock.calls.map(([comando]) => comando));
    expect([...comandosIniciais].sort()).toEqual(["calculadora_juros_compostos", "taxas_referencia"]);

    fireEvent.change(campoAporteMensal(), { target: { value: "900" } });

    const nav = screen.getByRole("navigation", { name: "Calculadoras" });
    const botaoSac = within(nav).getByRole("button", { name: /SAC × Price/ });
    fireEvent.click(botaoSac);
    expect(await screen.findByText("SAC — parcela que cai")).toBeTruthy();
    expect(botaoSac).toHaveAttribute("aria-current", "page");

    const botaoJuros = within(nav).getByRole("button", { name: /Juros Compostos/ });
    fireEvent.click(botaoJuros);
    expect(botaoJuros).toHaveAttribute("aria-current", "page");
    expect(campoAporteMensal().value).toBe("900");
  });

  it("texto que não é número avisa no próprio campo", () => {
    renderizar(JUROS);
    fireEvent.change(campoAporteMensal(), { target: { value: "abc" } });
    expect(campoAporteMensal().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(/Use só números/)).toBeTruthy();
  });

  it("a aba vem da URL e o sistema mais barato acende como mais vantajoso", async () => {
    renderizar("/calculadoras?aba=sac-price");
    const sac = await screen.findByRole("region", { name: /SAC — parcela que cai — mais vantajoso/ });
    expect(sac.textContent).toContain("Mais vantajoso");
    expect(screen.getByText("Mais vantajoso")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /Price — parcela fixa — mais vantajoso/ })).toBeNull();
    const heroi = screen.getByText("Escolhendo SAC você economiza");
    expect(heroi).toBeTruthy();
    expect(heroi.compareDocumentPosition(sac) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("amortizar ou investir: o vencedor acende e a virada é contada", async () => {
    renderizar("/calculadoras?aba=amortizar-investir");
    expect(await screen.findByRole("region", { name: /Amortizar — mais vantajoso/ })).toBeTruthy();
    expect(screen.getByText(/até 10 anos, investir estava na frente/)).toBeTruthy();
  });

  it("navegação externa via ?aba= (ex.: Ctrl+K) inclui a aba em visitadas e mantém o painel montado ao sair para outra aba", async () => {
    function NavegacaoExterna() {
      const navegar = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navegar("/calculadoras?aba=sac-price")}>
            Ir para SAC externo
          </button>
          <button type="button" onClick={() => navegar("/calculadoras?aba=conversor")}>
            Ir para Conversor externo
          </button>
        </>
      );
    }

    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <MemoryRouter initialEntries={["/calculadoras?aba=juros-compostos"]}>
          <NavegacaoExterna />
          <Calculadoras />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("Saldo ao final");

    // 1. Navega externamente para sac-price e altera a visão local (Parcela -> Saldo devedor)
    fireEvent.click(screen.getByRole("button", { name: "Ir para SAC externo" }));
    expect(await screen.findByText("SAC — parcela que cai")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Saldo devedor" }));
    expect(screen.getByRole("radio", { name: "Saldo devedor" })).toHaveAttribute("aria-checked", "true");

    // 2. Navega externamente para outra aba; sac-price deve continuar montado (hidden) em visitadas
    fireEvent.click(screen.getByRole("button", { name: "Ir para Conversor externo" }));
    expect(await screen.findByText("Valor em BRL")).toBeTruthy();

    const painelSac = document.querySelector('section[aria-labelledby="titulo-sac-price"]');
    expect(painelSac).not.toBeNull();
    expect(painelSac).toHaveAttribute("hidden");
    expect(within(painelSac as HTMLElement).getByRole("radio", { name: "Saldo devedor", hidden: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });
});
