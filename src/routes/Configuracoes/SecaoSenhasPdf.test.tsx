import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limparDesfazerPendente, oferecerDesfazer, useCtrlZDaProtecao } from "@/lib/desfazerProtecao";

const estado = vi.hoisted(() => ({
  emissores: [] as { id: string; rotulo: string; padrao: string }[],
  listarPending: false,
  salvarMutate: vi.fn(),
  salvarReset: vi.fn(),
  removerMutate: vi.fn(),
  removerReset: vi.fn(),
}));
vi.mock("@/hooks/useSenhasPdf", () => ({
  useSenhasPdfListar: () => ({ data: estado.emissores, isPending: estado.listarPending, isError: false, refetch: vi.fn() }),
  useSenhasPdfSalvar: () => ({ mutateAsync: estado.salvarMutate, isPending: false, reset: estado.salvarReset }),
  useSenhasPdfRemover: () => ({ mutateAsync: estado.removerMutate, isPending: false, reset: estado.removerReset }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

import { SecaoSenhasPdf } from "./SecaoSenhasPdf";

function OuvinteCtrlZ() {
  useCtrlZDaProtecao(true);
  return null;
}

function renderizar(opcoes?: { initialEntries?: Array<string | { pathname: string; state?: unknown }>; expandir?: boolean }) {
  const resultado = render(
    <MemoryRouter initialEntries={opcoes?.initialEntries ?? ["/configuracoes"]}>
      <OuvinteCtrlZ />
      <SecaoSenhasPdf parte="basico" />
    </MemoryRouter>,
  );
  if (opcoes?.expandir !== false) {
    fireEvent.click(screen.getByRole("button", { name: /Ver senhas|Salvar senha/ }));
  }
  return resultado;
}

describe("SecaoSenhasPdf", () => {
  beforeEach(() => {
    estado.emissores = [];
    estado.listarPending = false;
    estado.salvarMutate.mockReset().mockResolvedValue({ reprocessados: 0 });
    estado.salvarReset.mockReset();
    estado.removerMutate.mockReset().mockResolvedValue(undefined);
    estado.removerReset.mockReset();
    limparDesfazerPendente();
  });

  afterEach(() => {
    limparDesfazerPendente();
  });

  it("adiciona emissor, padrão e senha com campo de senha mascarado", () => {
    renderizar();

    fireEvent.click(screen.getByRole("button", { name: "Adicionar emissor" }));
    const senha = screen.getByLabelText("Senha do PDF");
    expect(senha.getAttribute("type")).toBe("password");
    fireEvent.change(screen.getByLabelText("Emissor"), { target: { value: "Claro" } });
    fireEvent.change(screen.getByLabelText("Trecho do nome do arquivo"), { target: { value: "claro" } });
    fireEvent.change(senha, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));

    expect(estado.salvarMutate).toHaveBeenCalledWith(
{ rotulo: "Claro", padrao: "claro", senha: "123456" });
  });

  function adicionarEmissor(rotulo: string, padrao: string, senha: string) {
    fireEvent.click(screen.getByRole("button", { name: "Adicionar emissor" }));
    fireEvent.change(screen.getByLabelText("Emissor"), { target: { value: rotulo } });
    fireEvent.change(screen.getByLabelText("Trecho do nome do arquivo"), { target: { value: padrao } });
    fireEvent.change(screen.getByLabelText("Senha do PDF"), { target: { value: senha } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
  }

  it.each([
    ["emissor", "   ", "claro"],
    ["trecho do nome", "Claro", "   "],
  ])("%s só com espaço não chama o backend", (_campo, rotulo, padrao) => {
    renderizar();

    adicionarEmissor(rotulo, padrao, "123456");

    expect(estado.salvarMutate).not.toHaveBeenCalled();
  });

  it("apara emissor e trecho do nome, mas manda a senha como foi digitada", () => {
    renderizar();

    adicionarEmissor("  Claro  ", "  claro  ", "  x  ");

    expect(estado.salvarMutate).toHaveBeenCalledWith({ rotulo: "Claro", padrao: "claro", senha: "  x  " });
  });

  it("emissor salvo mostra só •••• e Substituir, nunca a senha", () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    renderizar();

    expect(screen.getByText("Claro")).toBeInTheDocument();
    expect(screen.getByText("••••")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Substituir senha de Claro" }));
    const nova = screen.getByLabelText("Nova senha de Claro");
    expect(nova.getAttribute("type")).toBe("password");
    expect((nova as HTMLInputElement).value).toBe("");

    fireEvent.change(nova, { target: { value: "novo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(estado.salvarMutate).toHaveBeenCalledWith(
{ id: "e1", rotulo: "Claro", padrao: "claro", senha: "novo" });
  });

  it("remover chama o backend com o id do emissor", () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    renderizar();

    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    expect(estado.removerMutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remover a senha de Claro agora" }));
    expect(estado.removerMutate).toHaveBeenCalledWith("e1");
  });

  it("(INT-CFG-B4) envio/remoção em voo bloqueia Esc no mesmo tick e expõe aria-busy/aria-disabled", async () => {
    let resolverSalvar!: (v: { reprocessados: number }) => void;
    let resolverRemover!: () => void;
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    estado.salvarMutate.mockImplementation(() => new Promise((r) => { resolverSalvar = r; }));
    estado.removerMutate.mockImplementation(() => new Promise<void>((r) => { resolverRemover = r; }));
    renderizar();

    // Substituir: submit + Esc no mesmo tick não fecha
    fireEvent.click(screen.getByRole("button", { name: "Substituir senha de Claro" }));
    const campo = screen.getByLabelText("Nova senha de Claro");
    fireEvent.change(campo, { target: { value: "nova123" } });
    fireEvent.submit(campo.closest("form")!);
    fireEvent.keyDown(campo, { key: "Escape" });

    expect(screen.getByLabelText("Nova senha de Claro")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-busy", "true");
      expect(screen.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    });
    resolverSalvar({ reprocessados: 0 });
    await waitFor(() => expect(screen.queryByLabelText("Nova senha de Claro")).not.toBeInTheDocument());

    // Remover: clique + Esc no mesmo tick não fecha
    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    const btnRemover = screen.getByRole("button", { name: "Remover a senha de Claro agora" });
    fireEvent.click(btnRemover);
    fireEvent.keyDown(btnRemover, { key: "Escape" });

    expect(screen.getByRole("group", { name: "Remover a senha de Claro" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Removendo a senha de Claro/ })).toHaveAttribute("aria-busy", "true");
      expect(screen.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    });
    resolverRemover();

    // FormNovoEmissor: submit + Esc no mesmo tick não fecha
    estado.salvarMutate.mockImplementation(() => new Promise((r) => { resolverSalvar = r; }));
    fireEvent.click(screen.getByRole("button", { name: "Adicionar emissor" }));
    fireEvent.change(screen.getByLabelText("Emissor"), { target: { value: "Vivo" } });
    fireEvent.change(screen.getByLabelText("Trecho do nome do arquivo"), { target: { value: "vivo" } });
    const campoSenha = screen.getByLabelText("Senha do PDF");
    fireEvent.change(campoSenha, { target: { value: "9999" } });
    const formNovo = campoSenha.closest("form")!;
    fireEvent.submit(formNovo);
    fireEvent.keyDown(campoSenha, { key: "Escape" });

    expect(screen.getByLabelText("Emissor")).toBeInTheDocument();
    await waitFor(() => {
      expect(within(formNovo).getByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-busy", "true");
      expect(within(formNovo).getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    });
    resolverSalvar({ reprocessados: 0 });
  });

  it("(INT-CFG-B6) botão Remover em voo atualiza aria-label para começar com Removendo (WCAG 2.5.3)", async () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    estado.removerMutate.mockImplementation(() => new Promise(() => {}));
    renderizar();

    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover a senha de Claro agora" }));

    const removendo = await screen.findByRole("button", { name: /^Removendo a senha de Claro/ });
    expect(removendo).toHaveAttribute("aria-busy", "true");
    expect(removendo).toHaveTextContent("Removendo…");
  });

  it("(INT-CFG-B9) painel Senhas de PDF expõe aria-controls e Esc interno fecha devolvendo foco ao gatilho", () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    renderizar({ expandir: false });

    const gatilho = screen.getByRole("button", { name: "Ver senhas" });
    expect(gatilho).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(gatilho);

    const idPainel = gatilho.getAttribute("aria-controls");
    expect(idPainel).toBeTruthy();
    expect(document.getElementById(idPainel!)).toBeInTheDocument();

    const botaoInterno = screen.getByRole("button", { name: "Substituir senha de Claro" });
    botaoInterno.focus();
    fireEvent.keyDown(botaoInterno, { key: "Escape" });

    expect(gatilho).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Substituir senha de Claro" })).not.toBeInTheDocument();
    expect(gatilho).toHaveFocus();
  });

  it("(INT-CFG-B13) scrollIntoView respeita prefers-reduced-motion: reduce", () => {
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    const matchMediaOriginal = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      renderizar({
        initialEntries: [{ pathname: "/configuracoes", state: { secao: "senhas-pdf" } }],
        expandir: false,
      });
      expect(scrollSpy).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
    } finally {
      window.matchMedia = matchMediaOriginal;
    }
  });

  it("(INT-CFG-B14) submeter Substituir ou Adicionar vazio foca 1º campo inválido com aria-invalid, aria-describedby e role=alert, limpando ao digitar e cancelar", () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    renderizar();

    // EmissorSalvo: submeter vazio
    fireEvent.click(screen.getByRole("button", { name: "Substituir senha de Claro" }));
    const campoSubstituir = screen.getByLabelText("Nova senha de Claro");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    expect(campoSubstituir).toHaveFocus();
    expect(campoSubstituir).toHaveAttribute("aria-invalid", "true");
    const alertaSub = screen.getByRole("alert");
    expect(campoSubstituir).toHaveAttribute("aria-describedby", alertaSub.id);

    fireEvent.change(campoSubstituir, { target: { value: "a" } });
    expect(campoSubstituir).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(estado.salvarReset).toHaveBeenCalled();

    // FormNovoEmissor: submeter vazio
    estado.salvarReset.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar emissor" }));
    const campoEmissor = screen.getByLabelText("Emissor");
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));

    expect(campoEmissor).toHaveFocus();
    expect(campoEmissor).toHaveAttribute("aria-invalid", "true");
    const alertaNovo = screen.getByRole("alert");
    expect(campoEmissor).toHaveAttribute("aria-describedby", alertaNovo.id);

    fireEvent.change(campoEmissor, { target: { value: "Claro" } });
    expect(campoEmissor).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(estado.salvarReset).toHaveBeenCalled();
  });

  it("(INT-CFG-B15) estado de carregamento de Senhas de PDF usa role=status", () => {
    estado.listarPending = true;
    renderizar();

    expect(screen.getByRole("status")).toHaveTextContent("Carregando…");
  });

  it("(INT-CFG-B16) confirmação e formulário inline de Senhas de PDF isolam Ctrl+Z da pilha de proteção", () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    renderizar();

    const desfazer = vi.fn();
    oferecerDesfazer("Mudança", desfazer);

    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    const btnCancelarRemover = screen.getByRole("button", { name: "Cancelar" });
    btnCancelarRemover.focus();
    fireEvent.keyDown(btnCancelarRemover, { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();

    fireEvent.click(btnCancelarRemover);
    fireEvent.click(screen.getByRole("button", { name: "Adicionar emissor" }));
    const btnCancelarNovo = screen.getByRole("button", { name: "Cancelar" });
    btnCancelarNovo.focus();
    fireEvent.keyDown(btnCancelarNovo, { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("VIS-CFG-S2+S6: painel usa borda lateral discreta, EmissorSalvo abre form/remoção em linha própria e Remover usa estilo destrutivo", () => {
    estado.emissores = [{ id: "e1", rotulo: "Claro", padrao: "claro" }];
    renderizar({ expandir: false });

    const gatilho = screen.getByRole("button", { name: "Ver senhas" });
    fireEvent.click(gatilho);
    const painel = document.getElementById(gatilho.getAttribute("aria-controls")!)!;
    expect(painel).toHaveClass("border-l-2", "border-border-hover", "pl-3.5");
    expect(painel.className).not.toContain("border-t");

    fireEvent.click(screen.getByRole("button", { name: "Substituir senha de Claro" }));
    const formSubstituir = screen.getByLabelText("Nova senha de Claro").closest("form")!;
    expect(formSubstituir).toHaveClass("flex-wrap");
    expect(formSubstituir.parentElement).toHaveClass("basis-full");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    fireEvent.click(screen.getByRole("button", { name: "Remover senha de Claro" }));
    const grupoRemover = screen.getByRole("group", { name: "Remover a senha de Claro" });
    expect(grupoRemover).toHaveClass("flex-wrap");
    expect(grupoRemover.parentElement).toHaveClass("basis-full");
    const btnRemover = screen.getByRole("button", { name: "Remover a senha de Claro agora" });
    expect(btnRemover).toHaveClass("bt", "dan", "text-negative");
    expect(screen.getByRole("button", { name: "Cancelar" })).not.toHaveClass("dan");
  });
});
