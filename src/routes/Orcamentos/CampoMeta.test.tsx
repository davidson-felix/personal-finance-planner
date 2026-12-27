import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import * as desfazerProtecao from "@/lib/desfazerProtecao";
import { CampoMeta } from "./CampoMeta";

// Casos portados do `InputMeta` (TabelaOrcamento.test.tsx), que o redesenho apaga no item 7.

function campo(categoria = "Mercado") {
  return screen.getByRole("textbox", { name: `Meta de ${categoria}` });
}

describe("CampoMeta", () => {
  it("sair do campo sem mudar nada não grava", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);

    fireEvent.focus(campo());
    fireEvent.blur(campo());

    expect(onSalvar).not.toHaveBeenCalled();
  });

  it("sem meta, o campo vazio convida a criar uma", () => {
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={vi.fn()} salvando={false} />);

    expect(campo()).toHaveAttribute("placeholder", "criar meta");
  });

  it("reescrever o mesmo valor em outro formato também não grava", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={150_000} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "1.500" } });
    fireEvent.blur(campo());

    expect(onSalvar).not.toHaveBeenCalled();
    expect(campo()).toHaveValue("1500,00");
  });

  it("valor novo grava em centavos inteiros", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "1.234,56" } });
    fireEvent.keyDown(campo(), { key: "Enter" });
    fireEvent.blur(campo());

    expect(onSalvar).toHaveBeenCalledExactlyOnceWith(123_456);
  });

  it("Enter duplo antes do `salvando` chegar grava uma vez só", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "300" } });
    fireEvent.keyDown(campo(), { key: "Enter" });
    fireEvent.keyDown(campo(), { key: "Enter" });

    expect(onSalvar).toHaveBeenCalledExactlyOnceWith(30_000);
  });

  it("depois que a gravação termina sem trocar a meta (falhou), Enter tenta de novo", () => {
    const onSalvar = vi.fn();
    const { rerender } = render(
      <CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />,
    );

    fireEvent.change(campo(), { target: { value: "300" } });
    fireEvent.keyDown(campo(), { key: "Enter" });
    rerender(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando />);
    rerender(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} falha="Erro" />);
    fireEvent.keyDown(campo(), { key: "Enter" });

    expect(onSalvar).toHaveBeenCalledTimes(2);
  });

  it("digitar 0 remove a meta (grava null), nunca uma meta de zero", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "0" } });
    fireEvent.blur(campo());

    expect(onSalvar).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("uma meta zero antiga também sai digitando 0 ou apagando o campo", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Outros" valorAtual={0} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo("Outros"), { target: { value: "0,00" } });
    fireEvent.blur(campo("Outros"));

    expect(onSalvar).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("«Limpar meta» remove a meta e limpa o campo só em onSuccess; sem meta o botão não aparece", () => {
    let confirmarSucesso: (() => void) | undefined;
    const onSalvar = vi.fn((_centavos: number | null, aoSucesso?: () => void) => {
      confirmarSucesso = aoSucesso;
    });
    const { rerender } = render(
      <CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={onSalvar} salvando={false} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Limpar meta de Mercado" }));

    expect(onSalvar).toHaveBeenCalledTimes(1);
    expect(onSalvar.mock.calls[0][0]).toBeNull();
    // Antes da resposta, o campo mantém o valor para não parecer vazio se falhar.
    expect(campo()).toHaveValue("500,00");

    act(() => {
      confirmarSucesso?.();
    });
    expect(campo()).toHaveValue("");

    // No detalhe não há colunas a alinhar: sem meta, o botão sai do layout (antes ficava `invisible`).
    rerender(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);
    expect(screen.queryByRole("button", { name: "Limpar meta de Mercado" })).not.toBeInTheDocument();
  });

  it("«Limpar meta» durante uma gravação não grava de novo", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={onSalvar} salvando />);

    fireEvent.click(screen.getByRole("button", { name: "Limpar meta de Mercado" }));

    expect(onSalvar).not.toHaveBeenCalled();
  });

  it("apagar uma meta existente grava null (remove), nunca zero", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "" } });
    fireEvent.blur(campo());

    expect(onSalvar).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("texto inválido mostra erro embaixo do campo e não grava", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "-10" } });
    fireEvent.blur(campo());

    expect(onSalvar).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Valor inválido. Use números, ex.: 450,00");
    expect(campo()).toHaveAttribute("aria-invalid", "true");
  });

  it("falha ao gravar fica embaixo do campo, ligada a ele", () => {
    render(
      <CampoMeta categoria="Mercado" valorAtual={null} onSalvar={vi.fn()} salvando={false} falha="Disco cheio" />,
    );

    const alerta = screen.getByRole("alert");
    expect(alerta).toHaveTextContent("Disco cheio");
    expect(campo()).toHaveAttribute("aria-describedby", alerta.id);
  });

  it("durante a gravação o campo fica só leitura, nunca desabilitado (o foco não cai)", () => {
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={vi.fn()} salvando />);

    expect(campo()).toHaveAttribute("readonly");
    expect(campo()).not.toBeDisabled();
  });

  it("Esc reverte o campo para o valor gravado sem chamar onSalvar (B6)", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={120_000} onSalvar={onSalvar} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "999" } });
    fireEvent.keyDown(campo(), { key: "Escape" });

    expect(onSalvar).not.toHaveBeenCalled();
    expect(campo()).toHaveValue("1200,00");
  });

  it("(B2-ORC-7) clicar em Limpar meta com texto digitado no campo limpa em onSuccess sem gravar o texto digitado", async () => {
    const user = userEvent.setup();
    const onSalvar = vi.fn((_centavos: number | null, aoSucesso?: () => void) => {
      aoSucesso?.();
    });
    render(<CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={onSalvar} salvando={false} />);

    await user.click(campo());
    await user.clear(campo());
    await user.type(campo(), "900");
    await user.click(screen.getByRole("button", { name: "Limpar meta de Mercado" }));

    expect(onSalvar).toHaveBeenCalledTimes(1);
    expect(onSalvar.mock.calls[0][0]).toBeNull();
    expect(campo()).toHaveValue("");
  });

  it("(B2-ORC-8) Esc após gravação recusada volta ao valorAtual, não ao texto recusado", () => {
    const onSalvar = vi.fn();
    const spyDesfazer = vi.spyOn(desfazerProtecao, "desfazerUltima").mockReturnValue(true);
    const { rerender } = render(
      <CampoMeta categoria="Mercado" valorAtual={100_00} onSalvar={onSalvar} salvando={false} />,
    );

    fireEvent.change(campo(), { target: { value: "999,00" } });
    fireEvent.keyDown(campo(), { key: "Enter" });
    rerender(<CampoMeta categoria="Mercado" valorAtual={100_00} onSalvar={onSalvar} salvando />);
    rerender(
      <CampoMeta
        categoria="Mercado"
        valorAtual={100_00}
        onSalvar={onSalvar}
        salvando={false}
        falha="Valor acima do limite permitido. Confira os dígitos."
      />,
    );

    // Enquanto mostra o texto recusado, Ctrl+Z pertence ao campo, não ao desfazer global.
    fireEvent.keyDown(campo(), { key: "z", ctrlKey: true });
    expect(spyDesfazer).not.toHaveBeenCalled();

    fireEvent.keyDown(campo(), { key: "Escape" });
    expect(campo()).toHaveValue("100,00");

    spyDesfazer.mockRestore();
  });

  it("(INT-ORC-D3) digitar após erro de validação limpa aria-invalid e o alerta imediatamente", () => {
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={vi.fn()} salvando={false} />);

    fireEvent.change(campo(), { target: { value: "-10" } });
    fireEvent.blur(campo());
    expect(campo()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.change(campo(), { target: { value: "450" } });
    expect(campo()).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("(INT-ORC-D3) editar ou apertar Esc com falha externa chama onLimparFalha", () => {
    const onLimparFalha = vi.fn();
    render(
      <CampoMeta
        categoria="Mercado"
        valorAtual={100_00}
        onSalvar={vi.fn()}
        salvando={false}
        falha="Erro ao salvar"
        onLimparFalha={onLimparFalha}
      />,
    );

    fireEvent.change(campo(), { target: { value: "200" } });
    expect(onLimparFalha).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(campo(), { key: "Escape" });
    expect(onLimparFalha).toHaveBeenCalledTimes(2);
    expect(campo()).toHaveValue("100,00");
  });

  it("(INT-ORC-D4) Esc sem alteração pendente nem erro/falha não chama preventDefault; com edição ou composição IME respeita guarda", () => {
    render(<CampoMeta categoria="Mercado" valorAtual={90_000} onSalvar={vi.fn()} salvando={false} />);

    const eventoLimpo = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      campo().dispatchEvent(eventoLimpo);
    });
    expect(eventoLimpo.defaultPrevented).toBe(false);

    fireEvent.change(campo(), { target: { value: "50" } });
    const eventoComIME = new KeyboardEvent("keydown", {
      key: "Escape",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      campo().dispatchEvent(eventoComIME);
    });
    expect(eventoComIME.defaultPrevented).toBe(false);
    expect(campo()).toHaveValue("50");

    const eventoComEdicao = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      campo().dispatchEvent(eventoComEdicao);
    });
    expect(eventoComEdicao.defaultPrevented).toBe(true);
    expect(campo()).toHaveValue("900,00");
  });

  it("(INT-ORC-D5) durante salvando mostra feedback visual/status e bloqueia Ctrl+Z repetido ou em voo", () => {
    const spyDesfazer = vi.spyOn(desfazerProtecao, "desfazerUltima").mockReturnValue(true);
    const { rerender } = render(
      <CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={vi.fn()} salvando />,
    );

    expect(campo()).toHaveAttribute("aria-busy", "true");
    expect(campo()).toHaveClass("aria-busy:opacity-60", "aria-busy:cursor-wait");

    const limpar = screen.getByRole("button", { name: "Limpar meta de Mercado" });
    expect(limpar).toHaveAttribute("aria-disabled", "true");
    expect(limpar).toHaveClass(
      "aria-disabled:opacity-50",
      "aria-disabled:cursor-not-allowed",
      "aria-disabled:hover:bg-transparent",
      "aria-disabled:hover:text-fg-muted",
    );

    expect(screen.getByRole("status")).toHaveTextContent("Salvando meta…");

    fireEvent.keyDown(campo(), { key: "z", ctrlKey: true });
    expect(spyDesfazer).not.toHaveBeenCalled();

    rerender(<CampoMeta categoria="Mercado" valorAtual={50_000} onSalvar={vi.fn()} salvando={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("");

    fireEvent.keyDown(campo(), { key: "z", ctrlKey: true, repeat: true });
    expect(spyDesfazer).not.toHaveBeenCalled();

    spyDesfazer.mockRestore();
  });
});

function mulberry32(a: number) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("CampoMeta: ida e volta texto ↔ centavos", () => {
  const SEMENTE = 0x0c4a2027;

  /**
   * O que o campo mostra para `centavos`, digitado de volta num campo vazio: o que ele grava.
   * `querySelector` em vez de `getByRole`: são 1 200 montagens e a busca por papel levava 10 s.
   */
  function gravadoAoRedigitar(centavos: number, digitar?: (mostrado: string) => string) {
    const vista = render(<CampoMeta categoria="Mercado" valorAtual={centavos} onSalvar={vi.fn()} salvando={false} />);
    const mostrado = vista.container.querySelector("input")!.value;
    vista.unmount();

    const onSalvar = vi.fn();
    const edicao = render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);
    const input = edicao.container.querySelector("input")!;
    fireEvent.change(input, { target: { value: digitar ? digitar(mostrado) : mostrado } });
    fireEvent.blur(input);
    edicao.unmount();
    return onSalvar.mock.lastCall?.[0];
  }

  it(`300 valores entre 1 e 10¹³ voltam com os mesmos centavos (semente 0x${SEMENTE.toString(16)})`, () => {
    const rng = mulberry32(SEMENTE);
    const casos = [1, 99, 100, 123_456, 10_000_000_000_000];
    while (casos.length < 300) casos.push(1 + Math.floor(rng() * 10_000_000_000_000));

    for (const centavos of casos) {
      expect(gravadoAoRedigitar(centavos), `mostrado de ${centavos}`).toBe(centavos);
      // Quem digita com ponto de milhar ("1.234,56") grava o mesmo valor.
      const comMilhar = (m: string) => m.replace(/\d(?=(\d{3})+,)/g, "$&.");
      expect(gravadoAoRedigitar(centavos, comMilhar), `com milhar de ${centavos}`).toBe(centavos);
    }
  });

  it.each(["1234,5", "1.234,50"])("'%s' grava 123 450", (digitado) => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);
    fireEvent.change(campo(), { target: { value: digitado } });
    fireEvent.blur(campo());
    expect(onSalvar).toHaveBeenCalledWith(123_450);
  });

  it("B17: 'R$ 1.234,50' colado no campo grava 123 450", () => {
    const onSalvar = vi.fn();
    render(<CampoMeta categoria="Mercado" valorAtual={null} onSalvar={onSalvar} salvando={false} />);
    fireEvent.change(campo(), { target: { value: "R$ 1.234,50" } });
    fireEvent.blur(campo());
    expect(onSalvar).toHaveBeenCalledWith(123_450);
  });
});
