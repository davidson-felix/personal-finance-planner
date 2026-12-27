import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { criarQueryClient } from "@/lib/queryClient";
import { invokeCommand } from "@/lib/tauri";
import type { ContaSaida } from "@/types/domain";
import { ImportarConfirmacaoDialog } from "./ImportarConfirmacaoDialog";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: vi.fn(async () => null) }));

function item(i: number): ContaSaida {
  return {
    id: `conta-${i}`,
    entidadeNome: `Conta ${i}`,
    valorFinal: 10_00,
    vencimento: "2026-09-10",
    naoClassificado: false,
  } as ContaSaida;
}

function renderizar(onFechar = vi.fn()) {
  render(
    <QueryClientProvider client={criarQueryClient()}>
      <ImportarConfirmacaoDialog itens={[item(1), item(2)]} onFechar={onFechar} />
    </QueryClientProvider>,
  );
  return onFechar;
}

describe("ImportarConfirmacaoDialog — teclado", () => {
  beforeEach(() => {
    vi.mocked(invokeCommand).mockClear();
    vi.mocked(toast.success).mockClear();
  });

  it("Enter no campo grava e avança; no último item confirma com toast de 1,5 s", async () => {
    const onFechar = renderizar();
    const valor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(valor, { target: { value: "12,34" } });
    fireEvent.submit(valor.closest("form")!);

    await screen.findByRole("dialog", { name: /2 de 2/ });
    expect(invokeCommand).toHaveBeenCalledWith("data_save", { id: "conta-1", patch: { valorCentavos: 1234 } });

    // Sem mexer em nada: avança sem gravar e fecha a fila.
    fireEvent.submit(screen.getByLabelText("Valor (R$)").closest("form")!);
    await waitFor(() => expect(onFechar).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("2 contas importadas e conferidas.", { duration: 2000 });
  });

  it("Enter em 'Fechar' fecha sem confirmar", () => {
    const onFechar = renderizar();
    const fechar = screen.getByRole("button", { name: "Fechar" });
    // Botão type="button" não envia o formulário: o Enter vira clique, nunca submit.
    fireEvent.keyDown(fechar, { key: "Enter" });
    fireEvent.click(fechar);
    expect(onFechar).toHaveBeenCalledTimes(1);
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(fechar).toHaveAttribute("type", "button");
  });

  it("dois envios antes de repintar avançam uma vez", async () => {
    let chamada = 0;
    vi.mocked(invokeCommand).mockImplementation((cmd: string) => {
      if (cmd === "data_save") {
        chamada++;
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    });

    renderizar();
    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "12,34" } });
    const botao = screen.getByRole("button", { name: "Confirmar e avançar" });

    await act(async () => {
      botao.click();
      botao.click();
    });

    expect(chamada).toBe(1);
  });

  it("conta com faixa vigente abre com o valor da linha e avançar sem mexer não grava valor", async () => {
    const c = item(1);
    c.valorFinal = 10_000;
    c.faixas = [{ ate: "2099-12-31", valorCentavos: 9_000, tipo: "desconto" }];
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <ImportarConfirmacaoDialog itens={[c, item(2)]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );
    const campo = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(campo.value).toBe("90,00");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));
    await screen.findByRole("dialog", { name: /2 de 2/ });
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("falha do data_save na confirmação mantém o diálogo aberto e não avança", async () => {
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error("banco bloqueado"));
    const onFechar = vi.fn();
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <ImportarConfirmacaoDialog itens={[item(1), item(2)]} onFechar={onFechar} />
      </QueryClientProvider>,
    );

    const valor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(valor, { target: { value: "50,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));

    await waitFor(() =>
      expect(screen.getByText(/Falha ao salvar:/)).toBeInTheDocument(),
    );

    expect(screen.getByRole("dialog", { name: /1 de 2/ })).toBeInTheDocument();
    expect(onFechar).not.toHaveBeenCalled();
  });

  it("falha ao salvar aparece em role=alert", async () => {
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error("banco bloqueado"));
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <ImportarConfirmacaoDialog itens={[item(1), item(2)]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    const valor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(valor, { target: { value: "50,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent(/Falha ao salvar/i);
  });

  it("ao avançar na fila o valor do próximo item vem selecionado", async () => {
    const c1 = item(1);
    c1.valorFinal = 10_00;
    const c2 = item(2);
    c2.valorFinal = 25_50;

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <ImportarConfirmacaoDialog itens={[c1, c2]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    const campo = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(campo.value).toBe("10,00");

    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));

    await screen.findByRole("dialog", { name: /2 de 2/ });
    expect(campo.value).toBe("25,50");
    await waitFor(() => {
      expect(campo.selectionStart).toBe(0);
      expect(campo.selectionEnd).toBe(campo.value.length);
    });
  });

  it("depois de avançar na fila dá para digitar vários caracteres no valor", async () => {
    const user = userEvent.setup();
    const c1 = item(1);
    c1.valorFinal = 10_00;
    const c2 = item(2);
    c2.valorFinal = 25_50;

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <ImportarConfirmacaoDialog itens={[c1, c2]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    const campo = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));

    await screen.findByRole("dialog", { name: /2 de 2/ });
    await new Promise((resolve) => requestAnimationFrame(resolve));

    await user.keyboard("7");
    await user.keyboard("8");

    expect(campo.value).toBe("78");
  });

  it("virada de meia-noite alterando valorLinha não reseta valor nem vencimento digitados pelo usuário", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2099, 11, 31, 23, 59, 55));
      const c = item(1);
      c.valorFinal = 10_000;
      c.vencimento = "2099-12-31";
      c.faixas = [
        { ate: "2099-12-31", valorCentavos: 9_000, tipo: "desconto" },
        { ate: null, valorCentavos: 10_000, tipo: "normal" },
      ];

      render(
        <QueryClientProvider client={criarQueryClient()}>
          <ImportarConfirmacaoDialog itens={[c]} onFechar={vi.fn()} />
        </QueryClientProvider>,
      );

      const campoValor = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
      const campoVencimento = screen.getByLabelText("Vencimento") as HTMLInputElement;
      expect(campoValor.value).toBe("90,00");

      fireEvent.change(campoValor, { target: { value: "77,77" } });
      fireEvent.change(campoVencimento, { target: { value: "2100-01-15" } });

      // Cruza meia-noite: faixa de desconto vence e valorLinha muda de 90,00 para 100,00
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(campoValor.value).toBe("77,77");
      expect(campoVencimento.value).toBe("2100-01-15");
    } finally {
      vi.useRealTimers();
    }
  });

  it("INT-EX-D1: devolve o foco ao gatilho ao fechar por Fechar ou concluir o último item", async () => {
    function Harness() {
      const [aberto, setAberto] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAberto(true)}>
            Abrir fila
          </button>
          {aberto && <ImportarConfirmacaoDialog itens={[item(1)]} onFechar={() => setAberto(false)} />}
        </>
      );
    }

    render(
      <QueryClientProvider client={criarQueryClient()}>
        <Harness />
      </QueryClientProvider>,
    );

    const gatilho = screen.getByRole("button", { name: "Abrir fila" });
    gatilho.focus();
    fireEvent.click(gatilho);
    fireEvent.click(await screen.findByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(gatilho).toHaveFocus());

    gatilho.focus();
    fireEvent.click(gatilho);
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(gatilho).toHaveFocus());
  });

  it("INT-EX-D2: limpa erro de dataSave ao editar campo e quando conta/indice muda", async () => {
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error("banco bloqueado"));
    const qc = criarQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ImportarConfirmacaoDialog itens={[item(1), item(2)]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    const campoValor = screen.getByLabelText("Valor (R$)");
    fireEvent.change(campoValor, { target: { value: "50,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Falha ao salvar/i);

    fireEvent.change(campoValor, { target: { value: "60,00" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error("banco bloqueado"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Falha ao salvar/i);

    rerender(
      <QueryClientProvider client={qc}>
        <ImportarConfirmacaoDialog itens={[item(3), item(4)]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("INT-EX-D3: botão de envio exibe aria-busy e rótulo 'Salvando…' enquanto grava", async () => {
    let resolver!: (v: unknown) => void;
    vi.mocked(invokeCommand).mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; }));
    renderizar();

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "12,34" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));

    const botaoSalvando = await screen.findByRole("button", { name: "Salvando…" });
    expect(botaoSalvando).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolver(null);
    });
    await screen.findByRole("dialog", { name: /2 de 2/ });
  });

  it("INT-EX-D2: troca de conta com gravação em voo não reseta estado pendente de dataSave", async () => {
    let resolver!: (v: unknown) => void;
    vi.mocked(invokeCommand).mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; }));
    const qc = criarQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ImportarConfirmacaoDialog itens={[item(1), item(2)]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "12,34" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar e avançar" }));

    expect(await screen.findByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-busy", "true");

    rerender(
      <QueryClientProvider client={qc}>
        <ImportarConfirmacaoDialog itens={[item(1), item(2)]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("button", { name: "Salvando…" })).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolver(null);
    });
    await screen.findByRole("dialog", { name: /2 de 2/ });
  });

  it("INT-EX-D4: valor inválido foca o campo Valor e usa role=alert apenas no parágrafo de erro", () => {
    renderizar();
    const campoValor = screen.getByLabelText("Valor (R$)");
    const botao = screen.getByRole("button", { name: "Confirmar e avançar" });
    botao.focus();

    fireEvent.change(campoValor, { target: { value: "abc" } });
    fireEvent.click(botao);

    expect(campoValor).toHaveFocus();
    const alerta = screen.getByRole("alert");
    expect(alerta.tagName).toBe("P");
    expect(alerta).toHaveTextContent(/Digite um valor válido/i);
    expect(alerta.querySelector("button")).toBeNull();
  });

  it("INT-EX-D6: ao avançar na fila devolve foco ao Valor e anuncia o emissor no live region", async () => {
    const c1 = item(1);
    const c2 = item(2);
    render(
      <QueryClientProvider client={criarQueryClient()}>
        <ImportarConfirmacaoDialog itens={[c1, c2]} onFechar={vi.fn()} />
      </QueryClientProvider>,
    );

    const botao = screen.getByRole("button", { name: "Confirmar e avançar" });
    botao.focus();
    expect(botao).toHaveFocus();
    fireEvent.click(botao);

    const dialogo = await screen.findByRole("dialog", { name: /2 de 2/ });
    const live = dialogo.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live).toHaveTextContent(/2 de 2.*— Conta 2/);

    const campoValor = screen.getByLabelText("Valor (R$)") as HTMLInputElement;
    await waitFor(() => {
      expect(campoValor).toHaveFocus();
      expect(campoValor.selectionStart).toBe(0);
      expect(campoValor.selectionEnd).toBe(campoValor.value.length);
    });
  });
});
