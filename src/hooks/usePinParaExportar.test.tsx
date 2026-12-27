import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ehErroDePin, usePinParaExportar } from "./usePinParaExportar";

const { invokeCommandMock, marcarBloqueadoMock } = vi.hoisted(() => ({ invokeCommandMock: vi.fn(), marcarBloqueadoMock: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invokeCommand: invokeCommandMock }));
vi.mock("@/lib/trava", () => ({ marcarBloqueado: marcarBloqueadoMock }));

function montar(dadosSeguranca = { ativo: false, exportarPedePin: false }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(["seguranca"], {
    ativo: dadosSeguranca.ativo,
    exportarPedePin: dadosSeguranca.exportarPedePin,
    minutosAutoTrava: 10,
    limiteAtivo: true,
    recuperacaoAtiva: false,
    bloqueadoSegundos: null,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe("usePinParaExportar", () => {
  it("passa undefined e não abre o diálogo se seguranca.ativo for false", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: false, exportarPedePin: true });
    const acaoMock = vi.fn(async (pin?: string) => `ok:${pin}`);
    let resultado: unknown;

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));

    expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
    expect(acaoMock).toHaveBeenCalledWith(undefined);
    expect(resultado).toBe("ok:undefined");
  });

  it("passa undefined e não abre o diálogo se seguranca.exportarPedePin for false", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: false });
    const acaoMock = vi.fn(async (pin?: string) => `ok:${pin}`);
    let resultado: unknown;

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));

    expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
    expect(acaoMock).toHaveBeenCalledWith(undefined);
    expect(resultado).toBe("ok:undefined");
  });

  it("abre o diálogo quando seguranca.ativo e exportarPedePin são true", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });
    const acaoMock = vi.fn(async () => "ok");

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              void executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));

    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
    expect(acaoMock).not.toHaveBeenCalled();
  });

  it("permite digitar o PIN e resolver executarComPin com sucesso", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });

    const acaoMock = vi.fn(async (pin?: string) => `exportado:${pin}`);
    let resultado: unknown;

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));
    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "4321");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(acaoMock).toHaveBeenCalledWith("4321");
    expect(resultado).toBe("exportado:4321");
    expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
  });

  it("resolve com null quando o usuário cancela o diálogo", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });

    const acaoMock = vi.fn(async () => "nao-deve-rodar");
    let resultado: unknown = "inicial";

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));
    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(resultado).toBeNull();
    expect(acaoMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
  });

  it("exibe o erro no diálogo quando o backend recusa com PIN incorreto", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });
    const acaoMock = vi.fn(async () => {
      throw { codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." };
    });

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              void executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));
    await user.type(screen.getByLabelText("PIN"), "0000");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(screen.getByRole("alert")).toHaveTextContent("PIN incorreto. Digite de novo.");
    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
  });

  it("com ação que falha por muitas tentativas, mantém o diálogo aberto e exibe o erro retornado", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });
    const acaoMock = vi.fn(async () => {
      throw new Error("Muitas tentativas. Tente de novo em 30 s.");
    });

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              void executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));
    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "0000");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Muitas tentativas. Tente de novo em 30 s.");
    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();
  });

  it("cache sem PIN + Rust recusando com PIN_INCORRETO chama a ação no máximo 2 vezes e abre o diálogo uma vez", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: false, exportarPedePin: false });

    const chamadas: (string | undefined)[] = [];
    const acaoMock = vi.fn(async (pin?: string) => {
      chamadas.push(pin);
      if (chamadas.length === 1) {
        throw { codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." };
      }
      return "ok";
    });

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));

    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(acaoMock).toHaveBeenCalledTimes(2);
    expect(chamadas).toEqual([undefined, "1234"]);
  });

  it("erro «O app está travado…» termina sem laço e chama marcarBloqueado", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });

    const acaoMock = vi.fn(async () => {
      throw {
        codigo: "PIN_OBRIGATORIO",
        mensagem: "O app está travado. Digite o PIN para continuar.",
      };
    });

    let resultado: unknown = "nao-terminou";

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));
    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(marcarBloqueadoMock).toHaveBeenCalled();
    expect(window.location.hash).toBe("#/bloqueio");
    expect(resultado).toBeNull();
  });

  it("mensagem qualquer com a palavra «PIN» no meio não reabre o diálogo", async () => {
    expect(ehErroDePin(new Error("Erro ao carregar o arquivo PINpad_log.txt"))).toBe(false);
    expect(ehErroDePin("Timeout no SPINLOCK")).toBe(false);

    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });

    const erroGenerico = new Error("Falha no componente SPINLOCK interno");
    const acaoMock = vi.fn(async () => {
      throw erroGenerico;
    });

    let erroLancado: unknown;

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              try {
                await executarComPin(acaoMock);
              } catch (e) {
                erroLancado = e;
              }
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));
    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Exportar" }));

    expect(acaoMock).toHaveBeenCalledTimes(1);
    expect(erroLancado).toBe(erroGenerico);
  });

  it("aceita idDoGatilho e devolve o foco ao fechar o diálogo", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar({ idDoGatilho: "botao-origem-teste" });
      return (
        <div>
          <button
            id="botao-origem-teste"
            type="button"
            onClick={() => void executarComPin(vi.fn())}
          >
            Origem
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>
    );

    const botao = screen.getByRole("button", { name: "Origem" });
    await user.click(botao);

    expect(screen.getByRole("heading", { name: "Digite o PIN para exportar" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(screen.queryByRole("heading", { name: "Digite o PIN para exportar" })).not.toBeInTheDocument();
    expect(botao).toHaveFocus();
  });

  it("ehErroDePin reconhece «Digite o PIN para restaurar»", () => {
    expect(ehErroDePin("Digite o PIN para restaurar.")).toBe(true);
    expect(ehErroDePin(new Error("Digite o PIN para restaurar antes de prosseguir"))).toBe(true);
  });

  it("com ativo: true e exportarPedePin: false, executarComPin com forcar: true abre o diálogo e usa titulo/rotuloConfirmar customizados", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: false });

    const acaoMock = vi.fn(async (pin?: string) => `sucesso com ${pin}`);
    let resultado: unknown;

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock, {
                forcar: true,
                titulo: "Digite o PIN para restaurar",
                rotuloConfirmar: "Restaurar",
              });
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));

    expect(screen.getByRole("heading", { name: "Digite o PIN para restaurar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restaurar" })).toBeInTheDocument();
    expect(acaoMock).not.toHaveBeenCalled();

    const campo = screen.getByLabelText("PIN");
    await user.type(campo, "1234");
    await user.click(screen.getByRole("button", { name: "Restaurar" }));

    expect(acaoMock).toHaveBeenCalledWith("1234");
    expect(resultado).toBe("sucesso com 1234");
  });

  it("com ativo: true e exportarPedePin: false, executarComPin sem forcar segue direto sem diálogo", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: false });

    const acaoMock = vi.fn(async (pin?: string) => `sucesso direto sem pin: ${pin}`);
    let resultado: unknown;

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar();
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              resultado = await executarComPin(acaoMock);
            }}
          >
            Disparar
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Disparar" }));

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(acaoMock).toHaveBeenCalledWith(undefined);
    expect(resultado).toBe("sucesso direto sem pin: undefined");
  });

  it("B-CFG-2: restaura opcoesIniciais ao cancelar e em chamada seguinte sem overrides", async () => {
    const user = userEvent.setup();
    const { queryClient } = montar({ ativo: true, exportarPedePin: true });
    const acaoMock = vi.fn(async (pin?: string) => `ok:${pin}`);

    function TesteComponente() {
      const { executarComPin, dialogoPin } = usePinParaExportar({
        idDoGatilho: "btn-inicial",
        titulo: "Titulo inicial",
        rotuloConfirmar: "Confirmar inicial",
        descricao: "Descricao inicial",
      });
      return (
        <div>
          <button
            id="btn-override"
            type="button"
            onClick={() => {
              void executarComPin(acaoMock, {
                idDoGatilho: "btn-override",
                forcar: true,
                titulo: "Digite o PIN para desligar o resumo",
                rotuloConfirmar: "Desligar",
                descricao: "Descricao customizada",
              });
            }}
          >
            Com override
          </button>
          <button
            id="btn-inicial"
            type="button"
            onClick={() => {
              void executarComPin(acaoMock);
            }}
          >
            Sem override
          </button>
          {dialogoPin}
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TesteComponente />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Com override" }));
    expect(screen.getByRole("heading", { name: "Digite o PIN para desligar o resumo" })).toBeInTheDocument();
    expect(screen.getByText("Descricao customizada")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Desligar" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sem override" }));
    expect(screen.getByRole("heading", { name: "Titulo inicial" })).toBeInTheDocument();
    expect(screen.getByText("Descricao inicial")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmar inicial" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Digite o PIN para desligar o resumo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desligar" })).not.toBeInTheDocument();
  });
});
