import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limparDesfazerPendente, oferecerDesfazer, useCtrlZDaProtecao } from "@/lib/desfazerProtecao";

const estado = vi.hoisted(() => ({
  ativo: false,
  segurancaPending: false,
  minutosAutoTrava: 15,
  limiteAtivo: true,
  exportarPedePin: true,
  recuperacaoAtiva: true,
  bloqueadoSegundos: null,
  definirMutate: vi.fn(),
  definirReset: vi.fn(),
  desativarMutate: vi.fn(),
  desativarReset: vi.fn(),
  opcoesMutate: vi.fn(),
  opcoesReset: vi.fn(),
  recuperacaoGerarMutate: vi.fn(),
  recuperacaoGerarReset: vi.fn(),
  recuperacaoDesativarMutate: vi.fn(),
  recuperacaoDesativarReset: vi.fn(),
  limpezaAtiva: true,
  limpezaPending: false,
  limpezaError: false,
  limpezaRefetch: vi.fn(),
  limpezaDefinirMutate: vi.fn(),
  limpezaReset: vi.fn(),
}));

vi.mock("@/hooks/useSeguranca", () => ({
  useSegurancaRead: () => ({
    data: {
      ativo: estado.ativo,
      minutosAutoTrava: estado.minutosAutoTrava,
      limiteAtivo: estado.limiteAtivo,
      exportarPedePin: estado.exportarPedePin,
      recuperacaoAtiva: estado.recuperacaoAtiva,
      bloqueadoSegundos: estado.bloqueadoSegundos,
    },
    isPending: estado.segurancaPending,
    isError: false,
    refetch: vi.fn(),
  }),
  useSegurancaDefinir: () => ({ mutateAsync: estado.definirMutate, isPending: false, reset: estado.definirReset }),
  useSegurancaDesativar: () => ({ mutateAsync: estado.desativarMutate, isPending: false, reset: estado.desativarReset }),
  useOpcoesSeguranca: () => ({ mutateAsync: estado.opcoesMutate, isPending: false, reset: estado.opcoesReset }),
  useRecuperacaoGerar: () => ({ mutateAsync: estado.recuperacaoGerarMutate, isPending: false, reset: estado.recuperacaoGerarReset }),
  useRecuperacaoDesativar: () => ({ mutateAsync: estado.recuperacaoDesativarMutate, isPending: false, reset: estado.recuperacaoDesativarReset }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/hooks/useLimpezaAreaTransferencia", () => ({
  useLimpezaAreaTransferencia: () => ({
    ativo: estado.limpezaAtiva,
    isPending: estado.limpezaPending,
    isError: estado.limpezaError,
    refetch: estado.limpezaRefetch,
    definir: estado.limpezaDefinirMutate,
    mutacao: {
      mutateAsync: estado.limpezaDefinirMutate,
      isPending: false,
      reset: estado.limpezaReset,
    },
  }),
}));

import { SecaoBloqueio } from "./SecaoBloqueio";

function preencher(senha: string, confirmacao: string) {
  fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
  fireEvent.change(screen.getByLabelText("Senha"), { target: { value: senha } });
  fireEvent.change(screen.getByLabelText("Confirmar"), { target: { value: confirmacao } });
  fireEvent.click(screen.getByRole("button", { name: "Ativar bloqueio" }));
}

describe("SecaoBloqueio", () => {
  beforeEach(() => {
    sessionStorage.clear();
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.scrollIntoView = () => {};
    estado.ativo = false;
    estado.segurancaPending = false;
    estado.definirMutate.mockReset().mockResolvedValue(undefined);
    estado.definirReset.mockReset();
    estado.desativarMutate.mockReset().mockResolvedValue(undefined);
    estado.desativarReset.mockReset();
    estado.limiteAtivo = true;
    estado.exportarPedePin = true;
    estado.recuperacaoAtiva = true;
    estado.opcoesMutate.mockReset().mockResolvedValue(undefined);
    estado.opcoesReset.mockReset();
    estado.recuperacaoGerarMutate.mockReset().mockResolvedValue("CHAVE-TESTE-12345");
    estado.recuperacaoGerarReset.mockReset();
    estado.recuperacaoDesativarMutate.mockReset().mockResolvedValue(undefined);
    estado.recuperacaoDesativarReset.mockReset();
    estado.limpezaAtiva = true;
    estado.limpezaPending = false;
    estado.limpezaError = false;
    estado.limpezaRefetch.mockReset();
    estado.limpezaDefinirMutate.mockReset().mockResolvedValue(undefined);
    estado.limpezaReset.mockReset();
    limparDesfazerPendente();
  });

  afterEach(() => {
    limparDesfazerPendente();
  });

  it("marca a sessão como desbloqueada ao ativar, para o guard não trancar o app na hora", async () => {
    render(<SecaoBloqueio parte="basico" />);

    preencher("1234", "1234");

    await waitFor(() => expect(estado.definirMutate).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem("trava:desbloqueado")).toBe("1");
  });

  it("envia só a senha nova ao backend, sem salt nem hash calculados no renderer", () => {
    render(<SecaoBloqueio parte="basico" />);

    preencher("1234", "1234");

    expect(estado.definirMutate).toHaveBeenCalledWith({ senhaNova: "1234" });
  });

  it("não chama o backend quando as senhas não coincidem", () => {
    render(<SecaoBloqueio parte="basico" />);

    preencher("1234", "9999");

    expect(estado.definirMutate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("trava:desbloqueado")).toBeNull();
  });

  it("senha com 3 caracteres não chama o backend e avisa o mínimo", () => {
    render(<SecaoBloqueio parte="basico" />);

    preencher("123", "123");

    expect(estado.definirMutate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("pelo menos 4");
  });

  // Hoje não bloqueia (ver pendências): a tela conta unidades UTF-16 e "😀😀" tem 4; o Rust conta 2 e recusa.
  it("senha de 2 emojis passa na tela e vai ao backend", () => {
    render(<SecaoBloqueio parte="basico" />);

    preencher("😀😀", "😀😀");

    expect(estado.definirMutate).toHaveBeenCalledWith({ senhaNova: "😀😀" });
  });

  it("só permite desativar depois de digitar a senha atual, e a envia ao backend", () => {
    estado.ativo = true;
    render(<SecaoBloqueio parte="basico" />);
    const botao = screen.getByRole("button", { name: "Desativar" });

    expect(botao).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText("Senha atual"), { target: { value: "1234" } });
    fireEvent.click(botao);

    expect(estado.desativarMutate).toHaveBeenCalledWith("1234");
  });

  describe("P4c - Opções de limite, exportação e recuperação", () => {
    it("cada interruptor chama seguranca_opcoes_definir com o campo certo ao ligar", () => {
      estado.ativo = true;
      estado.limiteAtivo = false;
      estado.exportarPedePin = false;
      render(
        <>
          <SecaoBloqueio parte="limite" />
          <SecaoBloqueio parte="exportar" />
        </>,
      );

      // Ligar limiteAtivo não pede PIN e chama backend
      const switchLimite = screen.getByRole("switch", { name: "Limitar tentativas de PIN" });
      fireEvent.click(switchLimite);
      expect(estado.opcoesMutate).toHaveBeenCalledWith({ limiteAtivo: true });

      // Ligar exportarPedePin não pede PIN e chama backend
      const switchExportar = screen.getByRole("switch", { name: "Pedir PIN ao exportar" });
      fireEvent.click(switchExportar);
      expect(estado.opcoesMutate).toHaveBeenCalledWith({ exportarPedePin: true });
    });

    it("cada interruptor chama seguranca_opcoes_definir com o campo certo ao desligar com PIN", async () => {
      estado.ativo = true;
      estado.limiteAtivo = true;
      estado.exportarPedePin = true;
      render(
        <>
          <SecaoBloqueio parte="limite" />
          <SecaoBloqueio parte="exportar" />
        </>,
      );

      // Desligar limiteAtivo abre campo do PIN
      const switchLimite = screen.getByRole("switch", { name: "Limitar tentativas de PIN" });
      fireEvent.click(switchLimite);
      expect(estado.opcoesMutate).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("PIN para desligar"), { target: { value: "1234" } });
      fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
      await waitFor(() => {
        expect(estado.opcoesMutate).toHaveBeenCalledWith({ limiteAtivo: false, senhaAtual: "1234" });
      });

      // Desligar exportarPedePin abre campo do PIN
      estado.opcoesMutate.mockClear();
      const switchExportar = screen.getByRole("switch", { name: "Pedir PIN ao exportar" });
      fireEvent.click(switchExportar);
      expect(estado.opcoesMutate).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("PIN para desligar"), { target: { value: "5678" } });
      fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
      await waitFor(() => {
        expect(estado.opcoesMutate).toHaveBeenCalledWith({ exportarPedePin: false, senhaAtual: "5678" });
        expect(estado.opcoesReset).toHaveBeenCalled();
      });
    });

    it("desligar sem PIN não chama o backend", () => {
      estado.ativo = true;
      estado.limiteAtivo = true;
      estado.exportarPedePin = true;
      estado.recuperacaoAtiva = true;
      render(
        <>
          <SecaoBloqueio parte="limite" />
          <SecaoBloqueio parte="exportar" />
          <SecaoBloqueio parte="recuperacao" />
        </>,
      );

      // Cancelar desligar limite
      fireEvent.click(screen.getByRole("switch", { name: "Limitar tentativas de PIN" }));
      expect(screen.getByLabelText("PIN para desligar")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      expect(estado.opcoesMutate).not.toHaveBeenCalled();

      // Cancelar desligar exportar
      fireEvent.click(screen.getByRole("switch", { name: "Pedir PIN ao exportar" }));
      expect(screen.getByLabelText("PIN para desligar")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      expect(estado.opcoesMutate).not.toHaveBeenCalled();

      // Cancelar desligar recuperação
      fireEvent.click(screen.getByRole("button", { name: "Desligar recuperação" }));
      expect(screen.getByText("Sem a chave, um PIN esquecido não tem volta.")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      expect(estado.recuperacaoDesativarMutate).not.toHaveBeenCalled();
    });

    it("ligar interruptor não pede PIN", () => {
      estado.ativo = true;
      estado.limiteAtivo = false;
      estado.exportarPedePin = false;
      render(
        <>
          <SecaoBloqueio parte="limite" />
          <SecaoBloqueio parte="exportar" />
        </>,
      );

      fireEvent.click(screen.getByRole("switch", { name: "Limitar tentativas de PIN" }));
      expect(screen.queryByLabelText("PIN para desligar")).not.toBeInTheDocument();
      expect(estado.opcoesMutate).toHaveBeenCalledWith({ limiteAtivo: true });

      fireEvent.click(screen.getByRole("switch", { name: "Pedir PIN ao exportar" }));
      expect(screen.queryByLabelText("PIN para desligar")).not.toBeInTheDocument();
      expect(estado.opcoesMutate).toHaveBeenCalledWith({ exportarPedePin: true });
    });

    it("gerar chave nova pede PIN atual, mostra a chave e não fica no DOM depois de Guardei a chave", async () => {
      estado.ativo = true;
      render(<SecaoBloqueio parte="recuperacao" />);

      fireEvent.click(screen.getByRole("button", { name: "Gerar chave nova" }));
      fireEvent.change(screen.getByLabelText("PIN atual"), { target: { value: "1234" } });
      fireEvent.click(screen.getByRole("button", { name: "Gerar" }));

      await waitFor(() => {
        expect(estado.recuperacaoGerarMutate).toHaveBeenCalledWith("1234");
        expect(estado.recuperacaoGerarReset).toHaveBeenCalled();
      });

      expect(screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).toBeInTheDocument();
      expect(screen.getByText("CHAVE-TESTE-12345")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Guardei a chave" }));
      expect(screen.queryByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).not.toBeInTheDocument();
    });

    it("ao definir PIN pela primeira vez gera chave de recuperação automaticamente e abre o diálogo", async () => {
      estado.ativo = false;
      render(<SecaoBloqueio parte="basico" />);

      preencher("1234", "1234");

      await waitFor(() => {
        expect(estado.definirMutate).toHaveBeenCalledWith({ senhaNova: "1234" });
        expect(estado.recuperacaoGerarMutate).toHaveBeenCalledWith("1234");
      });

      expect(screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).toBeInTheDocument();
      expect(screen.getByText("CHAVE-TESTE-12345")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Guardei a chave" }));
      expect(screen.queryByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).not.toBeInTheDocument();
    });

    it("se a chave não puder ser gerada depois de definir o PIN, avisa em vez de calar", async () => {
      estado.ativo = false;
      estado.recuperacaoGerarMutate.mockRejectedValue("falha ao gerar");
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();
      render(<SecaoBloqueio parte="basico" />);

      preencher("1234", "1234");

      await waitFor(() => expect(estado.recuperacaoGerarMutate).toHaveBeenCalledWith("1234"));
      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringContaining("chave de recuperação"),
          expect.objectContaining({ duration: Infinity, closeButton: true }),
        );
      });
    });

    it("(B2-CFG-4) clicar em Gerar chave nova e Desligar recuperação mantém foco no formulário após macrotask", async () => {
      const user = userEvent.setup();
      estado.ativo = true;
      estado.recuperacaoAtiva = true;
      render(<SecaoBloqueio parte="recuperacao" />);

      await user.click(screen.getByRole("button", { name: "Gerar chave nova" }));
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.getByLabelText("PIN atual")).toHaveFocus();

      await user.click(screen.getByRole("button", { name: "Cancelar" }));
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.getByRole("button", { name: "Gerar chave nova" })).toHaveFocus();

      await user.click(screen.getByRole("button", { name: "Desligar recuperação" }));
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.getByRole("button", { name: "Cancelar" })).toHaveFocus();
    });

    it("(B2-CFG-6) falhas de desativar bloqueio, gerar chave, desligar recuperação e ativar usam erro persistente", async () => {
      const { toast } = await import("sonner");
      const persistente = expect.objectContaining({ duration: Infinity, closeButton: true });

      estado.ativo = true;
      estado.recuperacaoAtiva = true;
      estado.desativarMutate.mockRejectedValueOnce(new Error("PIN incorreto"));
      estado.recuperacaoGerarMutate.mockRejectedValueOnce(new Error("falha gerar"));
      estado.recuperacaoDesativarMutate.mockRejectedValueOnce(new Error("falha desligar"));

      const { rerender } = render(
        <>
          <SecaoBloqueio parte="basico" />
          <SecaoBloqueio parte="recuperacao" />
        </>,
      );

      vi.mocked(toast.error).mockClear();
      fireEvent.change(screen.getByPlaceholderText("Senha atual"), { target: { value: "0000" } });
      fireEvent.click(screen.getByRole("button", { name: "Desativar" }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringContaining("Não foi possível desativar o bloqueio"),
          persistente,
        ),
      );

      vi.mocked(toast.error).mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Gerar chave nova" }));
      fireEvent.change(screen.getByLabelText("PIN atual"), { target: { value: "0000" } });
      fireEvent.click(screen.getByRole("button", { name: "Gerar" }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringContaining("Não foi possível gerar a chave"),
          persistente,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

      vi.mocked(toast.error).mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Desligar recuperação" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
      fireEvent.change(screen.getByLabelText("PIN para desligar"), { target: { value: "0000" } });
      fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringContaining("Não foi possível desativar a recuperação"),
          persistente,
        ),
      );

      estado.ativo = false;
      estado.definirMutate.mockRejectedValueOnce(new Error("falha no cofre"));
      rerender(
        <>
          <SecaoBloqueio parte="basico" />
          <SecaoBloqueio parte="recuperacao" />
        </>,
      );
      vi.mocked(toast.error).mockClear();
      preencher("1234", "1234");
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringContaining("Não foi possível ativar o bloqueio"),
          persistente,
        ),
      );
    });

    it("desligar recuperação pede confirmação e depois PIN", async () => {
      estado.ativo = true;
      estado.recuperacaoAtiva = true;
      render(<SecaoBloqueio parte="recuperacao" />);

      fireEvent.click(screen.getByRole("button", { name: "Desligar recuperação" }));
      expect(screen.getByText("Sem a chave, um PIN esquecido não tem volta.")).toBeInTheDocument();
      expect(estado.recuperacaoDesativarMutate).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
      fireEvent.change(screen.getByLabelText("PIN para desligar"), { target: { value: "1234" } });
      fireEvent.click(screen.getByRole("button", { name: "Desligar" }));

      await waitFor(() => {
        expect(estado.recuperacaoDesativarMutate).toHaveBeenCalledWith("1234");
        expect(estado.recuperacaoDesativarReset).toHaveBeenCalled();
      });
    });
  });

  describe("T7 - Diálogo da chave de recuperação", () => {
    async function abrirChave(user: ReturnType<typeof userEvent.setup>) {
      estado.ativo = true;
      const resultado = render(<SecaoBloqueio parte="recuperacao" />);
      await user.click(screen.getByRole("button", { name: "Gerar chave nova" }));
      await user.type(screen.getByLabelText("PIN atual"), "1234");
      await user.click(screen.getByRole("button", { name: "Gerar" }));
      await waitFor(() => {
        expect(screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).toBeInTheDocument();
      });
      return resultado;
    }

    it("Tab não sai da janela", async () => {
      const user = userEvent.setup();
      const { container } = await abrirChave(user);

      const botaoGuardei = screen.getByRole("button", { name: "Guardei a chave" });
      botaoGuardei.focus();
      expect(botaoGuardei).toHaveFocus();

      await user.tab();

      expect(container).not.toContainElement(document.activeElement as HTMLElement | null);
      const dialogo = screen.getByRole("dialog", { name: "Janela da chave de recuperação" });
      expect(dialogo.parentElement).toContainElement(document.activeElement as HTMLElement | null);
    });

    it("Esc não fecha", async () => {
      const user = userEvent.setup();
      await abrirChave(user);

      await user.keyboard("{Escape}");

      expect(screen.getByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).toBeInTheDocument();
      expect(screen.getByText("CHAVE-TESTE-12345")).toBeInTheDocument();
    });

    it("«Guardei a chave» devolve o foco", async () => {
      const user = userEvent.setup();
      await abrirChave(user);

      await user.click(screen.getByRole("button", { name: "Guardei a chave" }));

      expect(screen.queryByText("Guarde esta chave no Bitwarden. Ela não aparece de novo.")).not.toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Gerar chave nova" })).toHaveFocus();
      });
    });
  });

  it("interruptor_da_area_de_transferencia_aparece_com_e_sem_pin", () => {
    estado.ativo = false;
    const { rerender } = render(<SecaoBloqueio parte="clipboard" />);
    expect(
      screen.getByRole("switch", { name: "Limpar o que copiei após 30 s" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Apaga a área de transferência depois de copiar um valor."),
    ).toBeInTheDocument();

    estado.ativo = true;
    rerender(<SecaoBloqueio parte="clipboard" />);
    expect(
      screen.getByRole("switch", { name: "Limpar o que copiei após 30 s" }),
    ).toBeInTheDocument();
  });

  it("interruptor_grava_o_valor_novo", async () => {
    render(<SecaoBloqueio parte="clipboard" />);
    const interruptor = screen.getByRole("switch", { name: "Limpar o que copiei após 30 s" });
    expect(interruptor).toBeChecked();

    fireEvent.click(interruptor);

    await waitFor(() => {
      expect(estado.limpezaDefinirMutate).toHaveBeenCalledWith(false);
    });
  });

  it("(INT-CFG-B1) desligar limite e exportar com PIN devolve foco ao respectivo switch", async () => {
    estado.ativo = true;
    estado.limiteAtivo = true;
    estado.exportarPedePin = true;
    render(
      <>
        <SecaoBloqueio parte="limite" />
        <SecaoBloqueio parte="exportar" />
      </>,
    );

    const switchLimite = screen.getByRole("switch", { name: "Limitar tentativas de PIN" });
    fireEvent.click(switchLimite);
    fireEvent.change(screen.getByLabelText("PIN para desligar"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await waitFor(() => expect(screen.queryByLabelText("PIN para desligar")).not.toBeInTheDocument());
    await waitFor(() => expect(switchLimite).toHaveFocus());

    const switchExportar = screen.getByRole("switch", { name: "Pedir PIN ao exportar" });
    fireEvent.click(switchExportar);
    fireEvent.change(screen.getByLabelText("PIN para desligar"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await waitFor(() => expect(screen.queryByLabelText("PIN para desligar")).not.toBeInTheDocument());
    await waitFor(() => expect(switchExportar).toHaveFocus());
  });

  it("(INT-CFG-B2) desligar recuperação com PIN devolve foco para Gerar chave nova", async () => {
    estado.ativo = true;
    estado.recuperacaoAtiva = true;
    const { rerender } = render(<SecaoBloqueio parte="recuperacao" />);

    fireEvent.click(screen.getByRole("button", { name: "Desligar recuperação" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const campoPin = screen.getByLabelText("PIN para desligar");
    campoPin.focus();
    fireEvent.change(campoPin, { target: { value: "1234" } });

    estado.recuperacaoDesativarMutate.mockImplementationOnce(async () => {
      estado.recuperacaoAtiva = false;
    });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await waitFor(() => expect(screen.queryByLabelText("PIN para desligar")).not.toBeInTheDocument());
    rerender(<SecaoBloqueio parte="recuperacao" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Gerar chave nova" })).toHaveFocus());
  });

  it("(INT-CFG-B3) mutação em voo bloqueia Esc/Cancelar/troca de subfluxo e expõe aria-disabled e aria-busy na recuperação", async () => {
    estado.ativo = true;
    estado.limiteAtivo = true;
    estado.recuperacaoAtiva = true;
    estado.opcoesMutate.mockImplementation(() => new Promise(() => {}));
    estado.recuperacaoGerarMutate.mockImplementation(() => new Promise(() => {}));

    render(
      <>
        <SecaoBloqueio parte="limite" />
        <SecaoBloqueio parte="recuperacao" />
      </>,
    );

    // Limite: em voo, Esc e Cancelar não fecham PinInline
    fireEvent.click(screen.getByRole("switch", { name: "Limitar tentativas de PIN" }));
    const pinLimite = screen.getByLabelText("PIN para desligar");
    fireEvent.change(pinLimite, { target: { value: "1234" } });
    fireEvent.submit(pinLimite.closest("form")!);
    fireEvent.keyDown(pinLimite, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByLabelText("PIN para desligar")).toBeInTheDocument();

    // Recuperação: em voo, Esc, Cancelar e clique em Desligar recuperação não fecham/trocam; botões têm aria-disabled/aria-busy
    const btnGerarChave = screen.getByRole("button", { name: "Gerar chave nova" });
    const btnDesligarRec = screen.getByRole("button", { name: "Desligar recuperação" });
    fireEvent.click(btnGerarChave);
    const pinGerar = screen.getByLabelText("PIN atual");
    fireEvent.change(pinGerar, { target: { value: "1234" } });
    fireEvent.submit(pinGerar.closest("form")!);
    fireEvent.keyDown(pinGerar, { key: "Escape" });
    fireEvent.click(btnDesligarRec);

    expect(screen.getByLabelText("PIN atual")).toBeInTheDocument();
    await waitFor(() => {
      expect(btnGerarChave).toHaveAttribute("aria-disabled", "true");
      expect(btnGerarChave).toHaveAttribute("aria-busy", "true");
      expect(btnDesligarRec).toHaveAttribute("aria-disabled", "true");
      expect(btnDesligarRec).toHaveAttribute("aria-busy", "true");
    });
  });

  it("(INT-CFG-B10) cancelar e desmontar (ou mover foco) antes do frame seguinte não rouba foco de outro controle", async () => {
    estado.ativo = true;
    estado.limiteAtivo = true;
    const secaoExterna = document.createElement("h2");
    secaoExterna.id = "bloqueio-titulo";
    secaoExterna.tabIndex = -1;
    const botaoExterno = document.createElement("button");
    botaoExterno.textContent = "Externo";
    document.body.appendChild(secaoExterna);
    document.body.appendChild(botaoExterno);

    try {
      // 1) Montado: se o usuário moveu o foco antes do frame, focarSeNinguemMoveu não rouba o foco
      const { unmount } = render(<SecaoBloqueio parte="limite" />);
      fireEvent.click(screen.getByRole("switch", { name: "Limitar tentativas de PIN" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      botaoExterno.focus();
      await new Promise((r) => setTimeout(r, 40));
      expect(botaoExterno).toHaveFocus();

      // 2) Desmontado antes do frame: cancela o agendamento (não chama rAF pendente)
      const cancelSpy = vi.spyOn(window, "cancelAnimationFrame");
      fireEvent.click(screen.getByRole("switch", { name: "Limitar tentativas de PIN" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      unmount();
      expect(cancelSpy).toHaveBeenCalled();
      cancelSpy.mockRestore();
    } finally {
      botaoExterno.remove();
      secaoExterna.remove();
    }
  });

  it("(INT-CFG-B11) FormAtivarBloqueio bloqueia Esc/Cancelar no mesmo tick em voo, expõe aria-busy/aria-disabled e reseta ao cancelar", async () => {
    estado.ativo = false;
    estado.definirMutate.mockImplementationOnce(() => new Promise(() => {}));
    const { unmount } = render(<SecaoBloqueio parte="basico" />);

    fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
    const campoSenha = screen.getByLabelText("Senha");
    fireEvent.change(campoSenha, { target: { value: "1234" } });
    fireEvent.change(screen.getByLabelText("Confirmar"), { target: { value: "1234" } });
    fireEvent.submit(campoSenha.closest("form")!);
    fireEvent.keyDown(campoSenha, { key: "Escape" });

    expect(screen.getByLabelText("Senha")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Ativando…" })).toHaveAttribute("aria-busy", "true");
      expect(screen.getByRole("button", { name: "Cancelar" })).toHaveAttribute("aria-disabled", "true");
    });
    unmount();

    // Cancelar chama reset quando não está ocupado
    estado.definirReset.mockClear();
    estado.recuperacaoGerarReset.mockClear();
    render(<SecaoBloqueio parte="basico" />);
    fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(estado.definirReset).toHaveBeenCalled();
    expect(estado.recuperacaoGerarReset).toHaveBeenCalled();
  });

  it("(INT-CFG-B12) LinhaLimpezaAreaTransferencia expõe carregando e falhouLeitura e chama reset ao finalizar", async () => {
    estado.limpezaPending = true;
    const { rerender } = render(<SecaoBloqueio parte="clipboard" />);
    const sw = screen.getByRole("switch", { name: "Limpar o que copiei após 30 s" });
    expect(sw).toHaveAttribute("aria-busy", "true");
    expect(sw).toBeDisabled();

    estado.limpezaPending = false;
    estado.limpezaError = true;
    rerender(<SecaoBloqueio parte="clipboard" />);
    expect(screen.getByText(/Não foi possível ler esta configuração/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Limpar o que copiei após 30 s" })).toBeDisabled();

    estado.limpezaError = false;
    rerender(<SecaoBloqueio parte="clipboard" />);
    fireEvent.click(screen.getByRole("switch", { name: "Limpar o que copiei após 30 s" }));
    await waitFor(() => expect(estado.limpezaReset).toHaveBeenCalled());
  });

  it("(INT-CFG-B15) estados de carregamento do bloqueio expõem role=status", () => {
    estado.segurancaPending = true;
    render(
      <>
        <SecaoBloqueio parte="basico" />
        <SecaoBloqueio parte="exportar" />
        <SecaoBloqueio parte="recuperacao" />
        <SecaoBloqueio parte="limite" />
      </>,
    );

    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(4);
    for (const s of statuses) {
      expect(s).toHaveTextContent("Carregando…");
    }
  });

  it("(INT-CFG-B16) confirmação e formulário inline abertos isolam Ctrl+Z da pilha de proteção", () => {
    function OuvinteCtrlZ() {
      useCtrlZDaProtecao(true);
      return null;
    }
    estado.ativo = true;
    estado.recuperacaoAtiva = true;
    const { rerender } = render(
      <>
        <OuvinteCtrlZ />
        <SecaoBloqueio parte="recuperacao" />
      </>,
    );

    const desfazer = vi.fn();
    oferecerDesfazer("Mudança", desfazer);

    fireEvent.click(screen.getByRole("button", { name: "Desligar recuperação" }));
    const cancelarRec = screen.getByRole("button", { name: "Cancelar" });
    cancelarRec.focus();
    fireEvent.keyDown(cancelarRec, { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();

    fireEvent.click(cancelarRec);
    estado.ativo = false;
    rerender(
      <>
        <OuvinteCtrlZ />
        <SecaoBloqueio parte="basico" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Definir senha…" }));
    const cancelarForm = screen.getByRole("button", { name: "Cancelar" });
    cancelarForm.focus();
    fireEvent.keyDown(cancelarForm, { key: "z", ctrlKey: true });
    expect(desfazer).not.toHaveBeenCalled();
  });

  it("(INT-CFG-B17) BloqueioAtivo expõe aria-busy em voo, aria-invalid ao falhar e limpa com digitação ou Esc", async () => {
    estado.ativo = true;
    let rejeitar!: (erro: Error) => void;
    estado.desativarMutate.mockImplementationOnce(() => new Promise((_, rej) => { rejeitar = rej; }));
    render(<SecaoBloqueio parte="basico" />);

    const input = screen.getByPlaceholderText("Senha atual");
    fireEvent.change(input, { target: { value: "0000" } });
    fireEvent.click(screen.getByRole("button", { name: "Desativar" }));

    const btnEmVoo = await screen.findByRole("button", { name: "Desativando…" });
    expect(btnEmVoo).toHaveAttribute("aria-busy", "true");

    rejeitar(new Error("PIN incorreto"));
    await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));

    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).not.toHaveAttribute("aria-invalid", "true");
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("(INT-CFG-B18) LinhaRecuperacao expõe aria-expanded nos gatilhos e role=group na confirmação", () => {
    estado.ativo = true;
    estado.recuperacaoAtiva = true;
    render(<SecaoBloqueio parte="recuperacao" />);

    const btnGerar = screen.getByRole("button", { name: "Gerar chave nova" });
    const btnDesligar = screen.getByRole("button", { name: "Desligar recuperação" });
    expect(btnGerar).toHaveAttribute("aria-expanded", "false");
    expect(btnDesligar).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(btnGerar);
    expect(btnGerar).toHaveAttribute("aria-expanded", "true");
    expect(btnDesligar).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(btnDesligar);
    expect(btnGerar).toHaveAttribute("aria-expanded", "false");
    expect(btnDesligar).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: "Confirmar desligamento da recuperação" })).toBeInTheDocument();
  });

  it("(REV-TS-4) BloqueioAtivo ignora Escape no mesmo tick do submit antes da re-renderização", async () => {
    estado.ativo = true;
    let resolver!: (v?: unknown) => void;
    estado.desativarMutate.mockImplementationOnce(() => new Promise((res) => { resolver = res; }));
    render(<SecaoBloqueio parte="basico" />);

    const input = screen.getByPlaceholderText("Senha atual") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1234" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    fireEvent.keyDown(input, { key: "Escape" });

    expect(input.value).toBe("1234");
    await act(async () => {
      resolver();
    });
  });

  it("VIS-CFG-S4+S8: BloqueioAtivo usa w-full sm:w-36 e LinhaRecuperacao ativa usa emLinhaPropria com containers uniformes", () => {
    estado.ativo = true;
    estado.recuperacaoAtiva = true;
    render(
      <>
        <SecaoBloqueio parte="basico" />
        <SecaoBloqueio parte="recuperacao" />
      </>,
    );

    const inputAtual = screen.getByPlaceholderText("Senha atual");
    expect(inputAtual).toHaveClass("w-full", "sm:w-36");

    const btnGerar = screen.getByRole("button", { name: "Gerar chave nova" });
    expect(btnGerar.parentElement?.parentElement).toHaveClass("basis-full");

    fireEvent.click(screen.getByRole("button", { name: "Desligar recuperação" }));
    const grupoConfirmar = screen.getByRole("group", { name: "Confirmar desligamento da recuperação" });
    expect(grupoConfirmar).toHaveClass("rounded-lg", "border", "border-warning/30", "bg-surface", "p-3");
    expect(grupoConfirmar.className.split(/\s+/)).not.toContain("rounded");

    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const pinContainer = screen.getByLabelText("PIN para desligar").closest("form")!.parentElement!;
    expect(pinContainer).toHaveClass("rounded-lg", "border", "border-warning/30", "bg-surface", "p-3");
  });

  it("B-CFG-1: com seguranca.ativo === false, desabilita exportar, limite e recuperação com explicação visível e sem abrir PinInline", () => {
    estado.ativo = false;
    estado.exportarPedePin = true;
    estado.limiteAtivo = true;
    estado.recuperacaoAtiva = true;

    render(
      <>
        <SecaoBloqueio parte="exportar" />
        <SecaoBloqueio parte="limite" />
        <SecaoBloqueio parte="recuperacao" />
      </>,
    );

    const switchExportar = screen.getByRole("switch", { name: "Pedir PIN ao exportar" });
    const switchLimite = screen.getByRole("switch", { name: "Limitar tentativas de PIN" });
    const btnGerar = screen.getByRole("button", { name: "Gerar chave nova" });
    const btnDesligar = screen.getByRole("button", { name: "Desligar recuperação" });

    expect(switchExportar).toBeDisabled();
    expect(switchLimite).toBeDisabled();
    expect(btnGerar).toBeDisabled();
    expect(btnDesligar).toBeDisabled();
    expect(screen.getAllByText("Ative o PIN para configurar")).toHaveLength(3);

    fireEvent.click(switchExportar);
    fireEvent.click(switchLimite);
    fireEvent.click(btnGerar);
    fireEvent.click(btnDesligar);

    expect(screen.queryByLabelText("PIN para desligar")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("PIN atual")).not.toBeInTheDocument();
    expect(estado.opcoesMutate).not.toHaveBeenCalled();
    expect(estado.recuperacaoGerarMutate).not.toHaveBeenCalled();
    expect(estado.recuperacaoDesativarMutate).not.toHaveBeenCalled();
  });

  it("LinhaLimpezaAreaTransferencia exibe botão Tentar de novo em erro e chama refetch", () => {
    estado.limpezaError = true;
    render(<SecaoBloqueio parte="clipboard" />);

    const btnTentar = screen.getByRole("button", { name: "Tentar de novo" });
    fireEvent.click(btnTentar);
    expect(estado.limpezaRefetch).toHaveBeenCalledTimes(1);
  });
});
