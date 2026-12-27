import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FraseInvestidor } from "@/lib/frasesInvestidor";
import { FraseDoDiaBanner } from "./FraseDoDiaBanner";
import { LivrinhoFrase } from "./LivrinhoFrase";

const { invokeCommandMock, fraseDoDia, sortearMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  sortearMock: vi.fn(),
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
  sortearFraseInvestidor: (...args: unknown[]) => sortearMock(...args),
}));

afterEach(() => {
  invokeCommandMock.mockReset();
  sortearMock.mockReset();
  sortearMock.mockImplementation(() => fraseDoDia);
});

sortearMock.mockImplementation(() => fraseDoDia);

function renderBanner(visivel: boolean) {
  invokeCommandMock.mockImplementation((comando: string) => {
    if (comando === "frase_preferencia_ler") return Promise.resolve(visivel);
    if (comando === "frase_preferencia_definir") return Promise.resolve();
    return Promise.reject(new Error(`comando inesperado: ${comando}`));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <LivrinhoFrase />
      <FraseDoDiaBanner />
    </QueryClientProvider>,
  );
}

describe("FraseDoDiaBanner", () => {
  it("não aparece quando a frase está desligada em Configurações", async () => {
    renderBanner(false);
    await waitFor(() => expect(invokeCommandMock).toHaveBeenCalledWith("frase_preferencia_ler"));
    expect(screen.queryByText(/Preço é o que você paga/)).not.toBeInTheDocument();
  });

  it("mostra a frase com autor, obra e ano à vista", async () => {
    renderBanner(true);
    expect(await screen.findByText(/Preço é o que você paga/)).toBeInTheDocument();
    expect(screen.getByText(/Warren Buffett · Carta anual aos acionistas da Berkshire Hathaway, 2008/)).toBeInTheDocument();
  });

  it("F5: centralizada em max-w-xl, sem truncate, com botão inline Ocultar", async () => {
    const { container } = renderBanner(true);
    await screen.findByText(/Preço é o que você paga/);

    const secao = container.querySelector('section[aria-label="Frase do Investidor"]');
    expect(secao).toBeInTheDocument();
    expect(secao?.className).toContain("max-w-xl");
    expect(secao?.className).toContain("text-center");

    const botao = screen.getByRole("button", { name: /ver a fonte da frase/i });
    expect(botao.className).not.toContain("truncate");
    expect(botao.className).toContain("text-destaque");

    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("frase_preferencia_definir", { visivel: false }),
    );
    await waitFor(() => expect(screen.queryByText(/Preço é o que você paga/)).not.toBeInTheDocument());
  });

  it("botão Ocultar da tela dentro da auditoria também grava frase_visivel=false", async () => {
    renderBanner(true);
    fireEvent.click(await screen.findByRole("button", { name: /ver a fonte da frase/i }));

    fireEvent.click(await screen.findByRole("button", { name: "Ocultar da tela" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("frase_preferencia_definir", { visivel: false }),
    );
    await waitFor(() => expect(screen.queryByText(/Preço é o que você paga/)).not.toBeInTheDocument());
  });

  it("(Proposta B) popover de auditoria usa w-96 max-w-full", async () => {
    renderBanner(true);
    fireEvent.click(await screen.findByRole("button", { name: /ver a fonte da frase/i }));
    const dialog = await screen.findByRole("dialog", { name: /Carta anual aos acionistas da Berkshire Hathaway/i });
    expect(dialog.className).toContain("w-96");
    expect(dialog.className).toContain("max-w-full");
  });

  it("clicar na frase abre a auditoria: trecho original, fonte primária e busca do trecho", async () => {
    renderBanner(true);
    fireEvent.click(await screen.findByRole("button", { name: /ver a fonte da frase/i }));

    expect(await screen.findByText(/Price is what you pay; value is what you get\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /abrir a fonte/i })).toHaveAttribute("href", fraseDoDia.url);
    const busca = screen.getByRole("link", { name: /buscar o trecho/i });
    const params = new URL(busca.getAttribute("href")!).searchParams;
    expect(params.get("tbm")).toBe("bks");
    expect(params.get("q")).toBe('"Price is what you pay; value is what you get"');
  });

  it("INT-CSC-P9: popover de auditoria da frase expõe diálogo com nome acessível", async () => {
    renderBanner(true);
    fireEvent.click(await screen.findByRole("button", { name: /ver a fonte da frase/i }));

    expect(
      await screen.findByRole("dialog", { name: /Carta anual aos acionistas da Berkshire Hathaway/i }),
    ).toBeInTheDocument();
  });

  it("o livrinho esconde e mostra a frase e grava frase_visivel", async () => {
    renderBanner(true);
    await screen.findByText(/Preço é o que você paga/);

    fireEvent.click(screen.getByRole("button", { name: "Frase do Investidor" }));

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("frase_preferencia_definir", { visivel: false }),
    );
    await waitFor(() => expect(screen.queryByText(/Preço é o que você paga/)).not.toBeInTheDocument());
  });

  it("a dica do livrinho é Frase do Investidor", async () => {
    renderBanner(true);
    const livrinho = await screen.findByRole("button", { name: "Frase do Investidor" });
    expect(livrinho).toHaveAttribute("title", "Frase do Investidor");
    await waitFor(() => expect(livrinho).toHaveAttribute("aria-pressed", "true"));
  });

  it("frase do investidor troca na virada do dia com o app aberto", async () => {
    vi.useFakeTimers();
    try {
      invokeCommandMock.mockImplementation((comando: string) => {
        if (comando === "frase_preferencia_ler") return Promise.resolve(true);
        return Promise.resolve();
      });

      const dataHoje = new Date(2026, 10, 8, 23, 59, 0);
      const dataAmanha = new Date(2026, 10, 9, 0, 1, 0);
      vi.setSystemTime(dataHoje);

      const { sortearFraseInvestidor: sortearReal } = await vi.importActual<
        typeof import("@/lib/frasesInvestidor")
      >("@/lib/frasesInvestidor");

      const fHoje = sortearReal(dataHoje)!;
      const fAmanha = sortearReal(dataAmanha)!;
      expect(fHoje.texto).not.toBe(fAmanha.texto);

      sortearMock.mockImplementation((quando?: Date) => sortearReal(quando));

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(["frase", "preferencia"], true);

      render(
        <QueryClientProvider client={queryClient}>
          <FraseDoDiaBanner />
        </QueryClientProvider>,
      );

      expect(screen.getByText(new RegExp(fHoje.texto))).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(2 * 60 * 1000);
      });

      expect(screen.getByText(new RegExp(fAmanha.texto))).toBeInTheDocument();
      expect(screen.queryByText(new RegExp(fHoje.texto))).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      sortearMock.mockImplementation(() => fraseDoDia);
    }
  });
});
