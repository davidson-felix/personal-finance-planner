import { useCallback, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ArquivoMiniaturaBotao } from "./ArquivoMiniaturaBotao";

const { invokeCommandMock, convertFileSrcMock } = vi.hoisted(() => ({
  invokeCommandMock: vi.fn(),
  convertFileSrcMock: vi.fn((caminho: string) => `asset://${caminho}`),
}));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: convertFileSrcMock }));

import * as useMiniaturaModule from "@/hooks/useMiniatura";

describe("ArquivoMiniaturaBotao memoization", () => {
  it("não re-renderiza quando o componente pai atualiza um estado não relacionado", () => {
    const useMiniaturaSpy = vi.spyOn(useMiniaturaModule, "useMiniatura");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    function ComponentePai() {
      const [contador, setContador] = useState(0);
      const onAbrirEstavel = useCallback((_caminho: string) => {}, []);

      return (
        <div>
          <button type="button" onClick={() => setContador((c) => c + 1)}>
            Incrementar ({contador})
          </button>
          <ArquivoMiniaturaBotao
            caminho="C:/docs/fatura.pdf"
            nomeArquivo="fatura.pdf"
            tipo="documento"
            onAbrir={onAbrirEstavel}
          />
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <ComponentePai />
      </QueryClientProvider>,
    );
    expect(useMiniaturaSpy).toHaveBeenCalledTimes(1);

    const botaoIncremento = screen.getByRole("button", { name: /Incrementar/ });
    fireEvent.click(botaoIncremento);
    expect(screen.getByRole("button", { name: "Incrementar (1)" })).toBeInTheDocument();

    // Props estáveis + React.memo impedem re-renderização do botão de miniatura
    expect(useMiniaturaSpy).toHaveBeenCalledTimes(1);

    useMiniaturaSpy.mockRestore();
  });

  it("Enter na miniatura abre o arquivo uma vez e o foco não sai do botão", async () => {
    const user = userEvent.setup();
    const onAbrir = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <ArquivoMiniaturaBotao
          caminho="C:/docs/fatura.pdf"
          nomeArquivo="fatura.pdf"
          tipo="documento"
          onAbrir={onAbrir}
        />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "fatura.pdf" });
    botao.focus();
    expect(botao).toHaveFocus();

    await user.keyboard("{Enter}");

    expect(onAbrir).toHaveBeenCalledTimes(1);
    expect(onAbrir).toHaveBeenCalledWith("C:/docs/fatura.pdf");
    expect(botao).toHaveFocus();
  });

  it("Espaço na miniatura abre o arquivo uma vez e o foco não sai do botão", async () => {
    const user = userEvent.setup();
    const onAbrir = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <ArquivoMiniaturaBotao
          caminho="C:/docs/fatura.pdf"
          nomeArquivo="fatura.pdf"
          tipo="documento"
          onAbrir={onAbrir}
        />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "fatura.pdf" });
    botao.focus();
    expect(botao).toHaveFocus();

    await user.keyboard(" ");

    expect(onAbrir).toHaveBeenCalledTimes(1);
    expect(onAbrir).toHaveBeenCalledWith("C:/docs/fatura.pdf");
    expect(botao).toHaveFocus();
  });

  it("clique na miniatura abre o arquivo", async () => {
    const user = userEvent.setup();
    const onAbrir = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <ArquivoMiniaturaBotao
          caminho="C:/docs/fatura.pdf"
          nomeArquivo="fatura.pdf"
          tipo="documento"
          onAbrir={onAbrir}
        />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "fatura.pdf" });
    await user.click(botao);

    expect(onAbrir).toHaveBeenCalledTimes(1);
    expect(onAbrir).toHaveBeenCalledWith("C:/docs/fatura.pdf");
  });

  it("segurar Enter na miniatura abre o arquivo uma vez só", () => {
    const onAbrir = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <ArquivoMiniaturaBotao
          caminho="C:/docs/fatura.pdf"
          nomeArquivo="fatura.pdf"
          tipo="documento"
          onAbrir={onAbrir}
        />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "fatura.pdf" });
    fireEvent.keyDown(botao, { key: "Enter", code: "Enter", repeat: false });
    fireEvent.keyDown(botao, { key: "Enter", code: "Enter", repeat: true });
    fireEvent.keyDown(botao, { key: "Enter", code: "Enter", repeat: true });

    expect(onAbrir).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Enter na miniatura não é tratado como abrir", () => {
    const onAbrir = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <ArquivoMiniaturaBotao
          caminho="C:/docs/fatura.pdf"
          nomeArquivo="fatura.pdf"
          tipo="documento"
          onAbrir={onAbrir}
        />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "fatura.pdf" });
    fireEvent.keyDown(botao, { key: "Enter", code: "Enter", ctrlKey: true });

    expect(onAbrir).toHaveBeenCalledTimes(0);
  });
});
