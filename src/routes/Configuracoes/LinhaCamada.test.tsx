import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProtecaoErro } from "@/types/protecao";
import { ErroNaLinha, LinhaCamada, type AcoesDeErro } from "./LinhaCamada";

const ACOES: AcoesDeErro = {
  definirPin: vi.fn(),
  irParaBackupCifrado: vi.fn(),
  verificarPastas: vi.fn(),
};

describe("LinhaCamada", () => {
  it("erro vindo do PinInline liga aria-describedby ao ErroNaLinha no DOM e limpa ao fechar", async () => {
    const erro: ProtecaoErro = { codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." };
    render(
      <LinhaCamada
        camada="modoPrivacidade"
        rotulo="Esconder valores"
        descricao="Troca dinheiro por ••••"
        ligada
        estado="Ligada"
        acoes={ACOES}
        aoAlternar={() => Promise.reject(erro)}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: "Esconder valores" }));
    const campo = screen.getByLabelText("PIN para desligar");
    fireEvent.change(campo, { target: { value: "0000" } });
    await act(async () => {
      fireEvent.submit(campo.closest("form") as HTMLFormElement);
    });

    const alerta = screen.getByRole("alert");
    const idDescrito = campo.getAttribute("aria-describedby");
    expect(idDescrito).toBe("protecao-pin-modoPrivacidade-erro");
    expect(alerta).toHaveAttribute("id", "protecao-pin-modoPrivacidade-erro");
    expect(document.getElementById(idDescrito ?? "")).toBe(alerta);

    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(campo).not.toHaveAttribute("aria-describedby");
    expect(campo).toHaveFocus();
  });

  it("INT-CFG-P9: ErroNaLinha põe role=alert apenas no span da mensagem, sem englobar botões", () => {
    const erro: ProtecaoErro = {
      codigo: "PIN_NAO_CONFIGURADO",
      mensagem: "Defina um PIN em Bloqueio para mudar a proteção.",
    };
    render(<ErroNaLinha erro={erro} acoes={ACOES} aoFechar={vi.fn()} />);

    const alerta = screen.getByRole("alert");
    expect(alerta.tagName).toBe("SPAN");
    expect(alerta).toHaveTextContent(erro.mensagem);
    expect(within(alerta).queryAllByRole("button")).toEqual([]);
    expect(screen.getByRole("button", { name: "Definir PIN" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fechar" })).toBeInTheDocument();
  });

  it("(REV-TS-1b) Esc/Cancelar no mesmo tick de aoAlternar pendente não desmonta PinInline em LinhaCamada", async () => {
    let resolver!: () => void;
    const aoAlternar = vi.fn(() => new Promise<void>((res) => { resolver = res; }));
    render(
      <LinhaCamada
        camada="modoPrivacidade"
        rotulo="Esconder valores"
        descricao="Troca dinheiro por ••••"
        ligada
        estado="Ligada"
        acoes={ACOES}
        aoAlternar={aoAlternar}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: "Esconder valores" }));
    const campo = screen.getByLabelText("PIN para desligar");
    fireEvent.change(campo, { target: { value: "1234" } });
    fireEvent.submit(campo.closest("form") as HTMLFormElement);
    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(screen.getByLabelText("PIN para desligar")).toBeInTheDocument();
    await act(async () => {
      resolver();
    });
  });
});
