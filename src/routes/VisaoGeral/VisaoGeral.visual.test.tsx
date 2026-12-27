import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FraseInvestidor } from "@/lib/frasesInvestidor";
import { VisaoGeral } from "./VisaoGeral";

const { invokeCommandMock, fraseDoDia } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  fraseDoDia: {
    id: "buffett-2008-preco-valor",
    texto: "Preço é o que você paga. Valor é o que você leva.",
    autor: "Warren Buffett",
    fonte: "Carta anual aos acionistas da Berkshire Hathaway",
    ano: 2008,
    original: "Price is what you pay; value is what you get.",
    url: "https://www.berkshirehathaway.com/letters/2008ltr.pdf",
  } satisfies FraseInvestidor,
}));

vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/lib/frasesInvestidor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/frasesInvestidor")>()),
  sortearFraseInvestidor: () => fraseDoDia,
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => {}) }),
}));

function renderVisaoGeral(openCommandBar: () => void = () => {}) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "frase_preferencia_ler") return Promise.resolve(true);
    if (comando === "ticker_preferencia_ler") return Promise.resolve(true);
    if (comando === "ticker_dados") return Promise.resolve({ obtidoEm: "2026-09-22T10:00:00Z", itens: [] });
    if (comando === "scan_list_years") return Promise.resolve(["2026"]);
    if (comando === "scan_list_months") return Promise.resolve(["SET"]);
    if (comando === "scan_visao_geral") return Promise.resolve({ contasDoMes: [], totais: { SET: { total: 0, pendentes: 0, contas: 0, porCategoria: {} } } });
    if (comando === "orcamento_read") return Promise.resolve({ receitaMensalPrevista: 5000_00, metas: {} });
    if (comando === "caixa_pendentes") return Promise.resolve([]);
    if (comando === "portfolio_evolucao_patrimonial") return Promise.resolve([]);
    if (comando === "migracao_historico_gastos_mensais") return Promise.resolve([]);
    return Promise.resolve(null);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Outlet context={{ openCommandBar }} />,
        children: [{ index: true, element: <VisaoGeral /> }],
      },
    ],
    { initialEntries: ["/"] },
  );
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("Visão Geral · guardiões 8b estilo 5", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });

  afterEach(() => invokeCommandMock.mockReset());

  it("não duplica a pílula da Central de Comandos no cabeçalho (ela fica só na Titlebar)", async () => {
    renderVisaoGeral();

    await screen.findByRole("heading", { level: 1 });

    expect(screen.queryByRole("button", { name: /Central de Comandos/i })).not.toBeInTheDocument();
  });

  it("o cabeçalho do mês vem antes da frase do dia, que aparece inteira e sem truncate", async () => {
    renderVisaoGeral();

    const h1 = await screen.findByRole("heading", { level: 1 });
    const secao = await screen.findByRole("region", { name: "Frase do Investidor" });
    const conta = await screen.findByRole("region", { name: "Conta da vez" }).catch(() => null);

    // O h1 vem antes da seção da frase no DOM, e a frase vem antes da Conta da vez
    const posicao = h1.compareDocumentPosition(secao);
    expect(posicao & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    if (conta) {
      expect(secao.compareDocumentPosition(conta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    // Mostra a frase inteira e o botão NÃO tem classe truncate
    const botaoFrase = screen.getByRole("button", { name: /Preço é o que você paga/i });
    expect(botaoFrase).toBeInTheDocument();
    expect(botaoFrase.className).not.toContain("truncate");
  });

  it("a Visão Geral não tem botão «Ocultar cotações»", async () => {
    renderVisaoGeral();

    await screen.findByRole("heading", { level: 1 });
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole("button", { name: /ocultar cotações/i })).not.toBeInTheDocument();
  });
});
