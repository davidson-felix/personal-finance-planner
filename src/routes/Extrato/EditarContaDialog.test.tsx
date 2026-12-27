import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ContaSaida } from "@/types/domain";
import { limparDesfazerPendente, desfazerUltima } from "@/lib/desfazerProtecao";
import { EditarContaDialog } from "./EditarContaDialog";

const { invokeCommandMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}));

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
  invokeCommandMock.mockResolvedValue(undefined);
});

afterEach(() => {
  limparDesfazerPendente();
  vi.unstubAllGlobals();
  invokeCommandMock.mockReset();
});

function conta(): ContaSaida {
  return {
    id: "conta-1",
    entidadeChave: null,
    entidadeNome: "Luz",
    categoria: "Moradia",
    competenciaAno: "2026",
    competenciaMes: "SET",
    competenciaOrigem: "pasta",
    parcela: null,
    arquivos: [],
    valorFinal: 150_000,
    previstoCentavos: null,
    vencimento: null,
    descontoValor: null,
    descontoAte: null,
    origem: null,
    consolidado: false,
    valoresDivergentes: false,
    confiancaBaixa: false,
    observacao: null,
    observacaoManual: null,
    statusManual: null,
    naoClassificado: false,
    avulso: false,
  };
}

function renderizar() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <EditarContaDialog conta={conta()} open onOpenChange={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe("EditarContaDialog", () => {
  it("pré-preenche o valor em formato pt-BR (vírgula decimal)", async () => {
    renderizar();
    const campo = (await screen.findByLabelText("Valor (R$)")) as HTMLInputElement;
    await waitFor(() => expect(campo.value).toBe("1500,00"));
  });

  it("valor com separador de milhar é salvo inteiro, não truncado", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "2.345,67" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { valorCentavos: 234_567 },
      }),
    );
  });

  it("salvar sem editar não grava nada", async () => {
    const onOpenChange = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={conta()} open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    );
    await screen.findByLabelText("Valor (R$)");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("conta com valores divergentes: salvar sem editar confirma o valor mostrado", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={{ ...conta(), valoresDivergentes: true }} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByLabelText("Valor (R$)");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { valorCentavos: 150_000 },
      }),
    );
  });

  it("editar só o vencimento envia apenas vencimento sem valorCentavos", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Vencimento"), { target: { value: "2026-09-25" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { vencimento: "2026-09-25" },
      }),
    );
  });

  it("adiciona e salva faixa de pagamento", async () => {
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /adicionar faixa/i }));
    fireEvent.change(await screen.findByLabelText("Valor da faixa 1"), { target: { value: "140,00" } });
    fireEvent.change(screen.getByLabelText("Data limite da faixa 1"), { target: { value: "2026-09-10" } });
    fireEvent.change(screen.getByLabelText("Tipo da faixa 1"), { target: { value: "desconto" } });

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: {
          faixas: [
            {
              ate: "2026-09-10",
              valorCentavos: 14_000,
              tipo: "desconto",
            },
          ],
        },
      }),
    );
  });

  it("remove faixa existente e salva lista atualizada", async () => {
    const c = conta();
    c.faixas = [
      { ate: "2026-09-05", valorCentavos: 12000, tipo: "desconto" },
      { ate: "2026-09-20", valorCentavos: 15000, tipo: "normal" },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByLabelText("Valor da faixa 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Valor da faixa 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remover faixa 1" }));

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: {
          faixas: [
            {
              ate: "2026-09-20",
              valorCentavos: 15_000,
              tipo: "normal",
            },
          ],
        },
      }),
    );
  });

  it("descarta faixa com valor vazio ao salvar", async () => {
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /adicionar faixa/i }));
    fireEvent.change(screen.getByLabelText("Data limite da faixa 1"), { target: { value: "2026-09-10" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: {
          faixas: [],
        },
      }),
    );
  });

  it("remover todas as faixas envia faixas como array vazio", async () => {
    const c = conta();
    c.faixas = [{ ate: "2026-09-05", valorCentavos: 12000, tipo: "desconto" }];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remover faixa 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: {
          faixas: [],
        },
      }),
    );
  });

  it("campo de valor esvaziado não é enviado no patch", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Vencimento"), { target: { value: "2026-09-25" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { vencimento: "2026-09-25" },
      }),
    );
  });

  it("dois envios antes de repintar gravam uma vez", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    const botao = screen.getByRole("button", { name: "Salvar" });

    await act(async () => {
      botao.click();
      botao.click();
    });

    expect(invokeCommandMock).toHaveBeenCalledTimes(1);
  });

  it("conta com faixa vigente abre o campo com o valor da linha e salvar sem mexer não grava valor", async () => {
    const c = conta();
    c.valorFinal = 10_000;
    c.faixas = [{ ate: "2099-12-31", valorCentavos: 9_000, tipo: "desconto" }];
    const onOpenChange = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    );
    const campo = (await screen.findByLabelText("Valor (R$)")) as HTMLInputElement;
    expect(campo.value).toBe("90,00");
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });

  it("Desfazer volta o valor para o anterior quando a conta já tinha valor manual", async () => {
    const c = { ...conta(), valorFinal: 150_000, valorManual: true };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { valorCentavos: 20_000 },
      }),
    );

    invokeCommandMock.mockClear();
    await act(async () => {
      desfazerUltima();
    });

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { valorCentavos: 150_000 },
      }),
    );
    expect(invokeCommandMock).not.toHaveBeenCalledWith("conta_override_limpar", expect.anything());
  });

  it("Desfazer limpa o override quando a conta não tinha valor manual", async () => {
    const c = { ...conta(), valorFinal: 150_000, valorManual: false };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { valorCentavos: 20_000 },
      }),
    );

    invokeCommandMock.mockClear();
    await act(async () => {
      desfazerUltima();
    });

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("conta_override_limpar", {
        id: "conta-1",
        campos: ["valor"],
      }),
    );
    expect(invokeCommandMock).not.toHaveBeenCalledWith("data_save", expect.anything());
  });

  it("Desfazer não grava se a conta mudou depois", async () => {
    const c = { ...conta(), valorFinal: 150_000, valorManual: false };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    queryClient.setQueryData(["scan", "month"], [c]);
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { valorCentavos: 20_000 },
      }),
    );

    queryClient.setQueryData(["scan", "month"], [{ ...c, valorFinal: 300_000 }]);

    invokeCommandMock.mockClear();
    await act(async () => {
      desfazerUltima();
    });

    expect(invokeCommandMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("A conta mudou depois; não deu para desfazer", expect.anything());
  });

  it("patch só de observação limpa só a observação", async () => {
    const c = { ...conta(), observacaoManual: null };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText("Observação"), { target: { value: "nova nota" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("data_save", {
        id: "conta-1",
        patch: { observacao: "nova nota" },
      }),
    );

    invokeCommandMock.mockClear();
    await act(async () => {
      desfazerUltima();
    });

    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith("conta_override_limpar", {
        id: "conta-1",
        campos: ["observacao"],
      }),
    );
    expect(invokeCommandMock).not.toHaveBeenCalledWith("data_save", expect.anything());
  });

  it("falha ao salvar aparece em role=alert", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("banco travado"));
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(/Falha ao salvar/i);
  });

  it("faixa com valor inválido marca a faixa, não o valor principal, e recebe o foco", async () => {
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /adicionar faixa/i }));
    const campoFaixa = await screen.findByLabelText("Valor da faixa 1");
    fireEvent.change(campoFaixa, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    expect(campoFaixa).toHaveAttribute("aria-invalid", "true");
    expect(campoFaixa).toHaveFocus();
    expect(screen.getByLabelText("Valor (R$)")).not.toHaveAttribute("aria-invalid", "true");
  });

  it("select de faixa e textarea de observação usam border-field-border para contraste WCAG 1.4.11", async () => {
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /adicionar faixa/i }));
    const selectTipo = await screen.findByLabelText("Tipo da faixa 1");
    const observacao = screen.getByLabelText("Observação");

    expect(selectTipo.className).toContain("border-field-border");
    expect(selectTipo.className).not.toContain("border-border");
    expect(observacao.className).toContain("border-field-border");
    expect(observacao.className).not.toContain("border-input");
  });

  it("remover uma faixa mantém o foco dentro do diálogo", async () => {
    const user = userEvent.setup();
    const c = conta();
    c.faixas = [{ ate: "2026-09-05", valorCentavos: 12000, tipo: "desconto" }];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <EditarContaDialog conta={c} open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const dialogo = await screen.findByRole("dialog");
    const botaoRemover = screen.getByRole("button", { name: "Remover faixa 1" });
    await user.click(botaoRemover);
    expect(dialogo.contains(document.activeElement)).toBe(true);
  });

  it.each([
    ["número de faixas excede o limite máximo de 8", /8 faixas/i],
    ["valor de faixa fora dos limites permitidos", /faixa.*limite/i],
    ["data de faixa inválida: use uma data que exista, no formato AAAA-MM-DD", /data.*faixa.*inválida/i],
    ["observação excede 2000 caracteres", /2000 caracteres/i],
    ["previsto_centavos fora dos limites permitidos", /previsto.*limite/i],
    ["vencimento inválido: use uma data que exista, no formato AAAA-MM-DD", /vencimento.*inválid/i],
  ])("B2-EX-8: traduz erro de validação '%s' sem cair na frase genérica", async (erroRust, esperado) => {
    invokeCommandMock.mockRejectedValueOnce(new Error(erroRust));
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).not.toContain("Algo deu errado");
    expect(alerta.textContent).toMatch(esperado);
  });

  it("B2-EX-8: limita adição a 8 faixas na UI e Observação a 2000 caracteres", async () => {
    renderizar();
    const botaoAdicionar = await screen.findByRole("button", { name: /adicionar faixa/i });
    for (let i = 0; i < 10; i++) {
      fireEvent.click(botaoAdicionar);
    }

    expect(screen.getAllByLabelText(/^Valor da faixa \d+$/)).toHaveLength(8);
    expect(botaoAdicionar).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByLabelText("Observação")).toHaveAttribute("maxLength", "2000");
  });

  it("INT-EX-D2: editar campos após falha ao salvar limpa o erro (dataSave.reset)", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("banco travado"));
    renderizar();
    const campoValor = await screen.findByLabelText("Valor (R$)");
    fireEvent.change(campoValor, { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Falha ao salvar/i);

    fireEvent.change(screen.getByLabelText("Observação"), { target: { value: "nota" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("INT-EX-D3: botão Salvar exibe aria-busy enquanto salva", async () => {
    let resolver!: () => void;
    invokeCommandMock.mockImplementationOnce(() => new Promise<void>((resolve) => { resolver = resolve; }));
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), { target: { value: "200,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const botaoSalvando = await screen.findByRole("button", { name: "Salvando…" });
    expect(botaoSalvando).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolver();
    });
  });

  it("INT-EX-D4: erro de validação do valor aparece em role=alert apenas no parágrafo de erro", async () => {
    renderizar();
    const campoValor = await screen.findByLabelText("Valor (R$)");
    fireEvent.change(campoValor, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    const alerta = screen.getByRole("alert");
    expect(alerta.tagName).toBe("P");
    expect(alerta).toHaveTextContent(/valor válido/i);
    expect(alerta.querySelector("button")).toBeNull();
    expect(campoValor).toHaveFocus();
  });

  it("INT-EX-D7: seção de faixas usa grupo rotulado sem label órfão", async () => {
    renderizar();
    const dialogo = await screen.findByRole("dialog");
    expect(screen.getByRole("group", { name: "Faixas de pagamento" })).toBeInTheDocument();

    const labels = dialogo.querySelectorAll("label");
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.htmlFor).toBeTruthy();
      expect(dialogo.querySelector(`#${CSS.escape(label.htmlFor)}`)).not.toBeNull();
    }
  });
});
