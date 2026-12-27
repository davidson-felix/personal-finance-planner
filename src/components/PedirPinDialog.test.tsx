import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PedirPinDialog } from "./PedirPinDialog";

describe("PedirPinDialog", () => {
  it("renderiza o título, campo de PIN e botões quando aberto", () => {
    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
    const campo = screen.getByLabelText("PIN");
    expect(campo).toBeInTheDocument();
    expect(campo).toHaveAttribute("type", "password");
    expect(campo).toHaveAttribute("autocomplete", "off");
    expect(screen.getByRole("button", { name: "Exportar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
  });

  it("não renderiza conteúdo quando aberto é false", () => {
    render(
      <PedirPinDialog
        aberto={false}
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
  });

  it("permite alternar visibilidade com o botão Mostrar", async () => {
    const user = userEvent.setup();
    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    const campo = screen.getByLabelText("PIN");
    expect(campo).toHaveAttribute("type", "password");

    const botaoMostrar = screen.getByRole("button", { name: "Mostrar" });
    expect(botaoMostrar).not.toHaveAttribute("aria-pressed");
    await user.click(botaoMostrar);
    expect(campo).toHaveAttribute("type", "text");
    expect(botaoMostrar).toHaveTextContent("Ocultar");
    expect(botaoMostrar).not.toHaveAttribute("aria-pressed");

    await user.click(botaoMostrar);
    expect(campo).toHaveAttribute("type", "password");
    expect(botaoMostrar).toHaveTextContent("Mostrar");
  });

  it("chama aoConfirmar com o PIN digitado ao submeter", async () => {
    const user = userEvent.setup();
    const aoConfirmar = vi.fn();
    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={aoConfirmar}
        aoCancelar={vi.fn()}
      />
    );

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(aoConfirmar).toHaveBeenCalledWith("1234");
  });

  it("guarda contra clique duplo ou enter duplo", async () => {
    const user = userEvent.setup();
    let resolver: () => void = () => {};
    const aoConfirmar = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => { resolver = resolve; })
    );

    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={aoConfirmar}
        aoCancelar={vi.fn()}
      />
    );

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");

    const botao = screen.getByRole("button", { name: "Exportar" });
    await user.click(botao);
    await user.click(botao);

    expect(aoConfirmar).toHaveBeenCalledTimes(1);
    resolver();
  });

  it("chama aoCancelar ao clicar em Cancelar", async () => {
    const user = userEvent.setup();
    const aoCancelar = vi.fn();
    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={vi.fn()}
        aoCancelar={aoCancelar}
      />
    );

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(aoCancelar).toHaveBeenCalledTimes(1);
  });

  it("mostra o erro quando fornecido e limpa ao digitar", async () => {
    const user = userEvent.setup();
    const aoLimparErro = vi.fn();
    render(
      <PedirPinDialog
        aberto={true}
        erro="PIN incorreto. Digite de novo."
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
        aoLimparErro={aoLimparErro}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "a");

    expect(aoLimparErro).toHaveBeenCalled();
  });

  it("não foca o gatilho ao montar com aberto false", () => {
    vi.useFakeTimers();
    const gatilho = document.createElement("button");
    gatilho.id = "btn-gatilho-teste";
    document.body.appendChild(gatilho);

    const outro = document.createElement("button");
    outro.id = "btn-outro-foco";
    document.body.appendChild(outro);
    outro.focus();
    expect(outro).toHaveFocus();

    render(
      <PedirPinDialog
        aberto={false}
        idDoGatilho="btn-gatilho-teste"
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    vi.runAllTimers();

    expect(gatilho).not.toHaveFocus();
    expect(outro).toHaveFocus();

    gatilho.remove();
    outro.remove();
    vi.useRealTimers();
  });

  it("devolve o foco para idDoGatilho somente quando fecha", () => {
    vi.useFakeTimers();
    const gatilho = document.createElement("button");
    gatilho.id = "btn-gatilho-fechamento";
    document.body.appendChild(gatilho);

    const { rerender } = render(
      <PedirPinDialog
        aberto={true}
        idDoGatilho="btn-gatilho-fechamento"
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    expect(gatilho).not.toHaveFocus();

    rerender(
      <PedirPinDialog
        aberto={false}
        idDoGatilho="btn-gatilho-fechamento"
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    vi.runAllTimers();

    expect(gatilho).toHaveFocus();

    gatilho.remove();
    vi.useRealTimers();
  });

  it("cancela o setTimeout na limpeza do efeito", () => {
    vi.useFakeTimers();
    let timerDoPedirPin: ReturnType<typeof setTimeout> | undefined;
    const originalSetTimeout = globalThis.setTimeout;
    const spySet = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn, ms) => {
      const id = originalSetTimeout(fn, ms);
      if (fn.toString().includes("campoRef")) {
        timerDoPedirPin = id;
      }
      return id;
    });
    const spyClear = vi.spyOn(globalThis, "clearTimeout");

    const { unmount } = render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    expect(timerDoPedirPin).toBeDefined();

    unmount();

    expect(spyClear).toHaveBeenCalledWith(timerDoPedirPin);
    spySet.mockRestore();
    spyClear.mockRestore();
    vi.useRealTimers();
  });

  it("erro tipado com mensagem aparece como texto", async () => {
    const user = userEvent.setup();
    const aoConfirmar = vi.fn().mockRejectedValue({
      mensagem: "PIN incorreto. Digite de novo.",
    });

    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={aoConfirmar}
        aoCancelar={vi.fn()}
      />
    );

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("PIN incorreto. Digite de novo.");
    expect(alerta).not.toHaveTextContent("[object Object]");
  });

  it("INT-BLQ-1: sinaliza envio em voo no campo, submit e cancelar, limpando erro interno e restaurando ao concluir", async () => {
    const user = userEvent.setup();
    let resolver: (() => void) | undefined;
    const aoCancelar = vi.fn();
    const aoLimparErro = vi.fn();
    let tentativa = 0;
    const aoConfirmar = vi.fn().mockImplementation(() => {
      tentativa += 1;
      if (tentativa === 1) {
        return Promise.reject({ mensagem: "Erro antigo" });
      }
      return new Promise<void>((resolve) => {
        resolver = resolve;
      });
    });

    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={aoConfirmar}
        aoCancelar={aoCancelar}
        aoLimparErro={aoLimparErro}
      />
    );

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "0000");
    await user.click(screen.getByRole("button", { name: "Exportar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Erro antigo");

    // Reenvio com erro interno ativo (via fireEvent.submit após digitar ou erro externo)
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(campo).toHaveAttribute("readonly");
    expect(campo).toHaveAttribute("aria-busy", "true");

    const btnSubmit = screen.getByRole("button", { name: "Verificando…" });
    expect(btnSubmit).toHaveAttribute("aria-busy", "true");
    expect(btnSubmit).toHaveAttribute("aria-disabled", "true");

    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");
    await user.click(btnCancelar);
    expect(aoCancelar).not.toHaveBeenCalled();

    resolver?.();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Exportar" })).not.toHaveAttribute("aria-busy");
    });
    expect(campo).not.toHaveAttribute("readonly");
    expect(campo).not.toHaveAttribute("aria-busy");
    expect(btnCancelar).not.toHaveAttribute("aria-disabled");
  });

  it("INT-BLQ-2: ao rejeitar PIN com diálogo aberto, limpa campo e devolve foco ao campo", async () => {
    const user = userEvent.setup();
    const aoConfirmar = vi.fn().mockRejectedValue({ mensagem: "PIN incorreto." });

    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={aoConfirmar}
        aoCancelar={vi.fn()}
      />
    );

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "9999");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("PIN incorreto.");
    expect(campo).toHaveValue("");
    expect(campo).toHaveFocus();
  });

  it("INT-BLQ-2: quando a prop erro muda com diálogo aberto, devolve foco ao campo", () => {
    const { rerender } = render(
      <PedirPinDialog
        aberto={true}
        erro={null}
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });
    btnCancelar.focus();
    expect(btnCancelar).toHaveFocus();

    rerender(
      <PedirPinDialog
        aberto={true}
        erro="PIN recusado pelo servidor."
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    expect(screen.getByLabelText("PIN")).toHaveFocus();
  });

  it("INT-BLQ-13: gera IDs únicos via useId, liga aria-controls em Mostrar e avisa Caps Lock", () => {
    const { unmount } = render(
      <>
        <PedirPinDialog aberto={true} aoConfirmar={vi.fn()} aoCancelar={vi.fn()} />
        <PedirPinDialog aberto={true} aoConfirmar={vi.fn()} aoCancelar={vi.fn()} />
      </>
    );

    const campos = screen.getAllByLabelText("PIN");
    expect(campos).toHaveLength(2);
    expect(campos[0].id).toBeTruthy();
    expect(campos[1].id).toBeTruthy();
    expect(campos[0].id).not.toBe(campos[1].id);
    unmount();

    render(
      <PedirPinDialog
        aberto={true}
        aoConfirmar={vi.fn()}
        aoCancelar={vi.fn()}
      />
    );

    const campo = screen.getByLabelText("PIN");
    const btnMostrar = screen.getByRole("button", { name: "Mostrar" });
    expect(btnMostrar).toHaveAttribute("aria-controls", campo.id);

    expect(screen.queryByText("Caps Lock ligado.")).not.toBeInTheDocument();
    fireEvent.keyDown(campo, { key: "A", modifierCapsLock: true });
    const aviso = screen.getByRole("status");
    expect(aviso).toHaveTextContent("Caps Lock ligado.");
    expect(campo.getAttribute("aria-describedby")).toContain(aviso.id);

    fireEvent.blur(campo);
    expect(screen.queryByText("Caps Lock ligado.")).not.toBeInTheDocument();
  });
});
