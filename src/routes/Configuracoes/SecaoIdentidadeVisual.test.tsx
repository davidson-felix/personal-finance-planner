import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IconTheme } from "@/types/configuracoes";
import { limparDesfazerPendente } from "@/lib/desfazerProtecao";
import { SecaoIdentidadeVisual } from "./SecaoIdentidadeVisual";

const estado = vi.hoisted(() => {
  const capturar = vi.fn((_msg: string, opts?: { action?: { onClick?: () => void } }) => {
    estadoRef.ultimoDesfazer = opts?.action?.onClick ?? null;
    return "toast-id";
  });
  const estadoRef = {
    tema: undefined as IconTheme | undefined,
    readPending: false,
    readError: false,
    setPending: false,
    refetch: vi.fn(),
    mutate: vi.fn((_tema: string, opcoes?: { onSettled?: () => void }) => opcoes?.onSettled?.()),
    mutateAsync: vi.fn((_tema: string) => Promise.resolve()),
    ultimoDesfazer: null as (() => void) | null,
    capturarToast: capturar,
  };
  return estadoRef;
});

vi.mock("@/hooks/useIconTheme", () => ({
  useIconThemeRead: () => ({
    data: estado.tema,
    isPending: estado.readPending,
    isError: estado.readError,
    refetch: estado.refetch,
  }),
  useIconThemeSet: () => ({ mutate: estado.mutate, mutateAsync: estado.mutateAsync, isPending: estado.setPending }),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(
    vi.fn((...args: Parameters<typeof estado.capturarToast>) => estado.capturarToast(...args)),
    {
      success: vi.fn((...args: Parameters<typeof estado.capturarToast>) => estado.capturarToast(...args)),
      error: vi.fn(),
      dismiss: vi.fn(),
    },
  ),
}));

describe("SecaoIdentidadeVisual", () => {
  beforeEach(() => {
    estado.tema = undefined;
    estado.readPending = false;
    estado.readError = false;
    estado.setPending = false;
    estado.refetch.mockClear();
    estado.mutate.mockClear();
    estado.mutateAsync.mockClear();
    estado.ultimoDesfazer = null;
    limparDesfazerPendente();
  });

  it("oferece os 5 temas e marca o Ouro quando o backend devolve ouro", () => {
    estado.tema = "ouro";
    render(<SecaoIdentidadeVisual parte="basico" />);
    expect(screen.getAllByRole("option")).toHaveLength(5);
    expect(screen.getByLabelText("Ícone do app")).toHaveValue("ouro");
    expect(screen.getByRole("option", { name: /Escudo/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Grafite/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Escovado/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Prata/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Cobre/ })).toBeInTheDocument();
  });

  it("antes da leitura chegar, o Ouro é o marcado", () => {
    render(<SecaoIdentidadeVisual parte="basico" />);
    expect(screen.getByLabelText("Ícone do app")).toHaveValue("ouro");
  });

  it("alias legado monogram marca a Prata", () => {
    estado.tema = "monogram";
    render(<SecaoIdentidadeVisual parte="basico" />);
    expect(screen.getByLabelText("Ícone do app")).toHaveValue("silver");
  });

  it("selecionar os temas novos pede barras e escovado", async () => {
    estado.tema = "ouro";
    render(<SecaoIdentidadeVisual parte="basico" />);
    const select = screen.getByLabelText("Ícone do app");
    fireEvent.change(select, { target: { value: "barras" } });
    await waitFor(() => expect(estado.mutateAsync).toHaveBeenLastCalledWith("barras"));
    fireEvent.change(select, { target: { value: "escovado" } });
    await waitFor(() => expect(estado.mutateAsync).toHaveBeenLastCalledWith("escovado"));
  });

  it("selecionar Prata pede o tema silver; selecionar o que já está marcado não faz nada", async () => {
    estado.tema = "ouro";
    render(<SecaoIdentidadeVisual parte="basico" />);
    const select = screen.getByLabelText("Ícone do app");
    fireEvent.change(select, { target: { value: "ouro" } });
    expect(estado.mutateAsync).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "silver" } });
    await waitFor(() => expect(estado.mutateAsync).toHaveBeenCalledWith("silver"));
  });

  it("B-CFG-3: Desfazer da troca de ícone chama mutateAsync com o tema anterior", async () => {
    estado.tema = "ouro";
    render(<SecaoIdentidadeVisual parte="basico" />);
    fireEvent.change(screen.getByLabelText("Ícone do app"), { target: { value: "barras" } });
    await waitFor(() => expect(estado.mutateAsync).toHaveBeenCalledWith("barras"));
    expect(estado.ultimoDesfazer).not.toBeNull();

    await act(async () => {
      estado.ultimoDesfazer?.();
    });

    await waitFor(() => expect(estado.mutateAsync).toHaveBeenLastCalledWith("ouro"));
    expect(estado.mutateAsync).toHaveBeenCalledTimes(2);
  });

  it("parte='basico' durante definirTema.isPending usa aria-disabled mantendo foco e ignora onChange", () => {
    estado.tema = "ouro";
    estado.setPending = true;
    render(<SecaoIdentidadeVisual parte="basico" />);

    const select = screen.getByLabelText("Ícone do app") as HTMLSelectElement;
    select.focus();
    expect(select).toHaveFocus();
    expect(select).not.toBeDisabled();
    expect(select).toHaveAttribute("aria-disabled", "true");
    expect(select).toHaveAttribute("aria-busy", "true");

    fireEvent.change(select, { target: { value: "barras" } });
    expect(estado.mutateAsync).not.toHaveBeenCalled();
    expect(select).toHaveFocus();
  });

  it("parte='basico' fica disabled apenas enquanto carrega ou em erro", () => {
    estado.readPending = true;
    const { rerender } = render(<SecaoIdentidadeVisual parte="basico" />);
    expect(screen.getByLabelText("Ícone do app")).toBeDisabled();

    estado.readPending = false;
    estado.readError = true;
    rerender(<SecaoIdentidadeVisual parte="basico" />);
    expect(screen.getByLabelText("Ícone do app")).toBeDisabled();
  });
});
