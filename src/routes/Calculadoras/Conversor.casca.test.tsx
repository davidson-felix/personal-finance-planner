import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversor } from "./Conversor";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeMock }));

const PTAX = { fonteNome: "Banco Central (PTAX)", fonteUrl: "https://www.bcb.gov.br" };
let taxas: Record<string, unknown> = {};

beforeEach(() => {
  localStorage.clear();
  taxas = { USD: { taxaBrlNanos: 5_200_000_000, ...PTAX } };
  invokeMock.mockReset();
  invokeMock.mockImplementation((comando: string) => {
    if (comando === "conversor_taxas") return Promise.resolve({ obtidoEm: "2026-09-30T10:00:00Z", taxas });
    if (comando === "conversor_historico") return Promise.resolve([]);
    return Promise.reject(new Error(`comando inesperado: ${comando}`));
  });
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

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Conversor />
    </QueryClientProvider>,
  );
}

/**
 * O selo é o `span` com ícone + palavra (o texto repete no anúncio ao leitor de
 * tela); o neutro usa `fg-muted`, nunca o semáforo.
 */
async function seloNeutro(texto: string) {
  const achados = await screen.findAllByText(texto);
  const selo = achados.find((el) => el.tagName === "SPAN" && el.querySelector("svg"));
  expect(selo, `selo «${texto}» com ícone`).toBeDefined();
  expect(selo!.className).toMatch(/fg-muted/);
}

describe("Conversor na casca nova", () => {
  it("moedas e valor em «Seus números», sem − e + (a conversão é linear); a coluna «Entradas» saiu", async () => {
    renderizar();
    const numeros = await screen.findByRole("region", { name: "Seus números" });
    expect(within(numeros).getByRole("textbox", { name: /Valor em USD/ })).toBeInTheDocument();
    expect(within(numeros).getByRole("button", { name: "Inverter moedas" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Entradas" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Aumentar/ })).toBeNull();
  });

  it("com cotação: selo neutro com a data, e a resposta acima de «Seus números»", async () => {
    renderizar();
    await seloNeutro("Cotação de 30/09");
    const resposta = screen.getByText(/R\$\s520,00/);
    expect(resposta.compareDocumentPosition(screen.getByRole("region", { name: "Seus números" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sem cotação: selo neutro «Sem cotação agora»", async () => {
    taxas = {};
    renderizar();
    await seloNeutro("Sem cotação agora");
  });
});
